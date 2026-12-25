import { afterEach, describe, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeTempDirs, repoRoot, tempDir } from '../test/git-repo.ts';

afterEach(removeTempDirs);

function createToolingFixture() {
  const dir = tempDir('standards-');
  mkdirSync(join(dir, 'build'), { recursive: true });
  copyFileSync(join(repoRoot, '.oxlintrc.json'), join(dir, '.oxlintrc.json'));
  copyFileSync(join(repoRoot, '.oxfmtrc.json'), join(dir, '.oxfmtrc.json'));
  copyFileSync(join(repoRoot, 'tsconfig.json'), join(dir, 'tsconfig.json'));
  copyFileSync(
    join(repoRoot, 'tsconfig.base.json'),
    join(dir, 'tsconfig.base.json'),
  );
  return dir;
}

function runBun(dir: string, args: string[]) {
  const result = Bun.spawnSync(['bun', ...args], {
    cwd: dir,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    exitCode: result.exitCode,
    output: result.stdout.toString() + result.stderr.toString(),
  };
}

describe('build tooling lint and format coverage', () => {
  test('rejects an unformatted build script and accepts its formatted counterpart', () => {
    const dir = createToolingFixture();
    writeFileSync(
      join(dir, 'build/sample.ts'),
      'export const answer:number=42\n',
    );
    const bad = runBun(dir, ['fmt', '--no-script', '--check', 'build']);
    expect(bad.exitCode).not.toBe(0);
    expect(bad.output).toContain('build/sample.ts');

    writeFileSync(
      join(dir, 'build/sample.ts'),
      'export const answer: number = 42;\n',
    );
    const good = runBun(dir, ['fmt', '--no-script', '--check', 'build']);
    expect(good.exitCode).toBe(0);
    expect(good.output).toContain('All matched files use the correct format.');
  });

  test('rejects a lint violation in a build script and accepts its clean counterpart', () => {
    const dir = createToolingFixture();
    writeFileSync(
      join(dir, 'build/sample.ts'),
      'export function readValue(input: any): unknown {\n  return input;\n}\n',
    );
    const bad = runBun(dir, ['lint', '--no-script', 'build']);
    expect(bad.exitCode).not.toBe(0);
    expect(bad.output).toContain('build/sample.ts');
    expect(bad.output).toContain('no-explicit-any');

    writeFileSync(
      join(dir, 'build/sample.ts'),
      'export function readValue(input: unknown): unknown {\n  return input;\n}\n',
    );
    const good = runBun(dir, ['lint', '--no-script', 'build']);
    expect(good.exitCode).toBe(0);
    expect(good.output).toContain('No problems in 1 file');
  });

  test('continues to exclude generated dist output from lint and format', () => {
    const dir = createToolingFixture();
    mkdirSync(join(dir, 'dist'), { recursive: true });
    writeFileSync(
      join(dir, 'build/ok.ts'),
      'export const answer: number = 42;\n',
    );
    writeFileSync(join(dir, 'dist/bundle.ts'), 'export const bad:any=1\n');
    expect(runBun(dir, ['fmt', '--no-script', '--check']).exitCode).toBe(0);
    expect(runBun(dir, ['lint', '--no-script']).exitCode).toBe(0);
  });
});
