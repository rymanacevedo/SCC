import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  baselineCacheKey,
  baselineManifestKey,
  readBaselineCache,
  resolveEvalCacheRoot,
  writeBaselineCache,
} from './cache.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('resolveEvalCacheRoot', () => {
  test('falls back to <repoDir>/.cache/evals outside a git repo', async () => {
    const dir = await makeTempDir('scc-cache-nongit-');
    expect(await resolveEvalCacheRoot(dir)).toBe(join(dir, '.cache', 'evals'));
  });

  test('shares <commonParent>/.cache/evals between a git repo and its linked worktree', async () => {
    const repo = await makeTempDir('scc-cache-repo-');
    const worktree = join(
      await makeTempDir('scc-cache-wt-parent-'),
      'linked-wt',
    );
    const runGit = async (args: string[], cwd: string) => {
      const proc = Bun.spawn(['git', ...args], {
        cwd,
        stdout: 'ignore',
        stderr: 'pipe',
      });
      const exitCode = await proc.exited;
      if (exitCode !== 0) {
        throw new Error(await new Response(proc.stderr).text());
      }
    };

    await runGit(['init'], repo);
    await runGit(['config', 'user.email', 'test@example.com'], repo);
    await runGit(['config', 'user.name', 'Test'], repo);
    await runGit(['commit', '--allow-empty', '-m', 'init'], repo);
    await runGit(['worktree', 'add', '-b', 'wt-branch', worktree], repo);

    const expected = join(repo, '.cache', 'evals');
    expect(await resolveEvalCacheRoot(repo)).toBe(expected);
    expect(await resolveEvalCacheRoot(worktree)).toBe(expected);
  });
});

describe('baseline cache', () => {
  test('produces deterministic content-addressed keys regardless of object key order', async () => {
    const first = await baselineCacheKey({
      section: 'skills',
      generator: 'gpt-6-luna',
      promptSchemaHash: 'abc123',
      fixture: { b: 2, a: { y: 1, x: 2 } },
    });
    const second = await baselineCacheKey({
      section: 'skills',
      generator: 'gpt-6-luna',
      promptSchemaHash: 'abc123',
      fixture: { a: { x: 2, y: 1 }, b: 2 },
    });
    const different = await baselineCacheKey({
      section: 'skills',
      generator: 'gpt-6-luna',
      promptSchemaHash: 'abc124',
      fixture: { a: { x: 2, y: 1 }, b: 2 },
    });

    expect(first).toBe(second);
    expect(first).not.toBe(different);
    expect(first).toMatch(/^[0-9a-f]{64}$/);

    const withJudgeA = await baselineCacheKey({
      section: 'skills',
      generator: 'gpt-6-luna',
      judge: 'gemini-3.5-flash-lite',
      promptSchemaHash: 'abc123',
      fixture: { a: { x: 2, y: 1 }, b: 2 },
    });
    const withJudgeB = await baselineCacheKey({
      section: 'skills',
      generator: 'gpt-6-luna',
      judge: 'gemini-3.8-flash',
      promptSchemaHash: 'abc123',
      fixture: { a: { x: 2, y: 1 }, b: 2 },
    });
    expect(withJudgeA).not.toBe(first);
    expect(withJudgeA).not.toBe(withJudgeB);

    const manifestFull = await baselineManifestKey({
      section: 'skills',
      generator: 'gpt-6-luna',
      judge: 'gemini-3.5-flash-lite',
      promptSchemaHash: 'abc123',
      smoke: false,
    });
    const manifestSmoke = await baselineManifestKey({
      section: 'skills',
      generator: 'gpt-6-luna',
      judge: 'gemini-3.5-flash-lite',
      promptSchemaHash: 'abc123',
      smoke: true,
    });
    const manifestOtherJudge = await baselineManifestKey({
      section: 'skills',
      generator: 'gpt-6-luna',
      judge: 'gemini-3.8-flash',
      promptSchemaHash: 'abc123',
      smoke: false,
    });
    const manifestOtherGen = await baselineManifestKey({
      section: 'skills',
      generator: 'gemini-2.5-flash-lite',
      judge: 'gemini-3.5-flash-lite',
      promptSchemaHash: 'abc123',
      smoke: false,
    });
    expect(
      new Set([
        manifestFull,
        manifestSmoke,
        manifestOtherJudge,
        manifestOtherGen,
      ]).size,
    ).toBe(4);
  });

  test('returns undefined on cache miss and round-trips written values atomically', async () => {
    const root = await makeTempDir('scc-baseline-cache-');
    const key = await baselineCacheKey({
      section: 'job-match',
      generator: 'gpt-6-luna',
      promptSchemaHash: 'hash1',
      fixture: { label: 'sparse-title-only' },
    });

    expect(await readBaselineCache(root, 'job-match', key)).toBeUndefined();

    const payload = { matches: [{ candidateId: '0' }], latencyMs: 1200 };
    await writeBaselineCache(root, 'job-match', key, payload);

    expect(await readBaselineCache(root, 'job-match', key)).toEqual(payload);
  });
});
