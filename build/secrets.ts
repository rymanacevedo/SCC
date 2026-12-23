import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { z } from 'zod';
import { environmentSchema } from '../worker/lib/environment.ts';
import {
  checkEnvironment,
  checkValues,
  wranglerPreviewVars,
  wranglerVars,
} from './environment-check.ts';

export type SecretTarget = 'local' | 'preview' | 'production';
export type CloudflareTarget = 'preview' | 'production';

export interface SecretsConfig {
  organizationId: string;
  projects: Record<SecretTarget, string | null>;
}

export interface SyncPlan {
  toUpload: string[];
  toDelete: string[];
  extraUnpruned: string[];
  skippedPepper: boolean;
}

export interface CommandRequest {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  input?: string;
}

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (request: CommandRequest) => CommandResult;

const JOB_PROVIDER_KEYS = [
  'JOOBLE_API_KEY',
  'JSEARCH_API_KEY',
  'USAJOBS_API_KEY',
  'USAJOBS_USER_AGENT',
] as const;

export const TARGET_ALLOWLIST: Record<SecretTarget, readonly string[]> = {
  local: [
    ...JOB_PROVIDER_KEYS,
    'EMAIL_HASH_PEPPER',
    'GEMINI_API_KEY',
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'OPENAI_API_KEY',
    'RESEND_API_KEY',
    'RESEND_WEBHOOK_SECRET',
    'TURNSTILE_SECRET_KEY',
  ],
  preview: [
    ...JOB_PROVIDER_KEYS,
    'EMAIL_HASH_PEPPER',
    'OPENAI_API_KEY',
    'RESEND_API_KEY',
    'TURNSTILE_SECRET_KEY',
  ],
  production: [
    ...JOB_PROVIDER_KEYS,
    'EMAIL_HASH_PEPPER',
    'GITHUB_TOKEN',
    'OPENAI_API_KEY',
    'RESEND_API_KEY',
    'RESEND_WEBHOOK_SECRET',
    'TURNSTILE_SECRET_KEY',
  ],
};

const SECRET_KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const PLAIN_DOTENV_VALUE_PATTERN = /^[A-Za-z0-9_./:@+=,-]+$/;
const DOTENV_ASSIGNMENT_PATTERN =
  /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;
const PEPPER_KEY = 'EMAIL_HASH_PEPPER';
const GH_TOKEN_KEY = 'GH_TOKEN';
const CONFIG_RELATIVE_PATH = join('build', 'secrets-config.json');
const WRANGLER_BIN = join(
  import.meta.dirname,
  '..',
  'node_modules',
  '.bin',
  'wrangler',
);
const LOCAL_DEV_MANAGED_KEYS = new Set(
  TARGET_ALLOWLIST.local.filter((key) => key !== GH_TOKEN_KEY),
);
const SANDCASTLE_MANAGED_KEYS = new Set([GH_TOKEN_KEY]);
const MAX_BULK_SECRETS = 100;

const secretsConfigSchema = z.object({
  organizationId: z.string().min(1),
  projects: z.object({
    local: z.string().min(1).nullable(),
    preview: z.string().min(1).nullable(),
    production: z.string().min(1).nullable(),
  }),
});

const bwsSecretListSchema = z.array(
  z.object({
    key: z.string(),
    value: z.string(),
  }),
);

const wranglerSecretListSchema = z.array(
  z.object({
    name: z.string().min(1),
  }),
);

function defaultRunCommand(request: CommandRequest): CommandResult {
  const run = spawnSync(request.command, request.args, {
    cwd: request.cwd,
    env: request.env,
    encoding: 'utf8',
    input: request.input,
  });

  if (run.error) {
    return {
      status: 1,
      stdout: '',
      stderr: run.error.message,
    };
  }

  return {
    status: run.status ?? 1,
    stdout: run.stdout ?? '',
    stderr: run.stderr ?? '',
  };
}

