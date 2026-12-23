import type { ColoradoArea } from '../../../shared/schemas/jobs.ts';
import { usStates } from '../../../shared/usStates.ts';
import { AREA_TABLE } from './areas.ts';

/** One place a source names, or one it gives that cannot be read. */
export type OpeningPlace = {
  city?: string;
  /** Two-letter code or full name; the country or region outside the US. */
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

export const locationText = (field: LocationField) =>
  typeof field === 'string' ? field.trim() : '';

export const normalized = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\bft\b/g, 'fort');

const isSameName = (left = '', right = '') =>
  normalized(left) === normalized(right);

const STATES = [
  ...usStates,
  { value: 'AS', label: 'American Samoa' },
  { value: 'GU', label: 'Guam' },
  { value: 'MP', label: 'Northern Mariana Islands' },
  { value: 'PR', label: 'Puerto Rico' },
  { value: 'VI', label: 'Virgin Islands' },
];
const stateCodes = new Map(
  STATES.flatMap(({ value, label }) => [
    [normalized(value), value],
    [normalized(label), value],
  ]),
);
const stateCode = (text = '') =>
  stateCodes.get(normalized(text.replaceAll('.', '')));

const pattern = (key: 'value' | 'label') =>
  STATES.map((state) => state[key]).join('|');
const ENDS_IN_STATE_CODE = new RegExp(`^(.+?)\\s+(${pattern('value')})$`);
const ENDS_IN_STATE_NAME = new RegExp(`^(.+?)\\s+(${pattern('label')})$`, 'i');

const UNITED_STATES = String.raw`united states(?: of america)?|u\.?s\.?(?:a\.?)?`;
const isUnitedStates = (country: string) =>
  new RegExp(`^(?:${UNITED_STATES})$`, 'i').test(country);
const NO_PLACE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:(?:in (?:the )?)?(?:${UNITED_STATES})|(?:fully |100% ?)?remote(?: job| work)?|work from home|anywhere|nationwide|multiple locations|location negotiable after selection)(?![\p{L}\p{N}])`,
  'giu',
);
const BETWEEN_PLACES = /[;|]|\s+or\s+/;
const LEADING_IN = /^in\s+(?:the\s+)?/;
const OUTER_PUNCTUATION = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const ZIP = /\s+\d{5}(?:-\d{4})?$/;
const hasLetter = (text: string) => /\p{L}/u.test(text);

function parsePlace(text: string): OpeningPlace[] {
  const parts = text
    .replace(NO_PLACE, ',')
    .split(',')
    .map((part) => part.replace(OUTER_PUNCTUATION, '').replace(LEADING_IN, ''))
    .filter(Boolean);
  const names = parts.filter(hasLetter);
  const last = names.pop()?.replace(ZIP, '');
  if (!last) return parts.length > 0 || !hasLetter(text) ? [UNREADABLE] : [];
  const [, city, state = last] =
    (!stateCode(last) &&
      (ENDS_IN_STATE_CODE.exec(last) ?? ENDS_IN_STATE_NAME.exec(last))) ||
    [];
  if (city) names.push(city);
  return names.length > 0 || stateCode(state)
    ? [{ city: names[0], state }]
    : [{ city: last }];
}

function parsePlaces(field: LocationField): OpeningPlace[] {
  const text = locationText(field);
  if (field === UNREADABLE || (text && !hasLetter(text))) return [UNREADABLE];
  return text
    .split(BETWEEN_PLACES)
    .filter((part) => part.trim())
    .flatMap(parsePlace);
}

const namesPlace = ({ city, state }: OpeningPlace) => Boolean(city || state);

const areaCities = new Map(
  Object.entries(AREA_TABLE).map(([area, { cities }]) => [
    area,
    new Set(cities.map(normalized)),
  ]),
);
const isListedCity = (city: string) =>
  [...areaCities.values()].some((cities) => cities.has(normalized(city)));

const sameState = (left?: string, right?: string) => {
  const code = stateCode(left);
  return Boolean(code && code === stateCode(right));
};

function readEntry(
  fields: LocationFields,
  shown: OpeningPlace[],
): OpeningPlace[] {
  const country = locationText(fields.country);
  if (hasLetter(country) && !isUnitedStates(country))
    return [{ state: country, abroad: true }];
  const [inState, inCity, inLocation, inCountry] = [
    fields.state,
    fields.city,
    fields.location,
    fields.country,
  ].map(parsePlaces);
  const state = stateCode(inState[0]?.state);
  const [own] = inCity;
  const ownCity = own?.city ?? own?.state;
  const ownState = own?.city ? own.state : undefined;
  const ownConflictsState = Boolean(
    state && ownState && !sameState(ownState, state),
  );
  const knownState = state ?? ownState;
  const only = inLocation.length === 1 ? inLocation[0] : undefined;
  const canMergeOnly = Boolean(
    only &&
      (!ownCity || !only.city || isSameName(only.city, ownCity)) &&
      (!knownState || !only.state || sameState(only.state, knownState)),
  );
  const merged = canMergeOnly ? only : undefined;
  const city = ownConflictsState ? undefined : (ownCity ?? merged?.city);
  const stateBeside = (places: OpeningPlace[]) =>
    city
      ? places.find((place) => place.state && isSameName(place.city, city))
          ?.state
      : undefined;
  const place: OpeningPlace = {
    city,
    state:
      state ??
      ownState ??
      (merged?.city && merged.state) ??
      stateBeside(inLocation) ??
      (!city || isListedCity(city) ? merged?.state : undefined) ??
      stateBeside(shown) ??
      own?.state,
    unreadable:
      [...inState, ...inCity, ...inLocation, ...inCountry].some(
        (read) => read.unreadable,
      ) ||
      (inState.length > 0 && !state),
  };
  const extraOwn = ownConflictsState && own ? [own] : [];
  const extraLocation = only
    ? canMergeOnly || (!only.city && Boolean(knownState))
      ? []
      : [only]
    : inLocation;
  return [place, ...extraOwn, ...extraLocation];
}

/**
 * Reads the location evidence of one Opening from its location entries, by the
 * rule in ADR-0008. The display location counts when no entry names a place, and
 * gives the state of the same city listed without one.
 */
export function readPlaces(
  entries: readonly LocationFields[],
  display?: LocationField,
): OpeningPlace[] {
  const shown = parsePlaces(display);
  const places = entries.flatMap((entry) => readEntry(entry, shown));
  return places.some(namesPlace) ? places : [...places, ...shown];
}

/** Whether a source gives no location at all, readable or not. */
export const isPlaceless = (places: OpeningPlace[]) =>
  !places.some((place) => namesPlace(place) || place.unreadable);

export const inColorado = ({ state, abroad = false }: OpeningPlace) =>
  !abroad && stateCode(state) === 'CO';

export const inArea = (place: OpeningPlace, area: ColoradoArea) =>
  inColorado(place) &&
  (area === 'all-colorado' ||
    areaCities.get(area)?.has(normalized(place.city ?? '')) === true);
