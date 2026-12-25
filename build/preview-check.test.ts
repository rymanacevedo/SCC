import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unstable_readConfig } from 'wrangler';
import {
  type CommandRequest,
  type CommandRunner,
  TARGET_ALLOWLIST,
} from './cloudflare.ts';
import {
  type FetchLike,
  formatPreviewCheckReport,
  parsePreviewCheckArgs,
  runPreviewCheck,
} from './preview-check.ts';
import {
  RUNBOOK_POLICY,
  evaluatePathFilter,
  matchesBranchFilter,
  matchesWorkersBuildPattern,
  parseBunVersionFromPackageManager,
} from './preview-policy.ts';

const ROOT = join(import.meta.dirname, '..');
const PROD_APP_ID = '60edd5e7-cc0b-4bb1-a9cd-db6decd34208';
const PREVIEW_APP_ID = '0b0122f0-aa2c-4794-ba3d-f63457b93915';
const ACCOUNT_ID = 'acct-test-123';
const WORKER_ID = 'worker-tag-abc';
const API_TOKEN = 'cf-api-token-sentinel-never-leak-987654';
const SECRET_VALUE_SENTINEL = 'sk-super-secret-value-never-print-111222';
const TURNSTILE_SITE_SENTINEL = '0x4AAAAAA_PUBLIC_SITE_KEY_VALUE_333';

interface MockDoBinding {
  name: string;
  class_name: string;
  script_name?: string;
}

interface MockTrigger {
  trigger_uuid: string;
  trigger_name: string;
  branch_includes: string[];
  branch_excludes: string[];
  path_includes: string[];
  path_excludes: string[];
  deploy_command: string;
  bunVersion?: string | null;
  bunVersionIsSecret?: boolean;
  deleted_on?: string | null;
}

const DO_BINDINGS: readonly MockDoBinding[] = [
  { name: 'ADMIN', class_name: 'AdminDashboard' },
  { name: 'REQUEST_BUDGET', class_name: 'RequestBudget' },
  { name: 'ERROR_DEDUP', class_name: 'ErrorDedup' },
  { name: 'RESUME_TIMELINE', class_name: 'ResumeTimeline' },
  { name: 'EMAIL_SUPPRESSION', class_name: 'EmailSuppression' },
];

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createFixtureProject(options?: {
  bunVersion?: string;
  previewUrls?: boolean;
  productionTracesEnabled?: boolean;
  previewObservabilityEnabled?: boolean;
  previewDoBindings?: readonly MockDoBinding[];
  previewFlagshipAppId?: string;
  productionVars?: Record<string, string>;
  previewVars?: Record<string, string>;
}): string {
  const dir = mkdtempSync(join(tmpdir(), 'scc-preview-check-'));
  tempDirs.push(dir);
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'scc-fixture',
      packageManager: `bun@${options?.bunVersion ?? '1.5.0'}`,
    }),
  );
  writeFileSync(
    join(dir, 'wrangler.jsonc'),
    JSON.stringify({
      name: 'scc',
      preview_urls: options?.previewUrls ?? true,
      vars: options?.productionVars ?? {
        ADMIN_ORIGIN: 'https://scc.example.workers.dev',
        ALLOWED_COUNTRIES: 'US',
        GITHUB_REPO: 'rymanacevedo/SCC',
        OPENAI_MODEL: 'gpt-6-luna',
      },
      durable_objects: { bindings: DO_BINDINGS },
      observability: {
        enabled: true,
        traces: { enabled: options?.productionTracesEnabled ?? false },
      },
      flagship: [{ binding: 'FLAGS', app_id: PROD_APP_ID }],
      previews: {
        vars: options?.previewVars ?? {
          ALLOWED_COUNTRIES: 'US',
          GITHUB_REPO: 'rymanacevedo/SCC',
          OPENAI_MODEL: 'gpt-6-luna',
          EMAIL_DAILY_LIMIT: '10',
          JOB_SEARCH_DAILY_LIMIT: '10',
        },
        durable_objects: {
          bindings: options?.previewDoBindings ?? DO_BINDINGS,
        },
        observability: {
          enabled: options?.previewObservabilityEnabled ?? false,
        },
        flagship: [
          {
            binding: 'FLAGS',
            app_id: options?.previewFlagshipAppId ?? PREVIEW_APP_ID,
          },
        ],
      },
    }),
  );
  return dir;
}

