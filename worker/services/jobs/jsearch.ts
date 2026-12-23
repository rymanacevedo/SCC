import { z } from 'zod';
import { retryAfterMs } from '../../../shared/retry-after.ts';
import {
  collapseWhitespace,
  trimTrailingSlashes,
} from '../../../shared/text.ts';
import { searchPlace } from './areas.ts';
import {
  type CandidateOpening,
  canonicalUrl,
  formatPay,
  isUnitedStates,
  type OpeningPlace,
  parsePlace,
  parseSourceDate,
} from './opening.ts';
import {
  type JobProviderAdapter,
  type JobProviderError,
  type JobQuery,
  optionalField,
  requestOpenings,
} from './provider.ts';

export const JSEARCH_BASE_URL = 'https://api.openwebninja.com';
export const JSEARCH_DEADLINE_MS = 3_500;
const RESULT_LIMIT = 10;
const QUOTA_STATUSES = [402, 403, 429];
const DAY_MS = 86_400_000;
const COOLDOWN_MAX_MS = 31 * DAY_MS;

const responseSchema = z.object({
  data: z.union([
    z.array(z.unknown()),
    z.object({ jobs: z.array(z.unknown()) }).transform(({ jobs }) => jobs),
  ]),
});
const text = optionalField(z.string().trim());
const flag = optionalField(z.boolean());
const amount = optionalField(z.number().positive());
const period = optionalField(
  z
    .string()
    .toLowerCase()
    .pipe(z.enum(['hour', 'day', 'week', 'month', 'year'])),
);

const jobSchema = z.object({
  job_title: z.string().trim().min(1),
  employer_name: z.string().trim(),
  job_publisher: text,
  job_apply_link: text,
  job_apply_is_direct: flag,
  apply_options: z
    .array(z.object({ publisher: text, apply_link: text, is_direct: flag }))
    .catch([]),
  job_is_remote: flag,
  job_description: text,
  job_posted_at_datetime_utc: text,
  job_offer_expiration_datetime_utc: text,
  job_location: text,
  job_city: text,
  job_state: text,
  job_country: text,
  job_min_salary: amount,
  job_max_salary: amount,
  job_salary_period: period,
  job_salary_string: text,
});
type Job = z.infer<typeof jobSchema>;

function searchUrl(baseUrl: string, query: JobQuery) {
  const { workMode, role = 'jobs' } = query;
  const url = new URL(`${trimTrailingSlashes(baseUrl)}/jsearch/search-v2`);
  const { place, radiusKm } = searchPlace(query);
  url.searchParams.set('query', `${role} in ${place}`);
  url.searchParams.set('num_pages', '1');
  url.searchParams.set('country', 'us');
  url.searchParams.set('date_posted', 'month');
  if (workMode === 'remote') url.searchParams.set('work_from_home', 'true');
  if (radiusKm) url.searchParams.set('radius', String(radiusKm));
  return url;
}

function linkOf(
  job: Job,
): Pick<CandidateOpening, 'source' | 'sourceUrl' | 'urlType'> {
  const direct = job.apply_options.find(
    ({ apply_link, is_direct }) =>
      is_direct && apply_link && canonicalUrl(apply_link),
  );
  return {
    source: (direct ? direct.publisher : job.job_publisher) || 'JSearch',
    sourceUrl: direct?.apply_link ?? job.job_apply_link ?? '',
    urlType:
      direct || job.job_apply_is_direct ? 'direct_employer' : 'vendor_redirect',
  };
}

function placeOf({ job_city, job_state, job_location }: Job): OpeningPlace {
  const { city, state } = parsePlace(job_location || job_city || '');
  return { city: job_city || city, state: job_state || state };
}

function payOf({
  job_min_salary: min,
  job_max_salary: max,
  job_salary_period: period,
  job_salary_string,
}: Job) {
  return min && max && period && min <= max
    ? formatPay(min, max, period)
    : collapseWhitespace(job_salary_string ?? '') || undefined;
}

function toOpenings(item: unknown): CandidateOpening[] {
  const parsed = jobSchema.safeParse(item);
  if (!parsed.success) return [];
  const job = parsed.data;
  if (job.job_country && !isUnitedStates(job.job_country)) return [];
  return [
    {
      title: job.job_title,
      employer: job.employer_name,
      location:
        job.job_location ||
        [job.job_city, job.job_state].filter(Boolean).join(', '),
      workMode: job.job_is_remote ? 'remote' : 'unknown',
      provider: 'jsearch',
      ...linkOf(job),
      fairChance: 'unknown',
      compensation: payOf(job),
      postedAt: parseSourceDate(job.job_posted_at_datetime_utc),
      closesAt: parseSourceDate(job.job_offer_expiration_datetime_utc),
      description: job.job_description ?? '',
      places: [placeOf(job)],
    },
  ];
}

function cooldownUntil({ status, retryAfter }: JobProviderError, now: number) {
  if (!status || !QUOTA_STATUSES.includes(status)) return undefined;
  const wait = retryAfterMs(retryAfter, now) ?? 0;
  return now + (wait > 0 && wait <= COOLDOWN_MAX_MS ? wait : DAY_MS);
}

export const createJSearchProvider = ({
  apiKey,
  baseUrl = JSEARCH_BASE_URL,
}: {
  apiKey: string;
  baseUrl?: string;
}): JobProviderAdapter => ({
  provider: 'jsearch',
  unsupportedWorkModes: ['hybrid'],
  cooldownUntil,
  search: (query, signal) =>
    requestOpenings(
      'jsearch',
      { timeoutMs: JSEARCH_DEADLINE_MS, signal },
      () => ({
        url: searchUrl(baseUrl, query),
        headers: { 'x-api-key': apiKey },
      }),
      (body) => {
        const jobs = responseSchema.parse(body).data.slice(0, RESULT_LIMIT);
        return { rawCount: jobs.length, openings: jobs.flatMap(toOpenings) };
      },
    ),
});
