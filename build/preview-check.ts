import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unstable_readConfig } from 'wrangler';
import { z } from 'zod';
import { FLAG_DEFAULTS, flagNames } from '../shared/flags.ts';
import {
  type CommandRunner,
  WRANGLER_BIN,
  defaultRunCommand,
  parseWranglerSecretNames,
  redactValues,
  wranglerEnvironment,
  wranglerFlagshipListArgs,
  wranglerListArgs,
  wranglerWhoamiArgs,
} from './cloudflare.ts';
import {
  type CheckItem,
  type CheckStatus,
  type DurableObjectBindingInfo,
  type FeatureFlagsEvaluation,
  type FlagState,
  type FlagshipBindingInfo,
  type LocalWranglerSnapshot,
  type PrePushPrediction,
  type RemoteBindingsResult,
  type RemoteBuildTrigger,
  type RemoteNamesResult,
  type ScopeEvaluation,
  type TriggerBunVersionResult,
  computeExitCode,
  evaluateFeatureFlags,
  evaluateLocalConfig,
  evaluateScopeConfig,
  evaluateTriggersAgainstPolicy,
  parseBunVersionFromPackageManager,
  predictPrePushBuild,
  worstStatus,
} from './preview-policy.ts';

const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';
const MAX_FLAGSHIP_PAGES = 20;

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface ParsedPreviewCheckArgs {
  branch?: string;
  previewName?: string;
  base: string;
  paths?: string[];
  ignorePaths: boolean;
  localOnly: boolean;
  json: boolean;
  help: boolean;
}

export interface PreviewCheckOptions {
  directory: string;
  processEnvironment: Record<string, string | undefined>;
  apiToken?: string;
  accountId?: string;
  branch?: string;
  previewName?: string;
  base?: string;
  paths?: string[];
  ignorePaths?: boolean;
  localOnly?: boolean;
  fetchImpl?: FetchLike;
  runCommand?: CommandRunner;
}

export interface PreviewCheckReport {
  status: CheckStatus;
  exitCode: 0 | 1 | 2;
  mode: 'local-only' | 'api-token' | 'wrangler-fallback';
  branch: string;
  previewName: string | null;
  baseRef: string;
  changedPaths: string[] | null;
  commitCount?: number;
  pathsIgnored: boolean;
  prePushPrediction: PrePushPrediction;
  localConfig: {
    status: CheckStatus;
    checks: CheckItem[];
  };
  buildTriggers: {
    status: CheckStatus;
    checks: CheckItem[];
    triggers: RemoteBuildTrigger[] | null;
  };
  scopes: {
    production: ScopeEvaluation;
    previewsBase: ScopeEvaluation;
    namedPreview: ScopeEvaluation | null;
  };
  featureFlags: FeatureFlagsEvaluation;
}

const cfEnvelopeSchema = z.object({
  success: z.boolean(),
  errors: z
    .array(
      z.object({
        code: z.number().optional(),
        message: z.string(),
      }),
    )
    .optional(),
  result: z.unknown(),
  result_info: z
    .object({
      cursor: z.string().nullable().optional(),
    })
    .optional(),
});

const accountsSchema = z.array(
  z.object({
    id: z.string().min(1),
    name: z.string().optional(),
  }),
);

const whoamiSchema = z.object({
  accounts: z
    .array(
      z.object({
        id: z.string().min(1),
      }),
    )
    .optional(),
});

const workerResponseSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().optional(),
  subdomain: z
    .object({
      previews_enabled: z.boolean().optional(),
    })
    .optional(),
  previews_base_config: z
    .object({
      env: z.record(z.string(), z.unknown()).optional(),
      observability: z
        .object({
          enabled: z.boolean().optional(),
          traces: z
            .object({
              enabled: z.boolean().optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

const scriptSettingsSchema = z.object({
  bindings: z.array(z.record(z.string(), z.unknown())).optional(),
  observability: z
    .object({
      enabled: z.boolean().optional(),
      traces: z
        .object({
          enabled: z.boolean().optional(),
        })
        .optional(),
    })
    .optional(),
});

const previewDeploymentSchema = z.object({
  env: z.record(z.string(), z.unknown()).optional(),
  observability: z
    .object({
      enabled: z.boolean().optional(),
      traces: z
        .object({
          enabled: z.boolean().optional(),
        })
        .optional(),
    })
    .optional(),
});

const triggersSchema = z.array(
  z.object({
    trigger_uuid: z.string().min(1),
    trigger_name: z.string().optional(),
    branch_includes: z.array(z.string()).optional(),
    branch_excludes: z.array(z.string()).optional(),
    path_includes: z.array(z.string()).optional(),
    path_excludes: z.array(z.string()).optional(),
    build_command: z.string().optional(),
    deploy_command: z.string().optional(),
    deleted_on: z.string().nullable().optional(),
  }),
);

const triggerEnvVarsSchema = z.record(
  z.string(),
  z.object({
    is_secret: z.boolean(),
    value: z.string().nullable().optional(),
  }),
);

const flagshipFlagItemSchema = z.object({
  key: z.string().min(1),
  default_variation: z.string().optional(),
  defaultVariation: z.string().optional(),
  variations: z.record(z.string(), z.unknown()).optional(),
});

const flagshipFlagsArraySchema = z.array(flagshipFlagItemSchema);
const wranglerFlagshipOutputSchema = z.object({
  items: z.array(flagshipFlagItemSchema),
});

export function parsePreviewCheckArgs(
  argv: readonly string[],
): ParsedPreviewCheckArgs {
  let branch: string | undefined;
  let previewName: string | undefined;
  let base = 'origin/main';
  const collectedPaths: string[] = [];
  let pathsProvided = false;
  let ignorePaths = false;
  let localOnly = false;
  let json = false;
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--branch') {
      const value = argv[index + 1];
      index += 1;
      if (!value || value.startsWith('--')) {
        throw new Error('--branch requires a value.');
      }
      branch = value;
    } else if (arg === '--preview-name') {
      const value = argv[index + 1];
      index += 1;
      if (!value || value.startsWith('--')) {
        throw new Error('--preview-name requires a value.');
      }
      previewName = value;
    } else if (arg === '--base') {
      const value = argv[index + 1];
      index += 1;
      if (!value || value.startsWith('--')) {
        throw new Error('--base requires a value.');
      }
      base = value;
    } else if (arg === '--paths') {
      const value = argv[index + 1];
      index += 1;
      if (value === undefined || value.startsWith('--')) {
        throw new Error('--paths requires a comma-separated value.');
      }
      pathsProvided = true;
      for (const part of value.split(',')) {
        const trimmed = part.trim();
        if (trimmed.length > 0) collectedPaths.push(trimmed);
      }
    } else if (arg === '--ignore-paths') {
      ignorePaths = true;
    } else if (arg === '--local-only') {
      localOnly = true;
    } else if (arg === '--json') {
      json = true;
    } else {
      throw new Error(`Unknown flag "${arg}" for preview:check.`);
    }
  }

  return {
    branch,
    previewName,
    base,
    paths: pathsProvided ? [...new Set(collectedPaths)] : undefined,
    ignorePaths,
    localOnly,
    json,
    help,
  };
}

function toStringRecord(
  values: Record<string, unknown> | undefined,
): Record<string, string> {
  if (!values) return {};
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      typeof value === 'string' ? value : JSON.stringify(value),
    ]),
  );
}

function extractLocalFlagshipAppId(
  entries: ReadonlyArray<{ binding: string; app_id?: string }> | undefined,
): string | undefined {
  return entries?.find((entry) => entry.binding === 'FLAGS')?.app_id;
}

export function readLocalWranglerSnapshot(
  directory: string,
): LocalWranglerSnapshot {
  const packageJsonRaw = readFileSync(join(directory, 'package.json'), 'utf8');
  const packageJson = JSON.parse(packageJsonRaw) as {
    packageManager?: unknown;
  };
  const bunVersion = parseBunVersionFromPackageManager(
    packageJson.packageManager,
  );
  const config = unstable_readConfig({
    config: join(directory, 'wrangler.jsonc'),
  });

  const prodDoBindings = (config.durable_objects?.bindings ?? []).map(
    (binding) => ({
      name: binding.name,
      className: binding.class_name,
      scriptName: binding.script_name,
    }),
  );
  const previewDoBindings = (
    config.previews?.durable_objects?.bindings ?? []
  ).map((binding) => ({
    name: binding.name,
    className: binding.class_name,
    scriptName: binding.script_name,
  }));

  return {
    workerName: config.name ?? 'scc',
    bunVersion,
    previewUrls: config.preview_urls,
    productionVars: toStringRecord(config.vars),
    previewVars: toStringRecord(config.previews?.vars),
    productionDurableObjects: prodDoBindings,
    previewDurableObjects: previewDoBindings,
    productionFlagshipAppId: extractLocalFlagshipAppId(config.flagship),
    previewFlagshipAppId: extractLocalFlagshipAppId(config.previews?.flagship),
    productionObservabilityEnabled: config.observability?.enabled,
    productionTracesEnabled: config.observability?.traces?.enabled,
    previewObservabilityEnabled: config.previews?.observability?.enabled,
  };
}

function detectCurrentBranch(
  directory: string,
  processEnvironment: Record<string, string | undefined>,
  runCommand: CommandRunner,
): string | undefined {
  const result = runCommand({
    command: 'git',
    args: ['rev-parse', '--abbrev-ref', 'HEAD'],
    cwd: directory,
    env: processEnvironment,
  });

  if (result.status !== 0) return undefined;
  const branch = result.stdout.trim();
  return branch.length > 0 && branch !== 'HEAD' ? branch : undefined;
}

function detectChangedPaths(
  directory: string,
  base: string,
  processEnvironment: Record<string, string | undefined>,
  runCommand: CommandRunner,
): {
  paths: string[] | null;
  commitCount?: number;
  unavailableReason?: string;
} {
  const diffResult = runCommand({
    command: 'git',
    args: ['diff', '--name-only', `${base}...HEAD`],
    cwd: directory,
    env: processEnvironment,
  });

  if (diffResult.status !== 0) {
    const detail = (diffResult.stderr || diffResult.stdout).trim();
    return {
      paths: null,
      unavailableReason: detail
        ? `Unable to diff against ${base}: ${detail}. Re-run with --paths <csv> or --ignore-paths.`
        : `Unable to diff against ${base}. Re-run with --paths <csv> or --ignore-paths.`,
    };
  }

  const paths = diffResult.stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  let commitCount: number | undefined;
  const countResult = runCommand({
    command: 'git',
    args: ['rev-list', '--count', `${base}..HEAD`],
    cwd: directory,
    env: processEnvironment,
  });
  if (countResult.status === 0) {
    const parsed = Number.parseInt(countResult.stdout.trim(), 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      commitCount = parsed;
    }
  }

  return { paths, commitCount };
}

type CloudflareGetResult<T> =
  | { ok: true; data: T; nextCursor: string | null }
  | { ok: false; notFound: true; errorCode?: number; detail: string }
  | {
      ok: false;
      notFound: false;
      status: 'unavailable' | 'unknown';
      detail: string;
      missingPermissions?: string[];
    };

async function cloudflareGet<T>(options: {
  fetchImpl: FetchLike;
  path: string;
  apiToken: string;
  schema: z.ZodType<T>;
  missingPermissions: readonly string[];
}): Promise<CloudflareGetResult<T>> {
  let response: Response;
  try {
    response = await options.fetchImpl(
      `${CLOUDFLARE_API_BASE}${options.path}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${options.apiToken}`,
        },
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      notFound: false,
      status: 'unavailable',
      detail: redactValues(
        `Network error requesting ${options.path}: ${message}`,
        [options.apiToken],
      ),
    };
  }

  if (response.status === 401 || response.status === 403) {
    const perms = options.missingPermissions.join(' or ');
    return {
      ok: false,
      notFound: false,
      status: 'unavailable',
      missingPermissions: [...options.missingPermissions],
      detail: `HTTP ${response.status} from ${options.path}. Grant ${perms} to CLOUDFLARE_API_TOKEN.`,
    };
  }

  if (response.status === 429 || response.status >= 500) {
    return {
      ok: false,
      notFound: false,
      status: 'unavailable',
      detail: `HTTP ${response.status} from ${options.path}.`,
    };
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    if (response.status === 404) {
      return {
        ok: false,
        notFound: true,
        detail: `HTTP 404 from ${options.path}.`,
      };
    }
    return {
      ok: false,
      notFound: false,
      status: 'unknown',
      detail: `Malformed JSON response from ${options.path}.`,
    };
  }

  const envelope = cfEnvelopeSchema.safeParse(json);
  if (!envelope.success) {
    if (response.status === 404) {
      return {
        ok: false,
        notFound: true,
        detail: `HTTP 404 from ${options.path}.`,
      };
    }
    return {
      ok: false,
      notFound: false,
      status: 'unknown',
      detail: `Unexpected Cloudflare API envelope from ${options.path}.`,
    };
  }

  if (!envelope.data.success || response.status === 404) {
    const firstError = envelope.data.errors?.[0];
    const errorCode = firstError?.code;
    if (response.status === 404 || errorCode === 10025 || errorCode === 10222) {
      return {
        ok: false,
        notFound: true,
        errorCode,
        detail: redactValues(
          firstError?.message ?? `Not found: ${options.path}`,
          [options.apiToken],
        ),
      };
    }
    return {
      ok: false,
      notFound: false,
      status: 'unknown',
      detail: redactValues(
        firstError?.message ??
          `Cloudflare API returned success=false for ${options.path}.`,
        [options.apiToken],
      ),
    };
  }

  const parsed = options.schema.safeParse(envelope.data.result);
  if (!parsed.success) {
    return {
      ok: false,
      notFound: false,
      status: 'unknown',
      detail: `Unexpected payload shape from ${options.path}.`,
    };
  }

  return {
    ok: true,
    data: parsed.data,
    nextCursor: envelope.data.result_info?.cursor ?? null,
  };
}

