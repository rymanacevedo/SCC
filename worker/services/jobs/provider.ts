import type {
  Attribution,
  JobProvider,
  JobSearchRequest,
} from '../../../shared/schemas/jobs.ts';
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
};

export class JobProviderError extends Error {
  readonly provider: JobProvider;
  readonly status: number | undefined;

  constructor(provider: JobProvider, status?: number) {
    super(`${provider} search failed.`);
    this.name = 'JobProviderError';
    this.provider = provider;
    this.status = status;
  }
}

export class JobProvidersFailedError extends Error {
  constructor() {
    super('Every Job provider failed.');
    this.name = 'JobProvidersFailedError';
  }
}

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
