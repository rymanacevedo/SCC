import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { z } from 'zod';

export type SecretTarget = 'local' | 'preview' | 'production';
export type CloudflareTarget = 'preview' | 'production';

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

export const JOB_PROVIDER_KEYS = [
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

export const WRANGLER_BIN = join(
  import.meta.dirname,
  '..',
  'node_modules',
  '.bin',
  'wrangler',
);

const wranglerSecretListSchema = z.array(
  z.object({
    name: z.string().min(1),
  }),
);

export function defaultRunCommand(request: CommandRequest): CommandResult {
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

export function redactValues(
  text: string,
  values: readonly string[] | Record<string, string>,
  extraValues: readonly string[] = [],
): string {
  const list = Array.isArray(values) ? values : Object.values(values);
  const redactions = [...new Set([...list, ...extraValues])]
    .filter((value) => value.length >= 3)
    .sort((left, right) => right.length - left.length);
  let output = text;

  for (const value of redactions) {
    output = output.replaceAll(value, '[REDACTED]');
  }

  return output;
}

export function wranglerEnvironment(
  processEnvironment: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const { BWS_ACCESS_TOKEN: _, ...rest } = processEnvironment;
  return rest;
}

export function wranglerListArgs(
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

export function wranglerFlagshipListArgs(appId: string): string[] {
  return ['flagship', 'flags', 'list', appId, '--remote', '--all', '--json'];
}

export function wranglerWhoamiArgs(): string[] {
  return ['whoami', '--json'];
}

export function parseWranglerSecretNames(raw: string): string[] {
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
