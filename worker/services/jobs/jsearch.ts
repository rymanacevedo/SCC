import { z } from 'zod';
import { AREA_TABLE } from './areas.ts';
import {
  type CandidateOpening,
  canonicalUrl,
  collapseWhitespace,
  formatPay,
  isUnitedStates,
  type OpeningPlace,
  parseSourceDate,
} from './opening.ts';
import {
  type JobProviderAdapter,
  type JobQuery,
  optionalField,
  requestOpenings,
} from './provider.ts';

export const JSEARCH_BASE_URL = 'https://api.openwebninja.com';
export const JSEARCH_DEADLINE_MS = 3_500;
const RESULT_LIMIT = 10;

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
const NO_PLACE = /^(?:anywhere|remote)$/i;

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

function searchUrl(
  baseUrl: string,
  { area, workMode, role = 'jobs' }: JobQuery,
) {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}/jsearch/search-v2`);
  const remote = workMode === 'remote';
  const { hub, radiusKm } = AREA_TABLE[remote ? 'all-colorado' : area];
  const place = hub ? `${hub}, Colorado` : 'Colorado';
  url.searchParams.set('query', `${role} in ${place}`);
  url.searchParams.set('num_pages', '1');
  url.searchParams.set('country', 'us');
  url.searchParams.set('date_posted', 'month');
  if (remote) url.searchParams.set('work_from_home', 'true');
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
  const parts = (job_location ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part && !isUnitedStates(part) && !NO_PLACE.test(part));
  return {
    city: job_city || (parts.length > 1 ? parts[0] : undefined),
    state: job_state || parts.at(-1),
  };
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
      description: job.job_description ?? '',
      places: [placeOf(job)],
    },
  ];
}

export const createJSearchProvider = ({
  apiKey,
  baseUrl = JSEARCH_BASE_URL,
}: {
  apiKey: string;
  baseUrl?: string;
}): JobProviderAdapter => ({
  provider: 'jsearch',
  search: (query, signal) =>
    requestOpenings(
      'jsearch',
      { timeoutMs: JSEARCH_DEADLINE_MS, signal },
      (deadline) =>
        fetch(searchUrl(baseUrl, query), {
          headers: { 'x-api-key': apiKey },
          signal: deadline,
        }),
      (body) => {
        const jobs = responseSchema.parse(body).data.slice(0, RESULT_LIMIT);
        return { rawCount: jobs.length, openings: jobs.flatMap(toOpenings) };
      },
    ),
});
