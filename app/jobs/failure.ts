import type { Result } from '../../shared/result.ts';
import {
  canRetrySuggestions,
  suggestionFailure,
  type SuggestionFailure,
} from '../builder/suggestions.ts';

type FailedResult = Extract<Result<unknown>, { ok: false }>;

export type JobRequestFailure =
  | SuggestionFailure
  | 'unverified'
  | 'filtered'
  | 'rejected';

const UNAFFECTED = "Your Resume and Exports aren't affected.";
export const JOB_SEARCH_FAILURE_MESSAGES: Record<JobRequestFailure, string> = {
  region: `Job search isn't available in your region. ${UNAFFECTED}`,
  offline: `The job search couldn't connect. Check your internet connection and try again. ${UNAFFECTED}`,
  'rate-limited': `Job search limit reached. Please try again later. ${UNAFFECTED}`,
  generator: `The job search couldn't be completed right now. Please try again. ${UNAFFECTED}`,
  unverified: `We need to verify you before searching for jobs. Try again to verify. ${UNAFFECTED}`,
  filtered: `Some of the wording can't be used in a job search. Edit your role focus, or the Resume Sections you're matching with, then search again. ${UNAFFECTED}`,
  rejected: `This search couldn't be sent. Check your search options and Sections, then search again. ${UNAFFECTED}`,
};

export const ROLE_IDEAS_FAILURE_MESSAGES: Record<JobRequestFailure, string> = {
  region: `Role ideas aren't available in your region. ${UNAFFECTED}`,
  offline: `Role ideas couldn't load. Check your internet connection and try again. ${UNAFFECTED}`,
  'rate-limited': `Role idea limit reached. You can still type a role and search. ${UNAFFECTED}`,
  generator: `Role ideas couldn't be generated right now. Please try again. ${UNAFFECTED}`,
  unverified: `We need to verify you before suggesting role ideas. Try again to verify. ${UNAFFECTED}`,
  filtered: `Some of the wording can't be used for role ideas. Edit your interests, or the Resume Sections you're matching with, then try again. ${UNAFFECTED}`,
  rejected: `This request couldn't be sent. Check your interests and Sections, then try again. ${UNAFFECTED}`,
};

export function jobRequestFailure({
  error,
  status,
  code,
}: FailedResult): JobRequestFailure {
  if (status === 401) return 'unverified';
  if (status === 400) return code === 'filtered' ? 'filtered' : 'rejected';
  return suggestionFailure(error);
}

export const canRetryJobRequest = (failure: JobRequestFailure) =>
  failure === 'unverified' ||
  (failure !== 'filtered' &&
    failure !== 'rejected' &&
    canRetrySuggestions(failure));
