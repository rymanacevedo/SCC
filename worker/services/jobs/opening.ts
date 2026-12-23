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
import { AREA_TABLE } from './areas.ts';

export const DESCRIPTION_MAX_LENGTH = 600;
export const CANDIDATE_POOL_LIMIT = 20;
const FEDERAL_RESERVED_SLOTS = 5;

export type OpeningPlace = {
  city?: string;
  /**
   * Two-letter code or full name; the country outside the US. A place whose
   * state the source does not give holds its own name here. Absent when the
   * source names no place.
   */
  state?: string;
  /** Outside the US, where the country code CO is not Colorado. */
  abroad?: boolean;
  /** The source gives a location that cannot be read, so it may be anywhere. */
  unreadable?: boolean;
};

/** A location field a source gives in a form that cannot be read. */
export const UNREADABLE = { unreadable: true } as const;
export type LocationField = string | null | undefined | typeof UNREADABLE;
export type LocationFields = {
  city?: LocationField;
  state?: LocationField;
  country?: LocationField;
  location?: LocationField;
};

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

const isUnitedStates = (country: string) =>
  /^(?:US|USA|United States)$/i.test(country.trim());

const NO_PLACE =
  /^(?:anywhere(?: in the (?:US|U\.S\.|United States))?(?: \(remote job\))?|remote|nationwide|multiple locations|location negotiable after selection)$/i;

export const locationText = (field: LocationField) =>
  typeof field === 'string' ? field.trim() : '';

const isUnreadable = (field: LocationField) =>
  field === UNREADABLE || /^[^\p{L}]+$/u.test(locationText(field));

/** Reads "City, State"; the country and words like "Remote" or "Nationwide" name no place. */
function parsePlace(field: LocationField): OpeningPlace {
  if (isUnreadable(field)) return { unreadable: true };
  const parts = locationText(field)
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part && !isUnitedStates(part) && !NO_PLACE.test(part));
  return {
    city: parts.length > 1 ? parts[0] : undefined,
    state: parts.at(-1)?.replace(/\s+\d{5}(?:-\d{4})?$/, ''),
  };
}

const isSameName = (left = '', right = '') =>
  normalized(left) === normalized(right);

function readPlace(fields: LocationFields, shown: OpeningPlace): OpeningPlace {
  const unreadable = Object.values(fields).some(isUnreadable);
  const country = isUnreadable(fields.country)
    ? ''
    : locationText(fields.country);
  if (country && !isUnitedStates(country))
    return { state: country, abroad: true, unreadable };
  const [inCity, inState, inLocation] = [
    fields.city,
    fields.state,
    fields.location,
  ].map(parsePlace);
  const city = inCity.city ?? inCity.state ?? inLocation.city;
  const name = city ?? inLocation.state;
  const besideCity = (place: OpeningPlace) => place.city && place.state;
  const besideNamed =
    city && !isSameName(inLocation.state, city) ? inLocation.state : undefined;
  const isShown =
    name && (shown.city ? isSameName(shown.city, name) : city !== undefined);
  return {
    city: city ?? (isShown ? name : undefined),
    state:
      inState.state ||
      besideCity(inLocation) ||
      besideCity(inCity) ||
      besideNamed ||
      (isShown && shown.state) ||
      name,
    unreadable,
  };
}

/**
 * Reads the location evidence of one Opening from its location entries. The
 * display location counts when no entry names a place, and gives the state of a
 * city listed without one.
 */
export function readPlaces(
  entries: readonly LocationFields[],
  display?: LocationField,
): OpeningPlace[] {
  const shown = parsePlace(display);
  const places = entries.map((entry) => readPlace(entry, shown));
  return places.some(({ state }) => state) ? places : [...places, shown];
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

const inColorado = ({ state = '', abroad = false }: OpeningPlace) =>
  !abroad && ['co', 'colorado'].includes(normalized(state));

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
  const namesNoPlace = places.every(
    ({ state, unreadable }) => !state && !unreadable,
  );
  return workMode === 'remote'
    ? namesNoPlace || places.some(inColorado)
    : namesNoPlace && locationNegotiable && scope.area === 'all-colorado';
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

/** Runs after copies are found, so a cut never makes two Openings look alike. */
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
