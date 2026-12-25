import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import {
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  commit,
  createRepo,
  git,
  gitEnv,
  removeTempDirs,
  repoRoot,
  write,
} from '../git-repo.ts';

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

const workflow = Bun.YAML.parse(
  readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf8'),
) as Workflow;
const job = workflow.jobs.ci;
const steps = job.steps;
const runsFullChecks = "steps.classify.outputs.doc_only != 'true'";
const classifyStep = steps.find((step) => step.id === 'classify');
const classifyScript = classifyStep?.run ?? 'exit 1';
const classifier = join(repoRoot, 'build/doc-only.sh');

describe('ci workflow contract', () => {
  test('runs on every pull request with no path filter', () => {
    expect(Object.keys(workflow.on)).toContain('pull_request');
    for (const trigger of Object.values(workflow.on)) {
      expect(trigger?.paths).toBeUndefined();
      expect(trigger?.['paths-ignore']).toBeUndefined();
    }
  });

  test('skips draft pull requests and triggers again when ready for review', () => {
    expect(job.name).toBe('ci');
    expect(job.if).toBe(
      "github.event_name != 'pull_request' || !github.event.pull_request.draft",
    );
    expect(workflow.on.pull_request?.types).toEqual([
      'opened',
      'synchronize',
      'reopened',
      'ready_for_review',
      'converted_to_draft',
    ]);
  });

  test('pins every action to a commit SHA and uses no path-filter action', () => {
    const actions = steps.flatMap((step) => (step.uses ? [step.uses] : []));
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
      expect(action).not.toMatch(/paths-filter|changed-files/);
    }
  });

  test('fetches full history, then classifies the pull request base and head', () => {
    const checkout = steps[0];
    expect(checkout.uses).toStartWith('actions/checkout@');
    expect(checkout.with?.['fetch-depth']).toBe(0);
    expect(steps[1]?.id).toBe('classify');
    expect(classifyStep?.env).toEqual({
      BASE_SHA: '${{ github.event.pull_request.base.sha }}',
      HEAD_SHA: '${{ github.event.pull_request.head.sha }}',
    });
  });

  test('gates every install, check, type, env, test and build step on the classifier', () => {
    const gated = steps.slice(2);
    for (const step of gated) expect(step.if).toBe(runsFullChecks);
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

  test('package scripts run Bun 1.5.0 native tools without script recursion', () => {
    const pkg = JSON.parse(
      readFileSync(join(repoRoot, 'package.json'), 'utf8'),
    ) as {
      packageManager?: string;
      scripts: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.packageManager).toBe('bun@1.5.0');
    expect(pkg.scripts.check).toBe(
      'bun fmt --no-script --check && bun lint --no-script --type-aware && bun run lint:boundaries && bun run lint:standards',
    );
    expect(pkg.scripts['lint:standards']).toBe('bun build/standards.ts');
    expect(pkg.scripts.lint).toBe('bun lint --no-script --type-aware');
    expect(pkg.scripts.format).toBe('bun fmt --no-script');
    expect(pkg.scripts['format:check']).toBe('bun fmt --no-script --check');
    expect(pkg.scripts.typecheck).toBe(
      'bun run types && bun check --no-script -p tsconfig.json && bun check --no-script -p tsconfig.worker.json',
    );
    expect(pkg.scripts.test).toBe('bun test --parallel');
    expect(pkg.devDependencies?.typescript).toBe('^7.1.2');
    expect(pkg.devDependencies?.oxlint).toBeUndefined();
    expect(pkg.devDependencies?.oxfmt).toBeUndefined();
    expect(pkg.devDependencies?.['lint-staged']).toBeUndefined();
  });

  test('workflow files contain no production secret-write commands', () => {
    const workflowsDir = join(repoRoot, '.github/workflows');
    const workflowFiles = readdirSync(workflowsDir).filter((file) =>
      /\.ya?ml$/u.test(file),
    );
    expect(workflowFiles.length).toBeGreaterThan(0);

    const forbiddenPatterns = [
      /\bwrangler\s+(?:preview\s+(?:base-config\s+)?)?secret\b/iu,
      /\bsecrets:(?:sync|pull)\b/iu,
      /\bbuild\/secrets\.ts\b/iu,
      /\bbws\s+secret\b/iu,
      /\bBWS_ACCESS_TOKEN\b/u,
    ];

    for (const file of workflowFiles) {
      const content = readFileSync(join(workflowsDir, file), 'utf8');
      for (const pattern of forbiddenPatterns) {
        expect(content, `${file} matched ${pattern}`).not.toMatch(pattern);
      }
    }
  });
});

describe('ci classify step', () => {
  afterEach(removeTempDirs);

  function pullRequest(path: string) {
    const dir = createRepo('ci-', {
      copied: ['build/doc-only.sh'],
      files: ['README.md'],
    });
    const base = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'checkout', '-q', '-b', 'feature');
    return { dir, base, head: commit(dir, path) };
  }

  function docOnly(dir: string, base: string, head: string) {
    const output = join(dir, 'github-output');
    writeFileSync(output, '');
    const run = Bun.spawnSync(['bash', '-e', '-c', classifyScript], {
      cwd: dir,
      env: { ...gitEnv, BASE_SHA: base, HEAD_SHA: head, GITHUB_OUTPUT: output },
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

  test('a pull request that makes the classifier allow everything runs the heavy steps', () => {
    const { dir, base } = pullRequest('docs/adr/0003-x.md');
    write(dir, 'build/doc-only.sh', 'exit 0\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'allow everything');
    expect(docOnly(dir, base, git(dir, 'rev-parse', 'HEAD'))).toBe(
      'doc_only=false',
    );
  });

  test('a base without the classifier runs the heavy steps', () => {
    const dir = createRepo('ci-', { files: ['README.md'] });
    const base = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'checkout', '-q', '-b', 'feature');
    const head = commit(dir, 'docs/adr/0003-x.md');
    write(dir, 'build/doc-only.sh', readFileSync(classifier, 'utf8'));
    expect(docOnly(dir, base, head)).toBe('doc_only=false');
  });

  test.each([
    ['an empty', (dir: string) => write(dir, 'build/doc-only.sh', '')],
    [
      'a symlinked',
      (dir: string) => {
        rmSync(join(dir, 'build/doc-only.sh'));
        symlinkSync('true', join(dir, 'build/doc-only.sh'));
      },
    ],
  ])('%s classifier at the base runs the heavy steps', (_, replace) => {
    const dir = createRepo('ci-', {
      copied: ['build/doc-only.sh'],
      files: ['README.md'],
    });
    replace(dir);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '--amend', '--no-edit');
    const base = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'checkout', '-q', '-b', 'feature');
    const head = commit(dir, 'docs/adr/0003-x.md');
    expect(docOnly(dir, base, head)).toBe('doc_only=false');
  });

  test('a missing or unknown base SHA runs the heavy steps', () => {
    const { dir, head } = pullRequest('docs/adr/0003-x.md');
    expect(docOnly(dir, '', head)).toBe('doc_only=false');
    expect(docOnly(dir, 'f'.repeat(40), head)).toBe('doc_only=false');
  });
});
