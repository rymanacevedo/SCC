import type { LanguageModel } from 'ai';
import type {
  JobProvider,
  JobSearchRequest,
  JobSearchResponse,
} from '../../../shared/schemas/jobs.ts';
import { UpstreamTimeoutError, withDeadline } from '../../lib/deadline.ts';
import type { JobsEnvSchema } from '../../lib/environment.ts';
import type { ObserveUsage } from '../generation.ts';
import { analyzeMatches } from '../job-match.ts';
import { InvalidGroundingError, joinMatches } from './join.ts';
import { createJoobleProvider } from './jooble.ts';
import { createJSearchProvider } from './jsearch.ts';
import { type CandidateOpening, selectCandidates } from './opening.ts';
import {
  buildJobQuery,
  type JobProviderAdapter,
  JobProviderError,
  JobProvidersFailedError,
  type JobQuery,
} from './provider.ts';
import { createUsaJobsProvider } from './usajobs.ts';

export const RETRIEVAL_DEADLINE_MS = 6_000;

export type ProviderUsage = {
  status: 'ok' | 'timeout' | 'error' | 'aborted' | 'cooldown';
  latencyMs: number;
  rawCount?: number;
  httpStatus?: number;
};

/**
 * The PII-free facts one search reports, whether it succeeds, fails or is
 * refused. The preferences are absent until the request body is validated.
 */
export type JobSearchUsage = Partial<
  Pick<JobSearchRequest, 'area' | 'workMode'>
> & {
  providers: Partial<Record<JobProvider, ProviderUsage>>;
  dedupedCount: number;
  matchCount: number;
  partialSources: boolean;
  droppedCandidateIds: number;
  inputTokens: number | null;
  outputTokens: number | null;
  llmLatencyMs: number | null;
};

export const newJobSearchUsage = (): JobSearchUsage => ({
  providers: {},
  dedupedCount: 0,
  matchCount: 0,
  partialSources: false,
  droppedCandidateIds: 0,
  inputTokens: null,
  outputTokens: null,
  llmLatencyMs: null,
});

/** Job providers in the order they are tried; the first to answer ends the tier. */
export type JobProviderTier = JobProviderAdapter[];

/** The provider cooldowns active when a search starts, and how to add one. */
export type ProviderCooldowns = {
  active: Readonly<Record<string, number>>;
  record(provider: JobProvider, until: number): void;
};

type Retrieval = {
  usage: JobSearchUsage;
  signal: AbortSignal;
  cooldowns: ProviderCooldowns;
};

export const createJobProviders = ({
  usajobs,
  jsearch,
  jooble,
}: JobsEnvSchema): JobProviderTier[] =>
  [
    usajobs ? [createUsaJobsProvider(usajobs)] : [],
    [
      ...(jsearch ? [createJSearchProvider(jsearch)] : []),
      ...(jooble ? [createJoobleProvider(jooble)] : []),
    ],
  ].filter((tier) => tier.length > 0);

function failureUsage(
  error: unknown,
  signal: AbortSignal,
): Pick<ProviderUsage, 'status' | 'httpStatus'> {
  if (signal.aborted) return { status: 'aborted' };
  if (error instanceof UpstreamTimeoutError) return { status: 'timeout' };
  return error instanceof JobProviderError && error.status !== undefined
    ? { status: 'error', httpStatus: error.status }
    : { status: 'error' };
}

const tiersFor = (tiers: JobProviderTier[], { workMode }: JobQuery) =>
  tiers
    .map((tier) =>
      tier.filter(
        ({ unsupportedWorkModes }) => !unsupportedWorkModes?.includes(workMode),
      ),
    )
    .filter((tier) => tier.length > 0);

const isTimeout = (error: unknown) => error instanceof UpstreamTimeoutError;

async function observedSearch(
  adapter: JobProviderAdapter,
  query: JobQuery,
  { usage, signal }: Retrieval,
  timeoutMs: number,
) {
  const started = Date.now();
  const observe = (outcome: Omit<ProviderUsage, 'latencyMs'>) => {
    usage.providers[adapter.provider] = {
      ...outcome,
      latencyMs: Date.now() - started,
    };
  };
  try {
    const { rawCount, openings } = await withDeadline(
      { upstream: adapter.provider, timeoutMs, signal },
      (deadline) => adapter.search(query, deadline),
    );
    observe({ status: 'ok', rawCount });
    return openings;
  } catch (error) {
    observe(failureUsage(error, signal));
    throw error;
  }
}

