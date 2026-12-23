import { FLAG_DEFAULTS, flagNames } from '../shared/flags.ts';
import { TARGET_ALLOWLIST } from './cloudflare.ts';

export type CheckStatus = 'ok' | 'drift' | 'unavailable' | 'unknown';
export type BuildVerdict = 'WILL BUILD' | 'WILL NOT BUILD' | 'UNKNOWN';
export type FlagState = 'on' | 'off' | 'not created' | 'unavailable' | 'unknown';
export type ScopeName = 'production' | 'previewsBase' | 'namedPreview';

export interface CheckItem {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  missingPermissions?: string[];
}

export interface DurableObjectBindingInfo {
  name: string;
  className?: string;
  scriptName?: string;
}

export interface FlagshipBindingInfo {
  name: string;
  appId?: string;
}

export interface LocalWranglerSnapshot {
  workerName: string;
  bunVersion?: string;
  previewUrls?: boolean;
  productionVars: Record<string, string>;
  previewVars: Record<string, string>;
  productionDurableObjects: DurableObjectBindingInfo[];
  previewDurableObjects: DurableObjectBindingInfo[];
  productionFlagshipAppId?: string;
  previewFlagshipAppId?: string;
  productionObservabilityEnabled?: boolean;
  productionTracesEnabled?: boolean;
  previewObservabilityEnabled?: boolean;
}

export interface RemoteNamesResult {
  status: CheckStatus;
  names?: string[];
  detail?: string;
  missingPermissions?: string[];
}

export interface RemoteBindingsResult {
  status: CheckStatus;
  durableObjects?: DurableObjectBindingInfo[];
  flagshipBindings?: FlagshipBindingInfo[];
  observabilityEnabled?: boolean;
  tracesEnabled?: boolean;
  previewsEnabled?: boolean;
  detail?: string;
  missingPermissions?: string[];
}

export interface TriggerBunVersionResult {
  status: CheckStatus;
  value?: string;
  detail?: string;
  missingPermissions?: string[];
}

export interface RemoteBuildTrigger {
  uuid: string;
  name: string;
  branchIncludes: string[];
  branchExcludes: string[];
  pathIncludes: string[];
  pathExcludes: string[];
  buildCommand?: string;
  deployCommand?: string;
  bunVersion?: TriggerBunVersionResult;
}

export interface PathFilterResult {
  matched: boolean;
  bypassed: boolean;
  reason: string;
  matchedPaths: string[];
  excludedPaths: string[];
}

export interface PrePushPrediction {
  verdict: BuildVerdict;
  status: CheckStatus;
  reason: string;
  matchingTriggers: Array<{
    uuid: string;
    name: string;
    deployCommand?: string;
    matchedPaths: string[];
    excludedPaths: string[];
    bypassedPathFilter: boolean;
  }>;
  missingPermissions?: string[];
}

export interface PreviewsBaseDiff {
  secretsOnlyInNamedPreview: string[];
  secretsOnlyInPreviewsBase: string[];
  varsOnlyInNamedPreview: string[];
  varsOnlyInPreviewsBase: string[];
}

export interface ScopeEvaluation {
  scope: ScopeName;
  label: string;
  status: CheckStatus;
  deployed: boolean;
  checks: CheckItem[];
  secrets: {
    status: CheckStatus;
    present: string[];
    requiredMissing: string[];
    optionalPresent: string[];
    optionalAbsent: string[];
    forbiddenPresent: string[];
    halfPairs: string[];
  };
  plainVars: {
    status: CheckStatus;
    present: string[];
    requiredMissing: string[];
    forbiddenPresent: string[];
  };
  diffFromPreviewsBase?: PreviewsBaseDiff;
}

export interface FeatureFlagsEvaluation {
  status: CheckStatus;
  productionAppId?: string;
  previewAppId?: string;
  checks: CheckItem[];
  flags: Array<{
    name: string;
    production: FlagState;
    preview: FlagState;
  }>;
}

const LOCAL_ONLY_KEYS = [
  'GEMINI_API_KEY',
  'GH_TOKEN',
  'SCC_E2E_WEBHOOK_SECRET',
  'BWS_ACCESS_TOKEN',
  'CLOUDFLARE_API_TOKEN',
] as const;

const FLOW_TEST_LOOPBACK_VARS = [
  'USAJOBS_BASE_URL',
  'JSEARCH_BASE_URL',
  'JOOBLE_BASE_URL',
  'RESEND_BASE_URL',
  'RESEND_COOLDOWN_SECONDS',
] as const;

const PREVIEW_REQUIRED_SECRETS = [
  'OPENAI_API_KEY',
  'TURNSTILE_SECRET_KEY',
] as const;

const PREVIEW_OPTIONAL_SECRETS = TARGET_ALLOWLIST.preview.filter(
  (key) => !(PREVIEW_REQUIRED_SECRETS as readonly string[]).includes(key),
);

const PRODUCTION_REQUIRED_SECRETS = [
  'OPENAI_API_KEY',
  'GITHUB_TOKEN',
  'TURNSTILE_SECRET_KEY',
  'EMAIL_HASH_PEPPER',
  'RESEND_API_KEY',
  'RESEND_WEBHOOK_SECRET',
] as const;

const PRODUCTION_OPTIONAL_SECRETS = TARGET_ALLOWLIST.production.filter(
  (key) => !(PRODUCTION_REQUIRED_SECRETS as readonly string[]).includes(key),
);

