import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import {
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

type Step = {
  id?: string;
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
};

type Workflow = {
  on: Record<string, Record<string, unknown> | null>;
  jobs: Record<string, { name?: string; if?: string; steps: Step[] }>;
};

const root = join(import.meta.dir, '../..');
const workflow = Bun.YAML.parse(
  readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'),
) as Workflow;
const job = workflow.jobs.ci;
const steps = job.steps;
const gate = "steps.docs.outputs.doc_only != 'true'";
const classifyStep = steps.find((step) => step.id === 'docs');
const classifyScript = classifyStep?.run ?? 'exit 1';

describe('ci workflow contract', () => {
  test('runs on every pull request with no path filter', () => {
    expect(Object.keys(workflow.on)).toContain('pull_request');
    for (const trigger of Object.values(workflow.on)) {
      expect(trigger?.paths).toBeUndefined();
      expect(trigger?.['paths-ignore']).toBeUndefined();
    }
  });

  test('keeps the required ci job unconditional', () => {
    expect(job.name).toBe('ci');
    expect(job.if).toBeUndefined();
  });

  test('pins every action to a commit SHA and uses no path-filter action', () => {
    const actions = steps.flatMap((step) => (step.uses ? [step.uses] : []));
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
      expect(action).not.toMatch(/paths-filter|changed-files/);
    }
  });

  test('fetches the history the classifier needs before classifying', () => {
    const checkout = steps[0];
    expect(checkout.uses).toStartWith('actions/checkout@');
    expect(checkout.with?.['fetch-depth']).toBe(0);
    expect(steps[1]?.id).toBe('docs');
    expect(classifyStep?.run).toContain('build/doc-only.sh --range');
    expect(classifyStep?.env).toEqual({
      BASE_SHA: '${{ github.event.pull_request.base.sha }}',
      HEAD_SHA: '${{ github.event.pull_request.head.sha }}',
    });
  });

  test('gates every install, check, type, env, test and build step on the classifier', () => {
    const gated = steps.slice(2);
    for (const step of gated) expect(step.if).toBe(gate);
    const runs = gated.map((step) => step.run).filter(Boolean);
    expect(runs).toEqual([
      'bun install --frozen-lockfile',
      'bun run check',
      'bun run typecheck',
      'bun run env:check',
      'bun run test',
      'bun run build',
    ]);
  });
});

describe('ci classify step', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
  });

  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };

  function git(cwd: string, ...args: string[]) {
    const run = Bun.spawnSync(['git', ...args], { cwd, env });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    return run.stdout.toString().trim();
  }

  function pullRequest(path: string) {
    const dir = mkdtempSync(join(tmpdir(), 'ci-'));
    dirs.push(dir);
    git(dir, 'init', '-q', '-b', 'main');
    mkdirSync(join(dir, 'build'));
    copyFileSync(
      join(root, 'build/doc-only.sh'),
      join(dir, 'build/doc-only.sh'),
    );
    writeFileSync(join(dir, 'README.md'), 'readme\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'init');
    const base = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'checkout', '-q', '-b', 'feature');
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), 'change\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'change');
    return { dir, base, head: git(dir, 'rev-parse', 'HEAD') };
  }

  function docOnly(dir: string, base: string, head: string) {
    const output = join(dir, 'github-output');
    writeFileSync(output, '');
    const run = Bun.spawnSync(['bash', '-e', '-c', classifyScript], {
      cwd: dir,
      env: { ...env, BASE_SHA: base, HEAD_SHA: head, GITHUB_OUTPUT: output },
    });
    expect(run.exitCode).toBe(0);
    return readFileSync(output, 'utf8').trim();
  }

  test('a doc-only pull request skips the heavy steps', () => {
    const { dir, base, head } = pullRequest('docs/adr/0003-x.md');
    expect(docOnly(dir, base, head)).toBe('doc_only=true');
  });

  test('a code pull request runs the heavy steps', () => {
    const { dir, base, head } = pullRequest('app/index.ts');
    expect(docOnly(dir, base, head)).toBe('doc_only=false');
  });

  test('a missing or unknown base SHA runs the heavy steps', () => {
    const { dir, head } = pullRequest('docs/adr/0003-x.md');
    expect(docOnly(dir, '', head)).toBe('doc_only=false');
    expect(docOnly(dir, 'f'.repeat(40), head)).toBe('doc_only=false');
  });
});
