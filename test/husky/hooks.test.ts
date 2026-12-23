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
  createRepo,
  git,
  gitEnv,
  removeTempDirs,
  repoRoot,
  tempDir,
  write,
} from '../git-repo.ts';

setDefaultTimeout(60_000);

const classifier = join(repoRoot, 'build/doc-only.sh');

afterEach(removeTempDirs);

const repo = () => {
  const dir = createRepo('hooks-', {
    copied: ['.husky/classifier.sh', '.husky/pre-commit', 'build/doc-only.sh'],
    files: ['app/index.ts'],
  });
  write(dir, 'worker-configuration.d.ts', '// generated Worker types\n');
  return dir;
};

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

function runPreCommit(dir: string) {
  const bin = tempDir('hooks-bin-');
  const log = join(bin, 'calls.log');
  writeFileSync(log, '');
  writeFileSync(join(bin, 'bun'), `#!/bin/sh\necho "bun $*" >> "${log}"\n`);
  chmodSync(join(bin, 'bun'), 0o755);
  const run = Bun.spawnSync(['sh', '-e', '.husky/pre-commit'], {
    cwd: dir,
    env: { ...gitEnv, PATH: `${bin}:${process.env.PATH}` },
  });
  return {
    exitCode: run.exitCode,
    stdout: run.stdout.toString() + run.stderr.toString(),
    calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean),
  };
}

const fullPreCommit = [
  'bun lint --no-script --staged --type-aware --fix',
  'bun fmt --no-script --staged',
  'bun check --no-script -p tsconfig.json',
  'bun check --no-script -p tsconfig.worker.json',
];
const fullPreCommitWithTypes = [
  'bun lint --no-script --staged --type-aware --fix',
  'bun fmt --no-script --staged',
  'bun run types',
  'bun check --no-script -p tsconfig.json',
  'bun check --no-script -p tsconfig.worker.json',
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
  return runPreCommit(dir);
}

describe('pre-commit', () => {
  test('a doc-only commit skips staged lint and formatting', () => {
    const run = preCommit(['docs/adr/0003-x.md', 'GLOSSARY.md']);
    expect(run.exitCode).toBe(0);
    expect(run.calls).toEqual([]);
  });

  test('a code commit runs staged lint, formatting, and typecheck', () => {
    const run = preCommit(['app/other.ts']);
    expect(run.exitCode).toBe(0);
    expect(run.calls).toEqual(fullPreCommit);
  });

  test('regenerates Worker types when worker-configuration.d.ts is missing', () => {
    const dir = repo();
    rmSync(join(dir, 'worker-configuration.d.ts'));
    write(dir, 'app/other.ts');
    git(dir, 'add', 'app/other.ts');
    const run = runPreCommit(dir);
    expect(run.exitCode).toBe(0);
    expect(run.calls).toEqual(fullPreCommitWithTypes);
  });

  test('regenerates Worker types when wrangler.jsonc is staged', () => {
    const run = preCommit(['wrangler.jsonc']);
    expect(run.exitCode).toBe(0);
    expect(run.calls).toEqual(fullPreCommitWithTypes);
  });

  test('a doc-only commit skips typecheck and Worker type generation even when worker-configuration.d.ts is missing', () => {
    const dir = repo();
    rmSync(join(dir, 'worker-configuration.d.ts'));
    write(dir, 'docs/adr/0003-x.md');
    git(dir, 'add', 'docs/adr/0003-x.md');
    const run = runPreCommit(dir);
    expect(run.exitCode).toBe(0);
    expect(run.calls).toEqual([]);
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
  ])('%p runs staged lint and formatting', (staged) => {
    const run = preCommit(staged);
    expect(run.exitCode).toBe(0);
    expect(run.calls).toEqual(fullPreCommit);
  });

  test('an empty commit runs staged lint and formatting', () => {
    const run = preCommit([]);
    expect(run.calls).toEqual(fullPreCommit);
  });

  test('a code-to-doc rename runs staged lint and formatting', () => {
    const dir = repo();
    git(dir, 'mv', 'app/index.ts', 'GUIDE.md');
    expect(runPreCommit(dir).calls).toEqual(fullPreCommit);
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

  test('a staged allow-everything classifier still runs staged lint and formatting', () => {
    const run = preCommit(['app/other.ts'], [], {
      'build/doc-only.sh': 'exit 0\n',
    });
    expect(run.calls).toEqual(fullPreCommit);
  });

  test('a first commit without a committed classifier runs staged lint and formatting', () => {
    const dir = createRepo('hooks-', {
      copied: ['.husky/classifier.sh', '.husky/pre-commit'],
      files: ['app/index.ts'],
    });
    write(dir, 'build/doc-only.sh', readFileSync(classifier, 'utf8'));
    write(dir, 'NOTES.md');
    git(dir, 'add', 'NOTES.md');
    expect(runPreCommit(dir).calls).toEqual(fullPreCommitWithTypes);
  });
});

describe.each(unsafeClassifiers)('%s classifier at HEAD', (_, replace) => {
  test('a doc-only commit runs staged lint and formatting', () => {
    const dir = unsafeRepo(replace);
    write(dir, 'NOTES.md');
    git(dir, 'add', 'NOTES.md');
    expect(runPreCommit(dir).calls).toEqual(fullPreCommit);
  });
});

test('pushes have no local Husky checks', () => {
  expect(existsSync(join(repoRoot, '.husky/pre-push'))).toBe(false);
});