export const RUNBOOK_POLICY = {
  productionBranch: 'main',
  previewDeployCommand: 'npx wrangler preview',
  previewBranchIncludes: ['preview/*', 'rollout/*'] as const,
  watchPathExcludes: [
    'docs/*',
    '*.md',
    'test/*',
    'e2e/*',
    'evals/*',
    '.github/*',
    '.agents/*',
    '.sandcastle/*',
  ] as const,
  workersBuildsPathBypassLimits: {
    maxFiles: 3000,
    maxCommits: 20,
  } as const,
  localOnlyKeys: LOCAL_ONLY_KEYS,
  flowTestLoopbackVars: FLOW_TEST_LOOPBACK_VARS,
  production: {
    requiredSecrets: PRODUCTION_REQUIRED_SECRETS,
    optionalSecrets: PRODUCTION_OPTIONAL_SECRETS,
    requiredRemotePlainVars: ['TURNSTILE_SITE_KEY'] as const,
    requiredCommittedVars: [
      'ADMIN_ORIGIN',
      'ALLOWED_COUNTRIES',
      'GITHUB_REPO',
      'OPENAI_MODEL',
    ] as const,
    forbiddenKeys: [...LOCAL_ONLY_KEYS, ...FLOW_TEST_LOOPBACK_VARS] as readonly string[],
    secretPairs: [['USAJOBS_API_KEY', 'USAJOBS_USER_AGENT']] as readonly (readonly [
      string,
      string,
    ])[],
  },
  preview: {
    requiredSecrets: PREVIEW_REQUIRED_SECRETS,
    optionalSecrets: PREVIEW_OPTIONAL_SECRETS,
    requiredRemotePlainVars: ['TURNSTILE_SITE_KEY'] as const,
    requiredCommittedVars: [
      'ALLOWED_COUNTRIES',
      'GITHUB_REPO',
      'OPENAI_MODEL',
      'EMAIL_DAILY_LIMIT',
      'JOB_SEARCH_DAILY_LIMIT',
    ] as const,
    forbiddenKeys: [
      'GITHUB_TOKEN',
      'RESEND_WEBHOOK_SECRET',
      'ADMIN_ORIGIN',
      ...LOCAL_ONLY_KEYS,
      ...FLOW_TEST_LOOPBACK_VARS,
    ] as readonly string[],
    secretPairs: [
      ['EMAIL_HASH_PEPPER', 'RESEND_API_KEY'],
      ['USAJOBS_API_KEY', 'USAJOBS_USER_AGENT'],
    ] as readonly (readonly [string, string])[],
  },
} as const;

const PROBE_FEATURE_BRANCH = 'feat/preview-check-probe';
const REGEX_SPECIAL_CHARS = /[.+?^${}()|[\]\\]/g;

export function parseBunVersionFromPackageManager(
  packageManager: unknown,
): string | undefined {
  if (typeof packageManager !== 'string') return undefined;
  const match = /^bun@([^\s]+)$/.exec(packageManager.trim());
  return match?.[1];
}

function normalizePathValue(value: string): string {
  return value.replace(/^(?:\.\/|\/)+/, '');
}

export function matchesWorkersBuildPattern(
  pattern: string,
  value: string,
  options?: { isPath?: boolean },
): boolean {
  const normalizedPattern = options?.isPath
    ? normalizePathValue(pattern)
    : pattern;
  const normalizedValue = options?.isPath ? normalizePathValue(value) : value;
  const escaped = normalizedPattern
    .replace(REGEX_SPECIAL_CHARS, '\\$&')
    .replaceAll('*', '.*');
  return new RegExp(`^${escaped}$`).test(normalizedValue);
}

export function matchesBranchFilter(
  branch: string,
  includes: readonly string[],
  excludes: readonly string[],
): boolean {
  if (excludes.some((pattern) => matchesWorkersBuildPattern(pattern, branch))) {
    return false;
  }

  return includes.some((pattern) =>
    matchesWorkersBuildPattern(pattern, branch),
  );
}

export function evaluatePathFilter(input: {
  paths: readonly string[];
  commitCount?: number;
  ignorePaths: boolean;
  pathIncludes: readonly string[];
  pathExcludes: readonly string[];
}): PathFilterResult {
  if (input.ignorePaths) {
    return {
      matched: true,
      bypassed: true,
      reason: 'Path filtering ignored (--ignore-paths).',
      matchedPaths: [],
      excludedPaths: [],
    };
  }

  if (input.paths.length === 0) {
    return {
      matched: true,
      bypassed: true,
      reason: '0 changed files bypasses Workers Builds watch-path filters.',
      matchedPaths: [],
      excludedPaths: [],
    };
  }

  if (input.paths.length >= RUNBOOK_POLICY.workersBuildsPathBypassLimits.maxFiles) {
    return {
      matched: true,
      bypassed: true,
      reason: `${input.paths.length} changed files (>= ${RUNBOOK_POLICY.workersBuildsPathBypassLimits.maxFiles}) bypasses Workers Builds watch-path filters.`,
      matchedPaths: [],
      excludedPaths: [],
    };
  }

  if (
    input.commitCount !== undefined &&
    input.commitCount >= RUNBOOK_POLICY.workersBuildsPathBypassLimits.maxCommits
  ) {
    return {
      matched: true,
      bypassed: true,
      reason: `${input.commitCount} commits (>= ${RUNBOOK_POLICY.workersBuildsPathBypassLimits.maxCommits}) bypasses Workers Builds watch-path filters.`,
      matchedPaths: [],
      excludedPaths: [],
    };
  }

  const matchedPaths: string[] = [];
  const excludedPaths: string[] = [];

  for (const rawPath of input.paths) {
    const filePath = normalizePathValue(rawPath);
    const isExcluded = input.pathExcludes.some((pattern) =>
      matchesWorkersBuildPattern(pattern, filePath, { isPath: true }),
    );
    if (isExcluded) {
      excludedPaths.push(rawPath);
      continue;
    }

    const isIncluded =
      input.pathIncludes.length === 0 ||
      input.pathIncludes.some((pattern) =>
        matchesWorkersBuildPattern(pattern, filePath, { isPath: true }),
      );
    if (isIncluded) {
      matchedPaths.push(rawPath);
    } else {
      excludedPaths.push(rawPath);
    }
  }

  if (matchedPaths.length > 0) {
    return {
      matched: true,
      bypassed: false,
      reason: `${matchedPaths.length} changed path(s) match watch-path filters.`,
      matchedPaths,
      excludedPaths,
    };
  }

  return {
    matched: false,
    bypassed: false,
    reason: `All ${excludedPaths.length} changed path(s) are excluded by watch-path filters.`,
    matchedPaths,
    excludedPaths,
  };
}

