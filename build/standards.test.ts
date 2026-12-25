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

describe('browser Zod import boundaries', () => {
  test.each([
    ['app/root-import.ts', "import { z } from 'zod';\nexport { z };\n"],
    ['app/subpath-import.ts', "import { z } from 'zod/v4';\nexport { z };\n"],
    ['app/direct-mini.ts', "import { z } from 'zod/mini';\nexport { z };\n"],
    [
      'app/direct-locale.ts',
      "import en from 'zod/v4/locales/en.js';\nexport { en };\n",
    ],
    ['app/reexport.ts', "export { z } from 'zod';\n"],
    ['app/reexport-all.ts', "export * from 'zod/v4';\n"],
    ['app/dynamic-import.ts', "export const load = () => import('zod');\n"],
    [
      'app/dynamic-template.ts',
      'export const load = () => import(`zod/mini`);\n',
    ],
    ['app/cjs-require.ts', "export const zod = require('zod');\n"],
    ['app/cjs-subpath.ts', "export const zod = require('zod/v4/core');\n"],
    ['app/cjs-template.ts', 'export const zod = require(`zod/mini`);\n'],
    ['shared/direct-mini.ts', "import { z } from 'zod/mini';\nexport { z };\n"],
    [
      'shared/direct-locale.ts',
      "import en from 'zod/v4/locales/en.js';\nexport { en };\n",
    ],
    ['shared/zod.ts', "import { z } from 'zod';\nexport { z };\n"],
    ['shared/zod.ts', "import { z } from 'zod/v4';\nexport { z };\n"],
    [
      'shared/zod.ts',
      "import es from 'zod/v4/locales/es.js';\nexport { es };\n",
    ],
  ])('rejects %s', (relPath, content) => {
    const dir = createToolingFixture();
    const absPath = join(dir, relPath);
    mkdirSync(join(absPath, '..'), { recursive: true });
    writeFileSync(absPath, content);
    const run = runBun(dir, ['lint', '--no-script', relPath]);
    expect(run.exitCode).not.toBe(0);
    expect(run.output).toContain(relPath);
    expect(run.output).toContain('shared/zod.ts');
  });

  test.each([
    [
      'shared/zod.ts',
      "import { z } from 'zod/mini';\nimport en from 'zod/v4/locales/en.js';\nz.config(en());\nexport { z };\n",
    ],
    [
      'app/consumer.ts',
      "import { z } from '../shared/zod.ts';\nexport const schema = z.string();\n",
    ],
    [
      'app/unrelated.ts',
      "import { thing } from 'zodiac';\nexport { thing };\n",
    ],
    [
      'worker/server.ts',
      "import { z } from 'zod';\nexport const schema = z.string();\n",
    ],
  ])('allows %s', (relPath, content) => {
    const dir = createToolingFixture();
    const absPath = join(dir, relPath);
    mkdirSync(join(absPath, '..'), { recursive: true });
    writeFileSync(absPath, content);
    const run = runBun(dir, ['lint', '--no-script', relPath]);
    expect(run.exitCode).toBe(0);
  });
});
