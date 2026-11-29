import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const repoRoot = join(import.meta.dir, '..');

export const gitEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
  ),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

const tempDirs: string[] = [];

export function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

export function removeTempDirs() {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true });
}

export function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(['git', ...args], { cwd, env: gitEnv });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  return run.stdout.toString().trim();
}

export function write(repo: string, path: string, content = `${path}\n`) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

export function createRepo(
  prefix: string,
  { files = [], copied = [] }: { files?: string[]; copied?: string[] },
) {
  const dir = tempDir(prefix);
  git(dir, 'init', '-q', '-b', 'main');
  for (const path of copied) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    copyFileSync(join(repoRoot, path), join(dir, path));
  }
  for (const path of files) write(dir, path);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

export function addOrigin(dir: string) {
  const origin = tempDir('git-repo-origin-');
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-q', 'origin', 'main');
  git(dir, 'fetch', '-q', 'origin');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  git(dir, 'checkout', '-q', '-b', 'feature');
  return dir;
}

export function commit(dir: string, path: string) {
  write(dir, path, `${path} ${Math.random()}\n`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', `change ${path}`);
  return git(dir, 'rev-parse', 'HEAD');
}

export const zeroSha = '0'.repeat(40);

export function pushLine(
  local: string,
  remote: string,
  ref = 'refs/heads/feature',
) {
  return `${ref} ${local} ${ref} ${remote}\n`;
}