function triggerHasPathFilters(trigger: RemoteBuildTrigger): boolean {
  if (trigger.pathExcludes.length > 0) return true;
  if (trigger.pathIncludes.length === 0) return false;
  return !trigger.pathIncludes.every((pattern) => pattern.trim() === '*');
}

export function predictPrePushBuild(input: {
  branch: string;
  triggers: readonly RemoteBuildTrigger[] | null;
  triggerUnavailableReason?: string;
  missingPermissions?: string[];
  triggerUnavailableStatus?: 'unavailable' | 'unknown';
  paths: readonly string[] | null;
  pathsUnavailableReason?: string;
  commitCount?: number;
  ignorePaths: boolean;
}): PrePushPrediction {
  if (input.triggers === null) {
    return {
      verdict: 'UNKNOWN',
      status: input.triggerUnavailableStatus ?? 'unavailable',
      reason:
        input.triggerUnavailableReason ??
        'Active Workers Builds triggers are unavailable; refusing to predict from runbook defaults.',
      matchingTriggers: [],
      ...(input.missingPermissions && input.missingPermissions.length > 0
        ? { missingPermissions: [...input.missingPermissions] }
        : {}),
    };
  }

  if (input.triggers.length === 0) {
    return {
      verdict: 'WILL NOT BUILD',
      status: 'ok',
      reason: 'No active Workers Builds triggers are configured.',
      matchingTriggers: [],
    };
  }

  const branchMatchedTriggers = input.triggers.filter((trigger) =>
    matchesBranchFilter(
      input.branch,
      trigger.branchIncludes,
      trigger.branchExcludes,
    ),
  );

  if (branchMatchedTriggers.length === 0) {
    return {
      verdict: 'WILL NOT BUILD',
      status: 'ok',
      reason: `Branch "${input.branch}" does not match any active trigger branch filters.`,
      matchingTriggers: [],
    };
  }

  if (input.paths === null && !input.ignorePaths) {
    const needsPaths = branchMatchedTriggers.some(triggerHasPathFilters);
    if (needsPaths) {
      return {
        verdict: 'UNKNOWN',
        status: 'unknown',
        reason:
          input.pathsUnavailableReason ??
          `Branch "${input.branch}" matches trigger(s), but changed paths could not be determined. Re-run with --paths <csv> or --ignore-paths.`,
        matchingTriggers: [],
      };
    }
  }

  const matchingTriggers: PrePushPrediction['matchingTriggers'] = [];
  const pathExcludedNames: string[] = [];
  const bypassReasons: string[] = [];

  for (const trigger of branchMatchedTriggers) {
    const pathResult = evaluatePathFilter({
      paths: input.paths ?? [],
      commitCount: input.commitCount,
      ignorePaths: input.ignorePaths || input.paths === null,
      pathIncludes: trigger.pathIncludes,
      pathExcludes: trigger.pathExcludes,
    });

    if (pathResult.matched) {
      matchingTriggers.push({
        uuid: trigger.uuid,
        name: trigger.name,
        deployCommand: trigger.deployCommand,
        matchedPaths: pathResult.matchedPaths,
        excludedPaths: pathResult.excludedPaths,
        bypassedPathFilter: pathResult.bypassed,
      });
      if (pathResult.bypassed && !input.ignorePaths && input.paths !== null) {
        bypassReasons.push(pathResult.reason);
      }
    } else {
      pathExcludedNames.push(trigger.name);
    }
  }

  if (matchingTriggers.length > 0) {
    const names = matchingTriggers.map((t) => t.name).join(', ');
    const detail =
      bypassReasons.length > 0
        ? `Branch "${input.branch}" matches trigger(s) [${names}]; ${bypassReasons[0]}`
        : `Branch "${input.branch}" matches trigger(s) [${names}].`;
    return {
      verdict: 'WILL BUILD',
      status: 'ok',
      reason: detail,
      matchingTriggers,
    };
  }

  return {
    verdict: 'WILL NOT BUILD',
    status: 'ok',
    reason: `Branch "${input.branch}" matched [${pathExcludedNames.join(', ')}], but all changed paths were excluded by watch-path filters.`,
    matchingTriggers: [],
  };
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a.map((item) => item.trim()));
  const setB = new Set(b.map((item) => item.trim()));
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
}

