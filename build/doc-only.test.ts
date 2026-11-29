import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addOrigin,
  commit,
  createRepo,
  git,
  gitEnv,
  pushLine,
  removeTempDirs,
  write,
  zeroSha,
} from '../test/git-repo.ts';

const classifier = join(import.meta.dir, 'doc-only.sh');

setDefaultTimeout(60_000);

afterEach(removeTempDirs);

const repo = () =>
  createRepo('doc-only-', { files: ['app/index.ts', 'README.md'] });

function classify(cwd: string, args: string[], stdin = '') {
  return Bun.spawnSync(['bash', classifier, ...args], {
    cwd,
    env: gitEnv,
    stdin: Buffer.from(stdin),
  }).exitCode;
}

function stage(paths: string[]) {
  const dir = repo();
  for (const path of paths) write(dir, path);
  git(dir, 'add', '-A');
  return classify(dir, ['--staged']);
}

describe('staged changes', () => {
  test('a staged root Markdown doc is doc-only', () => {
    expect(stage(['NOTES.md'])).toBe(0);
  });

  test('a staged code file is not doc-only', () => {
    expect(stage(['app/other.ts'])).not.toBe(0);
  });

  test('a doc staged alongside code is not doc-only', () => {
    expect(stage(['NOTES.md', 'app/other.ts'])).not.toBe(0);
  });

  test('an empty index diff is not doc-only', () => {
    expect(stage([])).not.toBe(0);
  });

  test('a code file renamed into a doc path is not doc-only', () => {
    const dir = repo();
    git(dir, 'mv', 'app/index.ts', 'GUIDE.md');
    expect(classify(dir, ['--staged'])).not.toBe(0);
  });

  test('only the index is classified, not unstaged edits', () => {
    const dir = repo();
    write(dir, 'app/index.ts', 'export const dirty = 1;\n');
    write(dir, 'NOTES.md');
    git(dir, 'add', 'NOTES.md');
    expect(classify(dir, ['--staged'])).toBe(0);
  });
});

describe('allowlist', () => {
  const docs = [
    'AGENTS.md',
    'CODING_STANDARDS.md',
    'GLOSSARY-MAP.md',
    'GLOSSARY.md',
    'app/GLOSSARY.md',
    'worker/GLOSSARY.md',
    'app/docs/adr/0002-new-decision.md',
    'worker/docs/adr/0002-new-decision.md',
    'docs/adr/0003-new-decision.md',
    'docs/agents/domain.md',
    'docs/runbooks/feature-flags.md',
    'docs/notes.txt',
    'docs/diagrams/flow.mmd',
    'docs/diagrams/flow.svg',
    'docs/media/screen.png',
    'docs/media/photo.jpg',
    'docs/media/photo.jpeg',
    'docs/media/anim.gif',
    'docs/media/hero.webp',
    'docs/media/guide.pdf',
    '.claude/skills/write-a-prd/SKILL.md',
    '.agents/skills/tdd/tests.md',
    '.agents/skills/tdd/agents/openai.yaml',
    '.codex/NOTES.md',
  ];

  const code = [
    'package.json',
    'app/index.ts',
    'app/README.md',
    'e2e/README.md',
    'packages/README.md',
    '.sandcastle/plan-prompt.md',
    '.sandcastle/GLOSSARY.md',
    'e2e/GLOSSARY.md',
    'shared/GLOSSARY.md',
    'app/docs/adr/fixture.json',
    'app/docs/adr/nested/0002-x.md',
    'app/docs/notes.md',
    'shared/docs/adr/0001-x.md',
    '.env',
    'docs/perf/verdict-remix-v3.md',
    'docs/perf/thresholds.json',
    'docs/perf/tools/README.md',
    'docs/perf/tools/verdict.mjs',
    'docs/perf/tools/verdict.test.ts',
    'docs/perf/tools/extract-summary.sh',
    'docs/perf/tools/fixtures/after.json',
    'docs/perf/baseline/pre-remix-v3/summary.md',
    'docs/runbooks/script.sh',
    'docs/data.json',
    'docs/data.jsonl',
    'docs/config.yaml',
    'docs/tool.ts',
    'docs/tool.js',
    'docs/page.mdx',
    'docs/README',
    '.claude/hooks/block-dangerous-git.sh',
    '.claude/settings.json',
    '.codex/hooks.json',
    '.codex/config.toml',
    '.agents/skills/diagnosing-bugs/scripts/hitl-loop.template.sh',
    '.claude/skills/tdd',
    '.github/workflows/ci.yml',
    '.husky/pre-commit',
    'build/doc-only.sh',
  ];

  test.each(docs)('%s is doc-only', (path) => {
    expect(classify(tmpdir(), ['--paths'], `${path}\n`)).toBe(0);
  });

  test.each(code)('%s is not doc-only', (path) => {
    expect(classify(tmpdir(), ['--paths'], `${path}\n`)).not.toBe(0);
  });

  test('a doc list with one code path is not doc-only', () => {
    expect(
      classify(tmpdir(), ['--paths'], 'AGENTS.md\ndocs/perf/thresholds.json\n'),
    ).not.toBe(0);
  });

  test('an unterminated last path is still classified', () => {
    expect(classify(tmpdir(), ['--paths'], 'README.md\napp/index.ts')).not.toBe(
      0,
    );
    expect(classify(tmpdir(), ['--paths'], 'README.md')).toBe(0);
  });

  test.each([
    'docs/../src/x.md',
    'docs/./x.md',
    './README.md',
    '../README.md',
    'docs/..',
    '/README.md',
    '//README.md',
    'docs//x.md',
  ])('a path with an unsafe segment (%s) is not doc-only', (path) => {
    expect(classify(tmpdir(), ['--paths'], `${path}\n`)).not.toBe(0);
  });

  test('an empty path list is not doc-only', () => {
    expect(classify(tmpdir(), ['--paths'], '')).not.toBe(0);
    expect(classify(tmpdir(), ['--paths'], '\n')).not.toBe(0);
  });
});

