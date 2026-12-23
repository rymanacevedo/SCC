import { z } from 'zod';
import {
  OPENING_LIMITS,
  type OpeningWorkMode,
} from '../../../shared/schemas/jobs.ts';
import {
  collapseWhitespace,
  trimTrailingSlashes,
  truncateText,
} from '../../../shared/text.ts';
import { plainText } from '../../lib/html.ts';
import { searchPlace } from './areas.ts';
import { type CandidateOpening } from './opening.ts';
import { locationText, readPlaces } from './places.ts';
import {
  type JobProviderAdapter,
  type JobQuery,
  locationField,
  optionalField,
  requestOpenings,
} from './provider.ts';

export const JOOBLE_BASE_URL = 'https://jooble.org';
export const JOOBLE_DEADLINE_MS = 4_000;
const RESULT_LIMIT = 20;
const WEEKLY_PAY_MIN = 100;
const DAY_MS = 86_400_000;

const responseSchema = z.object({ jobs: z.array(z.unknown()) });
const text = optionalField(z.string().trim());
const jobSchema = z.object({
  title: z.string().trim().min(1),
  location: locationField,
  snippet: text,
  salary: text,
  source: text,
  link: z.string(),
  company: text,
});
type Job = z.infer<typeof jobSchema>;

const searchUrl = (baseUrl: string, apiKey: string) =>
  `${trimTrailingSlashes(baseUrl)}/api/${encodeURIComponent(apiKey)}`;

function searchBody(query: JobQuery) {
  const { role = 'jobs', workMode } = query;
  const { place, radiusKm } = searchPlace(query);
  const flexible = workMode === 'remote' || workMode === 'hybrid';
  return {
    keywords: flexible ? `${role} ${workMode}` : role,
    location: place,
    ...(radiusKm && { radius: String(radiusKm) }),
    ResultOnPage: RESULT_LIMIT,
  };
}

const MODE_TERM = String.raw`(?:(?:an?|fully|currently)\s+)*(?:remote|hybrid|on[- ]?site)`;
const MODE_JOIN = String.raw`(?:\s*\/\s*|,\s*(?:or|nor|and)\s+|\s+(?:or|nor|and)\s+)`;
const NEGATED_MODE = new RegExp(
  String.raw`\b(?:not|no|non|neither)[\s-]+${MODE_TERM}(?:(?:,\s*${MODE_TERM})*${MODE_JOIN}${MODE_TERM})*\b`,
  'gi',
);
const HYBRID =
  /\bhybrid\b(?!\s+(?:vehicle|car|truck|engine|electric|batter|cloud|system|power))/i;
const REMOTE_HEADLINE =
  /\bremote\b(?!\s+(?:control|site|area|location|sensing|start))/i;
const REMOTE_PHRASE =
  /\b(?:fully|100%)\s+remote\b|\bremote\s+(?:work|position|role|job|opportunit|schedule)|\bwork(?:ing|s)?\s+(?:from\s+home|remotely)\b|\btelecommut|\bwfh\b/i;
const ONSITE_HEADLINE = /\b(?:on[- ]?site|in[- ]person)\b/i;
const ONSITE_PHRASE =
  /\b(?:on[- ]?site|in[- ]person)\s+(?:work|position|role|job|schedule|only)|\bwork(?:ing|s)?\s+(?:on[- ]?site|in[- ]person)\b/i;

function workModeOf(
  { title, location }: Job,
  description: string,
): OpeningWorkMode {
  const headline = `${title} ${locationText(location)}`.replace(
    NEGATED_MODE,
    ' ',
  );
  const details = description.replace(NEGATED_MODE, ' ');
  if (HYBRID.test(headline) || HYBRID.test(details)) return 'hybrid';
  const remote = REMOTE_HEADLINE.test(headline) || REMOTE_PHRASE.test(details);
  const onsite = ONSITE_HEADLINE.test(headline) || ONSITE_PHRASE.test(details);
  if (remote === onsite) return 'unknown';
  return remote ? 'remote' : 'onsite';
}

const WEEKLY = /\b(?:per|a)\s+week\b|\bweekly\b|\/\s*(?:week|wk)\b/i;

function firstAmount(pay: string) {
  const [, digits, thousands] =
    pay.match(/\$\s*(\d[\d,]*(?:\.\d+)?)(k\b)?/i) ??
    pay.match(/(\d[\d,]*(?:\.\d+)?)(k\b)?/i) ??
    [];
  return Number(digits?.replaceAll(',', '')) * (thousands ? 1_000 : 1);
}

function payOf({ salary }: Job) {
  const pay = truncateText(
    collapseWhitespace(salary ?? ''),
    OPENING_LIMITS.compensation,
  ).trim();
  if (!/[1-9]/.test(pay)) return undefined;
  return WEEKLY.test(pay) && firstAmount(pay) < WEEKLY_PAY_MIN
    ? undefined
    : pay;
}

function toOpenings(item: unknown): CandidateOpening[] {
  const parsed = jobSchema.safeParse(item);
  if (!parsed.success) return [];
  const job = parsed.data;
  const description = plainText(job.snippet ?? '');
  return [
    {
      title: job.title,
      employer: job.company ?? '',
      location: locationText(job.location),
      workMode: workModeOf(job, description),
      provider: 'jooble',
      source: job.source || 'Jooble',
      sourceUrl: job.link,
      urlType: 'vendor_redirect',
      fairChance: 'unknown',
      compensation: payOf(job),
      description,
      places: readPlaces([{ location: job.location }]),
    },
  ];
}

export const createJoobleProvider = ({
  apiKey,
  baseUrl = JOOBLE_BASE_URL,
}: {
  apiKey: string;
  baseUrl?: string;
}): JobProviderAdapter => ({
  provider: 'jooble',
  attribution: {
    provider: 'jooble',
    label: 'Jooble',
    url: 'https://jooble.org',
  },
  cooldownUntil: ({ status }, now) =>
    status === 429 ? (Math.floor(now / DAY_MS) + 1) * DAY_MS : undefined,
  search: (query, signal) =>
    requestOpenings(
      'jooble',
      { timeoutMs: JOOBLE_DEADLINE_MS, signal },
      () => ({
        url: searchUrl(baseUrl, apiKey),
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(searchBody(query)),
      }),
      {
        itemsIn: (body) => responseSchema.parse(body).jobs,
        limit: RESULT_LIMIT,
        toOpenings,
      },
    ),
});