export function evaluateLocalConfig(local: LocalWranglerSnapshot): CheckItem[] {
  const checks: CheckItem[] = [];

  checks.push({
    id: 'local.packageManager',
    label: 'package.json packageManager Bun version',
    status: local.bunVersion ? 'ok' : 'drift',
    detail: local.bunVersion
      ? `Expected BUN_VERSION=${local.bunVersion}.`
      : 'Missing or unparseable bun@<version> in package.json packageManager.',
  });

  checks.push({
    id: 'local.previewUrls',
    label: 'wrangler.jsonc preview_urls',
    status: local.previewUrls === true ? 'ok' : 'drift',
    detail:
      local.previewUrls === true
        ? 'preview_urls is true.'
        : `Expected preview_urls: true, got ${String(local.previewUrls)}.`,
  });

  checks.push({
    id: 'local.productionTraces',
    label: 'wrangler.jsonc production observability.traces.enabled',
    status: local.productionTracesEnabled === false ? 'ok' : 'drift',
    detail:
      local.productionTracesEnabled === false
        ? 'Production traces are disabled.'
        : `Expected observability.traces.enabled: false, got ${String(local.productionTracesEnabled)}.`,
  });

  checks.push({
    id: 'local.previewObservability',
    label: 'wrangler.jsonc previews.observability.enabled',
    status: local.previewObservabilityEnabled === false ? 'ok' : 'drift',
    detail:
      local.previewObservabilityEnabled === false
        ? 'Preview observability is disabled.'
        : `Expected previews.observability.enabled: false, got ${String(local.previewObservabilityEnabled)}.`,
  });

  const sharedScriptBindings = local.previewDurableObjects
    .filter((binding) => Boolean(binding.scriptName))
    .map((binding) => binding.name);
  const previewDoByName = new Map(
    local.previewDurableObjects.map((binding) => [binding.name, binding]),
  );
  const missingOrMismatchedDos: string[] = [];
  for (const prodDo of local.productionDurableObjects) {
    const prevDo = previewDoByName.get(prodDo.name);
    if (!prevDo) {
      missingOrMismatchedDos.push(`${prodDo.name} (missing)`);
    } else if (
      prodDo.className &&
      prevDo.className &&
      prodDo.className !== prevDo.className
    ) {
      missingOrMismatchedDos.push(
        `${prodDo.name} (class ${prevDo.className} != ${prodDo.className})`,
      );
    }
  }
  const doProblems: string[] = [];
  if (local.productionDurableObjects.length === 0) {
    doProblems.push('no production Durable Object bindings found');
  }
  if (missingOrMismatchedDos.length > 0) {
    doProblems.push(`missing/mismatched: ${missingOrMismatchedDos.join(', ')}`);
  }
  if (sharedScriptBindings.length > 0) {
    doProblems.push(
      `shared script_name on preview bindings: ${sharedScriptBindings.join(', ')}`,
    );
  }
  checks.push({
    id: 'local.previewDurableObjects',
    label: 'wrangler.jsonc previews.durable_objects isolation',
    status: doProblems.length === 0 ? 'ok' : 'drift',
    detail:
      doProblems.length === 0
        ? `All ${local.productionDurableObjects.length} Durable Object bindings are isolated in previews (no script_name).`
        : doProblems.join('; '),
  });

  const flagshipOk =
    Boolean(local.productionFlagshipAppId) &&
    Boolean(local.previewFlagshipAppId) &&
    local.productionFlagshipAppId !== local.previewFlagshipAppId;
  checks.push({
    id: 'local.flagshipSeparation',
    label: 'wrangler.jsonc Flagship app_id separation',
    status: flagshipOk ? 'ok' : 'drift',
    detail: flagshipOk
      ? `Distinct Flagship apps: prod=${local.productionFlagshipAppId}, preview=${local.previewFlagshipAppId}.`
      : !local.productionFlagshipAppId || !local.previewFlagshipAppId
        ? `Missing FLAGS app_id (prod=${local.productionFlagshipAppId ?? 'missing'}, preview=${local.previewFlagshipAppId ?? 'missing'}).`
        : `Production and previews share Flagship app_id ${local.productionFlagshipAppId}.`,
  });

  const prodVarNames = Object.keys(local.productionVars);
  const prodMissingVars = RUNBOOK_POLICY.production.requiredCommittedVars.filter(
    (key) => !(key in local.productionVars),
  );
  const prodForbiddenVars = prodVarNames.filter((key) =>
    RUNBOOK_POLICY.production.forbiddenKeys.includes(key),
  );
  const prodVarProblems: string[] = [];
  if (prodMissingVars.length > 0) {
    prodVarProblems.push(`missing: ${prodMissingVars.join(', ')}`);
  }
  if (prodForbiddenVars.length > 0) {
    prodVarProblems.push(`forbidden: ${prodForbiddenVars.join(', ')}`);
  }
  checks.push({
    id: 'local.productionVars',
    label: 'wrangler.jsonc production vars',
    status: prodVarProblems.length === 0 ? 'ok' : 'drift',
    detail:
      prodVarProblems.length === 0
        ? `All required production vars present (${RUNBOOK_POLICY.production.requiredCommittedVars.join(', ')}).`
        : prodVarProblems.join('; '),
  });

  const previewVarNames = Object.keys(local.previewVars);
  const previewMissingVars = RUNBOOK_POLICY.preview.requiredCommittedVars.filter(
    (key) => !(key in local.previewVars),
  );
  const previewForbiddenVars = previewVarNames.filter((key) =>
    RUNBOOK_POLICY.preview.forbiddenKeys.includes(key),
  );
  const previewVarProblems: string[] = [];
  if (previewMissingVars.length > 0) {
    previewVarProblems.push(`missing: ${previewMissingVars.join(', ')}`);
  }
  if (previewForbiddenVars.length > 0) {
    previewVarProblems.push(`forbidden: ${previewForbiddenVars.join(', ')}`);
  }
  checks.push({
    id: 'local.previewVars',
    label: 'wrangler.jsonc previews.vars',
    status: previewVarProblems.length === 0 ? 'ok' : 'drift',
    detail:
      previewVarProblems.length === 0
        ? `All required preview vars present (${RUNBOOK_POLICY.preview.requiredCommittedVars.join(', ')}).`
        : previewVarProblems.join('; '),
  });

  return checks;
}

function isProductionTrigger(trigger: RemoteBuildTrigger): boolean {
  const matchesMain = matchesBranchFilter(
    RUNBOOK_POLICY.productionBranch,
    trigger.branchIncludes,
    trigger.branchExcludes,
  );
  const looksLikePreview =
    (trigger.deployCommand ?? '').includes('preview') ||
    trigger.name.toLowerCase().includes('preview');
  return matchesMain && !looksLikePreview;
}

function isPreviewTrigger(trigger: RemoteBuildTrigger): boolean {
  if ((trigger.deployCommand ?? '').includes('preview')) return true;
  if (trigger.name.toLowerCase().includes('preview')) return true;
  const matchesOnlyMain =
    trigger.branchIncludes.length === 1 &&
    trigger.branchIncludes[0].trim() === RUNBOOK_POLICY.productionBranch &&
    trigger.branchExcludes.length === 0;
  return !matchesOnlyMain;
}