describe('revision range', () => {
  function branch(paths: string[]) {
    const dir = repo();
    git(dir, 'checkout', '-q', '-b', 'feature');
    for (const path of paths) {
      write(dir, path);
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', `add ${path}`);
    }
    return dir;
  }

  test('a range of doc-only commits is doc-only', () => {
    const dir = branch(['docs/adr/0003-x.md', 'GLOSSARY.md']);
    expect(classify(dir, ['--range', 'main...HEAD'])).toBe(0);
  });

  test('a range with a code commit is not doc-only', () => {
    const dir = branch(['docs/adr/0003-x.md', 'app/other.ts']);
    expect(classify(dir, ['--range', 'main...HEAD'])).not.toBe(0);
  });

  test('a range with a code-to-doc rename is not doc-only', () => {
    const dir = branch([]);
    git(dir, 'mv', 'app/index.ts', 'GUIDE.md');
    git(dir, 'commit', '-q', '-m', 'move');
    expect(classify(dir, ['--range', 'main...HEAD'])).not.toBe(0);
  });

  test('an empty range is not doc-only', () => {
    const dir = branch([]);
    expect(classify(dir, ['--range', 'main...HEAD'])).not.toBe(0);
  });

  test.each(['HEAD', 'main', 'main..', '...HEAD', 'main....HEAD'])(
    'a range without two endpoints (%s) is not doc-only',
    (range) => {
      const dir = branch(['NOTES.md']);
      write(dir, 'NOTES.md', 'working tree edit\n');
      expect(classify(dir, ['--range', range])).not.toBe(0);
    },
  );

  test('a two-dot range of doc-only commits is doc-only', () => {
    const dir = branch(['NOTES.md']);
    expect(classify(dir, ['--range', 'main..HEAD'])).toBe(0);
  });

  test('a code change reverted within the range is doc-only', () => {
    const dir = branch(['app/other.ts']);
    git(dir, 'rm', '-q', 'app/other.ts');
    git(dir, 'commit', '-q', '-m', 'revert');
    write(dir, 'NOTES.md');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'notes');
    expect(classify(dir, ['--range', 'main...HEAD'])).toBe(0);
  });

  test('a three-dot range with two merge-bases is not doc-only', () => {
    const dir = repo();
    const root = git(dir, 'rev-parse', 'HEAD');
    const left = commit(dir, 'app/left.ts');
    git(dir, 'checkout', '-q', '-b', 'right', root);
    const right = commit(dir, 'app/right.ts');
    git(dir, 'checkout', '-q', 'main');
    git(dir, 'merge', '-q', '--no-edit', right);
    const reverts = [
      [left, right],
      [right, left],
    ].map(([kept, dropped], index) => {
      git(dir, 'checkout', '-q', '-b', `revert-${index}`, kept);
      git(dir, 'merge', '-q', '--no-edit', '-s', 'ours', dropped);
      return commit(dir, 'NOTES.md');
    });
    for (const head of reverts) {
      expect(git(dir, 'merge-base', '--all', 'main', head).split('\n')).toHaveLength(2);
      expect(classify(dir, ['--range', `main...${head}`])).not.toBe(0);
    }
  });

  test('an unresolvable range is not doc-only', () => {
    const dir = branch(['NOTES.md']);
    const missing = 'f'.repeat(40);
    expect(classify(dir, ['--range', `${missing}...HEAD`])).not.toBe(0);
    expect(classify(dir, ['--range'])).not.toBe(0);
  });
});

