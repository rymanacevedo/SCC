import { z } from 'zod';
import type {
  Attribution,
  JobProvider,
  JobSearchRequest,
  WorkMode,
} from '../../../shared/schemas/jobs.ts';
import { withDeadline } from '../../lib/deadline.ts';
import type { CandidateOpening } from './opening.ts';

export type JobQuery = Pick<JobSearchRequest, 'area' | 'workMode'> & {
  /** Search keywords; absent when the request names no role, skill or degree. */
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

/**
 * Makes one attempt at a provider call. Any failure but a timeout or a
 * disconnect becomes a `JobProviderError`, so no URL or key reaches a log.
 */
export const requestOpenings = (
  provider: JobProvider,
  { timeoutMs, signal }: { timeoutMs: number; signal?: AbortSignal },
  send: (signal: AbortSignal) => Promise<Response>,
  read: (body: unknown) => ProviderResult,
) =>
  withDeadline({ upstream: provider, timeoutMs, signal }, async (deadline) => {
    let response: Response | undefined;
    try {
      response = await send(deadline);
      if (response.ok) return read(await response.json());
    } catch {}
    throw new JobProviderError(
      provider,
      response?.status,
      response?.headers.get('Retry-After') ?? undefined,
    );
  });

export function buildJobQuery({
  area,
  workMode,
  targetRole,
  resume: { experience = [], skills, education = [] },
}: JobSearchRequest): JobQuery {
  const role = [
    targetRole,
    ...experience
      .filter(({ currentlyEmployed }) => currentlyEmployed)
      .map(({ jobTitle }) => jobTitle),
    ...experience.map(({ jobTitle }) => jobTitle),
    ...(skills?.expertRecommended ?? []),
    ...(skills?.other ?? []),
    ...education.map(({ degree }) => degree),
  ]
    .map((text) => text?.trim())
    .find(Boolean);
  return { area, workMode, role };
}