export function evaluateTriggersAgainstPolicy(
  triggers: readonly RemoteBuildTrigger[],
  expectedBunVersion: string | undefined,
): CheckItem[] {
  const checks: CheckItem[] = [];
  const previewTriggers = triggers.filter(isPreviewTrigger);

  if (previewTriggers.length === 0) {
    checks.push({
      id: 'triggers.preview.present',
      label: 'Workers Builds preview trigger',
      status: 'drift',
      detail: 'No active non-production/preview build trigger found.',
    });
  } else {
    for (const trigger of previewTriggers) {
      const branchMatchesPolicy = sameStringSet(
        trigger.branchIncludes,
        RUNBOOK_POLICY.previewBranchIncludes,
      );
      const matchesFeatureBranch = matchesBranchFilter(
        PROBE_FEATURE_BRANCH,
        trigger.branchIncludes,
        trigger.branchExcludes,
      );
      const branchProblems: string[] = [];
      if (!branchMatchesPolicy) {
        branchProblems.push(
          `branch_includes=[${trigger.branchIncludes.join(', ')}] (expected [${RUNBOOK_POLICY.previewBranchIncludes.join(', ')}])`,
        );
      }
      if (matchesFeatureBranch) {
        branchProblems.push(
          `matches feature branch "${PROBE_FEATURE_BRANCH}"`,
        );
      }
      checks.push({
        id: `triggers.preview.${trigger.uuid}.branches`,
        label: `Preview trigger "${trigger.name}" branch filters`,
        status: branchProblems.length === 0 ? 'ok' : 'drift',
        detail:
          branchProblems.length === 0
            ? `Opt-in branch includes match [${RUNBOOK_POLICY.previewBranchIncludes.join(', ')}].`
            : branchProblems.join('; '),
      });

      const deployCmd = trigger.deployCommand?.trim() ?? '';
      checks.push({
        id: `triggers.preview.${trigger.uuid}.deployCommand`,
        label: `Preview trigger "${trigger.name}" deploy command`,
        status:
          deployCmd === RUNBOOK_POLICY.previewDeployCommand ? 'ok' : 'drift',
        detail:
          deployCmd === RUNBOOK_POLICY.previewDeployCommand
            ? `Uses "${RUNBOOK_POLICY.previewDeployCommand}".`
            : `Expected "${RUNBOOK_POLICY.previewDeployCommand}", got "${deployCmd || '(empty)'}".`,
      });
    }
  }

  for (const trigger of triggers) {
    const scopeLabel = isProductionTrigger(trigger) ? 'Production' : 'Trigger';
    const existingExcludes = new Set(
      trigger.pathExcludes.map((item) => item.trim()),
    );
    const missingExcludes = RUNBOOK_POLICY.watchPathExcludes.filter(
      (pattern) => !existingExcludes.has(pattern),
    );
    checks.push({
      id: `triggers.${trigger.uuid}.watchPaths`,
      label: `${scopeLabel} trigger "${trigger.name}" watch-path excludes`,
      status: missingExcludes.length === 0 ? 'ok' : 'drift',
      detail:
        missingExcludes.length === 0
          ? `All ${RUNBOOK_POLICY.watchPathExcludes.length} required watch-path excludes are set.`
          : `Missing watch-path excludes: ${missingExcludes.join(', ')}.`,
    });

    if (!expectedBunVersion) {
      checks.push({
        id: `triggers.${trigger.uuid}.bunVersion`,
        label: `${scopeLabel} trigger "${trigger.name}" BUN_VERSION`,
        status: 'unknown',
        detail: 'Could not determine expected BUN_VERSION from package.json.',
      });
    } else if (!trigger.bunVersion) {
      checks.push({
        id: `triggers.${trigger.uuid}.bunVersion`,
        label: `${scopeLabel} trigger "${trigger.name}" BUN_VERSION`,
        status: 'unavailable',
        detail: 'Trigger build variables were not fetched.',
        missingPermissions: ['Workers CI: Read', 'Workers Metadata Read-Only'],
      });
    } else if (trigger.bunVersion.status !== 'ok') {
      checks.push({
        id: `triggers.${trigger.uuid}.bunVersion`,
        label: `${scopeLabel} trigger "${trigger.name}" BUN_VERSION`,
        status: trigger.bunVersion.status,
        detail:
          trigger.bunVersion.detail ??
          'Unable to read trigger build variable BUN_VERSION.',
        ...(trigger.bunVersion.missingPermissions
          ? { missingPermissions: [...trigger.bunVersion.missingPermissions] }
          : {}),
      });
    } else {
      const actual = trigger.bunVersion.value;
      checks.push({
        id: `triggers.${trigger.uuid}.bunVersion`,
        label: `${scopeLabel} trigger "${trigger.name}" BUN_VERSION`,
        status: actual === expectedBunVersion ? 'ok' : 'drift',
        detail:
          actual === expectedBunVersion
            ? `BUN_VERSION=${actual} matches package.json.`
            : `Expected BUN_VERSION=${expectedBunVersion}, got ${actual ?? '(unset)'}.`,
      });
    }
  }

  return checks;
}

export function worstStatus(statuses: readonly CheckStatus[]): CheckStatus {
  if (statuses.includes('drift')) return 'drift';
  if (statuses.includes('unknown')) return 'unknown';
  if (statuses.includes('unavailable')) return 'unavailable';
  return 'ok';
}

export function computeExitCode(statuses: readonly CheckStatus[]): 0 | 1 | 2 {
  if (statuses.includes('drift')) return 1;
  if (statuses.includes('unavailable') || statuses.includes('unknown')) return 2;
  return 0;
}

function scopeDisplayLabel(scope: ScopeName): string {
  switch (scope) {
    case 'production':
      return 'Production';
    case 'previewsBase':
      return 'Previews Base';
    case 'namedPreview':
      return 'Named Preview';
  }
}