describe('pushed refs', () => {
  const pushed = () => addOrigin(repo());

  function existing(dir: string) {
    commit(dir, 'NOTES.md');
    git(dir, 'push', '-q', 'origin', 'feature');
    return git(dir, 'rev-parse', 'HEAD');
  }

  const push = (dir: string, stdin: string, remote = 'origin') =>
    classify(dir, ['--push', remote], stdin);

  test('doc-only commits on an existing remote branch are doc-only', () => {
    const dir = pushed();
    const remote = existing(dir);
    const local = commit(dir, 'docs/adr/0003-x.md');
    expect(push(dir, pushLine(local, remote))).toBe(0);
  });

  test('a code commit on an existing remote branch is not doc-only', () => {
    const dir = pushed();
    const remote = existing(dir);
    commit(dir, 'app/other.ts');
    const local = commit(dir, 'docs/adr/0003-x.md');
    expect(push(dir, pushLine(local, remote))).not.toBe(0);
  });

  test('a new branch of doc-only commits is classified from its merge-base', () => {
    const dir = pushed();
    commit(dir, 'docs/adr/0003-x.md');
    const local = commit(dir, 'app/GLOSSARY.md');
    expect(push(dir, pushLine(local, zeroSha))).toBe(0);
  });

  test('a code change reverted within the push is not doc-only', () => {
    const dir = pushed();
    const remote = existing(dir);
    commit(dir, 'app/other.ts');
    git(dir, 'rm', '-q', 'app/other.ts');
    git(dir, 'commit', '-q', '-m', 'revert');
    const local = commit(dir, 'NOTES.md');
    expect(push(dir, pushLine(local, remote))).not.toBe(0);
  });

  test('a merge of doc-only branches is doc-only', () => {
    const dir = pushed();
    const remote = existing(dir);
    git(dir, 'checkout', '-q', '-b', 'side');
    commit(dir, 'docs/adr/0003-x.md');
    git(dir, 'checkout', '-q', 'feature');
    commit(dir, 'GLOSSARY.md');
    git(dir, 'merge', '-q', '--no-edit', 'side');
    const local = git(dir, 'rev-parse', 'HEAD');
    expect(push(dir, pushLine(local, remote))).toBe(0);
  });

  test('code changed while resolving merges is not doc-only', () => {
    const dir = pushed();
    const remote = existing(dir);
    const resolve = (side: string, doc: string, code: string) => {
      git(dir, 'checkout', '-q', '-b', side, remote);
      commit(dir, doc);
      git(dir, 'checkout', '-q', 'feature');
      git(dir, 'merge', '-q', '--no-commit', side);
      write(dir, 'app/index.ts', code);
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '--no-edit');
    };
    commit(dir, 'GLOSSARY.md');
    resolve('one', 'docs/adr/0003-x.md', 'export const evil = 1;\n');
    resolve('two', 'docs/adr/0004-x.md', 'app/index.ts\n');
    const local = git(dir, 'rev-parse', 'HEAD');
    expect(push(dir, pushLine(local, remote))).not.toBe(0);
  });

  test('a new branch with a code commit is not doc-only', () => {
    const dir = pushed();
    commit(dir, 'app/other.ts');
    const local = commit(dir, 'docs/adr/0003-x.md');
    expect(push(dir, pushLine(local, zeroSha))).not.toBe(0);
  });

  test('a new branch without a default remote branch is not doc-only', () => {
    const dir = pushed();
    const local = commit(dir, 'NOTES.md');
    expect(push(dir, pushLine(local, zeroSha), 'upstream')).not.toBe(0);
  });

  test('a new branch with origin/HEAD unset is not doc-only', () => {
    const dir = pushed();
    git(dir, 'remote', 'set-head', 'origin', '-d');
    const local = commit(dir, 'NOTES.md');
    expect(push(dir, pushLine(local, zeroSha))).not.toBe(0);
  });

  test('a new branch judged against a stale origin/HEAD includes the code it missed', () => {
    const dir = pushed();
    const stale = git(dir, 'rev-parse', 'origin/main');
    git(dir, 'checkout', '-q', 'main');
    commit(dir, 'app/other.ts');
    git(dir, 'push', '-q', 'origin', 'main');
    git(dir, 'update-ref', 'refs/remotes/origin/main', stale);
    git(dir, 'checkout', '-q', '-b', 'docs');
    const local = commit(dir, 'NOTES.md');
    expect(push(dir, pushLine(local, zeroSha, 'refs/heads/docs'))).not.toBe(0);
  });

  test('a remote SHA missing locally is not doc-only', () => {
    const dir = pushed();
    const local = commit(dir, 'NOTES.md');
    expect(push(dir, pushLine(local, 'f'.repeat(40)))).not.toBe(0);
  });

  test('a malformed ref update is not doc-only', () => {
    const dir = pushed();
    const local = commit(dir, 'NOTES.md');
    expect(push(dir, `refs/heads/feature ${local}\n`)).not.toBe(0);
  });

  test('a push of only deletions is not doc-only', () => {
    const dir = pushed();
    const remote = existing(dir);
    expect(push(dir, `(delete) ${zeroSha} refs/heads/feature ${remote}\n`)).not.toBe(
      0,
    );
  });

  test('deletions are skipped beside a doc-only update', () => {
    const dir = pushed();
    const remote = existing(dir);
    const local = commit(dir, 'NOTES.md');
    const stdin =
      `(delete) ${zeroSha} refs/heads/old ${remote}\n` + pushLine(local, remote);
    expect(push(dir, stdin)).toBe(0);
  });

  test('every pushed ref must be doc-only', () => {
    const dir = pushed();
    const remote = existing(dir);
    const docs = commit(dir, 'NOTES.md');
    git(dir, 'checkout', '-q', '-b', 'other', 'main');
    const code = commit(dir, 'app/other.ts');
    const stdin =
      pushLine(docs, remote) + pushLine(code, zeroSha, 'refs/heads/other');
    expect(push(dir, stdin)).not.toBe(0);
  });

  test('an unterminated last ref update is still classified', () => {
    const dir = pushed();
    const remote = existing(dir);
    const docs = commit(dir, 'NOTES.md');
    const code = commit(dir, 'app/other.ts');
    const stdin = pushLine(docs, remote) + pushLine(code, remote).trimEnd();
    expect(push(dir, stdin)).not.toBe(0);
  });

  test('an empty push is not doc-only', () => {
    const dir = pushed();
    expect(push(dir, '')).not.toBe(0);
  });
});

