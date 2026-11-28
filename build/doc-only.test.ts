import {
  afterEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const classifier = join(import.meta.dir, 'doc-only.sh');

setDefaultTimeout(60_000);

const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

const repos: string[] = [];

afterEach(() => {
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true });
});

function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(['git', ...args], { cwd, env });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  return run.stdout.toString().trim();
}

function write(repo: string, path: string, content = `${path}\n`) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'doc-only-'));
  repos.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, 'app/index.ts', 'export {};\n');
  write(dir, 'README.md');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

function classify(cwd: string, args: string[], stdin = '') {
  return Bun.spawnSync(['bash', classifier, ...args], {
    cwd,
    env,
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

  const dir = () => tmpdir();

  test.each(docs)('%s is doc-only', (path) => {
    expect(classify(dir(), ['--paths'], `${path}\n`)).toBe(0);
  });

  test.each(code)('%s is not doc-only', (path) => {
    expect(classify(dir(), ['--paths'], `${path}\n`)).not.toBe(0);
  });

  test('a doc list with one code path is not doc-only', () => {
    expect(
      classify(dir(), ['--paths'], 'AGENTS.md\ndocs/perf/thresholds.json\n'),
    ).not.toBe(0);
  });

  test('an empty path list is not doc-only', () => {
    expect(classify(dir(), ['--paths'], '')).not.toBe(0);
    expect(classify(dir(), ['--paths'], '\n')).not.toBe(0);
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

  test('an unresolvable range is not doc-only', () => {
    const dir = branch(['NOTES.md']);
    const missing = 'f'.repeat(40);
    expect(classify(dir, ['--range', `${missing}...HEAD`])).not.toBe(0);
    expect(classify(dir, ['--range'])).not.toBe(0);
  });
});

describe('pushed refs', () => {
  const zero = '0'.repeat(40);

  function pushed() {
    const dir = repo();
    const origin = mkdtempSync(join(tmpdir(), 'doc-only-origin-'));
    repos.push(origin);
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
    git(dir, 'commit', '-q', '-m', `change ${path}`);
    return git(dir, 'rev-parse', 'HEAD');
  }

  function update(local: string, remote: string, ref = 'refs/heads/feature') {
    return `${ref} ${local} ${ref} ${remote}\n`;
  }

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
    expect(push(dir, update(local, remote))).toBe(0);
  });

  test('a code commit on an existing remote branch is not doc-only', () => {
    const dir = pushed();
    const remote = existing(dir);
    commit(dir, 'app/other.ts');
    const local = commit(dir, 'docs/adr/0003-x.md');
    expect(push(dir, update(local, remote))).not.toBe(0);
  });

  test('a new branch of doc-only commits is classified from its merge-base', () => {
    const dir = pushed();
    commit(dir, 'docs/adr/0003-x.md');
    const local = commit(dir, 'app/GLOSSARY.md');
    expect(push(dir, update(local, zero))).toBe(0);
  });

  test('a new branch with a code commit is not doc-only', () => {
    const dir = pushed();
    commit(dir, 'app/other.ts');
    const local = commit(dir, 'docs/adr/0003-x.md');
    expect(push(dir, update(local, zero))).not.toBe(0);
  });

  test('a new branch without a default remote branch is not doc-only', () => {
    const dir = pushed();
    const local = commit(dir, 'NOTES.md');
    expect(push(dir, update(local, zero), 'upstream')).not.toBe(0);
  });

  test('a remote SHA missing locally is not doc-only', () => {
    const dir = pushed();
    const local = commit(dir, 'NOTES.md');
    expect(push(dir, update(local, 'f'.repeat(40)))).not.toBe(0);
  });

  test('a malformed ref update is not doc-only', () => {
    const dir = pushed();
    const local = commit(dir, 'NOTES.md');
    expect(push(dir, `refs/heads/feature ${local}\n`)).not.toBe(0);
  });

  test('a push of only deletions is not doc-only', () => {
    const dir = pushed();
    const remote = existing(dir);
    expect(push(dir, `(delete) ${zero} refs/heads/feature ${remote}\n`)).not.toBe(
      0,
    );
  });

  test('deletions are skipped beside a doc-only update', () => {
    const dir = pushed();
    const remote = existing(dir);
    const local = commit(dir, 'NOTES.md');
    const stdin =
      `(delete) ${zero} refs/heads/old ${remote}\n` + update(local, remote);
    expect(push(dir, stdin)).toBe(0);
  });

  test('every pushed ref must be doc-only', () => {
    const dir = pushed();
    const remote = existing(dir);
    const docs = commit(dir, 'NOTES.md');
    git(dir, 'checkout', '-q', '-b', 'other', 'main');
    const code = commit(dir, 'app/other.ts');
    const stdin =
      update(docs, remote) + update(code, zero, 'refs/heads/other');
    expect(push(dir, stdin)).not.toBe(0);
  });

  test('an unterminated last ref update is still classified', () => {
    const dir = pushed();
    const remote = existing(dir);
    const docs = commit(dir, 'NOTES.md');
    const code = commit(dir, 'app/other.ts');
    const stdin = update(docs, remote) + update(code, remote).trimEnd();
    expect(push(dir, stdin)).not.toBe(0);
  });

  test('an empty push is not doc-only', () => {
    const dir = pushed();
    expect(push(dir, '')).not.toBe(0);
  });
});