function redactValues(text: string, secrets: Record<string, string>): string {
  const values = Object.values(secrets)
    .filter((value) => value.length >= 3)
    .sort((left, right) => right.length - left.length);
  let output = text;

  for (const value of values) {
    output = output.replaceAll(value, '[REDACTED]');
  }

  return output;
}

function resolveBwsBinary(
  processEnvironment: Record<string, string | undefined>,
): string {
  const pathValue = processEnvironment.PATH ?? '';

  for (const directory of pathValue.split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, 'bws');
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }

  return join(homedir(), '.local', 'bin', 'bws');
}

function resolveHome(
  processEnvironment: Record<string, string | undefined>,
): string {
  return processEnvironment.HOME ?? homedir();
}

function requireProjectId(
  config: SecretsConfig,
  target: SecretTarget,
): string {
  const projectId = config.projects[target];

  if (!projectId) {
    throw new Error(
      `No Bitwarden project ID configured for target "${target}" in ${CONFIG_RELATIVE_PATH}.`,
    );
  }

  return projectId;
}

function formatDotEnvEntry(key: string, value: string): string {
  if (PLAIN_DOTENV_VALUE_PATTERN.test(value)) {
    return `${key}=${value}`;
  }

  const escaped = value
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('$', '\\$');

  return `${key}="${escaped}"`;
}

function hasManagedKey(
  content: string,
  managedKeys: ReadonlySet<string>,
): boolean {
  return content.split(/\r?\n/u).some((line) => {
    const match = DOTENV_ASSIGNMENT_PATTERN.exec(line);
    return match !== null && managedKeys.has(match[1]);
  });
}