function makeEnvRecord(options: {
  secrets: string[];
  plainVars: string[];
  doBindings?: readonly MockDoBinding[];
  flagshipAppId?: string;
}): Record<string, unknown> {
  const env: Record<string, unknown> = {};
  for (const name of options.secrets) {
    env[name] = { type: 'secret_text', text: SECRET_VALUE_SENTINEL };
  }
  for (const name of options.plainVars) {
    env[name] = { type: 'plain_text', text: TURNSTILE_SITE_SENTINEL };
  }
  for (const binding of options.doBindings ?? DO_BINDINGS) {
    env[binding.name] = {
      type: 'durable_object_namespace',
      class_name: binding.class_name,
      ...(binding.script_name ? { script_name: binding.script_name } : {}),
    };
  }
  env.FLAGS = {
    type: 'flagship',
    app_id: options.flagshipAppId ?? PREVIEW_APP_ID,
  };
  return env;
}

function makeBindingsArray(options: {
  secrets: string[];
  plainVars: string[];
  doBindings?: readonly MockDoBinding[];
  flagshipAppId?: string;
}): Array<Record<string, unknown>> {
  return [
    ...options.secrets.map((name) => ({
      name,
      type: 'secret_text',
      text: SECRET_VALUE_SENTINEL,
    })),
    ...options.plainVars.map((name) => ({
      name,
      type: 'plain_text',
      text: TURNSTILE_SITE_SENTINEL,
    })),
    ...(options.doBindings ?? DO_BINDINGS).map((binding) => ({
      name: binding.name,
      type: 'durable_object_namespace',
      class_name: binding.class_name,
      ...(binding.script_name ? { script_name: binding.script_name } : {}),
    })),
    {
      name: 'FLAGS',
      type: 'flagship',
      app_id: options.flagshipAppId ?? PROD_APP_ID,
    },
  ];
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function cfOk(result: unknown, cursor: string | null = null): Response {
  return jsonResponse({
    success: true,
    errors: [],
    result,
    ...(cursor !== null ? { result_info: { cursor } } : {}),
  });
}

const MATCHING_PROD_SECRETS = [
  'OPENAI_API_KEY',
  'GITHUB_TOKEN',
  'TURNSTILE_SECRET_KEY',
  'EMAIL_HASH_PEPPER',
  'RESEND_API_KEY',
  'RESEND_WEBHOOK_SECRET',
];
const MATCHING_PROD_VARS = [
  'TURNSTILE_SITE_KEY',
  'ADMIN_ORIGIN',
  'ALLOWED_COUNTRIES',
  'GITHUB_REPO',
  'OPENAI_MODEL',
];
const MATCHING_PREVIEW_SECRETS = ['OPENAI_API_KEY', 'TURNSTILE_SECRET_KEY'];
const MATCHING_PREVIEW_VARS = ['TURNSTILE_SITE_KEY'];

interface MockApiOptions {
  triggers?: MockTrigger[];
  triggersStatus?: number;
  triggersRawBody?: string;
  prodSecrets?: string[];
  prodVars?: string[];
  prodTracesEnabled?: boolean;
  prodFlagshipAppId?: string;
  baseSecrets?: string[];
  baseVars?: string[];
  baseObservabilityEnabled?: boolean;
  baseDoBindings?: readonly MockDoBinding[];
  baseFlagshipAppId?: string;
  namedPreviewSecrets?: string[];
  namedPreviewVars?: string[];
  namedPreviewNotFound?: { status: number; code?: number };
  namedPreviewObservabilityEnabled?: boolean;
  prodFlags?: Array<{
    key: string;
    default_variation: string;
    variations: Record<string, boolean>;
  }>;
  previewFlags?: Array<{
    key: string;
    default_variation: string;
    variations: Record<string, boolean>;
  }>;
  rawResponses?: Record<string, () => Response>;
}

function createMatchingTriggers(): MockTrigger[] {
  return [
    {
      trigger_uuid: 'trig-prod',
      trigger_name: 'Production',
      branch_includes: ['main'],
      branch_excludes: [],
      path_includes: ['*'],
      path_excludes: [...RUNBOOK_POLICY.watchPathExcludes],
      deploy_command: 'npx wrangler deploy',
      bunVersion: '1.5.0',
    },
    {
      trigger_uuid: 'trig-preview',
      trigger_name: 'Preview',
      branch_includes: [...RUNBOOK_POLICY.previewBranchIncludes],
      branch_excludes: [],
      path_includes: ['*'],
      path_excludes: [...RUNBOOK_POLICY.watchPathExcludes],
      deploy_command: RUNBOOK_POLICY.previewDeployCommand,
      bunVersion: '1.5.0',
    },
  ];
}

function createMockFetch(options: MockApiOptions = {}): {
  fetchImpl: FetchLike;
  requests: Array<{ method: string; url: string }>;
} {
  const requests: Array<{ method: string; url: string }> = [];
  const triggers = options.triggers ?? createMatchingTriggers();

  const fetchImpl: FetchLike = async (input, init) => {
    let url: string;
    if (typeof input === 'string') {
      url = input;
    } else if (input instanceof URL) {
      url = input.href;
    } else {
      url = input.url;
    }
    const method = (init?.method ?? 'GET').toUpperCase();
    requests.push({ method, url });
    expect(method).toBe('GET');

    const pathname = new URL(url).pathname.replace(/^\/client\/v4/, '');

    if (options.rawResponses?.[pathname]) {
      return options.rawResponses[pathname]();
    }

    if (pathname === '/accounts') {
      return cfOk([{ id: ACCOUNT_ID, name: 'SCC Test Account' }]);
    }

    if (pathname === `/accounts/${ACCOUNT_ID}/workers/workers/scc`) {
      return cfOk({
        id: WORKER_ID,
        name: 'scc',
        subdomain: { previews_enabled: true },
        previews_base_config: {
          env: makeEnvRecord({
            secrets: options.baseSecrets ?? MATCHING_PREVIEW_SECRETS,
            plainVars: options.baseVars ?? MATCHING_PREVIEW_VARS,
            doBindings: options.baseDoBindings ?? DO_BINDINGS,
            flagshipAppId: options.baseFlagshipAppId ?? PREVIEW_APP_ID,
          }),
          observability: {
            enabled: options.baseObservabilityEnabled ?? false,
          },
        },
      });
    }

    if (pathname === `/accounts/${ACCOUNT_ID}/workers/scripts/scc/settings`) {
      return cfOk({
        bindings: makeBindingsArray({
          secrets: options.prodSecrets ?? MATCHING_PROD_SECRETS,
          plainVars: options.prodVars ?? MATCHING_PROD_VARS,
          flagshipAppId: options.prodFlagshipAppId ?? PROD_APP_ID,
        }),
        observability: {
          enabled: true,
          traces: { enabled: options.prodTracesEnabled ?? false },
        },
      });
    }

    if (
      pathname.startsWith(
        `/accounts/${ACCOUNT_ID}/workers/workers/scc/previews/`,
      )
    ) {
      if (options.namedPreviewNotFound) {
        return jsonResponse(
          {
            success: false,
            errors: [
              {
                code: options.namedPreviewNotFound.code ?? 10025,
                message: 'Preview not found',
              },
            ],
            result: null,
          },
          options.namedPreviewNotFound.status,
        );
      }
      return cfOk({
        env: makeEnvRecord({
          secrets: options.namedPreviewSecrets ?? MATCHING_PREVIEW_SECRETS,
          plainVars: options.namedPreviewVars ?? MATCHING_PREVIEW_VARS,
          flagshipAppId: options.baseFlagshipAppId ?? PREVIEW_APP_ID,
        }),
        observability: {
          enabled: options.namedPreviewObservabilityEnabled ?? false,
        },
      });
    }

    if (
      pathname ===
      `/accounts/${ACCOUNT_ID}/builds/workers/${WORKER_ID}/triggers`
    ) {
      if (options.triggersRawBody !== undefined) {
        return new Response(options.triggersRawBody, {
          status: options.triggersStatus ?? 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (options.triggersStatus && options.triggersStatus >= 400) {
        return jsonResponse(
          {
            success: false,
            errors: [{ code: 10000, message: 'Authentication error' }],
            result: null,
          },
          options.triggersStatus,
        );
      }
      return cfOk(
        triggers.map((t) => ({
          trigger_uuid: t.trigger_uuid,
          trigger_name: t.trigger_name,
          branch_includes: t.branch_includes,
          branch_excludes: t.branch_excludes,
          path_includes: t.path_includes,
          path_excludes: t.path_excludes,
          deploy_command: t.deploy_command,
          deleted_on: t.deleted_on ?? null,
        })),
      );
    }

    const envMatch =
      /^\/accounts\/[^/]+\/builds\/triggers\/([^/]+)\/environment_variables$/.exec(
        pathname,
      );
    if (envMatch) {
      const trigger = triggers.find((t) => t.trigger_uuid === envMatch[1]);
      if (!trigger || trigger.bunVersion === null) {
        return cfOk({});
      }
      return cfOk({
        BUN_VERSION: {
          is_secret: trigger.bunVersionIsSecret ?? false,
          value: trigger.bunVersionIsSecret ? null : trigger.bunVersion,
        },
        OPENAI_API_KEY: {
          is_secret: true,
          value: null,
        },
      });
    }

    if (
      pathname === `/accounts/${ACCOUNT_ID}/flagship/apps/${PROD_APP_ID}/flags`
    ) {
      return cfOk(
        options.prodFlags ?? [
          {
            key: 'jobSearchDemo',
            default_variation: 'off',
            variations: { on: true, off: false },
          },
        ],
      );
    }

    if (
      pathname ===
      `/accounts/${ACCOUNT_ID}/flagship/apps/${PREVIEW_APP_ID}/flags`
    ) {
      return cfOk(
        options.previewFlags ?? [
          {
            key: 'jobSearchDemo',
            default_variation: 'on',
            variations: { on: true, off: false },
          },
        ],
      );
    }

    throw new Error(`Unexpected mock request: ${method} ${url}`);
  };

  return { fetchImpl, requests };
}

function assertReadOnlyWranglerCalls(calls: readonly CommandRequest[]): void {
  for (const call of calls) {
    if (!call.command.endsWith('wrangler')) continue;
    const isReadOnly =
      (call.args[0] === 'whoami' && call.args.includes('--json')) ||
      call.args.includes('list');
    expect(
      isReadOnly,
      `Expected read-only wrangler command, got: ${call.args.join(' ')}`,
    ).toBe(true);
    expect(call.args).not.toContain('put');
    expect(call.args).not.toContain('bulk');
    expect(call.args).not.toContain('delete');
    expect(call.args).not.toContain('set');
    expect(call.args).not.toContain('create');
  }
}

function assertNoLeakedSecrets(output: string): void {
  expect(output).not.toContain(API_TOKEN);
  expect(output).not.toContain(SECRET_VALUE_SENTINEL);
  expect(output).not.toContain(TURNSTILE_SITE_SENTINEL);
}

describe('runbook policy sync', () => {
  test('RUNBOOK_POLICY matches docs/runbooks/worker-previews.md, package.json, wrangler.jsonc, and TARGET_ALLOWLIST', () => {
    const runbook = readFileSync(
      join(ROOT, 'docs', 'runbooks', 'worker-previews.md'),
      'utf8',
    );
    const pkg = JSON.parse(
      readFileSync(join(ROOT, 'package.json'), 'utf8'),
    ) as { packageManager?: string };
    const bunVersion = parseBunVersionFromPackageManager(pkg.packageManager);
    const wrangler = unstable_readConfig({
      config: join(ROOT, 'wrangler.jsonc'),
    });
    const previewAppId = wrangler.previews?.flagship?.[0]?.app_id;

    expect(runbook).toContain(RUNBOOK_POLICY.previewDeployCommand);
    for (const pattern of RUNBOOK_POLICY.previewBranchIncludes) {
      expect(runbook).toContain(`\`${pattern}\``);
    }
    for (const pattern of RUNBOOK_POLICY.watchPathExcludes) {
      expect(runbook).toContain(`\`${pattern}\``);
    }
    expect(bunVersion).toBeDefined();
    expect(runbook).toContain(bunVersion ?? '');
    expect(previewAppId).toBeDefined();
    expect(runbook).toContain(previewAppId ?? '');

    expect(
      [
        ...RUNBOOK_POLICY.preview.requiredSecrets,
        ...RUNBOOK_POLICY.preview.optionalSecrets,
      ].sort(),
    ).toEqual([...TARGET_ALLOWLIST.preview].sort());
    expect(
      [
        ...RUNBOOK_POLICY.production.requiredSecrets,
        ...RUNBOOK_POLICY.production.optionalSecrets,
      ].sort(),
    ).toEqual([...TARGET_ALLOWLIST.production].sort());
  });

  test('GLOSSARY.md defines Previews Base directly beside Worker Preview', () => {
    const glossary = readFileSync(join(ROOT, 'GLOSSARY.md'), 'utf8');
    const workerPreviewIndex = glossary.indexOf('### Worker Preview');
    const previewsBaseIndex = glossary.indexOf('### Previews Base');
    expect(workerPreviewIndex).toBeGreaterThan(-1);
    expect(previewsBaseIndex).toBeGreaterThan(workerPreviewIndex);
  });
});

describe('Workers Builds wildcard and watch-path matching', () => {
  test('* matches zero or more characters including /', () => {
    expect(matchesWorkersBuildPattern('preview/*', 'preview/smoke-check')).toBe(
      true,
    );
    expect(
      matchesWorkersBuildPattern('preview/*', 'preview/team/feature-1'),
    ).toBe(true);
    expect(
      matchesWorkersBuildPattern('docs/*', 'docs/runbooks/a.md', {
        isPath: true,
      }),
    ).toBe(true);
    expect(
      matchesWorkersBuildPattern('*.md', 'docs/runbooks/a.md', {
        isPath: true,
      }),
    ).toBe(true);
  });

  test('excludes apply before includes', () => {
    expect(matchesBranchFilter('feat/411', ['*'], ['main'])).toBe(true);
    expect(matchesBranchFilter('main', ['*'], ['main'])).toBe(false);
    expect(
      matchesBranchFilter('preview/smoke', ['preview/*', 'rollout/*'], []),
    ).toBe(true);
    expect(
      matchesBranchFilter('feat/411', ['preview/*', 'rollout/*'], []),
    ).toBe(false);

    expect(
      evaluatePathFilter({
        paths: ['docs/runbooks/worker-previews.md', 'README.md'],
        ignorePaths: false,
        pathIncludes: ['*'],
        pathExcludes: [...RUNBOOK_POLICY.watchPathExcludes],
      }).matched,
    ).toBe(false);

    expect(
      evaluatePathFilter({
        paths: ['docs/runbooks/worker-previews.md', 'worker/index.ts'],
        ignorePaths: false,
        pathIncludes: ['*'],
        pathExcludes: [...RUNBOOK_POLICY.watchPathExcludes],
      }).matched,
    ).toBe(true);
  });

  test('handles 0 files, 3000+ files, 20+ commits, and --ignore-paths bypasses', () => {
    expect(
      evaluatePathFilter({
        paths: [],
        ignorePaths: false,
        pathIncludes: ['*'],
        pathExcludes: ['*.md'],
      }),
    ).toMatchObject({ matched: true, bypassed: true });

    expect(
      evaluatePathFilter({
        paths: Array.from({ length: 3000 }, (_, i) => `docs/file-${i}.md`),
        ignorePaths: false,
        pathIncludes: ['*'],
        pathExcludes: ['docs/*'],
      }),
    ).toMatchObject({ matched: true, bypassed: true });

    expect(
      evaluatePathFilter({
        paths: ['README.md'],
        commitCount: 20,
        ignorePaths: false,
        pathIncludes: ['*'],
        pathExcludes: ['*.md'],
      }),
    ).toMatchObject({ matched: true, bypassed: true });

    expect(
      evaluatePathFilter({
        paths: ['README.md'],
        ignorePaths: true,
        pathIncludes: ['*'],
        pathExcludes: ['*.md'],
      }),
    ).toMatchObject({ matched: true, bypassed: true });
  });
});

describe('parsePreviewCheckArgs', () => {
  test('parses repeatable --paths and all flags', () => {
    expect(
      parsePreviewCheckArgs([
        '--branch',
        'preview/smoke',
        '--preview-name',
        'smoke',
        '--base',
        'main',
        '--paths',
        'worker/index.ts, README.md',
        '--paths',
        'worker/index.ts,app/main.tsx',
        '--ignore-paths',
        '--local-only',
        '--json',
      ]),
    ).toEqual({
      branch: 'preview/smoke',
      previewName: 'smoke',
      base: 'main',
      paths: ['worker/index.ts', 'README.md', 'app/main.tsx'],
      ignorePaths: true,
      localOnly: true,
      json: true,
      help: false,
    });
  });

  test('rejects unknown flags and missing values', () => {
    expect(() => parsePreviewCheckArgs(['--wat'])).toThrow(/Unknown flag/);
    expect(() => parsePreviewCheckArgs(['--branch'])).toThrow(
      /--branch requires a value/,
    );
  });
});

describe('runPreviewCheck', () => {
  test('passes cleanly (exit 0) for matching opt-in preview branch with separated scopes and zero leaked secrets', async () => {
    const dir = createFixtureProject();
    const { fetchImpl, requests } = createMockFetch();
    const report = await runPreviewCheck({
      directory: dir,
      processEnvironment: {},
      apiToken: API_TOKEN,
      branch: 'preview/smoke-check',
      paths: ['worker/index.ts'],
      fetchImpl,
      runCommand: () => {
        throw new Error(
          'git/wrangler should not run when branch & paths passed',
        );
      },
    });

    expect(report.exitCode).toBe(0);
    expect(report.status).toBe('ok');
    expect(report.prePushPrediction.verdict).toBe('WILL BUILD');
    expect(report.scopes.production.status).toBe('ok');
    expect(report.scopes.previewsBase.status).toBe('ok');
    expect(report.scopes.namedPreview?.status).toBe('ok');
    expect(report.featureFlags.status).toBe('ok');
    expect(report.featureFlags.flags).toEqual([
      { name: 'jobSearchDemo', production: 'off', preview: 'on' },
    ]);
    expect(requests.length).toBeGreaterThan(0);

    const text = formatPreviewCheckReport(report);
    const json = JSON.stringify(report);
    expect(text).toContain('Production [OK]:');
    expect(text).toContain('Previews Base [OK]:');
    expect(text).toContain('Named Preview (preview/smoke-check) [OK]:');
    expect(text).toContain('enabled on preview: jobSearchDemo');
    assertNoLeakedSecrets(text);
    assertNoLeakedSecrets(json);
  });

  test('does not require Named Preview when checking main without --preview-name', async () => {
    const dir = createFixtureProject();
    const { fetchImpl } = createMockFetch();
    const report = await runPreviewCheck({
      directory: dir,
      processEnvironment: {},
      apiToken: API_TOKEN,
      branch: 'main',
      paths: ['worker/index.ts'],
      fetchImpl,
    });

    expect(report.exitCode).toBe(0);
    expect(report.previewName).toBeNull();
    expect(report.scopes.namedPreview).toBeNull();
    expect(formatPreviewCheckReport(report)).toContain('Not requested');
  });

  test('detects drifted triggers: wildcard branch filter matching feature branch, missing watch-path excludes, stale BUN_VERSION, and legacy deploy command', async () => {
    const dir = createFixtureProject();
    const { fetchImpl } = createMockFetch({
      triggers: [
        {
          trigger_uuid: 'trig-prod',
          trigger_name: 'Production',
          branch_includes: ['main'],
          branch_excludes: [],
          path_includes: ['*'],
          path_excludes: ['docs/*'],
          deploy_command: 'npx wrangler deploy',
          bunVersion: '1.4.3',
        },
        {
          trigger_uuid: 'trig-preview',
          trigger_name: 'Non-production',
          branch_includes: ['*'],
          branch_excludes: ['main'],
          path_includes: ['*'],
          path_excludes: [],
          deploy_command: 'bunx wrangler versions upload',
          bunVersion: '1.4.3',
        },
      ],
    });

    const report = await runPreviewCheck({
      directory: dir,
      processEnvironment: {},
      apiToken: API_TOKEN,
      branch: 'feat/411-repro',
      paths: ['worker/index.ts'],
      fetchImpl,
    });

    expect(report.exitCode).toBe(1);
    expect(report.prePushPrediction.verdict).toBe('WILL BUILD');
    const summary = formatPreviewCheckReport(report);
    expect(summary).toContain('matches feature branch');
    expect(summary).toContain('Missing watch-path excludes');
    expect(summary).toContain('Expected BUN_VERSION=1.5.0, got 1.4.3');
    expect(summary).toContain('bunx wrangler versions upload');
    assertNoLeakedSecrets(summary);
  });

  test('detects local and remote isolation drift (shared DO script_name, shared Flagship app_id, preview observability, production traces)', async () => {
    const dir = createFixtureProject({
      previewDoBindings: DO_BINDINGS.map((b, i) =>
        i === 0 ? { ...b, script_name: 'scc' } : b,
      ),
      previewFlagshipAppId: PROD_APP_ID,
      previewObservabilityEnabled: true,
      productionTracesEnabled: true,
    });
    const { fetchImpl } = createMockFetch({
      baseDoBindings: DO_BINDINGS.map((b, i) =>
        i === 0 ? { ...b, script_name: 'scc' } : b,
      ),
      baseFlagshipAppId: PROD_APP_ID,
      baseObservabilityEnabled: true,
      prodTracesEnabled: true,
    });

    const report = await runPreviewCheck({
      directory: dir,
      processEnvironment: {},
      apiToken: API_TOKEN,
      branch: 'preview/isolation',
      paths: ['worker/index.ts'],
      fetchImpl,
    });

    expect(report.exitCode).toBe(1);
    const text = formatPreviewCheckReport(report);
    expect(text).toContain('shared script_name');
    expect(text).toContain('share Flagship app_id');
    expect(text).toContain('observability.enabled: false, got true');
    expect(text).toContain('observability.traces.enabled: false, got true');
  });

  test('detects forbidden preview keys, missing required secrets/vars, and half-configured pairs', async () => {
    const dir = createFixtureProject();
    const { fetchImpl } = createMockFetch({
      baseSecrets: [
        'OPENAI_API_KEY',
        'GITHUB_TOKEN',
        'RESEND_WEBHOOK_SECRET',
        'GEMINI_API_KEY',
        'EMAIL_HASH_PEPPER',
      ],
      baseVars: ['ADMIN_ORIGIN', 'USAJOBS_BASE_URL'],
      prodSecrets: [
        'OPENAI_API_KEY',
        'GITHUB_TOKEN',
        'TURNSTILE_SECRET_KEY',
        'EMAIL_HASH_PEPPER',
        'RESEND_API_KEY',
        'RESEND_WEBHOOK_SECRET',
        'USAJOBS_API_KEY',
      ],
    });

    const report = await runPreviewCheck({
      directory: dir,
      processEnvironment: {},
      apiToken: API_TOKEN,
      branch: 'preview/bad-secrets',
      paths: ['worker/index.ts'],
      fetchImpl,
    });

    expect(report.exitCode).toBe(1);
    const baseText = formatPreviewCheckReport(report);
    expect(baseText).toContain('missing required: TURNSTILE_SECRET_KEY');
    expect(baseText).toContain('GITHUB_TOKEN');
    expect(baseText).toContain('RESEND_WEBHOOK_SECRET');
    expect(baseText).toContain('GEMINI_API_KEY');
    expect(baseText).toContain('EMAIL_HASH_PEPPER set without RESEND_API_KEY');
    expect(baseText).toContain('missing required: TURNSTILE_SITE_KEY');
    expect(baseText).toContain('ADMIN_ORIGIN');
    expect(baseText).toContain('USAJOBS_BASE_URL');
    expect(baseText).toContain(
      'USAJOBS_API_KEY set without USAJOBS_USER_AGENT',
    );
    assertNoLeakedSecrets(baseText);
  });

  test('reports Named Preview extra optional Job provider keys as informational ok and forbidden/missing keys as drift', async () => {
    const dir = createFixtureProject();
    const okMock = createMockFetch({
      namedPreviewSecrets: [
        ...MATCHING_PREVIEW_SECRETS,
        'USAJOBS_API_KEY',
        'USAJOBS_USER_AGENT',
        'JSEARCH_API_KEY',
      ],
    });
    const okReport = await runPreviewCheck({
      directory: dir,
      processEnvironment: {},
      apiToken: API_TOKEN,
      branch: 'rollout/jobs',
      paths: ['worker/index.ts'],
      fetchImpl: okMock.fetchImpl,
    });
    expect(okReport.exitCode).toBe(0);
    expect(
      okReport.scopes.namedPreview?.diffFromPreviewsBase
        ?.secretsOnlyInNamedPreview,
    ).toEqual(['JSEARCH_API_KEY', 'USAJOBS_API_KEY', 'USAJOBS_USER_AGENT']);
    expect(formatPreviewCheckReport(okReport)).toContain('Informational diff:');

    const driftMock = createMockFetch({
      namedPreviewSecrets: ['OPENAI_API_KEY', 'GITHUB_TOKEN'],
    });
    const driftReport = await runPreviewCheck({
      directory: dir,
      processEnvironment: {},
      apiToken: API_TOKEN,
      branch: 'rollout/jobs',
      paths: ['worker/index.ts'],
      fetchImpl: driftMock.fetchImpl,
    });
    expect(driftReport.exitCode).toBe(1);
    expect(driftReport.scopes.namedPreview?.status).toBe('drift');
    expect(driftReport.scopes.namedPreview?.secrets.forbiddenPresent).toEqual([
      'GITHUB_TOKEN',
    ]);
  });

  test('reports HTTP 403 on Workers Builds triggers as unavailable (exit 2), naming Workers CI: Read, and UNKNOWN prediction', async () => {
    const dir = createFixtureProject();
    const { fetchImpl } = createMockFetch({ triggersStatus: 403 });
    const report = await runPreviewCheck({
      directory: dir,
      processEnvironment: {},
      apiToken: API_TOKEN,
      branch: 'feat/some-branch',
      paths: ['worker/index.ts'],
      fetchImpl,
    });

    expect(report.exitCode).toBe(2);
    expect(report.buildTriggers.status).toBe('unavailable');
    expect(report.prePushPrediction.verdict).toBe('UNKNOWN');
    expect(report.prePushPrediction.missingPermissions).toContain(
      'Workers CI: Read',
    );
    const text = formatPreviewCheckReport(report);
    expect(text).toContain('Workers CI: Read');
    expect(text).not.toContain('WILL NOT BUILD');
    assertNoLeakedSecrets(text);
  });

  test('reports uncreated Named Preview (404/10025) as unavailable (not drift, exit 2)', async () => {
    const dir = createFixtureProject();
    const { fetchImpl } = createMockFetch({
      namedPreviewNotFound: { status: 404, code: 10025 },
    });
    const report = await runPreviewCheck({
      directory: dir,
      processEnvironment: {},
      apiToken: API_TOKEN,
      branch: 'preview/not-deployed-yet',
      paths: ['worker/index.ts'],
      fetchImpl,
    });

    expect(report.exitCode).toBe(2);
    expect(report.scopes.namedPreview?.status).toBe('unavailable');
    expect(report.scopes.namedPreview?.deployed).toBe(false);
    expect(formatPreviewCheckReport(report)).toContain('not deployed yet');
  });

  test('reports malformed remote JSON as unknown (exit 2)', async () => {
    const dir = createFixtureProject();
    const { fetchImpl } = createMockFetch({
      triggersRawBody: '{not-valid-json',
    });
    const report = await runPreviewCheck({
      directory: dir,
      processEnvironment: {},
      apiToken: API_TOKEN,
      branch: 'preview/bad-json',
      paths: ['worker/index.ts'],
      fetchImpl,
    });

    expect(report.exitCode).toBe(2);
    expect(report.buildTriggers.status).toBe('unknown');
    expect(report.prePushPrediction.verdict).toBe('UNKNOWN');
  });

  test('falls back to read-only Wrangler list commands when CLOUDFLARE_API_TOKEN is absent', async () => {
    const dir = createFixtureProject();
    const calls: CommandRequest[] = [];
    const runCommand: CommandRunner = (request) => {
      calls.push(request);
      if (request.args[0] === 'secret') {
        return {
          status: 0,
          stdout: JSON.stringify(
            MATCHING_PROD_SECRETS.map((name) => ({ name })),
          ),
          stderr: '',
        };
      }
      if (request.args[0] === 'preview' && request.args[1] === 'base-config') {
        return {
          status: 0,
          stdout: JSON.stringify(
            MATCHING_PREVIEW_SECRETS.map((name) => ({ name })),
          ),
          stderr: '',
        };
      }
      if (request.args[0] === 'preview' && request.args[1] === 'secret') {
        return {
          status: 1,
          stdout: '',
          stderr: 'The Preview "preview/new" was not found.',
        };
      }
      if (request.args[0] === 'flagship') {
        return {
          status: 0,
          stdout: JSON.stringify({
            items: [
              {
                key: 'jobSearchDemo',
                default_variation: 'off',
                variations: { on: true, off: false },
              },
            ],
          }),
          stderr: '',
        };
      }
      throw new Error(
        `Unexpected command: ${request.command} ${request.args.join(' ')}`,
      );
    };

    const report = await runPreviewCheck({
      directory: dir,
      processEnvironment: { BWS_ACCESS_TOKEN: 'should-be-stripped' },
      branch: 'preview/new',
      paths: ['worker/index.ts'],
      fetchImpl: () => {
        throw new Error('fetch must not be called in wrangler-fallback mode');
      },
      runCommand,
    });

    assertReadOnlyWranglerCalls(calls);
    expect(report.mode).toBe('wrangler-fallback');
    expect(report.exitCode).toBe(2);
    expect(report.prePushPrediction.verdict).toBe('UNKNOWN');
    expect(report.buildTriggers.status).toBe('unavailable');
    expect(report.scopes.namedPreview?.status).toBe('unavailable');
    expect(report.scopes.namedPreview?.deployed).toBe(false);
    expect(report.scopes.production.secrets.status).toBe('ok');
    expect(report.scopes.previewsBase.secrets.status).toBe('ok');
    expect(report.featureFlags.status).toBe('ok');
    for (const call of calls) {
      expect(call.env.BWS_ACCESS_TOKEN).toBeUndefined();
    }
  });

  test('supports --local-only with zero fetch and zero Wrangler calls', async () => {
    const cleanDir = createFixtureProject();
    const cleanReport = await runPreviewCheck({
      directory: cleanDir,
      processEnvironment: {},
      branch: 'preview/local',
      paths: ['worker/index.ts'],
      localOnly: true,
      fetchImpl: () => {
        throw new Error('fetch must not run in --local-only');
      },
      runCommand: () => {
        throw new Error('wrangler must not run in --local-only');
      },
    });
    expect(cleanReport.mode).toBe('local-only');
    expect(cleanReport.localConfig.status).toBe('ok');
    expect(cleanReport.prePushPrediction.verdict).toBe('UNKNOWN');
    expect(cleanReport.exitCode).toBe(2);

    const driftedDir = createFixtureProject({ previewUrls: false });
    const driftedReport = await runPreviewCheck({
      directory: driftedDir,
      processEnvironment: {},
      branch: 'preview/local',
      paths: ['worker/index.ts'],
      localOnly: true,
      fetchImpl: () => {
        throw new Error('fetch must not run in --local-only');
      },
      runCommand: () => {
        throw new Error('wrangler must not run in --local-only');
      },
    });
    expect(driftedReport.localConfig.status).toBe('drift');
    expect(driftedReport.exitCode).toBe(1);
  });
});