export function evaluateScopeConfig(options: {
  scope: ScopeName;
  local: LocalWranglerSnapshot;
  remoteSecrets: RemoteNamesResult;
  remotePlainVars: RemoteNamesResult;
  remoteBindings?: RemoteBindingsResult;
  previewsBaseSnapshot?: {
    secretNames?: string[];
    plainVarNames?: string[];
  };
  notDeployedReason?: string;
}): ScopeEvaluation {
  const label = scopeDisplayLabel(options.scope);
  const policy =
    options.scope === 'production'
      ? RUNBOOK_POLICY.production
      : RUNBOOK_POLICY.preview;

  if (options.notDeployedReason) {
    return {
      scope: options.scope,
      label,
      status: 'unavailable',
      deployed: false,
      checks: [
        {
          id: `${options.scope}.deployment`,
          label: `${label} deployment`,
          status: 'unavailable',
          detail: options.notDeployedReason,
        },
      ],
      secrets: {
        status: 'unavailable',
        present: [],
        requiredMissing: [],
        optionalPresent: [],
        optionalAbsent: [],
        forbiddenPresent: [],
        halfPairs: [],
      },
      plainVars: {
        status: 'unavailable',
        present: [],
        requiredMissing: [],
        forbiddenPresent: [],
      },
    };
  }

  const checks: CheckItem[] = [];
  const isPreview = options.scope !== 'production';

  // Remote bindings & observability isolation
  if (options.remoteBindings) {
    if (options.remoteBindings.status !== 'ok') {
      checks.push({
        id: `${options.scope}.bindings`,
        label: `${label} remote bindings and observability`,
        status: options.remoteBindings.status,
        detail:
          options.remoteBindings.detail ??
          `Remote bindings and observability are ${options.remoteBindings.status} for ${label}.`,
        ...(options.remoteBindings.missingPermissions
          ? {
              missingPermissions: [
                ...options.remoteBindings.missingPermissions,
              ],
            }
          : {}),
      });
    } else {
      if (
        options.scope === 'previewsBase' &&
        options.remoteBindings.previewsEnabled === false
      ) {
        checks.push({
          id: `${options.scope}.previewsEnabled`,
          label: `${label} previews_enabled`,
          status: 'drift',
          detail: 'Remote subdomain.previews_enabled is false.',
        });
      }

      if (options.remoteBindings.durableObjects !== undefined) {
        const remoteDos = options.remoteBindings.durableObjects;
        const doProblems: string[] = [];
        const remoteByName = new Map(remoteDos.map((b) => [b.name, b]));

        for (const expectedDo of options.local.productionDurableObjects) {
          if (!remoteByName.has(expectedDo.name)) {
            doProblems.push(`${expectedDo.name} (missing)`);
          }
        }

        if (isPreview) {
          const shared = remoteDos
            .filter((binding) => Boolean(binding.scriptName))
            .map((binding) => binding.name);
          if (shared.length > 0) {
            doProblems.push(`shared script_name: ${shared.join(', ')}`);
          }
        }

        checks.push({
          id: `${options.scope}.durableObjects`,
          label: `${label} Durable Object isolation`,
          status: doProblems.length === 0 ? 'ok' : 'drift',
          detail:
            doProblems.length === 0
              ? `All ${options.local.productionDurableObjects.length} Durable Object bindings present${isPreview ? ' with no script_name' : ''}.`
              : doProblems.join('; '),
        });
      }

      if (options.remoteBindings.flagshipBindings !== undefined) {
        const flagsBinding = options.remoteBindings.flagshipBindings.find(
          (binding) => binding.name === 'FLAGS',
        );
        const expectedAppId = isPreview
          ? options.local.previewFlagshipAppId
          : options.local.productionFlagshipAppId;
        const otherAppId = isPreview
          ? options.local.productionFlagshipAppId
          : options.local.previewFlagshipAppId;

        if (!flagsBinding?.appId) {
          checks.push({
            id: `${options.scope}.flagship`,
            label: `${label} Flagship binding`,
            status: 'drift',
            detail: 'Remote FLAGS binding or app_id is missing.',
          });
        } else if (otherAppId && flagsBinding.appId === otherAppId) {
          checks.push({
            id: `${options.scope}.flagship`,
            label: `${label} Flagship binding`,
            status: 'drift',
            detail: `${label} shares Flagship app_id ${flagsBinding.appId} with the other environment.`,
          });
        } else if (expectedAppId && flagsBinding.appId !== expectedAppId) {
          checks.push({
            id: `${options.scope}.flagship`,
            label: `${label} Flagship binding`,
            status: 'drift',
            detail: `Expected FLAGS app_id ${expectedAppId}, got ${flagsBinding.appId}.`,
          });
        } else {
          checks.push({
            id: `${options.scope}.flagship`,
            label: `${label} Flagship binding`,
            status: 'ok',
            detail: `FLAGS bound to ${flagsBinding.appId}.`,
          });
        }
      }

      if (isPreview) {
        if (options.remoteBindings.observabilityEnabled !== undefined) {
          checks.push({
            id: `${options.scope}.observability`,
            label: `${label} observability.enabled`,
            status:
              options.remoteBindings.observabilityEnabled === false
                ? 'ok'
                : 'drift',
            detail:
              options.remoteBindings.observabilityEnabled === false
                ? 'Observability is disabled.'
                : `Expected observability.enabled: false, got ${String(options.remoteBindings.observabilityEnabled)}.`,
          });
        }
      } else if (options.remoteBindings.tracesEnabled !== undefined) {
        checks.push({
          id: `${options.scope}.traces`,
          label: `${label} observability.traces.enabled`,
          status:
            options.remoteBindings.tracesEnabled === false ? 'ok' : 'drift',
          detail:
            options.remoteBindings.tracesEnabled === false
              ? 'Workers traces are disabled.'
              : `Expected observability.traces.enabled: false, got ${String(options.remoteBindings.tracesEnabled)}.`,
        });
      }
    }
  }

  // Remote secrets (names only)
  const secretSummary: ScopeEvaluation['secrets'] = {
    status: options.remoteSecrets.status,
    present: [],
    requiredMissing: [],
    optionalPresent: [],
    optionalAbsent: [],
    forbiddenPresent: [],
    halfPairs: [],
  };

  if (
    options.remoteSecrets.status !== 'ok' ||
    options.remoteSecrets.names === undefined
  ) {
    checks.push({
      id: `${options.scope}.secrets`,
      label: `${label} secrets`,
      status:
        options.remoteSecrets.status === 'ok'
          ? 'unknown'
          : options.remoteSecrets.status,
      detail:
        options.remoteSecrets.detail ??
        `Unable to read secret names for ${label}.`,
      ...(options.remoteSecrets.missingPermissions
        ? {
            missingPermissions: [...options.remoteSecrets.missingPermissions],
          }
        : {}),
    });
    secretSummary.status =
      options.remoteSecrets.status === 'ok'
        ? 'unknown'
        : options.remoteSecrets.status;
  } else {
    const secretNames = [...new Set(options.remoteSecrets.names)].sort();
    const secretSet = new Set(secretNames);
    secretSummary.present = secretNames;
    secretSummary.requiredMissing = policy.requiredSecrets.filter(
      (key) => !secretSet.has(key),
    );
    secretSummary.optionalPresent = policy.optionalSecrets.filter((key) =>
      secretSet.has(key),
    );
    secretSummary.optionalAbsent = policy.optionalSecrets.filter(
      (key) => !secretSet.has(key),
    );

    const forbiddenSet = new Set([
      ...policy.forbiddenKeys,
      ...policy.requiredRemotePlainVars,
    ]);
    secretSummary.forbiddenPresent = secretNames.filter((key) =>
      forbiddenSet.has(key),
    );

    for (const [first, second] of policy.secretPairs) {
      const hasFirst = secretSet.has(first);
      const hasSecond = secretSet.has(second);
      if (hasFirst !== hasSecond) {
        const present = hasFirst ? first : second;
        const missing = hasFirst ? second : first;
        secretSummary.halfPairs.push(
          `${present} set without ${missing}`,
        );
      }
    }

    const secretProblems: string[] = [];
    if (secretSummary.requiredMissing.length > 0) {
      secretProblems.push(
        `missing required: ${secretSummary.requiredMissing.join(', ')}`,
      );
    }
    if (secretSummary.forbiddenPresent.length > 0) {
      secretProblems.push(
        `forbidden: ${secretSummary.forbiddenPresent.join(', ')}`,
      );
    }
    if (secretSummary.halfPairs.length > 0) {
      secretProblems.push(
        `half-configured pair(s): ${secretSummary.halfPairs.join('; ')}`,
      );
    }

    secretSummary.status = secretProblems.length === 0 ? 'ok' : 'drift';
    checks.push({
      id: `${options.scope}.secrets`,
      label: `${label} secrets`,
      status: secretSummary.status,
      detail:
        secretProblems.length === 0
          ? `Required secrets present (${policy.requiredSecrets.join(', ')}); optional present: ${secretSummary.optionalPresent.length > 0 ? secretSummary.optionalPresent.join(', ') : '(none)'}.`
          : secretProblems.join('; '),
    });
  }

  // Remote plain-text variables (names only)
  const plainVarSummary: ScopeEvaluation['plainVars'] = {
    status: options.remotePlainVars.status,
    present: [],
    requiredMissing: [],
    forbiddenPresent: [],
  };

  if (
    options.remotePlainVars.status !== 'ok' ||
    options.remotePlainVars.names === undefined
  ) {
    checks.push({
      id: `${options.scope}.plainVars`,
      label: `${label} plain-text vars`,
      status:
        options.remotePlainVars.status === 'ok'
          ? 'unknown'
          : options.remotePlainVars.status,
      detail:
        options.remotePlainVars.detail ??
        `Unable to read plain-text variable names for ${label}.`,
      ...(options.remotePlainVars.missingPermissions
        ? {
            missingPermissions: [...options.remotePlainVars.missingPermissions],
          }
        : {}),
    });
    plainVarSummary.status =
      options.remotePlainVars.status === 'ok'
        ? 'unknown'
        : options.remotePlainVars.status;
  } else {
    const varNames = [...new Set(options.remotePlainVars.names)].sort();
    const varSet = new Set(varNames);
    plainVarSummary.present = varNames;
    const requiredPlainVars =
      options.scope === 'production'
        ? [
            ...policy.requiredRemotePlainVars,
            ...policy.requiredCommittedVars,
          ]
        : [...policy.requiredRemotePlainVars];
    plainVarSummary.requiredMissing = requiredPlainVars.filter(
      (key) => !varSet.has(key),
    );
    const forbiddenVarSet = new Set(policy.forbiddenKeys);
    plainVarSummary.forbiddenPresent = varNames.filter((key) =>
      forbiddenVarSet.has(key),
    );

    const varProblems: string[] = [];
    if (plainVarSummary.requiredMissing.length > 0) {
      varProblems.push(
        `missing required: ${plainVarSummary.requiredMissing.join(', ')}`,
      );
    }
    if (plainVarSummary.forbiddenPresent.length > 0) {
      varProblems.push(
        `forbidden: ${plainVarSummary.forbiddenPresent.join(', ')}`,
      );
    }

    plainVarSummary.status = varProblems.length === 0 ? 'ok' : 'drift';
    checks.push({
      id: `${options.scope}.plainVars`,
      label: `${label} plain-text vars`,
      status: plainVarSummary.status,
      detail:
        varProblems.length === 0
          ? `Required plain-text vars present (${requiredPlainVars.join(', ')}).`
          : varProblems.join('; '),
    });
  }

  // Named Preview vs Previews Base diff
  let diffFromPreviewsBase: PreviewsBaseDiff | undefined;
  if (options.scope === 'namedPreview' && options.previewsBaseSnapshot) {
    const baseSecrets = new Set(options.previewsBaseSnapshot.secretNames ?? []);
    const namedSecrets = new Set(options.remoteSecrets.names ?? []);
    const baseVars = new Set(options.previewsBaseSnapshot.plainVarNames ?? []);
    const namedVars = new Set(options.remotePlainVars.names ?? []);

    const secretsOnlyInNamedPreview =
      options.previewsBaseSnapshot.secretNames && options.remoteSecrets.names
        ? [...namedSecrets].filter((k) => !baseSecrets.has(k)).sort()
        : [];
    const secretsOnlyInPreviewsBase =
      options.previewsBaseSnapshot.secretNames && options.remoteSecrets.names
        ? [...baseSecrets].filter((k) => !namedSecrets.has(k)).sort()
        : [];
    const varsOnlyInNamedPreview =
      options.previewsBaseSnapshot.plainVarNames &&
      options.remotePlainVars.names
        ? [...namedVars].filter((k) => !baseVars.has(k)).sort()
        : [];
    const varsOnlyInPreviewsBase =
      options.previewsBaseSnapshot.plainVarNames &&
      options.remotePlainVars.names
        ? [...baseVars].filter((k) => !namedVars.has(k)).sort()
        : [];

    diffFromPreviewsBase = {
      secretsOnlyInNamedPreview,
      secretsOnlyInPreviewsBase,
      varsOnlyInNamedPreview,
      varsOnlyInPreviewsBase,
    };

    const hasDiff =
      secretsOnlyInNamedPreview.length > 0 ||
      secretsOnlyInPreviewsBase.length > 0 ||
      varsOnlyInNamedPreview.length > 0 ||
      varsOnlyInPreviewsBase.length > 0;

    if (hasDiff) {
      const parts: string[] = [];
      if (secretsOnlyInNamedPreview.length > 0) {
        parts.push(
          `secrets only in Named Preview: ${secretsOnlyInNamedPreview.join(', ')}`,
        );
      }
      if (secretsOnlyInPreviewsBase.length > 0) {
        parts.push(
          `secrets only in Previews Base: ${secretsOnlyInPreviewsBase.join(', ')}`,
        );
      }
      if (varsOnlyInNamedPreview.length > 0) {
        parts.push(
          `vars only in Named Preview: ${varsOnlyInNamedPreview.join(', ')}`,
        );
      }
      if (varsOnlyInPreviewsBase.length > 0) {
        parts.push(
          `vars only in Previews Base: ${varsOnlyInPreviewsBase.join(', ')}`,
        );
      }
      checks.push({
        id: 'namedPreview.diffFromPreviewsBase',
        label: 'Named Preview vs. Previews Base differences',
        status: 'ok',
        detail: `Informational diff: ${parts.join('; ')}.`,
      });
    } else if (
      options.previewsBaseSnapshot.secretNames &&
      options.remoteSecrets.names
    ) {
      checks.push({
        id: 'namedPreview.diffFromPreviewsBase',
        label: 'Named Preview vs. Previews Base differences',
        status: 'ok',
        detail: 'Matches Previews Base.',
      });
    }
  }

  return {
    scope: options.scope,
    label,
    status: worstStatus(checks.map((check) => check.status)),
    deployed: true,
    checks,
    secrets: secretSummary,
    plainVars: plainVarSummary,
    ...(diffFromPreviewsBase ? { diffFromPreviewsBase } : {}),
  };
}