function writeFileAtomic(filePath: string, content: string): void {
  const directory = dirname(filePath);
  const tempPath = join(
    directory,
    `.${basename(filePath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
  );

  mkdirSync(directory, { recursive: true });

  try {
    writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 });
    chmodSync(tempPath, 0o600);
    renameSync(tempPath, filePath);
  } finally {
    if (existsSync(tempPath)) {
      rmSync(tempPath, { force: true });
    }
  }
}

function fetchBwsSecrets(options: {
  directory: string;
  projectId: string;
  accessToken: string;
  processEnvironment: Record<string, string | undefined>;
  runCommand: CommandRunner;
}): Record<string, string> {
  const bws = resolveBwsBinary(options.processEnvironment);
  const result = options.runCommand({
    command: bws,
    args: ['secret', 'list', options.projectId, '--output', 'json'],
    cwd: options.directory,
    env: {
      ...options.processEnvironment,
      BWS_ACCESS_TOKEN: options.accessToken,
    },
  });

  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout).trim();
    throw new Error(
      detail
        ? `bws secret list failed: ${detail}`
        : `bws secret list failed with exit code ${result.status}.`,
    );
  }

  return parseBwsSecretsJson(result.stdout);
}

function wranglerEnvironment(
  processEnvironment: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const { BWS_ACCESS_TOKEN: _, ...rest } = processEnvironment;
  return rest;
}

function wranglerListArgs(
  target: CloudflareTarget,
  previewName?: string,
): string[] {
  if (target === 'production') {
    return ['secret', 'list', '--format', 'json'];
  }

  if (previewName) {
    return ['preview', 'secret', 'list', '--json', '--name', previewName];
  }

  return ['preview', 'base-config', 'secret', 'list', '--json'];
}

function wranglerBulkArgs(
  target: CloudflareTarget,
  previewName?: string,
): string[] {
  if (target === 'production') {
    return ['secret', 'bulk'];
  }

  if (previewName) {
    return ['preview', 'secret', 'bulk', '--name', previewName];
  }

  return ['preview', 'base-config', 'secret', 'bulk'];
}

function parseWranglerSecretNames(raw: string): string[] {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Wrangler secret list did not return valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const validated = wranglerSecretListSchema.safeParse(parsed);

  if (!validated.success) {
    throw new Error('Wrangler secret list returned an unexpected JSON shape.');
  }

  return validated.data.map((entry) => entry.name);
}

export function readSecretsConfig(directory: string): SecretsConfig {
  const configPath = join(directory, CONFIG_RELATIVE_PATH);
  const raw = readFileSync(configPath, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  return secretsConfigSchema.parse(parsed);
}

export function parseBwsSecretsJson(raw: string): Record<string, string> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Invalid JSON from bws secret list: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const validated = bwsSecretListSchema.safeParse(parsed);

  if (!validated.success) {
    throw new Error(
      'Invalid secret list shape from bws: expected an array of { key: string, value: string }.',
    );
  }

  const result: Record<string, string> = {};

  for (const entry of validated.data) {
    if (!SECRET_KEY_PATTERN.test(entry.key)) {
      throw new Error(`Invalid secret key name "${entry.key}".`);
    }

    if (entry.key in result) {
      throw new Error(`Duplicate secret key "${entry.key}".`);
    }

    if (entry.value.length === 0) {
      throw new Error(`Secret "${entry.key}" has an empty value.`);
    }

    if (/[\0\r\n]/u.test(entry.value)) {
      throw new Error(
        `Secret "${entry.key}" contains disallowed control or newline characters.`,
      );
    }

    result[entry.key] = entry.value;
  }

  return result;
}

export function validateTargetSecrets(
  target: SecretTarget,
  secrets: Record<string, string>,
  directory: string,
  processEnvironment: Record<string, string | undefined>,
): { ok: true } | { ok: false; errors: string[] } {
  const allowed = new Set(TARGET_ALLOWLIST[target]);
  const errors: string[] = [];
  const disallowedKeys: string[] = [];
  const workerShape: Record<string, z.ZodType> = environmentSchema.shape;

  for (const [key, value] of Object.entries(secrets).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (!allowed.has(key)) {
      disallowedKeys.push(key);
      errors.push(`Key "${key}" is not allowed for target "${target}".`);
    }

    if (value.length < 3) {
      errors.push(
        `Secret "${key}" must be at least 3 characters long for safe redaction.`,
      );
    }

    if (key in workerShape) {
      const check = workerShape[key].safeParse(value);
      if (!check.success) {
        errors.push(`Secret "${key}" failed Worker environment validation.`);
      }
    }
  }

  if (disallowedKeys.length === 0 && target !== 'local') {
    const cleanEnvironment: Record<string, string | undefined> = {
      PATH: processEnvironment.PATH,
      HOME: resolveHome(processEnvironment),
      ...(target === 'production'
        ? wranglerVars(directory)
        : {
            ...wranglerPreviewVars(directory),
            GITHUB_TOKEN: 'preview-omitted-stub',
          }),
      ...secrets,
    };
    const check = checkValues(directory, cleanEnvironment);

    if (check.status !== 0) {
      errors.push(
        `Environment check failed for target "${target}":\n${redactValues(check.output.trim(), secrets)}`,
      );
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

export function mergeDotEnvFile(
  existingContent: string | undefined,
  managedKeys: ReadonlySet<string>,
  nextSecrets: Record<string, string>,
): string {
  const preservedLines =
    existingContent === undefined
      ? []
      : existingContent
          .split(/\r?\n/u)
          .filter((line) => {
            const match = DOTENV_ASSIGNMENT_PATTERN.exec(line);
            return match === null || !managedKeys.has(match[1]);
          });

  while (
    preservedLines.length > 0 &&
    preservedLines[preservedLines.length - 1] === ''
  ) {
    preservedLines.pop();
  }

  const nextLines = Object.entries(nextSecrets)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => formatDotEnvEntry(key, value));

  const lines =
    preservedLines.length > 0 && nextLines.length > 0
      ? [...preservedLines, '', ...nextLines]
      : [...preservedLines, ...nextLines];

  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

export function planCloudflareSync(input: {
  target: CloudflareTarget;
  desired: Record<string, string>;
  existingNames: readonly string[];
  prune: boolean;
  allowPepperRotation: boolean;
}): SyncPlan {
  const existingSet = new Set(input.existingNames);
  const desiredKeys = Object.keys(input.desired).sort();
  const pepperInDesired = PEPPER_KEY in input.desired;
  const pepperExists = existingSet.has(PEPPER_KEY);

  if (
    input.prune &&
    pepperExists &&
    !pepperInDesired &&
    !input.allowPepperRotation
  ) {
    throw new Error(
      `Refusing to prune ${PEPPER_KEY} from "${input.target}" without --allow-pepper-rotation.`,
    );
  }

  const skippedPepper =
    pepperInDesired && pepperExists && !input.allowPepperRotation;
  const toUpload = desiredKeys.filter(
    (key) => !(key === PEPPER_KEY && skippedPepper),
  );
  const extraKeys = [...existingSet]
    .filter((key) => !(key in input.desired))
    .sort();

  return {
    toUpload,
    toDelete: input.prune ? extraKeys : [],
    extraUnpruned: input.prune ? [] : extraKeys,
    skippedPepper,
  };
}

export function formatSyncPlan(
  target: CloudflareTarget,
  plan: SyncPlan,
  options: { dryRun: boolean; previewName?: string },
): string {
  const destination =
    target === 'preview' && options.previewName
      ? `preview:${options.previewName}`
      : target === 'preview'
        ? 'preview (base-config)'
        : 'production';
  const mode = options.dryRun ? ' [dry-run]' : '';
  const lines = [`Secrets sync plan for ${destination}${mode}:`];

  lines.push(
    `  Upload (${plan.toUpload.length}): ${plan.toUpload.length > 0 ? plan.toUpload.join(', ') : '(none)'}`,
  );
  lines.push(
    `  Delete (${plan.toDelete.length}): ${plan.toDelete.length > 0 ? plan.toDelete.join(', ') : '(none)'}`,
  );

  if (plan.skippedPepper) {
    lines.push(
      `  Skipped (protected): ${PEPPER_KEY} (pass --allow-pepper-rotation to rotate)`,
    );
  }

  if (plan.extraUnpruned.length > 0) {
    lines.push(
      `  Extra unpruned (${plan.extraUnpruned.length}): ${plan.extraUnpruned.join(', ')}`,
    );
  }

  return lines.join('\n');
}

export function pullLocalSecrets(options: {
  directory: string;
  processEnvironment: Record<string, string | undefined>;
  accessToken: string;
  dryRun?: boolean;
  runCommand?: CommandRunner;
  write?: (message: string) => void;
}): {
  devVarsKeys: string[];
  sandcastleKeys: string[];
  summary: string;
} {
  const runCommand = options.runCommand ?? defaultRunCommand;
  const write =
    options.write ??
    ((message: string) => process.stdout.write(`${message}\n`));
  const config = readSecretsConfig(options.directory);
  const projectId = requireProjectId(config, 'local');
  const secrets = fetchBwsSecrets({
    directory: options.directory,
    projectId,
    accessToken: options.accessToken,
    processEnvironment: options.processEnvironment,
    runCommand,
  });
  const validation = validateTargetSecrets(
    'local',
    secrets,
    options.directory,
    options.processEnvironment,
  );

  if (!validation.ok) {
    throw new Error(validation.errors.join('\n'));
  }

  const devVarsSecrets: Record<string, string> = {};
  const sandcastleSecrets: Record<string, string> = {};

  for (const [key, value] of Object.entries(secrets)) {
    if (key === GH_TOKEN_KEY) {
      sandcastleSecrets[key] = value;
    } else {
      devVarsSecrets[key] = value;
    }
  }

  const devVarsPath = join(options.directory, '.dev.vars');
  const sandcastlePath = join(options.directory, '.sandcastle', '.env');
  const existingDevVars = existsSync(devVarsPath)
    ? readFileSync(devVarsPath, 'utf8')
    : undefined;
  const existingSandcastle = existsSync(sandcastlePath)
    ? readFileSync(sandcastlePath, 'utf8')
    : undefined;
  const shouldWriteSandcastle =
    GH_TOKEN_KEY in sandcastleSecrets ||
    (existingSandcastle !== undefined &&
      hasManagedKey(existingSandcastle, SANDCASTLE_MANAGED_KEYS));
  const devVarsKeys = Object.keys(devVarsSecrets).sort();
  const sandcastleKeys = Object.keys(sandcastleSecrets).sort();
  const dryRun = options.dryRun === true;
  const lines = [
    dryRun ? 'Local secret pull plan [dry-run]:' : 'Pulled local secrets:',
    `  .dev.vars (${devVarsKeys.length}): ${devVarsKeys.length > 0 ? devVarsKeys.join(', ') : '(none)'}`,
  ];

  if (shouldWriteSandcastle) {
    lines.push(
      `  .sandcastle/.env (${sandcastleKeys.length}): ${sandcastleKeys.length > 0 ? sandcastleKeys.join(', ') : '(removed stale keys)'}`,
    );
  }

  if (!dryRun) {
    const nextDevVars = mergeDotEnvFile(
      existingDevVars,
      LOCAL_DEV_MANAGED_KEYS,
      devVarsSecrets,
    );
    writeFileAtomic(devVarsPath, nextDevVars);

    if (shouldWriteSandcastle) {
      const nextSandcastle = mergeDotEnvFile(
        existingSandcastle,
        SANDCASTLE_MANAGED_KEYS,
        sandcastleSecrets,
      );
      writeFileAtomic(sandcastlePath, nextSandcastle);
    }

    const check = checkEnvironment(options.directory, {
      PATH: options.processEnvironment.PATH,
      HOME: resolveHome(options.processEnvironment),
    });

    if (check.status !== 0) {
      throw new Error(
        `Environment check failed after pulling local secrets:\n${redactValues(check.output.trim(), secrets)}`,
      );
    }
  }

  const summary = lines.join('\n');
  write(summary);

  return { devVarsKeys, sandcastleKeys, summary };
}

export function syncCloudflareSecrets(options: {
  target: CloudflareTarget;
  directory: string;
  processEnvironment: Record<string, string | undefined>;
  accessToken: string;
  previewName?: string;
  dryRun?: boolean;
  prune?: boolean;
  allowPepperRotation?: boolean;
  runCommand?: CommandRunner;
  write?: (message: string) => void;
}): { plan: SyncPlan; summary: string } {
  const runCommand = options.runCommand ?? defaultRunCommand;
  const write =
    options.write ??
    ((message: string) => process.stdout.write(`${message}\n`));
  const config = readSecretsConfig(options.directory);
  const projectId = requireProjectId(config, options.target);
  const secrets = fetchBwsSecrets({
    directory: options.directory,
    projectId,
    accessToken: options.accessToken,
    processEnvironment: options.processEnvironment,
    runCommand,
  });
  const validation = validateTargetSecrets(
    options.target,
    secrets,
    options.directory,
    options.processEnvironment,
  );

  if (!validation.ok) {
    throw new Error(validation.errors.join('\n'));
  }

  const cfEnvironment = wranglerEnvironment(options.processEnvironment);
  const listResult = runCommand({
    command: WRANGLER_BIN,
    args: wranglerListArgs(options.target, options.previewName),
    cwd: options.directory,
    env: cfEnvironment,
  });

  if (listResult.status !== 0) {
    const detail = redactValues(
      (listResult.stderr || listResult.stdout).trim(),
      secrets,
    );
    throw new Error(
      detail
        ? `Wrangler secret list failed: ${detail}`
        : `Wrangler secret list failed with exit code ${listResult.status}.`,
    );
  }

  const existingNames = parseWranglerSecretNames(listResult.stdout);
  const dryRun = options.dryRun === true;
  const prune = options.prune === true;
  const allowPepperRotation = options.allowPepperRotation === true;
  const plan = planCloudflareSync({
    target: options.target,
    desired: secrets,
    existingNames,
    prune,
    allowPepperRotation,
  });
  const summary = formatSyncPlan(options.target, plan, {
    dryRun,
    previewName: options.previewName,
  });

  write(summary);

  if (!dryRun && (plan.toUpload.length > 0 || plan.toDelete.length > 0)) {
    const payload: Record<string, string | null> = {};

    for (const key of plan.toUpload) {
      payload[key] = secrets[key];
    }

    for (const key of plan.toDelete) {
      payload[key] = null;
    }

    if (Object.keys(payload).length > MAX_BULK_SECRETS) {
      throw new Error(
        `Refusing to sync ${Object.keys(payload).length} secrets in one request (limit is ${MAX_BULK_SECRETS}).`,
      );
    }

    const bulkResult = runCommand({
      command: WRANGLER_BIN,
      args: wranglerBulkArgs(options.target, options.previewName),
      cwd: options.directory,
      env: cfEnvironment,
      input: JSON.stringify(payload),
    });

    if (bulkResult.status !== 0) {
      const detail = redactValues(
        (bulkResult.stderr || bulkResult.stdout).trim(),
        secrets,
      );
      throw new Error(
        detail
          ? `Wrangler secret bulk failed: ${detail}`
          : `Wrangler secret bulk failed with exit code ${bulkResult.status}.`,
      );
    }
  }

  return { plan, summary };
}

type ParsedCliArgs =
  | { command: 'pull'; dryRun: boolean }
  | {
      command: 'sync';
      target: CloudflareTarget;
      previewName?: string;
      dryRun: boolean;
      prune: boolean;
      allowPepperRotation: boolean;
    };

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const [command, ...rest] = argv;

  if (command === 'pull') {
    let dryRun = false;

    for (const arg of rest) {
      if (arg === '--dry-run') {
        dryRun = true;
      } else {
        throw new Error(`Unknown flag "${arg}" for "pull".`);
      }
    }

    return { command: 'pull', dryRun };
  }

  if (command === 'sync') {
    let target: CloudflareTarget | undefined;
    let previewName: string | undefined;
    let dryRun = false;
    let prune = false;
    let allowPepperRotation = false;

    for (let index = 0; index < rest.length; index += 1) {
      const arg = rest[index];

      if (arg === '--target') {
        const value = rest[index + 1];
        index += 1;
        if (value !== 'production' && value !== 'preview') {
          throw new Error('--target must be "production" or "preview".');
        }
        target = value;
      } else if (arg === '--preview-name') {
        const value = rest[index + 1];
        index += 1;
        if (!value || value.startsWith('--')) {
          throw new Error('--preview-name requires a value.');
        }
        previewName = value;
      } else if (arg === '--dry-run') {
        dryRun = true;
      } else if (arg === '--prune') {
        prune = true;
      } else if (arg === '--allow-pepper-rotation') {
        allowPepperRotation = true;
      } else {
        throw new Error(`Unknown flag "${arg}" for "sync".`);
      }
    }

    if (!target) {
      throw new Error('Missing required flag --target production|preview.');
    }

    if (previewName !== undefined && target !== 'preview') {
      throw new Error('--preview-name is only valid with --target preview.');
    }

    return {
      command: 'sync',
      target,
      previewName,
      dryRun,
      prune,
      allowPepperRotation,
    };
  }

  throw new Error(
    'Usage: bun build/secrets.ts <pull [--dry-run] | sync --target production|preview [--preview-name <branch>] [--dry-run] [--prune] [--allow-pepper-rotation]>',
  );
}

if (import.meta.main) {
  try {
    const parsed = parseCliArgs(process.argv.slice(2));
    const accessToken = process.env.BWS_ACCESS_TOKEN?.trim();

    if (!accessToken) {
      throw new Error('BWS_ACCESS_TOKEN is required in the environment.');
    }

    if (parsed.command === 'pull') {
      pullLocalSecrets({
        directory: process.cwd(),
        processEnvironment: process.env,
        accessToken,
        dryRun: parsed.dryRun,
      });
    } else {
      syncCloudflareSecrets({
        target: parsed.target,
        directory: process.cwd(),
        processEnvironment: process.env,
        accessToken,
        previewName: parsed.previewName,
        dryRun: parsed.dryRun,
        prune: parsed.prune,
        allowPepperRotation: parsed.allowPepperRotation,
      });
    }
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }
}
