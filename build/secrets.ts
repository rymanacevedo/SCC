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
  excludedKeys?: Partial<Record<SecretTarget, string[]>>;
}

export type SyncOutcome =
  | 'unchanged'
  | 'upload-accepted'
  | 'verified'
  | 'inconclusive';

export interface DeploymentVersion {
  version_id: string;
  percentage: number;
}

export interface DeploymentSnapshot {
  id: string;
  created_on: string;
  versions: DeploymentVersion[];
}

export interface VerificationOptions {
  maxAttempts?: number;
  intervalMs?: number;
  timeoutMs?: number;
  now?: () => number;
  sleep?: (ms: number) => void;
}

export interface VerificationResult {
  attempts: number;
  reason: string;
  beforeDeployment?: DeploymentSnapshot;
  afterDeployment?: DeploymentSnapshot;
  missingUploadedKeys?: string[];
  remainingDeletedKeys?: string[];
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
const DEFAULT_VERIFY_MAX_ATTEMPTS = 5;
const DEFAULT_VERIFY_INTERVAL_MS = 2_000;
const DEFAULT_VERIFY_TIMEOUT_MS = 30_000;
const NO_SECRET_CHANGE_PATTERN = /No secrets were created or deleted/i;
const ALL_TARGETS: readonly SecretTarget[] = ['local', 'preview', 'production'];

function findExcludedKeyErrors(
  excludedKeys: readonly string[],
  target?: SecretTarget,
): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  const allowlist = target ? new Set(TARGET_ALLOWLIST[target]) : undefined;
  const scope = target ? ` for target "${target}"` : '';

  for (const key of excludedKeys) {
    if (key.length === 0) {
      errors.push(`Excluded key name${scope} must not be empty.`);
      continue;
    }

    if (seen.has(key)) {
      errors.push(`Duplicate excluded key "${key}"${scope}.`);
      continue;
    }
    seen.add(key);

    if (key === PEPPER_KEY) {
      errors.push(`Cannot exclude protected secret "${PEPPER_KEY}"${scope}.`);
    } else if (allowlist?.has(key)) {
      errors.push(`Cannot exclude allowlisted key "${key}"${scope}.`);
    }
  }

  return errors;
}