export function evaluateFeatureFlags(options: {
  productionAppId?: string;
  previewAppId?: string;
  productionFlags: {
    status: CheckStatus;
    flags?: Record<string, FlagState>;
    detail?: string;
    missingPermissions?: string[];
  };
  previewFlags: {
    status: CheckStatus;
    flags?: Record<string, FlagState>;
    detail?: string;
    missingPermissions?: string[];
  };
}): FeatureFlagsEvaluation {
  const names = flagNames(FLAG_DEFAULTS);
  const checks: CheckItem[] = [];

  if (
    options.productionAppId &&
    options.previewAppId &&
    options.productionAppId === options.previewAppId
  ) {
    checks.push({
      id: 'flags.appIdSeparation',
      label: 'Flagship app_id separation',
      status: 'drift',
      detail: `Production and preview share Flagship app_id ${options.productionAppId}.`,
    });
  }

  if (options.productionFlags.status !== 'ok') {
    checks.push({
      id: 'flags.production',
      label: 'Production Flagship flags (scc)',
      status: options.productionFlags.status,
      detail:
        options.productionFlags.detail ??
        'Unable to read production Flagship flags.',
      ...(options.productionFlags.missingPermissions
        ? {
            missingPermissions: [...options.productionFlags.missingPermissions],
          }
        : {}),
    });
  }

  if (options.previewFlags.status !== 'ok') {
    checks.push({
      id: 'flags.preview',
      label: 'Preview Flagship flags (scc-preview)',
      status: options.previewFlags.status,
      detail:
        options.previewFlags.detail ?? 'Unable to read preview Flagship flags.',
      ...(options.previewFlags.missingPermissions
        ? { missingPermissions: [...options.previewFlags.missingPermissions] }
        : {}),
    });
  }

  const rows = names.map((name) => ({
    name,
    production:
      options.productionFlags.status === 'ok'
        ? (options.productionFlags.flags?.[name] ?? 'not created')
        : options.productionFlags.status === 'unknown'
          ? ('unknown' as const)
          : ('unavailable' as const),
    preview:
      options.previewFlags.status === 'ok'
        ? (options.previewFlags.flags?.[name] ?? 'not created')
        : options.previewFlags.status === 'unknown'
          ? ('unknown' as const)
          : ('unavailable' as const),
  }));

  if (options.productionFlags.status === 'ok') {
    checks.push({
      id: 'flags.production',
      label: 'Production Flagship flags (scc)',
      status: 'ok',
      detail: rows.map((row) => `${row.name}=${row.production}`).join(', '),
    });
  }

  if (options.previewFlags.status === 'ok') {
    const enabledOnPreview = rows
      .filter((row) => row.preview === 'on')
      .map((row) => row.name);
    const baseDetail = rows
      .map((row) => `${row.name}=${row.preview}`)
      .join(', ');
    checks.push({
      id: 'flags.preview',
      label: 'Preview Flagship flags (scc-preview)',
      status: 'ok',
      detail:
        enabledOnPreview.length > 0
          ? `${baseDetail} (enabled on preview: ${enabledOnPreview.join(', ')} — informational).`
          : baseDetail,
    });
  }

  return {
    status: worstStatus(checks.map((check) => check.status)),
    productionAppId: options.productionAppId,
    previewAppId: options.previewAppId,
    checks,
    flags: rows,
  };
}
