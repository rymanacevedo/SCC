import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const evalEnvironmentFileName = '.dev.vars';

export const evalEnvironmentSchema = z.object({
  OPENAI_API_KEY: z.string().min(1),
  GEMINI_API_KEY: z.string().min(1),
});

export type EvalEnvironment = z.infer<typeof evalEnvironmentSchema>;

export type EvalCredentialNeed = {
  openai?: boolean;
  gemini?: boolean;
};

function parseEvalEnvironmentFile(contents: string): Record<string, string> {
  const entries = contents
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => {
      const separatorIndex = line.indexOf('=');

      if (separatorIndex === -1) {
        throw new Error(`Invalid .dev.vars entry: ${line}`);
      }

      return [
        line.slice(0, separatorIndex).trim(),
        line.slice(separatorIndex + 1).trim(),
      ] as const;
    });

  return Object.fromEntries(entries);
}

async function readEvalEnvironmentFile(
  backendDirectory: string,
): Promise<Record<string, string>> {
  const envPath = join(backendDirectory, evalEnvironmentFileName);
  const contents = await readFile(envPath, 'utf8');
  return parseEvalEnvironmentFile(contents);
}

export function readEvalEnvironment(
  environmentSource: Record<string, string | undefined>,
): EvalEnvironment {
  return evalEnvironmentSchema.parse(environmentSource);
}

export async function loadEvalCredentials(
  backendDirectory: string,
  need: EvalCredentialNeed,
): Promise<Partial<EvalEnvironment>> {
  const source = await readEvalEnvironmentFile(backendDirectory);
  const schema = z.object({
    ...(need.openai ? { OPENAI_API_KEY: z.string().min(1) } : {}),
    ...(need.gemini ? { GEMINI_API_KEY: z.string().min(1) } : {}),
  });
  const parsed = schema.parse(source);
  const credentials: Partial<EvalEnvironment> = {};
  if (typeof parsed.OPENAI_API_KEY === 'string') {
    credentials.OPENAI_API_KEY = parsed.OPENAI_API_KEY;
  }
  if (typeof parsed.GEMINI_API_KEY === 'string') {
    credentials.GEMINI_API_KEY = parsed.GEMINI_API_KEY;
  }
  return credentials;
}

export async function loadEvalEnvironment(
  backendDirectory: string,
): Promise<EvalEnvironment> {
  return readEvalEnvironment(await readEvalEnvironmentFile(backendDirectory));
}

export async function applyEvalEnvironment(
  backendDirectory: string,
): Promise<EvalEnvironment> {
  const environment = await loadEvalEnvironment(backendDirectory);

  Object.assign(process.env, environment);

  return environment;
}