interface NormalizedEnvBindings {
  secretNames: string[];
  plainVarNames: string[];
  durableObjects: DurableObjectBindingInfo[];
  flagshipBindings: FlagshipBindingInfo[];
}

function normalizeEnvRecord(
  env: Record<string, unknown> | undefined,
): NormalizedEnvBindings {
  const secretNames: string[] = [];
  const plainVarNames: string[] = [];
  const durableObjects: DurableObjectBindingInfo[] = [];
  const flagshipBindings: FlagshipBindingInfo[] = [];

  for (const [name, raw] of Object.entries(env ?? {})) {
    if (!raw || typeof raw !== 'object') continue;
    const binding = raw as Record<string, unknown>;
    const type = typeof binding.type === 'string' ? binding.type : '';

    if (type === 'secret_text') {
      secretNames.push(name);
    } else if (type === 'plain_text' || type === 'json') {
      plainVarNames.push(name);
    } else if (type === 'durable_object_namespace') {
      durableObjects.push({
        name,
        className:
          typeof binding.class_name === 'string'
            ? binding.class_name
            : undefined,
        scriptName:
          typeof binding.script_name === 'string'
            ? binding.script_name
            : undefined,
      });
    } else if (type === 'flagship') {
      flagshipBindings.push({
        name,
        appId: typeof binding.app_id === 'string' ? binding.app_id : undefined,
      });
    }
  }

  return {
    secretNames: secretNames.sort(),
    plainVarNames: plainVarNames.sort(),
    durableObjects,
    flagshipBindings,
  };
}

function normalizeBindingsArray(
  bindings: ReadonlyArray<Record<string, unknown>> | undefined,
): NormalizedEnvBindings {
  const secretNames: string[] = [];
  const plainVarNames: string[] = [];
  const durableObjects: DurableObjectBindingInfo[] = [];
  const flagshipBindings: FlagshipBindingInfo[] = [];

  for (const binding of bindings ?? []) {
    const name = typeof binding.name === 'string' ? binding.name : '';
    if (!name) continue;
    const type = typeof binding.type === 'string' ? binding.type : '';

    if (type === 'secret_text') {
      secretNames.push(name);
    } else if (type === 'plain_text' || type === 'json') {
      plainVarNames.push(name);
    } else if (type === 'durable_object_namespace') {
      durableObjects.push({
        name,
        className:
          typeof binding.class_name === 'string'
            ? binding.class_name
            : undefined,
        scriptName:
          typeof binding.script_name === 'string'
            ? binding.script_name
            : undefined,
      });
    } else if (type === 'flagship') {
      flagshipBindings.push({
        name,
        appId: typeof binding.app_id === 'string' ? binding.app_id : undefined,
      });
    }
  }

  return {
    secretNames: secretNames.sort(),
    plainVarNames: plainVarNames.sort(),
    durableObjects,
    flagshipBindings,
  };
}

function resolveFlagStates(
  items: ReadonlyArray<z.infer<typeof flagshipFlagItemSchema>>,
): Record<string, FlagState> {
  const byKey = new Map(items.map((item) => [item.key, item]));
  const result: Record<string, FlagState> = {};

  for (const name of flagNames(FLAG_DEFAULTS)) {
    const item = byKey.get(name);
    if (!item) {
      result[name] = 'not created';
      continue;
    }
    const defaultVar = item.default_variation ?? item.defaultVariation;
    if (!defaultVar || !item.variations) {
      result[name] = 'unknown';
      continue;
    }
    const value = item.variations[defaultVar];
    if (value === true) result[name] = 'on';
    else if (value === false) result[name] = 'off';
    else result[name] = 'unknown';
  }

  return result;
}

function classifyWranglerFailure(detail: string): {
  status: 'unavailable' | 'unknown';
  notFound: boolean;
  missingPermissions?: string[];
} {
  const lower = detail.toLowerCase();
  if (
    lower.includes('was not found') ||
    lower.includes('currently no deployments') ||
    lower.includes('10025') ||
    lower.includes('10222')
  ) {
    return { status: 'unavailable', notFound: true };
  }

  if (
    lower.includes('not authenticated') ||
    lower.includes('please run `wrangler login`') ||
    lower.includes('authentication error') ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden') ||
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('permission') ||
    lower.includes('fetch failed') ||
    lower.includes('enotfound') ||
    lower.includes('econnrefused')
  ) {
    return {
      status: 'unavailable',
      notFound: false,
      missingPermissions: ['Workers Scripts: Read'],
    };
  }

  return { status: 'unknown', notFound: false };
}

