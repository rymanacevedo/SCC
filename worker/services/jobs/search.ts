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
import { createJSearchProvider } from './jsearch.ts';
import { selectCandidates } from './opening.ts';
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
  status: 'ok' | 'timeout' | 'error' | 'aborted';
  latencyMs: number;
  rawCount?: number;
  httpStatus?: number;
};

/** The PII-free facts one search reports, whether it succeeds or fails. */
export type JobSearchUsage = Pick<JobSearchRequest, 'area' | 'workMode'> & {
  providers: Partial<Record<JobProvider, ProviderUsage>>;
  dedupedCount: number;
  matchCount: number;
  partialSources: boolean;
  droppedCandidateIds: number;
  llmLatencyMs: number | null;
};

export const newJobSearchUsage = ({
  area,
  workMode,
}: JobSearchRequest): JobSearchUsage => ({
  area,
  workMode,
  providers: {},
  dedupedCount: 0,
  matchCount: 0,
  partialSources: false,
  droppedCandidateIds: 0,
  llmLatencyMs: null,
});

export const createJobProviders = ({
  usajobs,
  jsearch,
}: JobsEnvSchema): JobProviderAdapter[] => [
  ...(usajobs ? [createUsaJobsProvider(usajobs)] : []),
  ...(jsearch ? [createJSearchProvider(jsearch)] : []),
];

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

async function observedSearch(
  adapter: JobProviderAdapter,
  query: JobQuery,
  usage: JobSearchUsage,
  signal: AbortSignal,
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
      {
        upstream: adapter.provider,
        timeoutMs: RETRIEVAL_DEADLINE_MS,
        signal,
      },
      (deadline) => adapter.search(query, deadline),
    );
    observe({ status: 'ok', rawCount });
    return openings;
  } catch (error) {
    observe(failureUsage(error, signal));
    throw error;
  }
}

async function retrieveOpenings(
  adapters: JobProviderAdapter[],
  query: JobQuery,
  usage: JobSearchUsage,
  signal: AbortSignal,
) {
  const outcomes = await Promise.allSettled(
    adapters.map((adapter) => observedSearch(adapter, query, usage, signal)),
  );
  signal.throwIfAborted();
  const failures = outcomes.filter((outcome) => outcome.status === 'rejected');
  if (failures.length === outcomes.length) {
    const timedOut = failures.every(
      ({ reason }) => reason instanceof UpstreamTimeoutError,
    );
    throw timedOut && failures[0]
      ? failures[0].reason
      : new JobProvidersFailedError();
  }
  usage.partialSources = failures.length > 0;
  return outcomes.flatMap((outcome) =>
    outcome.status === 'fulfilled' ? outcome.value : [],
  );
}

/** Runs one search, filling `usage` as it goes so a failed search still reports it. */
export async function searchJobs(
  request: JobSearchRequest,
  {
    adapters,
    model,
    signal,
    usage,
    observeUsage,
  }: {
    adapters: JobProviderAdapter[];
    model: LanguageModel;
    signal: AbortSignal;
    usage: JobSearchUsage;
    observeUsage?: ObserveUsage;
  },
): Promise<JobSearchResponse> {
  const searchedAt = new Date();
  const candidates = selectCandidates(
    await retrieveOpenings(adapters, buildJobQuery(request), usage, signal),
    { ...request, searchedAt },
  );
  usage.dedupedCount = candidates.length;
  const respond = (
    results: JobSearchResponse['results'],
  ): JobSearchResponse => ({
    searchedAt: searchedAt.toISOString(),
    partialSources: usage.partialSources,
    attributions: adapters.flatMap(({ provider, attribution }) =>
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
    observeUsage,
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