async function searchTier(
  tier: JobProviderTier,
  query: JobQuery,
  retrieval: Retrieval,
): Promise<{ openings: CandidateOpening[] } | { failures: unknown[] }> {
  const { usage, signal, cooldowns } = retrieval;
  const deadline = Date.now() + RETRIEVAL_DEADLINE_MS;
  const failures: unknown[] = [];
  for (const adapter of tier) {
    if (Object.hasOwn(cooldowns.active, adapter.provider)) {
      usage.providers[adapter.provider] = { status: 'cooldown', latencyMs: 0 };
      continue;
    }
    const timeLeft = deadline - Date.now();
    if (timeLeft <= 0) break;
    try {
      return {
        openings: await observedSearch(adapter, query, retrieval, timeLeft),
      };
    } catch (error) {
      signal.throwIfAborted();
      failures.push(error);
      const until =
        error instanceof JobProviderError
          ? adapter.cooldownUntil?.(error, Date.now())
          : undefined;
      if (until !== undefined) cooldowns.record(adapter.provider, until);
    }
  }
  return { failures };
}

async function retrieveOpenings(
  tiers: JobProviderTier[],
  query: JobQuery,
  retrieval: Retrieval,
) {
  const usableTiers = tiersFor(tiers, query);
  const outcomes = await Promise.all(
    usableTiers.map((tier) => searchTier(tier, query, retrieval)),
  );
  retrieval.signal.throwIfAborted();
  const failed = outcomes.flatMap((outcome) =>
    'failures' in outcome ? [outcome.failures] : [],
  );
  if (outcomes.length > 0 && failed.length === outcomes.length) {
    const failures = failed.flat();
    throw failures.length > 0 && failures.every(isTimeout)
      ? failures[0]
      : new JobProvidersFailedError();
  }
  retrieval.usage.partialSources =
    failed.length > 0 || usableTiers.length < tiers.length;
  return outcomes.flatMap((outcome) =>
    'openings' in outcome ? outcome.openings : [],
  );
}

/** Runs one search, filling `usage` as it goes so a failed search still reports it. */
export async function searchJobs(
  request: JobSearchRequest,
  {
    tiers,
    cooldowns,
    model,
    signal,
    usage,
    observeUsage,
  }: {
    tiers: JobProviderTier[];
    cooldowns: ProviderCooldowns;
    model: LanguageModel;
    signal: AbortSignal;
    usage: JobSearchUsage;
    observeUsage?: ObserveUsage;
  },
): Promise<JobSearchResponse> {
  const searchedAt = new Date();
  const { candidates, dedupedCount } = selectCandidates(
    await retrieveOpenings(tiers, buildJobQuery(request), {
      usage,
      signal,
      cooldowns,
    }),
    { ...request, searchedAt },
  );
  usage.dedupedCount = dedupedCount;
  const respond = (
    results: JobSearchResponse['results'],
  ): JobSearchResponse => ({
    searchedAt: searchedAt.toISOString(),
    partialSources: usage.partialSources,
    attributions: tiers
      .flat()
      .flatMap(({ provider, attribution }) =>
        attribution && results.some((result) => result.provider === provider)
          ? [attribution]
          : [],
      ),
    results,
  });
  if (candidates.length === 0) return respond([]);

  const started = Date.now();
  const analysis = await analyzeMatches(
    { ...request, openings: candidates },
    model,
    signal,
    (tokens) => {
      usage.inputTokens = tokens.inputTokens ?? null;
      usage.outputTokens = tokens.outputTokens ?? null;
      observeUsage?.(tokens);
    },
  ).finally(() => {
    usage.llmLatencyMs = Date.now() - started;
  });
  const { results, droppedCandidateIds } = await joinMatches(
    analysis,
    candidates,
  );
  usage.droppedCandidateIds = droppedCandidateIds;
  usage.matchCount = results.length;
  if (analysis.matches.length > 0 && results.length === 0)
    throw new InvalidGroundingError();
  return respond(results);
}