describe('file modes', () => {
  type Change = (dir: string) => void;

  const gitlink = (dir: string, path: string) =>
    git(
      dir,
      'update-index',
      '--add',
      '--cacheinfo',
      `160000,${git(dir, 'rev-parse', 'HEAD')},${path}`,
    );

  const full: Record<string, Change> = {
    'a symlink added at a doc path': (dir) => {
      write(dir, 'docs/target.md');
      symlinkSync('target.md', join(dir, 'docs/link.md'));
      git(dir, 'add', '-A');
    },
    'a doc turned into a symlink': (dir) => {
      rmSync(join(dir, 'README.md'));
      symlinkSync('app/index.ts', join(dir, 'README.md'));
      git(dir, 'add', '-A');
    },
    'a gitlink at a doc path': (dir) => gitlink(dir, 'docs/link.md'),
    'a gitlink beside a doc edit with diff.ignoreSubmodules=all': (dir) => {
      git(dir, 'config', 'diff.ignoreSubmodules', 'all');
      gitlink(dir, 'vendor/lib');
      write(dir, 'NOTES.md');
      git(dir, 'add', 'NOTES.md');
    },
  };

  const docOnly: Record<string, Change> = {
    'a doc made executable': (dir) => {
      chmodSync(join(dir, 'README.md'), 0o755);
      git(dir, 'add', '-A');
    },
    'a deleted doc': (dir) => git(dir, 'rm', '-q', 'README.md'),
  };

  const commitChange = (dir: string, change: Change) => {
    change(dir);
    git(dir, 'commit', '-q', '-m', 'change modes');
    return git(dir, 'rev-parse', 'HEAD');
  };

  const modes: Record<string, (change: Change) => number | null> = {
    staged: (change) => {
      const dir = repo();
      change(dir);
      return classify(dir, ['--staged']);
    },
    range: (change) => {
      const dir = repo();
      git(dir, 'checkout', '-q', '-b', 'feature');
      commitChange(dir, change);
      return classify(dir, ['--range', 'main...HEAD']);
    },
    push: (change) => {
      const dir = addOrigin(repo());
      const remote = git(dir, 'rev-parse', 'HEAD');
      const local = commitChange(dir, change);
      return classify(dir, ['--push', 'origin'], pushLine(local, remote));
    },
  };

  for (const [mode, run] of Object.entries(modes)) {
    describe(mode, () => {
      test.each(Object.keys(full))('%s is not doc-only', (name) => {
        expect(run(full[name]!)).not.toBe(0);
      });

      test.each(Object.keys(docOnly))('%s is doc-only', (name) => {
        expect(run(docOnly[name]!)).toBe(0);
      });
    });
  }
});