function discoverAccountIdViaWrangler(options: {
  directory: string;
  env: Record<string, string | undefined>;
  runCommand: CommandRunner;
}): string | undefined {
  const result = options.runCommand({
    command: WRANGLER_BIN,
    args: wranglerWhoamiArgs(),
    cwd: options.directory,
    env: options.env,
  });
  if (result.status !== 0) return undefined;
  try {
    const parsed = whoamiSchema.safeParse(JSON.parse(result.stdout));
    if (!parsed.success) return undefined;
    return parsed.data.accounts?.[0]?.id;
  } catch {
    return undefined;
  }
}

async function fetchFlagshipFlagsViaApi(options: {
  fetchImpl: FetchLike;
  accountId: string;
  appId: string;
  apiToken: string;
}): Promise<{
  status: CheckStatus;
  flags?: Record<string, FlagState>;
  detail?: string;
  missingPermissions?: string[];
}> {
  const allItems: Array<z.infer<typeof flagshipFlagItemSchema>> = [];
  let cursor: string | null = null;

  for (let page = 0; page < MAX_FLAGSHIP_PAGES; page += 1) {
    const query: string = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const res: CloudflareGetResult<
      Array<z.infer<typeof flagshipFlagItemSchema>>
    > = await cloudflareGet({
      fetchImpl: options.fetchImpl,
      path: `/accounts/${encodeURIComponent(options.accountId)}/flagship/apps/${encodeURIComponent(options.appId)}/flags${query}`,
      apiToken: options.apiToken,
      schema: flagshipFlagsArraySchema,
      missingPermissions: ['Flagship: Read', 'Workers Scripts: Read'],
    });
    if (!res.ok) {
      return {
        status: res.notFound ? 'unavailable' : res.status,
        detail: res.detail,
        ...(!res.notFound && res.missingPermissions
          ? { missingPermissions: res.missingPermissions }
          : {}),
      };
    }
    allItems.push(...res.data);
    cursor = res.nextCursor;
    if (!cursor) break;
  }

  return { status: 'ok', flags: resolveFlagStates(allItems) };
}

