import { afterEach, describe, expect, test } from 'bun:test';
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  createRepo,
  git,
  removeTempDirs,
  repoRoot,
  tempDir,
  write,
} from '../test/git-repo.ts';
import { violations } from './standards.ts';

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
  const { GITHUB_ACTIONS: _githubActions, ...env } = process.env;
  const result = Bun.spawnSync(['bun', ...args], {
    cwd: dir,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0' },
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

describe('package test placement', () => {
  test.each([
    'packages/example/root.test.ts',
    'packages/example/root.spec.ts',
    'packages/example/root_test.ts',
    'packages/example/root_spec.ts',
    'packages/example/root-test.ts',
    'packages/example/root-spec.ts',
    'packages/example/root.test.tsx',
    'packages/example/root_test.mjs',
    'packages/example/lib/internal.test.ts',
    'packages/example/lib/internal_spec.ts',
    'packages/example/lib/internal-test.ts',
    'packages/example/tests/example.spec.ts',
    'packages/example/tests/example_test.ts',
    'packages/example/tests/example-test.ts',
    'packages/example/tests/example.test.js',
  ])('rejects misplaced or non-canonical package test %s', (path) => {
    const found = violations(path, 'export {};\n');
    expect(found).toHaveLength(1);
    expect(found[0]?.file).toBe(path);
    expect(found[0]?.rule).toBe('package-test-placement');
    expect(found[0]?.message).toContain(
      'packages/example/tests/<module>.test.ts (or .test.tsx)',
    );
  });

  test.each([
    'packages/example/tests/example.test.ts',
    'packages/example/tests/sub/view.test.tsx',
    'packages/example/tests/fixture.ts',
    'packages/example/index.ts',
    'packages/example/lib/greeting.ts',
    'packages/example/test.ts',
    'app/api.test.ts',
    'worker/admin.test.ts',
    'test/hooks/block-dangerous-git.test.ts',
    'test/husky/hooks.test.ts',
    'test/workflows/ci.test.ts',
  ])('allows %s', (path) => {
    expect(violations(path, 'export {};\n')).toEqual([]);
  });

  test('dependency-cruiser rejects private imports and foreign fixtures while allowing entry points and own fixtures', () => {
    const dir = tempDir('depcruise-standards-');
    copyFileSync(
      join(repoRoot, '.dependency-cruiser.cjs'),
      join(dir, '.dependency-cruiser.cjs'),
    );
    write(dir, 'packages/alpha/index.ts', 'export const alpha = 1;\n');
    write(dir, 'packages/alpha/lib/internal.ts', 'export const secret = 2;\n');
    write(dir, 'packages/alpha/tests/fixture.ts', 'export const own = 3;\n');
    write(dir, 'packages/beta/tests/fixture.ts', 'export const foreign = 4;\n');
    write(
      dir,
      'packages/alpha/tests/valid.test.ts',
      "import { alpha } from '../index.ts';\nimport { own } from './fixture.ts';\nexport const ok = alpha + own;\n",
    );

    const depcruiseBin = join(repoRoot, 'node_modules/.bin/depcruise');
    const cruise = () =>
      Bun.spawnSync(
        [
          depcruiseBin,
          '--config',
          join(dir, '.dependency-cruiser.cjs'),
          'packages',
        ],
        { cwd: dir, stdout: 'pipe', stderr: 'pipe' },
      );

    expect(cruise().exitCode).toBe(0);

    write(
      dir,
      'packages/alpha/tests/bad-private.test.ts',
      "import { secret } from '../lib/internal.ts';\nexport const bad = secret;\n",
    );
    const privateRun = cruise();
    expect(privateRun.exitCode).not.toBe(0);
    expect(
      privateRun.stdout.toString() + privateRun.stderr.toString(),
    ).toContain('tests-through-entrypoints');
    rmSync(join(dir, 'packages/alpha/tests/bad-private.test.ts'));

    write(
      dir,
      'packages/alpha/tests/bad-foreign.test.ts',
      "import { foreign } from '../../beta/tests/fixture.ts';\nexport const bad = foreign;\n",
    );
    const foreignRun = cruise();
    expect(foreignRun.exitCode).not.toBe(0);
    expect(
      foreignRun.stdout.toString() + foreignRun.stderr.toString(),
    ).toContain('tests-through-entrypoints');
    rmSync(join(dir, 'packages/alpha/tests/bad-foreign.test.ts'));

    write(
      dir,
      'packages/alpha/lib/bad-fixture.ts',
      "import { own } from '../tests/fixture.ts';\nexport const bad = own;\n",
    );
    const fixtureLeakRun = cruise();
    expect(fixtureLeakRun.exitCode).not.toBe(0);
    expect(
      fixtureLeakRun.stdout.toString() + fixtureLeakRun.stderr.toString(),
    ).toContain('tests-folder-is-private');
  });
});

describe('comment rules', () => {
  test('reports standalone, trailing, inline, multiline, JSX, and non-header copyright comments with exact lines', () => {
    const source = `// standalone comment
export const url = 'https://example.com // not a comment';
export const value = 1; // trailing comment
export const inline = /* inline block */ 2;
/* multiline
   ordinary comment */
export function render() {
  /* Copyright 2026 inside body is not a header */
  return <div>// markup text{/* jsx comment */}/* more text */</div>;
}
`;
    const found = violations('app/example.tsx', source);
    expect(found.map((item) => [item.file, item.line, item.rule])).toEqual([
      ['app/example.tsx', 1, 'no-ordinary-comment'],
      ['app/example.tsx', 3, 'no-ordinary-comment'],
      ['app/example.tsx', 4, 'no-ordinary-comment'],
      ['app/example.tsx', 5, 'no-ordinary-comment'],
      ['app/example.tsx', 8, 'no-ordinary-comment'],
      ['app/example.tsx', 9, 'no-ordinary-comment'],
    ]);
    for (const item of found) {
      expect(item.message).toContain('Remove ordinary comments');
    }
  });

  test('allows strings, URLs, templates, regexes, JSX text, license headers, shebangs, directives, pragmas, JSDoc, and style suppressions', () => {
    const blockLicenseSource = `/*
 * SPDX-License-Identifier: MIT
 * Copyright 2026 Example
 */
/// <reference types="vite/client" />
// @ts-check
// @vitest-environment happy-dom
/** Public API contract for greet. */
export function greet() {
  // prettier-ignore
  const url = 'https://example.com';
  const text = \`literal // \${1} /* not a comment */\`;
  const pattern = /^https?:\\/\\//;
  // oxlint-disable-next-line no-console
  console.log(url, text, pattern);
  return <div>// kept /* also kept */</div>;
}
`;
    expect(violations('app/allowed.tsx', blockLicenseSource)).toEqual([]);

    const lineLicenseSource = `#!/usr/bin/env bun
// SPDX-License-Identifier: MIT
// Copyright 2026 Example
// Licensed under the MIT License.
// oxfmt-ignore
export const ok = 1;
`;
    expect(violations('build/script.ts', lineLicenseSource)).toEqual([]);
  });

  test.each([
    'dist/generated.ts',
    'docs/perf/tools/verdict.mjs',
    'vendor/third-party.js',
    '.wrangler/state.ts',
    'worker-configuration.d.ts',
  ])('excludes generated and vendored path %s', (path) => {
    expect(violations(path, '// ignored\nexport const x = 1;\n')).toEqual([]);
  });
});

describe('standards CLI git integration', () => {
  const checker = join(repoRoot, 'build/standards.ts');

  function runChecker(dir: string) {
    const run = Bun.spawnSync(['bun', checker, dir], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return {
      exitCode: run.exitCode,
      output: run.stdout.toString() + run.stderr.toString(),
    };
  }

  test('checks tracked and untracked files while ignoring gitignored output and deleted paths', () => {
    const dir = createRepo('standards-git-', {
      files: ['app/clean.ts'],
    });
    write(dir, '.gitignore', 'ignored/\n');
    write(dir, 'app/clean.ts', 'export const clean = 1;\n');
    git(dir, 'add', '.gitignore', 'app/clean.ts');
    git(dir, 'commit', '-q', '-m', 'clean baseline');

    expect(runChecker(dir).exitCode).toBe(0);

    write(dir, 'ignored/skip.ts', '// ignored comment\nexport const a = 1;\n');
    expect(runChecker(dir).exitCode).toBe(0);

    write(
      dir,
      'packages/example/root.test.ts',
      "import { expect, test } from 'bun:test';\ntest('ok', () => expect(1).toBe(1));\n",
    );
    const untracked = runChecker(dir);
    expect(untracked.exitCode).toBe(1);
    expect(untracked.output).toContain('packages/example/root.test.ts');
    expect(untracked.output).toContain('package-test-placement');

    git(dir, 'add', 'packages/example/root.test.ts');
    git(dir, 'commit', '-q', '-m', 'track misplaced test');
    const tracked = runChecker(dir);
    expect(tracked.exitCode).toBe(1);
    expect(tracked.output).toContain('packages/example/root.test.ts');

    rmSync(join(dir, 'packages/example/root.test.ts'));
    expect(runChecker(dir).exitCode).toBe(0);
  });

  test('normal bun run check script invokes lint:standards', () => {
    const pkg = JSON.parse(
      readFileSync(join(repoRoot, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    expect(pkg.scripts['lint:standards']).toBe('bun build/standards.ts');
    expect(pkg.scripts.check).toContain('bun run lint:standards');
  });
});
