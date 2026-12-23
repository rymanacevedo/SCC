import { parseHttpsUrl } from '../../../shared/https-url.ts';
import {
  type ColoradoArea,
  type JobSearchRequest,
  type Opening,
  OPENING_LIMITS,
  type OpeningWorkMode,
  type WorkMode,
} from '../../../shared/schemas/jobs.ts';
import {
  collapseWhitespace,
  trimTrailingSlashes,
  truncateText,
} from '../../../shared/text.ts';
import {
  inArea,
  inColorado,
  isPlaceless,
  normalized,
  type OpeningPlace,
} from './places.ts';

export const DESCRIPTION_MAX_LENGTH = 600;
export const CANDIDATE_POOL_LIMIT = 20;
const FEDERAL_RESERVED_SLOTS = 5;

/** An Opening a Job provider returned, before it has a public id. */
export type CandidateOpening = Omit<Opening, 'id'> & {
  description: string;
  /** The location evidence, read by the rule in ADR-0008. */
  places: OpeningPlace[];
  /** The source leaves the work location open until selection. */
  locationNegotiable?: boolean;
};

export type SearchScope = Pick<JobSearchRequest, 'area' | 'workMode'> & {
  searchedAt: Date;
};

/** Reads a source date as UTC when it names no timezone. */
export function parseSourceDate(value: string | null | undefined) {
  const match = value
    ?.trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})(?:T(.+?)(Z|[+-]\d{2}:?\d{2})?)?$/);
  if (!match) return undefined;
  const [, yearText, monthText, dayText, time = '00:00:00', zone = 'Z'] = match;
  const [year, month, day] = [yearText, monthText, dayText].map(Number);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  )
    return undefined;
  const offset = zone.replace(/(\d{2})(\d{2})$/, '$1:$2');
  const parsed = new Date(
    `${yearText}-${monthText}-${dayText}T${time}${offset}`,
  );
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

const PAY_PERIODS = {
  hour: 'per hour',
  day: 'per day',
  week: 'per week',
  month: 'per month',
  year: 'per year',
} as const;
export type PayPeriod = keyof typeof PAY_PERIODS;
const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  trailingZeroDisplay: 'stripIfInteger',
});

export function formatPay(min: number, max: number, period: PayPeriod) {
  const amounts = [...new Set([min, max])].map((pay) => dollars.format(pay));
  return `${amounts.join('–')} ${PAY_PERIODS[period]}`;
}

/**
 * The identity of an https link: no fragment, tracking parameters or trailing
 * slash. Undefined for anything else, a link that is too long or has a username or
 * password included.
 */
export function canonicalUrl(value: string) {
  if (value.length > OPENING_LIMITS.sourceUrl) return undefined;
  const url = parseHttpsUrl(value);
  if (!url) return undefined;
  url.hash = '';
  const tracking = [...url.searchParams.keys()].filter((name) =>
    /^(?:utm_.*|gclid|fbclid)$/i.test(name),
  );
  for (const name of tracking) url.searchParams.delete(name);
  url.searchParams.sort();
  url.pathname = trimTrailingSlashes(url.pathname);
  return url.href;
}

function inScope(
  { places, workMode, locationNegotiable = false }: CandidateOpening,
  scope: SearchScope,
) {
  if (places.some((place) => inArea(place, scope.area))) return true;
  const placeless = isPlaceless(places);
  return workMode === 'remote'
    ? placeless || places.some(inColorado)
    : placeless && locationNegotiable && scope.area === 'all-colorado';
}

/** The work modes an Opening can have to appear in a search for each arrangement. */
const FITTING_WORK_MODES: Record<
  Exclude<WorkMode, 'any'>,
  readonly OpeningWorkMode[]
> = {
  remote: ['remote'],
  hybrid: ['hybrid', 'telework'],
  onsite: ['onsite', 'telework', 'unknown'],
};

const fitsWorkMode = (opening: CandidateOpening, workMode: WorkMode) =>
  workMode === 'any' || FITTING_WORK_MODES[workMode].includes(opening.workMode);

function preferred(left: CandidateOpening, right: CandidateOpening) {
  const direct = ({ urlType }: CandidateOpening) =>
    Number(urlType === 'direct_employer');
  const paid = ({ compensation }: CandidateOpening) => Number(!!compensation);
  const posted = ({ postedAt }: CandidateOpening) =>
    postedAt ? Date.parse(postedAt) : 0;
  return (
    direct(right) - direct(left) ||
    paid(right) - paid(left) ||
    right.description.length - left.description.length ||
    posted(right) - posted(left)
  );
}

const normalizedTitle = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .trim();

function identities(opening: CandidateOpening, area: ColoradoArea) {
  const { employer, title, places, location, sourceUrl } = opening;
  const place =
    places.find((candidate) => inArea(candidate, area)) ??
    places.find(inColorado);
  const company = normalized(employer);
  const job = [
    company,
    normalizedTitle(title),
    normalized(place?.city ?? location),
  ];
  return [
    `url:${canonicalUrl(sourceUrl)}`,
    ...(company ? [`job:${job.join('|')}`] : []),
  ];
}

function deduplicated(openings: CandidateOpening[], area: ColoradoArea) {
  const seen = new Set<string>();
  const kept = new Set<CandidateOpening>();
  for (const opening of openings.toSorted(preferred)) {
    const keys = identities(opening, area);
    if (keys.some((key) => seen.has(key))) continue;
    for (const key of keys) seen.add(key);
    kept.add(opening);
  }
  return openings.filter((opening) => kept.has(opening));
}

function pooled(openings: CandidateOpening[]) {
  const isFederal = ({ provider }: CandidateOpening) => provider === 'usajobs';
  const federal = openings.filter(isFederal);
  const privateSector = openings.filter((opening) => !isFederal(opening));
  const keptPrivate = privateSector.slice(
    0,
    CANDIDATE_POOL_LIMIT - Math.min(federal.length, FEDERAL_RESERVED_SLOTS),
  );
  const kept = new Set([
    ...federal.slice(0, CANDIDATE_POOL_LIMIT - keptPrivate.length),
    ...keptPrivate,
  ]);
  return openings.filter((opening) => kept.has(opening));
}

const withinLimits = (opening: CandidateOpening): CandidateOpening => ({
  ...opening,
  title: truncateText(opening.title, OPENING_LIMITS.title),
  employer: truncateText(opening.employer, OPENING_LIMITS.employer),
  location: truncateText(opening.location, OPENING_LIMITS.location),
  source: truncateText(opening.source, OPENING_LIMITS.source),
  compensation:
    opening.compensation &&
    truncateText(opening.compensation, OPENING_LIMITS.compensation),
});

/**
 * Applies every rule an Opening must pass before Match analysis, in source order.
 * `dedupedCount` counts the Openings left before the pool cap.
 */
export function selectCandidates(
  openings: CandidateOpening[],
  scope: SearchScope,
) {
  const searchedAt = scope.searchedAt.getTime();
  const eligible = openings
    .filter(
      (opening) =>
        canonicalUrl(opening.sourceUrl) !== undefined &&
        !(opening.closesAt && Date.parse(opening.closesAt) < searchedAt) &&
        fitsWorkMode(opening, scope.workMode) &&
        inScope(opening, scope),
    )
    .map((opening) => ({
      ...opening,
      description: truncateText(
        collapseWhitespace(opening.description),
        DESCRIPTION_MAX_LENGTH,
      ),
    }));
  const unique = deduplicated(eligible, scope.area);
  return {
    candidates: pooled(unique).map(withinLimits),
    dedupedCount: unique.length,
  };
}
