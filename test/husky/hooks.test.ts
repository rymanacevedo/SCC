import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  addOrigin,
  commit,
  createRepo,
  git,
  gitEnv,
  pushLine,
  removeTempDirs,
  repoRoot,
  tempDir,
  write,
  zeroSha,
} from '../git-repo.ts';

setDefaultTimeout(60_000);

const classifier = join(repoRoot, 'build/doc-only.sh');

afterEach(removeTempDirs);

const repo = () =>
  createRepo('hooks-', {
    copied: [
      '.husky/classifier.sh',
      '.husky/pre-commit',
      '.husky/pre-push',
      'build/doc-only.sh',
    ],
    files: ['app/index.ts'],
  });

const unsafeClassifiers: [string, (dir: string) => void][] = [
  ['an empty', (dir) => write(dir, 'build/doc-only.sh', '')],
  [
    'a symlinked',
    (dir) => {
      rmSync(join(dir, 'build/doc-only.sh'));
      symlinkSync('true', join(dir, 'build/doc-only.sh'));
    },
  ],
];

function unsafeRepo(replace: (dir: string) => void) {
  const dir = repo();
  replace(dir);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--amend', '--no-edit');
  return dir;
}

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
  'bun lint --no-script --staged --fix',
  'bun fmt --no-script --staged',
  'bun run lint:boundaries',
];

function preCommit(
  staged: string[],
  unstaged: string[] = [],
  edits: Record<string, string> = {},
) {
  const dir = repo();
  for (const path of staged) write(dir, path);
  for (const [path, content] of Object.entries(edits))
    write(dir, path, content);
  const paths = [...staged, ...Object.keys(edits)];
  if (paths.length) git(dir, 'add', '--', ...paths);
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

  test('a staged allow-everything classifier still runs formatting and boundary checks', () => {
    const run = preCommit(['app/other.ts'], [], {
      'build/doc-only.sh': 'exit 0\n',
    });
    expect(run.calls).toEqual(fullPreCommit);
  });

  test('a first commit without a committed classifier runs formatting and boundary checks', () => {
    const dir = createRepo('hooks-', {
      copied: ['.husky/classifier.sh', '.husky/pre-commit'],
      files: ['app/index.ts'],
    });
    write(dir, 'build/doc-only.sh', readFileSync(classifier, 'utf8'));
    write(dir, 'NOTES.md');
    git(dir, 'add', 'NOTES.md');
    expect(runHook(dir, 'pre-commit').calls).toEqual(fullPreCommit);
  });
});

describe.each(unsafeClassifiers)('%s classifier at HEAD', (_, replace) => {
  test('a doc-only commit runs formatting and boundary checks', () => {
    const dir = unsafeRepo(replace);
    write(dir, 'NOTES.md');
    git(dir, 'add', 'NOTES.md');
    expect(runHook(dir, 'pre-commit').calls).toEqual(fullPreCommit);
  });

  test('a doc-only push runs typecheck and tests', () => {
    const dir = addOrigin(unsafeRepo(replace));
    const run = prePush(dir, commit(dir, 'NOTES.md'), zeroSha);
    expect(run.calls).toEqual(fullPrePush);
  });
});

const fullPrePush = ['bun run typecheck', 'bun run test'];

const remote = () => addOrigin(repo());

function prePush(dir: string, local: string, remoteSha: string) {
  return runHook(
    dir,
    'pre-push',
    ['origin', 'unused-url'],
    pushLine(local, remoteSha),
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
    const run = prePush(
      dir,
      commit(dir, '.agents/skills/tdd/SKILL.md'),
      zeroSha,
    );
    expect(run.exitCode).toBe(0);
    expect(run.calls).toEqual([]);
  });

  test('a new branch with code runs typecheck and tests', () => {
    const dir = remote();
    commit(dir, 'app/other.ts');
    const run = prePush(dir, commit(dir, 'NOTES.md'), zeroSha);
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

  test('a pushed allow-everything classifier still runs typecheck and tests', () => {
    const dir = remote();
    const base = commit(dir, 'NOTES.md');
    git(dir, 'push', '-q', 'origin', 'feature');
    write(dir, 'build/doc-only.sh', 'exit 0\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'allow everything');
    const run = prePush(dir, git(dir, 'rev-parse', 'HEAD'), base);
    expect(run.calls).toEqual(fullPrePush);
  });

  test('a classifier fetched from the remote is never executed', () => {
    const dir = remote();
    const marker = join(tempDir('hooks-marker-'), 'ran');
    git(dir, 'checkout', '-q', '-b', 'evil', 'main');
    write(dir, 'build/doc-only.sh', `touch '${marker}'\nexit 0\n`);
    git(dir, 'commit', '-q', '-am', 'evil classifier');
    git(dir, 'push', '-q', '-f', 'origin', 'evil:main');
    git(dir, 'fetch', '-q', 'origin');
    git(dir, 'checkout', '-q', 'feature');
    const run = prePush(dir, commit(dir, 'NOTES.md'), zeroSha);
    expect(run.calls).toEqual(fullPrePush);
    expect(existsSync(marker)).toBe(false);
  });

  test('a local classifier that differs from the remote copy runs typecheck and tests', () => {
    const dir = remote();
    git(dir, 'checkout', '-q', '-b', 'docs');
    const docs = commit(dir, 'NOTES.md');
    git(dir, 'checkout', '-q', 'feature');
    write(dir, 'build/doc-only.sh', 'exit 0\n');
    git(dir, 'commit', '-q', '-am', 'allow everything');
    const run = runHook(
      dir,
      'pre-push',
      ['origin', 'unused-url'],
      pushLine(docs, zeroSha, 'refs/heads/docs'),
    );
    expect(run.calls).toEqual(fullPrePush);
  });

  test('a push to a URL instead of a remote name runs typecheck and tests', () => {
    const dir = remote();
    const url = git(dir, 'remote', 'get-url', 'origin');
    const run = runHook(
      dir,
      'pre-push',
      [url, url],
      pushLine(commit(dir, 'NOTES.md'), zeroSha),
    );
    expect(run.calls).toEqual(fullPrePush);
  });

  test('a new doc-only branch without origin/HEAD runs typecheck and tests', () => {
    const dir = remote();
    git(dir, 'remote', 'set-head', 'origin', '-d');
    const run = prePush(dir, commit(dir, 'NOTES.md'), zeroSha);
    expect(run.calls).toEqual(fullPrePush);
  });
});
