import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { sha256Hex } from '../shared/hash.ts';

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .toSorted(([left], [right]) => left.localeCompare(right));
  return `{${entries
    .map(
      ([key, entryValue]) =>
        `${JSON.stringify(key)}:${canonicalJson(entryValue)}`,
    )
    .join(',')}}`;
}

/**
 * Resolves the shared eval cache directory (`<commonParent>/.cache/evals`)
 * so local worktrees and branches reuse one gitignored cache. Falls back to
 * `<repoDir>/.cache/evals` outside a Git repository.
 */
export async function resolveEvalCacheRoot(repoDir: string): Promise<string> {
  try {
    const proc = Bun.spawn(['git', 'rev-parse', '--git-common-dir'], {
      cwd: repoDir,
      stdout: 'pipe',
      stderr: 'ignore',
    });
    const output = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;
    const trimmed = output.trim();
    if (exitCode === 0 && trimmed.length > 0) {
      const commonGitDir = resolve(repoDir, trimmed);
      return join(dirname(commonGitDir), '.cache', 'evals');
    }
  } catch {
    // Fall back to the given directory when git is unavailable.
  }
  return join(repoDir, '.cache', 'evals');
}

export async function baselineCacheKey({
  section,
  generator,
  judge,
  promptSchemaHash,
  smoke,
  fixture,
}: {
  section: string;
  generator: string;
  judge?: string;
  promptSchemaHash: string;
  smoke?: boolean;
  fixture: unknown;
}): Promise<string> {
  return sha256Hex(
    canonicalJson({
      section,
      generator,
      judge,
      promptSchemaHash,
      smoke,
      fixture,
    }),
  );
}

export async function baselineManifestKey({
  section,
  generator,
  judge,
  promptSchemaHash,
  smoke,
}: {
  section: string;
  generator: string;
  judge?: string;
  promptSchemaHash: string;
  smoke: boolean;
}): Promise<string> {
  const hash = await sha256Hex(
    canonicalJson({ section, generator, judge, promptSchemaHash, smoke }),
  );
  return hash.slice(0, 16);
}

function baselineCachePath(root: string, section: string, key: string): string {
  return join(root, section, 'baseline-cache', `${key}.json`);
}

export async function readBaselineCache<T>(
  root: string,
  section: string,
  key: string,
): Promise<T | undefined> {
  const path = baselineCachePath(root, section, key);
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return undefined;
    }
    throw error;
  }
}

export async function writeBaselineCache<T>(
  root: string,
  section: string,
  key: string,
  value: T,
): Promise<void> {
  const path = baselineCachePath(root, section, key);
  await mkdir(dirname(path), { recursive: true });
  const pending = `${path}.${crypto.randomUUID()}.tmp`;
  await writeFile(pending, JSON.stringify(value, null, 2));
  await rename(pending, path);
}
