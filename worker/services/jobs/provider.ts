import { z } from 'zod';
import type {
  Attribution,
  JobProvider,
  JobSearchRequest,
  WorkMode,
} from '../../../shared/schemas/jobs.ts';
import { searchTerm } from '../../../shared/search-term.ts';
import { readBoundedJson } from '../../lib/body.ts';
import { withDeadline } from '../../lib/deadline.ts';
import { type CandidateOpening } from './opening.ts';
import { type LocationField, UNREADABLE } from './places.ts';

export const PROVIDER_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;

export type JobQuery = Pick<JobSearchRequest, 'area' | 'workMode'> & {
  /** Search keywords; absent when the request names no role, so the search covers all jobs. */
  role?: string;
};

export type ProviderResult = {
  /** Openings the source returned, before any was dropped. */
  rawCount: number;
  openings: CandidateOpening[];
};

/**
 * One external source of Openings. `search` makes one attempt under its own
 * Upstream deadline. It throws `UpstreamTimeoutError` when that passes,
 * `JobProviderError` for any other failure, and the signal's reason when the
 * client disconnects.
 */
export type JobProviderAdapter = {
  provider: JobProvider;
  attribution?: Attribution;
  search(query: JobQuery, signal?: AbortSignal): Promise<ProviderResult>;
  /** Work modes the source cannot identify, so a search for one never calls it. */
  unsupportedWorkModes?: readonly WorkMode[];
  /** When a failure means the quota ran out, the epoch ms to skip the provider until. */
  cooldownUntil?(failure: JobProviderError, now: number): number | undefined;
};

export class JobProviderError extends Error {
  readonly provider: JobProvider;
  readonly status: number | undefined;
  readonly retryAfter: string | undefined;

  constructor(provider: JobProvider, status?: number, retryAfter?: string) {
    super(`${provider} search failed.`);
    this.name = 'JobProviderError';
    this.provider = provider;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export class JobProvidersFailedError extends Error {
  constructor() {
    super('Every Job provider failed.');
    this.name = 'JobProvidersFailedError';
  }
}

/** A source field that reads as absent when it is null or malformed. */
export const optionalField = <T extends z.ZodType>(schema: T) =>
  schema.nullish().catch(undefined);

/** A location field, which reads as `UNREADABLE` and never as absent when malformed. */
export const locationField = z.union([
  z.string().trim().nullish(),
  z.unknown().transform((): LocationField => UNREADABLE),
]);

/**
 * Makes one attempt at a provider call. Any failure but a timeout or a
 * disconnect becomes a `JobProviderError`, so no URL or key reaches a log. A
 * redirect is a failure: following one would send the key headers to its target.
 * So is an answer over `PROVIDER_RESPONSE_MAX_BYTES`, which is never parsed.
 */
export const requestOpenings = (
  provider: JobProvider,
  { timeoutMs, signal }: { timeoutMs: number; signal?: AbortSignal },
  buildRequest: () => { url: string | URL } & Omit<
    RequestInit,
    'redirect' | 'signal'
  >,
  {
    itemsIn,
    limit,
    toOpenings,
  }: {
    itemsIn: (body: unknown) => unknown[];
    limit: number;
    toOpenings: (item: unknown) => CandidateOpening[];
  },
) =>
  withDeadline({ upstream: provider, timeoutMs, signal }, async (deadline) => {
    let response: Response | undefined;
    try {
      const { url, ...init } = buildRequest();
      response = await fetch(url, {
        ...init,
        redirect: 'manual',
        signal: deadline,
      });
      if (response.ok) {
        const body = await readBoundedJson(
          response,
          PROVIDER_RESPONSE_MAX_BYTES,
          deadline,
        );
        if (body.ok) {
          const items = itemsIn(body.value);
          return {
            rawCount: items.length,
            openings: items.slice(0, limit).flatMap(toOpenings),
          };
        }
      }
    } catch {}
    throw new JobProviderError(
      provider,
      response?.status,
      response?.headers.get('Retry-After') ?? undefined,
    );
  });

export const buildJobQuery = ({
  area,
  workMode,
  targetRole,
}: JobSearchRequest): JobQuery => ({
  area,
  workMode,
  role: searchTerm(targetRole),
});