const secretsConfigSchema = z
  .object({
    organizationId: z.string().min(1),
    projects: z.object({
      local: z.string().min(1).nullable(),
      preview: z.string().min(1).nullable(),
      production: z.string().min(1).nullable(),
    }),
    excludedKeys: z
      .object({
        local: z.array(z.string()).optional(),
        preview: z.array(z.string()).optional(),
        production: z.array(z.string()).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((config, context) => {
    if (!config.excludedKeys) return;

    for (const target of ALL_TARGETS) {
      const keys = config.excludedKeys[target];
      if (!keys) continue;

      for (const message of findExcludedKeyErrors(keys, target)) {
        context.addIssue({
          code: 'custom',
          path: ['excludedKeys', target],
          message,
        });
      }
    }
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

const wranglerDeploymentSchema = z.object({
  id: z.string().min(1),
  created_on: z.string().min(1),
  versions: z
    .array(
      z.object({
        version_id: z.string().min(1),
        percentage: z.number(),
      }),
    )
    .min(1),
});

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

function redactValues(
  text: string,
  secrets: Record<string, string>,
  extraValues: readonly string[] = [],
): string {
  const values = [...new Set([...Object.values(secrets), ...extraValues])]
    .filter((value) => value.length >= 3)
    .sort((left, right) => right.length - left.length);
  let output = text;

  for (const value of values) {
    output = output.replaceAll(value, '[REDACTED]');
  }

  return output;
}

function defaultSleep(ms: number): void {
  if (ms > 0) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  }
}

function deploymentVersionSignature(
  versions: readonly DeploymentVersion[],
): string {
  return versions
    .map((version) => `${version.version_id}:${version.percentage}`)
    .sort()
    .join(',');
}

function isSameDeployment(
  before: DeploymentSnapshot,
  after: DeploymentSnapshot,
): boolean {
  return (
    before.id === after.id &&
    before.created_on === after.created_on &&
    deploymentVersionSignature(before.versions) ===
      deploymentVersionSignature(after.versions)
  );
}

function parseWranglerDeployment(raw: string): DeploymentSnapshot {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Wrangler deployments status did not return valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const validated = wranglerDeploymentSchema.safeParse(parsed);

  if (!validated.success) {
    throw new Error(
      'Wrangler deployments status returned an unexpected JSON shape.',
    );
  }

  return validated.data;
}

function fetchProductionDeploymentStatus(options: {
  directory: string;
  env: Record<string, string | undefined>;
  runCommand: CommandRunner;
  secrets: Record<string, string>;
  redactionValues: readonly string[];
}): DeploymentSnapshot {
  const result = options.runCommand({
    command: WRANGLER_BIN,
    args: ['deployments', 'status', '--json'],
    cwd: options.directory,
    env: options.env,
  });

  if (result.status !== 0) {
    const detail = redactValues(
      (result.stderr || result.stdout).trim(),
      options.secrets,
      options.redactionValues,
    );
    throw new Error(
      detail
        ? `Wrangler deployments status failed: ${detail}`
        : `Wrangler deployments status failed with exit code ${result.status}.`,
    );
  }

  return parseWranglerDeployment(result.stdout);
}

function verifyProductionDeployment(options: {
  directory: string;
  env: Record<string, string | undefined>;
  runCommand: CommandRunner;
  secrets: Record<string, string>;
  redactionValues: readonly string[];
  plan: SyncPlan;
  existingSet: ReadonlySet<string>;
  beforeDeployment: DeploymentSnapshot;
  bulkReportedNoChange: boolean;
  verification?: VerificationOptions;
}): { outcome: 'verified' | 'unchanged' | 'inconclusive'; verification: VerificationResult } {
  const maxAttempts =
    options.verification?.maxAttempts ?? DEFAULT_VERIFY_MAX_ATTEMPTS;
  const intervalMs =
    options.verification?.intervalMs ?? DEFAULT_VERIFY_INTERVAL_MS;
  const timeoutMs =
    options.verification?.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS;
  const now = options.verification?.now ?? Date.now;
  const sleep = options.verification?.sleep ?? defaultSleep;

  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error('Verification maxAttempts must be a positive integer.');
  }
  if (!Number.isFinite(intervalMs) || intervalMs < 0) {
    throw new Error('Verification intervalMs must be non-negative.');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new Error('Verification timeoutMs must be non-negative.');
  }

  const hasStructuralChange =
    options.plan.toDelete.length > 0 ||
    options.plan.toUpload.some((key) => !options.existingSet.has(key));
  const startedAt = now();
  let attempts = 0;
  let lastReason = 'Verification did not complete.';
  let lastAfterDeployment: DeploymentSnapshot | undefined;
  let lastMissingUploadedKeys: string[] | undefined;
  let lastRemainingDeletedKeys: string[] | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1 && now() - startedAt >= timeoutMs) {
      lastReason = `Verification timed out after ${now() - startedAt}ms.`;
      break;
    }

    attempts = attempt;

    try {
      const afterDeployment = fetchProductionDeploymentStatus({
        directory: options.directory,
        env: options.env,
        runCommand: options.runCommand,
        secrets: options.secrets,
        redactionValues: options.redactionValues,
      });
      lastAfterDeployment = afterDeployment;

      const listResult = options.runCommand({
        command: WRANGLER_BIN,
        args: wranglerListArgs('production'),
        cwd: options.directory,
        env: options.env,
      });

      if (listResult.status !== 0) {
        const detail = redactValues(
          (listResult.stderr || listResult.stdout).trim(),
          options.secrets,
          options.redactionValues,
        );
        throw new Error(
          detail
            ? `Wrangler secret list failed: ${detail}`
            : `Wrangler secret list failed with exit code ${listResult.status}.`,
        );
      }

      const afterSecretSet = new Set(parseWranglerSecretNames(listResult.stdout));
      const missingUploadedKeys = options.plan.toUpload.filter(
        (key) => !afterSecretSet.has(key),
      );
      const remainingDeletedKeys = options.plan.toDelete.filter((key) =>
        afterSecretSet.has(key),
      );
      lastMissingUploadedKeys = missingUploadedKeys;
      lastRemainingDeletedKeys = remainingDeletedKeys;

      const deploymentChanged = !isSameDeployment(
        options.beforeDeployment,
        afterDeployment,
      );
      const secretsConfirmed =
        missingUploadedKeys.length === 0 && remainingDeletedKeys.length === 0;

      if (deploymentChanged && secretsConfirmed) {
        return {
          outcome: 'verified',
          verification: {
            attempts,
            reason: `Active deployment updated (${options.beforeDeployment.id} -> ${afterDeployment.id}) and secret names confirmed.`,
            beforeDeployment: options.beforeDeployment,
            afterDeployment,
            missingUploadedKeys: [],
            remainingDeletedKeys: [],
          },
        };
      }

      if (
        !deploymentChanged &&
        secretsConfirmed &&
        !hasStructuralChange &&
        options.bulkReportedNoChange
      ) {
        return {
          outcome: 'unchanged',
          verification: {
            attempts,
            reason: `Cloudflare reported no secret changes and active deployment remained ${afterDeployment.id}.`,
            beforeDeployment: options.beforeDeployment,
            afterDeployment,
            missingUploadedKeys: [],
            remainingDeletedKeys: [],
          },
        };
      }

      const reasons: string[] = [];
      if (!deploymentChanged) {
        reasons.push(
          `active deployment remained ${afterDeployment.id}`,
        );
      }
      if (missingUploadedKeys.length > 0) {
        reasons.push(
          `missing uploaded keys: ${missingUploadedKeys.join(', ')}`,
        );
      }
      if (remainingDeletedKeys.length > 0) {
        reasons.push(
          `deleted keys still present: ${remainingDeletedKeys.join(', ')}`,
        );
      }
      lastReason = reasons.join('; ');
    } catch (error) {
      lastReason = redactValues(
        error instanceof Error ? error.message : String(error),
        options.secrets,
        options.redactionValues,
      );
    }

    if (attempt < maxAttempts) {
      const remaining = timeoutMs - (now() - startedAt);
      if (remaining <= 0) {
        lastReason = `Verification timed out after ${now() - startedAt}ms (${lastReason}).`;
        break;
      }
      sleep(Math.min(intervalMs, remaining));
    }
  }

  return {
    outcome: 'inconclusive',
    verification: {
      attempts,
      reason: lastReason,
      beforeDeployment: options.beforeDeployment,
      afterDeployment: lastAfterDeployment,
      missingUploadedKeys: lastMissingUploadedKeys,
      remainingDeletedKeys: lastRemainingDeletedKeys,
    },
  };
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
  target: SecretTarget;
  projectId: string;
  excludedKeys: readonly string[];
  accessToken: string;
  processEnvironment: Record<string, string | undefined>;
  runCommand: CommandRunner;
}): {
  secrets: Record<string, string>;
  excludedKeys: string[];
  excludedValues: string[];
} {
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

  return parseBwsSecrets(result.stdout, {
    target: options.target,
    excludedKeys: options.excludedKeys,
  });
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

function parseBwsSecrets(
  raw: string,
  options?: { target?: SecretTarget; excludedKeys?: readonly string[] },
): {
  secrets: Record<string, string>;
  excludedKeys: string[];
  excludedValues: string[];
} {
  const configuredExclusions = options?.excludedKeys ?? [];
  const exclusionErrors = findExcludedKeyErrors(
    configuredExclusions,
    options?.target,
  );

  if (exclusionErrors.length > 0) {
    throw new Error(exclusionErrors.join('\n'));
  }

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

  const excludedSet = new Set(configuredExclusions);
  const matchedExcluded = new Set<string>();
  const excludedValues: string[] = [];
  const result: Record<string, string> = {};

  for (const entry of validated.data) {
    if (excludedSet.has(entry.key)) {
      matchedExcluded.add(entry.key);
      excludedValues.push(entry.value);
      continue;
    }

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

  return {
    secrets: result,
    excludedKeys: [...matchedExcluded].sort(),
    excludedValues,
  };
}

export function parseBwsSecretsJson(
  raw: string,
  options?: { target?: SecretTarget; excludedKeys?: readonly string[] },
): Record<string, string> {
  return parseBwsSecrets(raw, options).secrets;
}

export function validateTargetSecrets(
  target: SecretTarget,
  secrets: Record<string, string>,
  directory: string,
  processEnvironment: Record<string, string | undefined>,
  options?: { excludedKeys?: readonly string[] },
):
  | { ok: true; excludedKeys?: string[] }
  | { ok: false; errors: string[]; excludedKeys?: string[] } {
  const hasExclusionOption = options?.excludedKeys !== undefined;
  const configuredExclusions = options?.excludedKeys ?? [];
  const exclusionErrors = findExcludedKeyErrors(configuredExclusions, target);

  if (exclusionErrors.length > 0) {
    return {
      ok: false,
      errors: exclusionErrors,
      ...(hasExclusionOption ? { excludedKeys: [] } : {}),
    };
  }

  const excludedSet = new Set(configuredExclusions);
  const activeSecrets: Record<string, string> = {};
  const matchedExcluded: string[] = [];
  const excludedValues: string[] = [];

  for (const [key, value] of Object.entries(secrets)) {
    if (excludedSet.has(key)) {
      matchedExcluded.push(key);
      excludedValues.push(value);
    } else {
      activeSecrets[key] = value;
    }
  }
  matchedExcluded.sort();

  const allowed = new Set(TARGET_ALLOWLIST[target]);
  const errors: string[] = [];
  const disallowedKeys: string[] = [];
  const workerShape: Record<string, z.ZodType> = environmentSchema.shape;

  for (const [key, value] of Object.entries(activeSecrets).sort(([a], [b]) =>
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
      ...activeSecrets,
    };
    const check = checkValues(directory, cleanEnvironment);

    if (check.status !== 0) {
      errors.push(
        `Environment check failed for target "${target}":\n${redactValues(check.output.trim(), activeSecrets, excludedValues)}`,
      );
    }
  }

  const excludedField = hasExclusionOption
    ? { excludedKeys: matchedExcluded }
    : {};

  return errors.length === 0
    ? { ok: true, ...excludedField }
    : { ok: false, errors, ...excludedField };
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
  options: {
    dryRun: boolean;
    previewName?: string;
    excludedKeys?: readonly string[];
  },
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

  const excludedKeys = options.excludedKeys ?? [];
  if (excludedKeys.length > 0) {
    lines.push(
      `  Excluded (reviewed) (${excludedKeys.length}): ${excludedKeys.join(', ')}`,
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
  excludedKeys: string[];
  summary: string;
} {
  const runCommand = options.runCommand ?? defaultRunCommand;
  const write =
    options.write ??
    ((message: string) => process.stdout.write(`${message}\n`));
  const config = readSecretsConfig(options.directory);
  const projectId = requireProjectId(config, 'local');
  const configuredExclusions = config.excludedKeys?.local ?? [];
  const { secrets, excludedKeys, excludedValues } = fetchBwsSecrets({
    directory: options.directory,
    target: 'local',
    projectId,
    excludedKeys: configuredExclusions,
    accessToken: options.accessToken,
    processEnvironment: options.processEnvironment,
    runCommand,
  });
  const validation = validateTargetSecrets(
    'local',
    secrets,
    options.directory,
    options.processEnvironment,
    { excludedKeys: configuredExclusions },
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

  if (excludedKeys.length > 0) {
    lines.push(
      `  Excluded (reviewed) (${excludedKeys.length}): ${excludedKeys.join(', ')}`,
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
        `Environment check failed after pulling local secrets:\n${redactValues(check.output.trim(), secrets, excludedValues)}`,
      );
    }
  }

  const summary = lines.join('\n');
  write(summary);

  return { devVarsKeys, sandcastleKeys, excludedKeys, summary };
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
  verification?: VerificationOptions;
  runCommand?: CommandRunner;
  write?: (message: string) => void;
}): {
  plan: SyncPlan;
  summary: string;
  outcome: SyncOutcome;
  uploadAccepted: boolean;
  excludedKeys: string[];
  verification?: VerificationResult;
} {
  const runCommand = options.runCommand ?? defaultRunCommand;
  const write =
    options.write ??
    ((message: string) => process.stdout.write(`${message}\n`));
  const config = readSecretsConfig(options.directory);
  const projectId = requireProjectId(config, options.target);
  const configuredExclusions = config.excludedKeys?.[options.target] ?? [];
  const { secrets, excludedKeys, excludedValues } = fetchBwsSecrets({
    directory: options.directory,
    target: options.target,
    projectId,
    excludedKeys: configuredExclusions,
    accessToken: options.accessToken,
    processEnvironment: options.processEnvironment,
    runCommand,
  });
  const validation = validateTargetSecrets(
    options.target,
    secrets,
    options.directory,
    options.processEnvironment,
    { excludedKeys: configuredExclusions },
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
      excludedValues,
    );
    throw new Error(
      detail
        ? `Wrangler secret list failed: ${detail}`
        : `Wrangler secret list failed with exit code ${listResult.status}.`,
    );
  }

  const existingNames = parseWranglerSecretNames(listResult.stdout);
  const existingSet = new Set(existingNames);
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
  const planSummary = formatSyncPlan(options.target, plan, {
    dryRun,
    previewName: options.previewName,
    excludedKeys,
  });
  const outputLines: string[] = [];
  const emit = (message: string) => {
    outputLines.push(message);
    write(message);
  };

  emit(planSummary);

  const hasChanges = plan.toUpload.length > 0 || plan.toDelete.length > 0;

  if (dryRun || !hasChanges) {
    emit(
      dryRun
        ? 'Outcome: unchanged state (dry-run; no upload performed).'
        : 'Outcome: unchanged state (no secret changes were planned).',
    );
    return {
      plan,
      summary: outputLines.join('\n'),
      outcome: 'unchanged',
      uploadAccepted: false,
      excludedKeys,
    };
  }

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

  const beforeDeployment =
    options.target === 'production'
      ? fetchProductionDeploymentStatus({
          directory: options.directory,
          env: cfEnvironment,
          runCommand,
          secrets,
          redactionValues: excludedValues,
        })
      : undefined;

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
      excludedValues,
    );
    throw new Error(
      detail
        ? `Wrangler secret bulk failed: ${detail}`
        : `Wrangler secret bulk failed with exit code ${bulkResult.status}.`,
    );
  }

  emit('Upload accepted: Cloudflare accepted the bulk secret update.');

  if (options.target === 'preview' || beforeDeployment === undefined) {
    emit(
      'Outcome: upload accepted (deployment verification is scoped to production only).',
    );
    return {
      plan,
      summary: outputLines.join('\n'),
      outcome: 'upload-accepted',
      uploadAccepted: true,
      excludedKeys,
    };
  }

  const bulkReportedNoChange = NO_SECRET_CHANGE_PATTERN.test(bulkResult.stdout);
  const { outcome, verification } = verifyProductionDeployment({
    directory: options.directory,
    env: cfEnvironment,
    runCommand,
    secrets,
    redactionValues: excludedValues,
    plan,
    existingSet,
    beforeDeployment,
    bulkReportedNoChange,
    verification: options.verification,
  });

  if (outcome === 'verified') {
    emit(
      redactValues(
        `Outcome: verified deployment (${verification.reason})`,
        secrets,
        excludedValues,
      ),
    );
  } else if (outcome === 'unchanged') {
    emit(
      redactValues(
        `Outcome: unchanged state (${verification.reason})`,
        secrets,
        excludedValues,
      ),
    );
  } else {
    emit(
      redactValues(
        `Outcome: inconclusive verification after ${verification.attempts} attempt(s): ${verification.reason}\nDo not rotate or revoke upstream keys until verification succeeds. See docs/runbooks/secrets-manager.md.`,
        secrets,
        excludedValues,
      ),
    );
  }

  return {
    plan,
    summary: outputLines.join('\n'),
    outcome,
    uploadAccepted: true,
    excludedKeys,
    verification,
  };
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
      const result = syncCloudflareSecrets({
        target: parsed.target,
        directory: process.cwd(),
        processEnvironment: process.env,
        accessToken,
        previewName: parsed.previewName,
        dryRun: parsed.dryRun,
        prune: parsed.prune,
        allowPepperRotation: parsed.allowPepperRotation,
      });

      if (result.outcome === 'inconclusive') {
        process.exit(1);
      }
    }
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }
}
