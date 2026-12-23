import { parseHttpsUrl } from '../../../shared/https-url.ts';
import type {
  ColoradoArea,
  JobSearchRequest,
  Opening,
  OpeningWorkMode,
  WorkMode,
} from '../../../shared/schemas/jobs.ts';
import {
  collapseWhitespace,
  trimTrailingSlashes,
  truncateText,
} from '../../../shared/text.ts';
import { AREA_TABLE } from './areas.ts';

export const DESCRIPTION_MAX_LENGTH = 600;
export const CANDIDATE_POOL_LIMIT = 20;
const FEDERAL_RESERVED_SLOTS = 5;

export type OpeningPlace = {
  city?: string;
  /** Two-letter code or full name; the country's name outside the US. */
  state?: string;
};

/** An Opening a Job provider returned, before it has a public id. */
export type CandidateOpening = Omit<Opening, 'id'> & {
  description: string;
  /** When no entry has a state, the source ties the Opening to no state. */
  places: OpeningPlace[];
  /** The source leaves the work location open until selection. */
  locationNegotiable?: boolean;
};

export type SearchScope = Pick<JobSearchRequest, 'area' | 'workMode'> & {
  searchedAt: Date;
};

export const isUnitedStates = (country: string) =>
  /^(?:US|USA|United States)$/i.test(country.trim());

const NO_PLACE =
  /^(?:anywhere(?: in the (?:US|U\.S\.|United States))?(?: \(remote job\))?|remote|nationwide|multiple locations|location negotiable after selection)$/i;

/** Reads "City, State"; the country and words like "Remote" or "Nationwide" name no place. */
function parsePlace(location: string): OpeningPlace {
  const parts = location
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part && !isUnitedStates(part) && !NO_PLACE.test(part));
  return {
    city: parts.length > 1 ? parts[0] : undefined,
    state: parts.at(-1)?.replace(/\s+\d{5}(?:-\d{4})?$/, ''),
  };
}

type Field = string | null | undefined;

/**
 * Reads one place from every field a source gives it. The state comes from the
 * state field, then "City, State" in any structured field, then a foreign
 * country, then the display location. A name with no state beside it counts as an
 * unknown state, so only an Opening that names no place at all reads as nationwide.
 */
export function readPlace(fields: {
  city?: Field;
  state?: Field;
  country?: Field;
  location?: Field;
  display?: Field;
}): OpeningPlace {
  const read = (field: Field) => parsePlace(field ?? '');
  const [named, located, shown] = [
    fields.city,
    fields.location,
    fields.display,
  ].map(read);
  const besideCity = ({ city, state }: OpeningPlace) => city && state;
  const country = fields.country?.trim();
  const city = named.city ?? named.state ?? located.city ?? shown.city;
  const alone = [located.state, shown.state, named.state].filter(Boolean);
  return {
    city,
    state:
      read(fields.state).state ||
      besideCity(located) ||
      besideCity(named) ||
      (country && !isUnitedStates(country) ? country : undefined) ||
      besideCity(shown) ||
      (alone.find((name) => name !== city) ?? alone[0]),
  };
}

/** Reads a source date as UTC when it names no timezone. */
export function parseSourceDate(value: string | null | undefined) {
  const match = value
    ?.trim()
    .match(/^(\d{4}-\d{2}-\d{2})(?:T(.+?)(Z|[+-]\d{2}:?\d{2})?)?$/);
  if (!match) return undefined;
  const [, date, time = '00:00:00', zone = 'Z'] = match;
  const offset = zone.replace(/(\d{2})(\d{2})$/, '$1:$2');
  const parsed = new Date(`${date}T${time}${offset}`);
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
 * slash. Undefined for anything else, a link with a username or password included.
 */
export function canonicalUrl(value: string) {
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

const normalized = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\bft\b/g, 'fort');

const areaCities = new Map(
  Object.entries(AREA_TABLE).map(([area, { cities }]) => [
    area,
    new Set(cities.map(normalized)),
  ]),
);

const inColorado = ({ state = '' }: OpeningPlace) =>
  ['co', 'colorado'].includes(normalized(state));

function inArea(place: OpeningPlace, area: ColoradoArea) {
  return (
    inColorado(place) &&
    (area === 'all-colorado' ||
      areaCities.get(area)?.has(normalized(place.city ?? '')) === true)
  );
}

function inScope(
  { places, workMode, locationNegotiable = false }: CandidateOpening,
  scope: SearchScope,
) {
  if (places.some((place) => inArea(place, scope.area))) return true;
  if (locationNegotiable && scope.area === 'all-colorado') return true;
  return (
    workMode === 'remote' &&
    (scope.workMode === 'any' || scope.workMode === 'remote') &&
    (places.some(inColorado) || places.every(({ state }) => !state))
  );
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

function identities(opening: CandidateOpening, area: ColoradoArea) {
  const { employer, title, places, location, sourceUrl } = opening;
  const place =
    places.find((candidate) => inArea(candidate, area)) ??
    places.find(inColorado);
  const company = normalized(employer);
  const job = [company, normalized(title), normalized(place?.city ?? location)];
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
  return { candidates: pooled(unique), dedupedCount: unique.length };
}