function fetchSecretsViaWrangler(options: {
  target: 'production' | 'preview';
  previewName?: string;
  directory: string;
  env: Record<string, string | undefined>;
  runCommand: CommandRunner;
}): RemoteNamesResult & { notDeployedReason?: string } {
  const result = options.runCommand({
    command: WRANGLER_BIN,
    args: wranglerListArgs(options.target, options.previewName),
    cwd: options.directory,
    env: options.env,
  });

  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout).trim();
    const classified = classifyWranglerFailure(detail);
    if (classified.notFound && options.previewName) {
      return {
        status: 'unavailable',
        notDeployedReason: `Named Preview "${options.previewName}" is not deployed yet.`,
        detail,
      };
    }
    return {
      status: classified.status,
      detail: detail || `wrangler secret list exited with ${result.status}.`,
      ...(classified.missingPermissions
        ? { missingPermissions: classified.missingPermissions }
        : {}),
    };
  }

  try {
    const names = parseWranglerSecretNames(result.stdout);
    return { status: 'ok', names };
  } catch (error) {
    return {
      status: 'unknown',
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

function fetchFlagshipFlagsViaWrangler(options: {
  appId: string;
  directory: string;
  env: Record<string, string | undefined>;
  runCommand: CommandRunner;
}): {
  status: CheckStatus;
  flags?: Record<string, FlagState>;
  detail?: string;
  missingPermissions?: string[];
} {
  const result = options.runCommand({
    command: WRANGLER_BIN,
    args: wranglerFlagshipListArgs(options.appId),
    cwd: options.directory,
    env: options.env,
  });

  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout).trim();
    const classified = classifyWranglerFailure(detail);
    return {
      status: classified.status,
      detail:
        detail || `wrangler flagship flags list exited with ${result.status}.`,
      ...(classified.missingPermissions
        ? { missingPermissions: ['Flagship: Read'] }
        : {}),
    };
  }

  try {
    const parsed = wranglerFlagshipOutputSchema.safeParse(
      JSON.parse(result.stdout),
    );
    if (!parsed.success) {
      return {
        status: 'unknown',
        detail:
          'wrangler flagship flags list returned an unexpected JSON shape.',
      };
    }
    return { status: 'ok', flags: resolveFlagStates(parsed.data.items) };
  } catch (error) {
    return {
      status: 'unknown',
      detail: `wrangler flagship flags list did not return valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function scrubReportSecrets(
  report: PreviewCheckReport,
  secrets: readonly string[],
): PreviewCheckReport {
  const active = secrets.filter((value) => value.length >= 3);
  if (active.length === 0) return report;
  const serialized = JSON.stringify(report);
  const scrubbed = redactValues(serialized, active);
  return JSON.parse(scrubbed) as PreviewCheckReport;
}

export async function runPreviewCheck(
  options: PreviewCheckOptions,
): Promise<PreviewCheckReport> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const local = readLocalWranglerSnapshot(options.directory);
  const localChecks = evaluateLocalConfig(local);
  const baseRef = options.base ?? 'origin/main';
  const ignorePaths = options.ignorePaths === true;
  const apiToken = options.apiToken?.trim() || undefined;
  const mode: PreviewCheckReport['mode'] = options.localOnly
    ? 'local-only'
    : apiToken
      ? 'api-token'
      : 'wrangler-fallback';

  const branch =
    options.branch ??
    detectCurrentBranch(
      options.directory,
      options.processEnvironment,
      runCommand,
    ) ??
    'HEAD';

  const previewName =
    options.previewName ??
    (branch !== 'main' && branch !== 'HEAD' ? branch : null);

  let changedPaths: string[] | null = null;
  let commitCount: number | undefined;
  let pathsUnavailableReason: string | undefined;

  if (options.paths !== undefined) {
    changedPaths = options.paths;
  } else if (!ignorePaths) {
    const detected = detectChangedPaths(
      options.directory,
      baseRef,
      options.processEnvironment,
      runCommand,
    );
    changedPaths = detected.paths;
    commitCount = detected.commitCount;
    pathsUnavailableReason = detected.unavailableReason;
  }

  const cfEnv = wranglerEnvironment(options.processEnvironment);

  let triggers: RemoteBuildTrigger[] | null = null;
  let triggerChecks: CheckItem[] = [];
  let triggerUnavailableReason: string | undefined;
  let triggerUnavailableStatus: 'unavailable' | 'unknown' = 'unavailable';
  let triggerMissingPermissions: string[] = [];

  let productionScope: ScopeEvaluation;
  let previewsBaseScope: ScopeEvaluation;
  let namedPreviewScope: ScopeEvaluation | null = null;
  let featureFlags: FeatureFlagsEvaluation;

  if (mode === 'local-only') {
    triggerUnavailableReason =
      'Remote Workers Builds triggers were not queried (--local-only).';
    triggerMissingPermissions = ['Workers CI: Read'];
    triggerChecks = [
      {
        id: 'triggers.remote',
        label: 'Workers Builds triggers',
        status: 'unavailable',
        detail: triggerUnavailableReason,
        missingPermissions: triggerMissingPermissions,
      },
    ];

    const localOnlyRemote: RemoteNamesResult = {
      status: 'unavailable',
      detail: 'Skipped remote inspection (--local-only).',
    };
    productionScope = evaluateScopeConfig({
      scope: 'production',
      local,
      remoteSecrets: localOnlyRemote,
      remotePlainVars: localOnlyRemote,
    });
    previewsBaseScope = evaluateScopeConfig({
      scope: 'previewsBase',
      local,
      remoteSecrets: localOnlyRemote,
      remotePlainVars: localOnlyRemote,
    });
    if (previewName) {
      namedPreviewScope = evaluateScopeConfig({
        scope: 'namedPreview',
        local,
        remoteSecrets: localOnlyRemote,
        remotePlainVars: localOnlyRemote,
      });
    }
    featureFlags = evaluateFeatureFlags({
      productionAppId: local.productionFlagshipAppId,
      previewAppId: local.previewFlagshipAppId,
      productionFlags: {
        status: 'unavailable',
        detail: 'Skipped remote Flagship inspection (--local-only).',
      },
      previewFlags: {
        status: 'unavailable',
        detail: 'Skipped remote Flagship inspection (--local-only).',
      },
    });
  } else if (mode === 'wrangler-fallback') {
    triggerUnavailableReason =
      'CLOUDFLARE_API_TOKEN is not set; Wrangler default OAuth login lacks Workers CI: Read to inspect Workers Builds triggers.';
    triggerMissingPermissions = ['Workers CI: Read'];
    triggerChecks = [
      {
        id: 'triggers.remote',
        label: 'Workers Builds triggers',
        status: 'unavailable',
        detail: triggerUnavailableReason,
        missingPermissions: triggerMissingPermissions,
      },
    ];

    const missingApiTokenVars: RemoteNamesResult = {
      status: 'unavailable',
      detail:
        'Plain-text variable names require CLOUDFLARE_API_TOKEN (Workers Scripts: Read or Workers Metadata Read-Only).',
      missingPermissions: [
        'Workers Scripts: Read',
        'Workers Metadata Read-Only',
      ],
    };
    const missingApiTokenBindings: RemoteBindingsResult = {
      status: 'unavailable',
      detail:
        'Remote bindings and observability require CLOUDFLARE_API_TOKEN (Workers Scripts: Read or Workers Metadata Read-Only).',
      missingPermissions: [
        'Workers Scripts: Read',
        'Workers Metadata Read-Only',
      ],
    };

    const prodSecrets = fetchSecretsViaWrangler({
      target: 'production',
      directory: options.directory,
      env: cfEnv,
      runCommand,
    });
    const baseSecrets = fetchSecretsViaWrangler({
      target: 'preview',
      directory: options.directory,
      env: cfEnv,
      runCommand,
    });

    productionScope = evaluateScopeConfig({
      scope: 'production',
      local,
      remoteSecrets: prodSecrets,
      remotePlainVars: missingApiTokenVars,
      remoteBindings: missingApiTokenBindings,
    });
    previewsBaseScope = evaluateScopeConfig({
      scope: 'previewsBase',
      local,
      remoteSecrets: baseSecrets,
      remotePlainVars: missingApiTokenVars,
      remoteBindings: missingApiTokenBindings,
    });

    if (previewName) {
      const namedSecrets = fetchSecretsViaWrangler({
        target: 'preview',
        previewName,
        directory: options.directory,
        env: cfEnv,
        runCommand,
      });
      namedPreviewScope = evaluateScopeConfig({
        scope: 'namedPreview',
        local,
        remoteSecrets: namedSecrets,
        remotePlainVars: missingApiTokenVars,
        remoteBindings: missingApiTokenBindings,
        notDeployedReason: namedSecrets.notDeployedReason,
        previewsBaseSnapshot:
          baseSecrets.status === 'ok'
            ? { secretNames: baseSecrets.names }
            : undefined,
      });
    }

    const prodFlags = local.productionFlagshipAppId
      ? fetchFlagshipFlagsViaWrangler({
          appId: local.productionFlagshipAppId,
          directory: options.directory,
          env: cfEnv,
          runCommand,
        })
      : {
          status: 'unavailable' as const,
          detail: 'No production Flagship app_id in wrangler.jsonc.',
        };
    const prevFlags = local.previewFlagshipAppId
      ? fetchFlagshipFlagsViaWrangler({
          appId: local.previewFlagshipAppId,
          directory: options.directory,
          env: cfEnv,
          runCommand,
        })
      : {
          status: 'unavailable' as const,
          detail: 'No preview Flagship app_id in wrangler.jsonc.',
        };

    featureFlags = evaluateFeatureFlags({
      productionAppId: local.productionFlagshipAppId,
      previewAppId: local.previewFlagshipAppId,
      productionFlags: prodFlags,
      previewFlags: prevFlags,
    });
  } else {
    // api-token mode (strictly GET requests)
    const token = apiToken ?? '';
    let accountId = options.accountId?.trim() || undefined;
    let accountError:
      | {
          status: 'unavailable' | 'unknown';
          detail: string;
          missingPermissions?: string[];
        }
      | undefined;

    if (!accountId) {
      const accountsRes = await cloudflareGet({
        fetchImpl,
        path: '/accounts',
        apiToken: token,
        schema: accountsSchema,
        missingPermissions: ['Account Settings: Read'],
      });
      if (accountsRes.ok) {
        accountId = accountsRes.data[0]?.id;
        if (!accountId) {
          accountError = {
            status: 'unavailable',
            detail: 'No Cloudflare accounts visible to CLOUDFLARE_API_TOKEN.',
          };
        }
      } else {
        const whoamiId = discoverAccountIdViaWrangler({
          directory: options.directory,
          env: cfEnv,
          runCommand,
        });
        if (whoamiId) {
          accountId = whoamiId;
        } else {
          accountError = {
            status: accountsRes.notFound ? 'unavailable' : accountsRes.status,
            detail: accountsRes.detail,
            ...(!accountsRes.notFound && accountsRes.missingPermissions
              ? { missingPermissions: accountsRes.missingPermissions }
              : {}),
          };
        }
      }
    }

    if (!accountId) {
      const err = accountError ?? {
        status: 'unavailable' as const,
        detail:
          'Could not determine Cloudflare account ID. Pass CLOUDFLARE_ACCOUNT_ID.',
      };
      triggerUnavailableStatus = err.status;
      triggerUnavailableReason = err.detail;
      triggerMissingPermissions = err.missingPermissions ?? [];
      triggerChecks = [
        {
          id: 'triggers.account',
          label: 'Workers Builds triggers',
          status: err.status,
          detail: err.detail,
          ...(err.missingPermissions
            ? { missingPermissions: err.missingPermissions }
            : {}),
        },
      ];
      const remoteErr: RemoteNamesResult = {
        status: err.status,
        detail: err.detail,
        missingPermissions: err.missingPermissions,
      };
      productionScope = evaluateScopeConfig({
        scope: 'production',
        local,
        remoteSecrets: remoteErr,
        remotePlainVars: remoteErr,
      });
      previewsBaseScope = evaluateScopeConfig({
        scope: 'previewsBase',
        local,
        remoteSecrets: remoteErr,
        remotePlainVars: remoteErr,
      });
      if (previewName) {
        namedPreviewScope = evaluateScopeConfig({
          scope: 'namedPreview',
          local,
          remoteSecrets: remoteErr,
          remotePlainVars: remoteErr,
        });
      }
      featureFlags = evaluateFeatureFlags({
        productionAppId: local.productionFlagshipAppId,
        previewAppId: local.previewFlagshipAppId,
        productionFlags: remoteErr,
        previewFlags: remoteErr,
      });
    } else {
      const encodedAccount = encodeURIComponent(accountId);
      const encodedWorker = encodeURIComponent(local.workerName);

      // 1. Worker + Previews Base
      const workerRes = await cloudflareGet({
        fetchImpl,
        path: `/accounts/${encodedAccount}/workers/workers/${encodedWorker}`,
        apiToken: token,
        schema: workerResponseSchema,
        missingPermissions: [
          'Workers Scripts: Read',
          'Workers Metadata Read-Only',
        ],
      });

      const workerId = workerRes.ok ? workerRes.data.id : undefined;
      let baseSnapshotForDiff:
        | { secretNames?: string[]; plainVarNames?: string[] }
        | undefined;

      if (!workerRes.ok) {
        const failStatus = workerRes.notFound
          ? 'unavailable'
          : workerRes.status;
        const failPerms = workerRes.notFound
          ? undefined
          : workerRes.missingPermissions;
        previewsBaseScope = evaluateScopeConfig({
          scope: 'previewsBase',
          local,
          remoteSecrets: {
            status: failStatus,
            detail: workerRes.detail,
            missingPermissions: failPerms,
          },
          remotePlainVars: {
            status: failStatus,
            detail: workerRes.detail,
            missingPermissions: failPerms,
          },
          remoteBindings: {
            status: failStatus,
            detail: workerRes.detail,
            missingPermissions: failPerms,
          },
        });
      } else {
        const normalizedBase = normalizeEnvRecord(
          workerRes.data.previews_base_config?.env,
        );
        baseSnapshotForDiff = {
          secretNames: normalizedBase.secretNames,
          plainVarNames: normalizedBase.plainVarNames,
        };
        previewsBaseScope = evaluateScopeConfig({
          scope: 'previewsBase',
          local,
          remoteSecrets: { status: 'ok', names: normalizedBase.secretNames },
          remotePlainVars: {
            status: 'ok',
            names: normalizedBase.plainVarNames,
          },
          remoteBindings: {
            status: 'ok',
            durableObjects: normalizedBase.durableObjects,
            flagshipBindings: normalizedBase.flagshipBindings,
            observabilityEnabled:
              workerRes.data.previews_base_config?.observability?.enabled,
            previewsEnabled: workerRes.data.subdomain?.previews_enabled,
          },
        });
      }

      // 2. Production script settings
      const prodRes = await cloudflareGet({
        fetchImpl,
        path: `/accounts/${encodedAccount}/workers/scripts/${encodedWorker}/settings`,
        apiToken: token,
        schema: scriptSettingsSchema,
        missingPermissions: [
          'Workers Scripts: Read',
          'Workers Metadata Read-Only',
        ],
      });

      if (!prodRes.ok) {
        const failStatus = prodRes.notFound ? 'unavailable' : prodRes.status;
        const failPerms = prodRes.notFound
          ? undefined
          : prodRes.missingPermissions;
        productionScope = evaluateScopeConfig({
          scope: 'production',
          local,
          remoteSecrets: {
            status: failStatus,
            detail: prodRes.detail,
            missingPermissions: failPerms,
          },
          remotePlainVars: {
            status: failStatus,
            detail: prodRes.detail,
            missingPermissions: failPerms,
          },
          remoteBindings: {
            status: failStatus,
            detail: prodRes.detail,
            missingPermissions: failPerms,
          },
        });
      } else {
        const normalizedProd = normalizeBindingsArray(prodRes.data.bindings);
        productionScope = evaluateScopeConfig({
          scope: 'production',
          local,
          remoteSecrets: { status: 'ok', names: normalizedProd.secretNames },
          remotePlainVars: {
            status: 'ok',
            names: normalizedProd.plainVarNames,
          },
          remoteBindings: {
            status: 'ok',
            durableObjects: normalizedProd.durableObjects,
            flagshipBindings: normalizedProd.flagshipBindings,
            observabilityEnabled: prodRes.data.observability?.enabled,
            tracesEnabled: prodRes.data.observability?.traces?.enabled,
          },
        });
      }

      // 3. Named Preview (when requested)
      if (previewName) {
        const previewRes = await cloudflareGet({
          fetchImpl,
          path: `/accounts/${encodedAccount}/workers/workers/${encodedWorker}/previews/${encodeURIComponent(previewName)}/deployments/latest`,
          apiToken: token,
          schema: previewDeploymentSchema,
          missingPermissions: [
            'Workers Scripts: Read',
            'Workers Metadata Read-Only',
          ],
        });

        if (!previewRes.ok) {
          if (previewRes.notFound) {
            namedPreviewScope = evaluateScopeConfig({
              scope: 'namedPreview',
              local,
              remoteSecrets: { status: 'unavailable' },
              remotePlainVars: { status: 'unavailable' },
              notDeployedReason: `Named Preview "${previewName}" is not deployed yet (${previewRes.detail}).`,
            });
          } else {
            namedPreviewScope = evaluateScopeConfig({
              scope: 'namedPreview',
              local,
              remoteSecrets: {
                status: previewRes.status,
                detail: previewRes.detail,
                missingPermissions: previewRes.missingPermissions,
              },
              remotePlainVars: {
                status: previewRes.status,
                detail: previewRes.detail,
                missingPermissions: previewRes.missingPermissions,
              },
              remoteBindings: {
                status: previewRes.status,
                detail: previewRes.detail,
                missingPermissions: previewRes.missingPermissions,
              },
            });
          }
        } else {
          const normalizedPreview = normalizeEnvRecord(previewRes.data.env);
          namedPreviewScope = evaluateScopeConfig({
            scope: 'namedPreview',
            local,
            remoteSecrets: {
              status: 'ok',
              names: normalizedPreview.secretNames,
            },
            remotePlainVars: {
              status: 'ok',
              names: normalizedPreview.plainVarNames,
            },
            remoteBindings: {
              status: 'ok',
              durableObjects: normalizedPreview.durableObjects,
              flagshipBindings: normalizedPreview.flagshipBindings,
              observabilityEnabled: previewRes.data.observability?.enabled,
            },
            previewsBaseSnapshot: baseSnapshotForDiff,
          });
        }
      }

      // 4. Workers Builds triggers
      if (!workerId) {
        triggerUnavailableStatus = workerRes.ok
          ? 'unknown'
          : workerRes.notFound
            ? 'unavailable'
            : workerRes.status;
        triggerUnavailableReason = workerRes.ok
          ? 'Worker response did not include worker id (script tag) required to query Workers Builds triggers.'
          : workerRes.detail;
        triggerMissingPermissions = workerRes.ok
          ? []
          : workerRes.notFound
            ? []
            : (workerRes.missingPermissions ?? []);
        triggerChecks = [
          {
            id: 'triggers.workerId',
            label: 'Workers Builds triggers',
            status: triggerUnavailableStatus,
            detail: triggerUnavailableReason,
            ...(triggerMissingPermissions.length > 0
              ? { missingPermissions: triggerMissingPermissions }
              : {}),
          },
        ];
      } else {
        const triggersRes = await cloudflareGet({
          fetchImpl,
          path: `/accounts/${encodedAccount}/builds/workers/${encodeURIComponent(workerId)}/triggers`,
          apiToken: token,
          schema: triggersSchema,
          missingPermissions: [
            'Workers CI: Read',
            'Workers Metadata Read-Only',
          ],
        });

        if (!triggersRes.ok) {
          triggerUnavailableStatus = triggersRes.notFound
            ? 'unavailable'
            : triggersRes.status;
          triggerUnavailableReason = triggersRes.detail;
          triggerMissingPermissions = triggersRes.notFound
            ? ['Workers CI: Read']
            : (triggersRes.missingPermissions ?? ['Workers CI: Read']);
          triggerChecks = [
            {
              id: 'triggers.remote',
              label: 'Workers Builds triggers',
              status: triggerUnavailableStatus,
              detail: triggerUnavailableReason,
              missingPermissions: triggerMissingPermissions,
            },
          ];
        } else {
          const active = triggersRes.data.filter(
            (trigger) => !trigger.deleted_on,
          );
          const resolvedTriggers: RemoteBuildTrigger[] = [];

          for (const trigger of active) {
            const envVarsRes = await cloudflareGet({
              fetchImpl,
              path: `/accounts/${encodedAccount}/builds/triggers/${encodeURIComponent(trigger.trigger_uuid)}/environment_variables`,
              apiToken: token,
              schema: triggerEnvVarsSchema,
              missingPermissions: [
                'Workers CI: Read',
                'Workers Metadata Read-Only',
              ],
            });

            let bunVersion: TriggerBunVersionResult;
            if (!envVarsRes.ok) {
              bunVersion = {
                status: envVarsRes.notFound ? 'unavailable' : envVarsRes.status,
                detail: envVarsRes.detail,
                ...(!envVarsRes.notFound && envVarsRes.missingPermissions
                  ? { missingPermissions: envVarsRes.missingPermissions }
                  : {}),
              };
            } else {
              const entry = envVarsRes.data.BUN_VERSION;
              if (!entry) {
                bunVersion = { status: 'ok', value: undefined };
              } else if (entry.is_secret) {
                bunVersion = {
                  status: 'unknown',
                  detail:
                    'BUN_VERSION is stored as a secret build variable and cannot be read.',
                };
              } else {
                bunVersion = { status: 'ok', value: entry.value ?? undefined };
              }
            }

            resolvedTriggers.push({
              uuid: trigger.trigger_uuid,
              name: trigger.trigger_name ?? trigger.trigger_uuid,
              branchIncludes: trigger.branch_includes ?? [],
              branchExcludes: trigger.branch_excludes ?? [],
              pathIncludes: trigger.path_includes ?? [],
              pathExcludes: trigger.path_excludes ?? [],
              buildCommand: trigger.build_command,
              deployCommand: trigger.deploy_command,
              bunVersion,
            });
          }

          triggers = resolvedTriggers;
          triggerChecks = evaluateTriggersAgainstPolicy(
            resolvedTriggers,
            local.bunVersion,
          );
        }
      }

      // 5. Flagship feature flags
      const prodFlags = local.productionFlagshipAppId
        ? await fetchFlagshipFlagsViaApi({
            fetchImpl,
            accountId,
            appId: local.productionFlagshipAppId,
            apiToken: token,
          })
        : {
            status: 'unavailable' as const,
            detail: 'No production Flagship app_id in wrangler.jsonc.',
          };
      const prevFlags = local.previewFlagshipAppId
        ? await fetchFlagshipFlagsViaApi({
            fetchImpl,
            accountId,
            appId: local.previewFlagshipAppId,
            apiToken: token,
          })
        : {
            status: 'unavailable' as const,
            detail: 'No preview Flagship app_id in wrangler.jsonc.',
          };

      featureFlags = evaluateFeatureFlags({
        productionAppId: local.productionFlagshipAppId,
        previewAppId: local.previewFlagshipAppId,
        productionFlags: prodFlags,
        previewFlags: prevFlags,
      });
    }
  }

  const prePushPrediction = predictPrePushBuild({
    branch,
    triggers,
    triggerUnavailableReason,
    triggerUnavailableStatus,
    missingPermissions: triggerMissingPermissions,
    paths: changedPaths,
    pathsUnavailableReason,
    commitCount,
    ignorePaths,
  });

  const localStatus = worstStatus(localChecks.map((check) => check.status));
  const triggerStatus = worstStatus(triggerChecks.map((check) => check.status));

  const allStatuses: CheckStatus[] = [
    localStatus,
    triggerStatus,
    prePushPrediction.status,
    productionScope.status,
    previewsBaseScope.status,
    ...(namedPreviewScope ? [namedPreviewScope.status] : []),
    featureFlags.status,
  ];
  const overallStatus = worstStatus(allStatuses);
  const exitCode = computeExitCode(allStatuses);

  const report: PreviewCheckReport = {
    status: overallStatus,
    exitCode,
    mode,
    branch,
    previewName,
    baseRef,
    changedPaths,
    ...(commitCount !== undefined ? { commitCount } : {}),
    pathsIgnored: ignorePaths,
    prePushPrediction,
    localConfig: {
      status: localStatus,
      checks: localChecks,
    },
    buildTriggers: {
      status: triggerStatus,
      checks: triggerChecks,
      triggers,
    },
    scopes: {
      production: productionScope,
      previewsBase: previewsBaseScope,
      namedPreview: namedPreviewScope,
    },
    featureFlags,
  };

  return apiToken ? scrubReportSecrets(report, [apiToken]) : report;
}

function formatChecks(checks: readonly CheckItem[], indent = '  '): string[] {
  return checks.map((check) => {
    const tag = `[${check.status.toUpperCase()}]`;
    const perms =
      check.missingPermissions && check.missingPermissions.length > 0
        ? ` (missing permissions: ${check.missingPermissions.join(', ')})`
        : '';
    return `${indent}${tag} ${check.label}: ${check.detail}${perms}`;
  });
}

function formatScopeSection(
  scope: ScopeEvaluation | null,
  requestedName: string | null,
): string[] {
  if (!scope) {
    return [
      '',
      'Named Preview:',
      `  [OK] Not requested${requestedName ? ` (${requestedName})` : ' (on main branch; pass --preview-name <name> to inspect one)'}.`,
    ];
  }

  const lines = [
    '',
    `${scope.label}${scope.scope === 'namedPreview' && requestedName ? ` (${requestedName})` : ''} [${scope.status.toUpperCase()}]:`,
  ];
  lines.push(...formatChecks(scope.checks));
  return lines;
}

export function formatPreviewCheckReport(report: PreviewCheckReport): string {
  const lines: string[] = [
    `Worker Preview check — status: ${report.status.toUpperCase()} (exit ${report.exitCode})`,
    `Mode: ${report.mode} | Branch: ${report.branch} | Base: ${report.baseRef} | Paths: ${
      report.pathsIgnored
        ? 'ignored (--ignore-paths)'
        : report.changedPaths === null
          ? 'unavailable'
          : `${report.changedPaths.length} file(s)`
    }`,
    '',
    `Pre-push build prediction: ${report.prePushPrediction.verdict} [${report.prePushPrediction.status.toUpperCase()}]`,
    `  ${report.prePushPrediction.reason}`,
    ...(report.prePushPrediction.missingPermissions &&
    report.prePushPrediction.missingPermissions.length > 0
      ? [
          `  Missing permissions: ${report.prePushPrediction.missingPermissions.join(', ')}`,
        ]
      : []),
    '',
    `Local Wrangler config [${report.localConfig.status.toUpperCase()}]:`,
    ...formatChecks(report.localConfig.checks),
    '',
    `Workers Builds triggers [${report.buildTriggers.status.toUpperCase()}]:`,
    ...formatChecks(report.buildTriggers.checks),
    ...formatScopeSection(report.scopes.production, null),
    ...formatScopeSection(report.scopes.previewsBase, null),
    ...formatScopeSection(report.scopes.namedPreview, report.previewName),
    '',
    `Feature flags [${report.featureFlags.status.toUpperCase()}]:`,
    ...formatChecks(report.featureFlags.checks),
    ...report.featureFlags.flags.map(
      (flag) =>
        `  - ${flag.name}: production (scc)=${flag.production}, preview (scc-preview)=${flag.preview}`,
    ),
  ];

  return `${lines.join('\n')}\n`;
}

const USAGE = `Usage: bun run preview:check [options]

Read-only audit of Worker Preview build triggers, watch paths, binding/secret
isolation, and Flagship feature flag state against docs/runbooks/worker-previews.md.

Options:
  --branch <name>        Branch to evaluate (default: current git branch)
  --preview-name <name>  Named preview to inspect (default: --branch when not main)
  --base <ref>           Git base ref for changed-path detection (default: origin/main)
  --paths <csv>          Repeatable comma-separated changed file paths
  --ignore-paths         Evaluate branch filters only
  --local-only           Check local Wrangler config and package.json only (no network)
  --json                 Emit JSON report
  --help, -h             Show this help message
`;

if (import.meta.main) {
  try {
    const parsed = parsePreviewCheckArgs(process.argv.slice(2));
    if (parsed.help) {
      process.stdout.write(USAGE);
      process.exit(0);
    }

    const report = await runPreviewCheck({
      directory: process.cwd(),
      processEnvironment: process.env,
      apiToken: process.env.CLOUDFLARE_API_TOKEN,
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
      branch: parsed.branch,
      previewName: parsed.previewName,
      base: parsed.base,
      paths: parsed.paths,
      ignorePaths: parsed.ignorePaths,
      localOnly: parsed.localOnly,
    });

    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(formatPreviewCheckReport(report));
    }

    process.exit(report.exitCode);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(2);
  }
}
