import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

setDefaultTimeout(60_000);

const root = join(import.meta.dir, '../..');
const zero = '0'.repeat(40);
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

function temp(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(['git', ...args], { cwd, env: gitEnv });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  return run.stdout.toString().trim();
}

function write(repo: string, path: string, content = `${path}\n`) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

function repo() {
  const dir = temp('hooks-');
  git(dir, 'init', '-q', '-b', 'main');
  for (const file of [
    '.husky/pre-commit',
    '.husky/pre-push',
    'build/doc-only.sh',
  ]) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(join(root, file), join(dir, file));
  }
  write(dir, 'app/index.ts', 'export {};\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

function runHook(dir: string, hook: string, args: string[] = [], stdin = '') {
  const bin = temp('hooks-bin-');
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

function remote() {
  const dir = repo();
  const origin = temp('hooks-origin-');
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-q', 'origin', 'main');
  git(dir, 'fetch', '-q', 'origin');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  git(dir, 'checkout', '-q', '-b', 'feature');
  return dir;
}

function commit(dir: string, path: string) {
  write(dir, path, `${path} ${Math.random()}\n`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', `docs: change ${path}`);
  return git(dir, 'rev-parse', 'HEAD');
}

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
