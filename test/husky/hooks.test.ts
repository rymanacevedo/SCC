import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  addOrigin,
  commit,
  createRepo,
  git,
  gitEnv,
  removeTempDirs,
  tempDir,
  write,
} from '../git-repo.ts';

setDefaultTimeout(60_000);

const zero = '0'.repeat(40);

afterEach(removeTempDirs);

const repo = () =>
  createRepo('hooks-', {
    copied: ['.husky/pre-commit', '.husky/pre-push', 'build/doc-only.sh'],
    files: ['app/index.ts'],
  });

function runHook(dir: string, hook: string, args: string[] = [], stdin = '') {
  const bin = tempDir('hooks-bin-');
  const log = join(bin, 'calls.log');
  writeFileSync(log, '');
  writeFileSync(join(bin, 'bun'), `#!/bin/sh\necho "bun $*" >> "${log}"\n`);
  chmodSync(join(bin, 'bun'), 0o755);
  const run = Bun.spawnSync(['sh', '-e', `.husky/${hook}`, ...args], {
    cwd: dir,
    env: { ...gitEnv, PATH: `${bin}:${process.env.PATH}` },
    stdin: Buffer.from(stdin),
  });
  return {
    exitCode: run.exitCode,
    stdout: run.stdout.toString() + run.stderr.toString(),
    calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean),
  };
}

const fullPreCommit = [
  'bun x lint-staged --concurrent false --relative',
  'bun run lint:boundaries',
];

function preCommit(staged: string[], unstaged: string[] = []) {
  const dir = repo();
  for (const path of staged) write(dir, path);
  if (staged.length) git(dir, 'add', '--', ...staged);
  for (const path of unstaged) write(dir, path, `${path} dirty\n`);
  return runHook(dir, 'pre-commit');
}

describe('pre-commit', () => {
  test('a doc-only commit skips formatting and boundary checks', () => {
    const run = preCommit(['docs/adr/0003-x.md', 'GLOSSARY.md']);
    expect(run.exitCode).toBe(0);
    expect(run.calls).toEqual([]);
  });

  test('a code commit runs formatting and boundary checks', () => {
    const run = preCommit(['app/other.ts']);
    expect(run.exitCode).toBe(0);
    expect(run.calls).toEqual(fullPreCommit);
  });

  test('a doc-only commit on a dirty tree still skips code checks', () => {
    const run = preCommit(['docs/runbooks/x.md'], ['app/index.ts']);
    expect(run.exitCode).toBe(0);
    expect(run.calls).toEqual([]);
  });

  test.each([
    [['NOTES.md', 'app/other.ts']],
    [['docs/perf/tools/verdict.mjs']],
    [['docs/perf/thresholds.json']],
    [['docs/perf/tools/fixtures/after.json']],
    [['.claude/hooks/new-hook.sh']],
    [['docs/fixture.json']],
  ])('%p runs formatting and boundary checks', (staged) => {
    const run = preCommit(staged);
    expect(run.exitCode).toBe(0);
    expect(run.calls).toEqual(fullPreCommit);
  });

  test('an empty commit runs formatting and boundary checks', () => {
    const run = preCommit([]);
    expect(run.calls).toEqual(fullPreCommit);
  });

  test('a code-to-doc rename runs formatting and boundary checks', () => {
    const dir = repo();
    git(dir, 'mv', 'app/index.ts', 'GUIDE.md');
    expect(runHook(dir, 'pre-commit').calls).toEqual(fullPreCommit);
  });

  test.each(['docs/.env', 'docs/cert.pem', 'docs/id.key'])(
    'a doc-only commit with %s is blocked',
    (secret) => {
      const run = preCommit(['NOTES.md', secret], ['app/index.ts']);
      expect(run.exitCode).not.toBe(0);
      expect(run.stdout).toContain('Blocked');
      expect(run.calls).toEqual([]);
    },
  );
});

const fullPrePush = ['bun run typecheck', 'bun run test'];

const remote = () => addOrigin(repo());

function prePush(dir: string, local: string, remoteSha: string) {
  const ref = 'refs/heads/feature';
  return runHook(
    dir,
    'pre-push',
    ['origin', 'unused-url'],
    `${ref} ${local} ${ref} ${remoteSha}\n`,
  );
}

describe('pre-push', () => {
  test('doc-only commits on an existing branch skip typecheck and tests', () => {
    const dir = remote();
    const base = commit(dir, 'NOTES.md');
    git(dir, 'push', '-q', 'origin', 'feature');
    const run = prePush(dir, commit(dir, 'docs/adr/0003-x.md'), base);
    expect(run.exitCode).toBe(0);
    expect(run.calls).toEqual([]);
  });

  test('a new doc-only branch skips typecheck and tests', () => {
    const dir = remote();
    commit(dir, 'worker/GLOSSARY.md');
    const run = prePush(dir, commit(dir, '.agents/skills/tdd/SKILL.md'), zero);
    expect(run.exitCode).toBe(0);
    expect(run.calls).toEqual([]);
  });

  test('a new branch with code runs typecheck and tests', () => {
    const dir = remote();
    commit(dir, 'app/other.ts');
    const run = prePush(dir, commit(dir, 'NOTES.md'), zero);
    expect(run.calls).toEqual(fullPrePush);
  });

  test('an existing branch with code runs typecheck and tests', () => {
    const dir = remote();
    const base = commit(dir, 'NOTES.md');
    git(dir, 'push', '-q', 'origin', 'feature');
    const run = prePush(
      dir,
      commit(dir, 'docs/perf/tools/verdict.test.ts'),
      base,
    );
    expect(run.calls).toEqual(fullPrePush);
  });

  test('an unresolvable remote SHA runs typecheck and tests', () => {
    const dir = remote();
    const run = prePush(dir, commit(dir, 'NOTES.md'), 'f'.repeat(40));
    expect(run.calls).toEqual(fullPrePush);
  });
});
