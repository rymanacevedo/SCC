import { describe, expect, test } from 'bun:test';
import {
  everyMatch,
  joobleBody,
  joobleJob,
  jobSearchBody,
  jobSearchRequest,
  type JobSearchAnswer,
  jsearchBody,
  jsearchJob,
  setUpJobSearch,
  stubJobProviders,
  threeProviderEnv,
  usaJobsBody,
  usaJobsItem,
} from '../test/job-search.ts';
import { createMockJsonModel } from '../test/mock-model.ts';
import { createApiRouter } from './router.ts';

setUpJobSearch();

type Evidence =
  | 'in the area'
  | 'elsewhere in Colorado'
  | 'outside Colorado'
  | 'no evidence'
  | 'unreadable';
type Kept = { denver: boolean; colorado: boolean };

const NEITHER: Kept = { denver: false, colorado: false };
const COLORADO_ONLY: Kept = { denver: false, colorado: true };
const BOTH: Kept = { denver: true, colorado: true };

const KEPT: Record<Evidence, { local: Kept; remote: Kept }> = {
  'in the area': { local: BOTH, remote: BOTH },
  'elsewhere in Colorado': { local: COLORADO_ONLY, remote: BOTH },
  'outside Colorado': { local: NEITHER, remote: NEITHER },
  'no evidence': { local: NEITHER, remote: BOTH },
  unreadable: { local: NEITHER, remote: NEITHER },
};
const KEPT_WHEN_NEGOTIABLE: typeof KEPT = {
  ...KEPT,
  'no evidence': { local: COLORADO_ONLY, remote: BOTH },
};

const KEYS = {
  usajobs: 'USAJOBS_API_KEY',
  jsearch: 'JSEARCH_API_KEY',
  jooble: 'JOOBLE_API_KEY',
} as const;

async function isKept(
  provider: keyof typeof KEYS,
  payload: unknown,
  area: string,
) {
  stubJobProviders({ [provider]: () => Response.json(payload) });
  const others = Object.entries(KEYS)
    .filter(([name]) => name !== provider)
    .map(([, key]) => [key, undefined]);
  const response = await createApiRouter(
    { ...threeProviderEnv, ...Object.fromEntries(others) },
    { resolveModel: () => createMockJsonModel({ matches: everyMatch }) },
  ).fetch(jobSearchRequest({ ...jobSearchBody, area }));
  expect(response.status).toBe(200);
  const { results } = (await response.json()) as JobSearchAnswer;
  return results.length > 0;
}

async function keptFrom(
  provider: keyof typeof KEYS,
  payload: (remote: boolean) => unknown,
) {
  const kept = async (remote: boolean): Promise<Kept> => ({
    denver: await isKept(provider, payload(remote), 'denver-metro'),
    colorado: await isKept(provider, payload(remote), 'all-colorado'),
  });
  return { local: await kept(false), remote: await kept(true) };
}

describe('USAJOBS locations', () => {
  const denver = { LocationName: 'Denver, Colorado', CityName: 'Denver' };
  const pueblo = { LocationName: 'Pueblo, Colorado', CityName: 'Pueblo' };
  const cheyenne = { LocationName: 'Cheyenne, Wyoming', CityName: 'Cheyenne' };
  const NEGOTIABLE = 'Location Negotiable After Selection';

  const keptAt = (locations: unknown, display: unknown) =>
    keptFrom('usajobs', (remote) => {
      const item = usaJobsItem({ remote });
      Object.assign(item.MatchedObjectDescriptor, {
        PositionLocation: locations,
        PositionLocationDisplay: display,
      });
      return usaJobsBody([item]);
    });

  test.each<[string, Evidence, unknown]>([
    ['a city in the area', 'in the area', [denver]],
    ['a city elsewhere in Colorado', 'elsewhere in Colorado', [pueblo]],
    ['a city in Wyoming', 'outside Colorado', [cheyenne]],
    ['Wyoming and Denver', 'in the area', [cheyenne, denver]],
    ['Denver and Wyoming', 'in the area', [denver, cheyenne]],
    [
      'Wyoming and nationwide',
      'outside Colorado',
      [cheyenne, { LocationName: 'Nationwide' }],
    ],
    [
      'nationwide and Wyoming',
      'outside Colorado',
      [{ LocationName: 'Nationwide' }, cheyenne],
    ],
    [
      'Wyoming and negotiable',
      'outside Colorado',
      [cheyenne, { LocationName: NEGOTIABLE }],
    ],
    [
      'negotiable and Wyoming',
      'outside Colorado',
      [{ LocationName: NEGOTIABLE }, cheyenne],
    ],
    ['a city and no state', 'outside Colorado', [{ CityName: 'Denver' }]],
    [
      'the codes CO and CO in Colombia',
      'outside Colorado',
      [
        {
          CityName: 'Bogotá',
          CountrySubDivisionCode: 'CO',
          CountryCode: 'CO',
        },
      ],
    ],
    [
      'a Space Force base',
      'in the area',
      [
        {
          LocationName: 'Buckley Space Force Base, Colorado',
          CityName: 'Buckley Space Force Base, Colorado',
        },
      ],
    ],
    [
      'Denver and Cheyenne in one text',
      'in the area',
      [{ LocationName: 'Cheyenne, WY; Denver, CO' }],
    ],
    [
      'a placeholder state beside Denver, Colorado',
      'in the area',
      [{ ...denver, CountrySubDivisionCode: 'N/A' }],
    ],
    [
      'a placeholder state alone',
      'unreadable',
      [{ CountrySubDivisionCode: 'N/A' }],
    ],
    ['no list', 'no evidence', undefined],
    ['a null list', 'no evidence', null],
    ['an empty list', 'no evidence', []],
    ['an entry with no fields', 'no evidence', [{}]],
    [
      'an entry of null fields',
      'no evidence',
      [{ LocationName: null, CityName: null }],
    ],
    [
      'an entry of empty strings',
      'no evidence',
      [{ LocationName: '', CityName: ' ' }],
    ],
    ['text for the list', 'unreadable', 'Denver, Colorado'],
    ['an object for the list', 'unreadable', cheyenne],
    ['a null entry', 'unreadable', [null]],
    ['a number for an entry', 'unreadable', [5]],
    ['text for an entry', 'unreadable', ['Cheyenne, Wyoming']],
    ['a number for a field', 'unreadable', [{ LocationName: 5 }]],
    [
      'an object for a field',
      'unreadable',
      [{ CountrySubDivisionCode: { Code: 'WY' } }],
    ],
    ['punctuation for a field', 'unreadable', [{ LocationName: ', ' }]],
    [
      'nationwide and a null entry',
      'unreadable',
      [{ LocationName: 'Nationwide' }, null],
    ],
    [
      'a null entry and nationwide',
      'unreadable',
      [null, { LocationName: 'Nationwide' }],
    ],
    ['Wyoming and a null entry', 'outside Colorado', [cheyenne, null]],
    ['a null entry and Wyoming', 'outside Colorado', [null, cheyenne]],
    [
      'Wyoming and a malformed field',
      'outside Colorado',
      [cheyenne, { LocationName: 5 }],
    ],
    [
      'a malformed field and Wyoming',
      'outside Colorado',
      [{ LocationName: 5 }, cheyenne],
    ],
    ['Denver and a null entry', 'in the area', [denver, null]],
    ['a null entry and Denver', 'in the area', [null, denver]],
    [
      'Pueblo and a malformed field',
      'elsewhere in Colorado',
      [pueblo, { LocationName: 5 }],
    ],
    [
      'a malformed field and Pueblo',
      'elsewhere in Colorado',
      [{ LocationName: 5 }, pueblo],
    ],
    [
      'a null entry, a malformed field and Wyoming',
      'outside Colorado',
      [null, { LocationName: 5 }, cheyenne],
    ],
    [
      'a malformed field, a null entry and Denver',
      'in the area',
      [{ LocationName: 5 }, null, denver],
    ],
    [
      'Wyoming, negotiable and Denver',
      'in the area',
      [cheyenne, { LocationName: NEGOTIABLE }, denver],
    ],
    [
      'Wyoming, a malformed field and Pueblo',
      'elsewhere in Colorado',
      [cheyenne, { LocationName: 5 }, pueblo],
    ],
    [
      'Wyoming city with Denver, CO location',
      'in the area',
      [{ CityName: 'Cheyenne, WY', LocationName: 'Denver, CO' }],
    ],
    [
      'Denver, CO city with Cheyenne, WY location',
      'in the area',
      [{ CityName: 'Denver, CO', LocationName: 'Cheyenne, WY' }],
    ],
    [
      'Denver city without state beside Boulder, CO location',
      'elsewhere in Colorado',
      [{ CityName: 'Denver', LocationName: 'Boulder, CO' }],
    ],
    [
      'Aurora city without state beside Cheyenne, WY location',
      'outside Colorado',
      [{ CityName: 'Aurora', LocationName: 'Cheyenne, WY' }],
    ],
    [
      'Cheyenne, WY beside Colorado state code',
      'elsewhere in Colorado',
      [{ CityName: 'Cheyenne, WY', CountrySubDivisionCode: 'CO' }],
    ],
    [
      'Colorado state code beside Cheyenne, WY location',
      'elsewhere in Colorado',
      [{ CountrySubDivisionCode: 'CO', LocationName: 'Cheyenne, WY' }],
    ],
    [
      'Cheyenne, WY structured beside Colorado location',
      'outside Colorado',
      [
        {
          CityName: 'Cheyenne',
          CountrySubDivisionCode: 'WY',
          LocationName: 'Colorado',
        },
      ],
    ],
    [
      'Denver beside malformed fields',
      'in the area',
      [{ ...denver, CountryCode: 5, CountrySubDivisionCode: [] }],
    ],
    [
      'a city and a malformed state',
      'outside Colorado',
      [{ CityName: 'Denver', CountrySubDivisionCode: 5 }],
    ],
  ])(
    '%s: %s, negotiable or not, remote or not',
    async (_name, evidence, locations) => {
      expect(await keptAt(locations, 'Multiple Locations')).toEqual(
        KEPT[evidence],
      );
      expect(await keptAt(locations, NEGOTIABLE)).toEqual(
        KEPT_WHEN_NEGOTIABLE[evidence],
      );
    },
  );

  test.each<[string, string, Evidence, unknown[]]>([
    ['Denver, Colorado', 'no entries', 'in the area', []],
    ['Cheyenne, Wyoming', 'no entries', 'outside Colorado', []],
    ['', 'no entries', 'no evidence', []],
    ['-', 'no entries', 'unreadable', []],
    ['Denver, Colorado', 'a null entry', 'in the area', [null]],
    ['Cheyenne, Wyoming', 'a null entry', 'outside Colorado', [null]],
    ['Nationwide', 'a null entry', 'unreadable', [null]],
    [
      'Denver, Colorado',
      'its city alone',
      'in the area',
      [{ CityName: 'Denver' }],
    ],
    [
      'Denver, Colorado',
      'another city alone',
      'outside Colorado',
      [{ CityName: 'Cheyenne' }],
    ],
    ['Denver, Colorado', 'Wyoming', 'outside Colorado', [cheyenne]],
    [
      'Denver, Colorado',
      'Wyoming and a null entry',
      'outside Colorado',
      [cheyenne, null],
    ],
    [
      'Denver, Colorado',
      'a null entry and Wyoming',
      'outside Colorado',
      [null, cheyenne],
    ],
    [
      'Denver, Colorado',
      'Wyoming and an entry with no fields',
      'outside Colorado',
      [cheyenne, {}],
    ],
    [
      'Denver, Colorado',
      'an entry with no fields and Wyoming',
      'outside Colorado',
      [{}, cheyenne],
    ],
    [
      'Colorado',
      'a city alone',
      'outside Colorado',
      [{ CityName: 'Cheyenne' }],
    ],
    [
      'Colorado',
      'a city alone and Wyoming',
      'outside Colorado',
      [{ CityName: 'Cheyenne' }, cheyenne],
    ],
    [
      'Colorado',
      'Wyoming and a city alone',
      'outside Colorado',
      [cheyenne, { CityName: 'Cheyenne' }],
    ],
    [
      'Colorado',
      'Wyoming and a null entry',
      'outside Colorado',
      [cheyenne, null],
    ],
    [
      'Colorado',
      'a null entry and Wyoming',
      'outside Colorado',
      [null, cheyenne],
    ],
    [
      'Colorado',
      'Wyoming and a negotiable entry',
      'outside Colorado',
      [cheyenne, { LocationName: NEGOTIABLE }],
    ],
    [
      'Colorado',
      'a negotiable entry and Wyoming',
      'outside Colorado',
      [{ LocationName: NEGOTIABLE }, cheyenne],
    ],
    ['Colorado', 'no entries', 'elsewhere in Colorado', []],
    ['Nationwide - Remote', 'no entries', 'no evidence', []],
    [
      'Cheyenne, WY; Denver, CO',
      'its city alone',
      'in the area',
      [{ CityName: 'Denver' }],
    ],
    [
      'Cheyenne, Wyoming',
      'a negotiable entry',
      'outside Colorado',
      [{ LocationName: NEGOTIABLE }],
    ],
  ])(
    'the display location %p beside %s: %s',
    async (display, _name, evidence, locations) => {
      expect(await keptAt(locations, display)).toEqual(KEPT[evidence]);
    },
  );

  test.each([[undefined], [null], [5]])(
    'an Opening with the display location %p is dropped',
    async (display) => {
      expect(await keptAt([denver], display)).toEqual({
        local: NEITHER,
        remote: NEITHER,
      });
    },
  );
});

describe('JSearch locations', () => {
  const blank = {
    job_city: null,
    job_state: null,
    job_country: 'US',
    job_location: null,
  };
  test.each<[string, Evidence, object]>([
    ['a city in the area', 'in the area', {}],
    [
      'a city elsewhere in Colorado',
      'elsewhere in Colorado',
      { job_city: 'Pueblo', job_state: 'CO', job_location: 'Pueblo, CO' },
    ],
    [
      'a city in Wyoming',
      'outside Colorado',
      { job_city: 'Cheyenne', job_state: 'WY', job_location: 'Cheyenne, WY' },
    ],
    [
      'a city and no state',
      'outside Colorado',
      { ...blank, job_city: 'Denver' },
    ],
    [
      'the codes CO and CO in Colombia',
      'outside Colorado',
      { job_city: 'Bogotá', job_state: 'CO', job_country: 'CO' },
    ],
    [
      'a city beside a location of Colorado alone',
      'outside Colorado',
      { ...blank, job_city: 'Cheyenne', job_location: 'Colorado' },
    ],
    [
      'a listed Colorado city beside a location of Colorado alone',
      'in the area',
      { ...blank, job_city: 'Denver', job_location: 'Colorado' },
    ],
    ...['U.S.', 'U.S.A.', 'USA', 'United States of America'].map(
      (country): [string, Evidence, object] => [
        `the country ${country}`,
        'in the area',
        { job_country: country },
      ],
    ),
    [
      'a placeholder state and a Denver location',
      'in the area',
      { job_state: 'N/A' },
    ],
    [
      'a placeholder state and a Wyoming location',
      'outside Colorado',
      { job_city: 'Cheyenne', job_state: 'N/A', job_location: 'Cheyenne, WY' },
    ],
    [
      'a placeholder state and no other field',
      'unreadable',
      { ...blank, job_state: 'N/A' },
    ],
    [
      'a placeholder state and a nationwide location',
      'unreadable',
      { ...blank, job_state: 'N/A', job_location: 'Anywhere' },
    ],
    [
      'a placeholder state and a city',
      'outside Colorado',
      { ...blank, job_city: 'Denver', job_state: 'N/A' },
    ],
    [
      'a foreign region in a foreign country',
      'outside Colorado',
      {
        job_city: 'Bogotá',
        job_state: 'Cundinamarca',
        job_country: 'CO',
        job_location: 'Bogotá, CO',
      },
    ],
    [
      'Puerto Rico',
      'outside Colorado',
      { ...blank, job_state: 'PR', job_location: 'Colorado' },
    ],
    [
      'Wyoming beside a location of two places',
      'in the area',
      {
        job_city: 'Cheyenne',
        job_state: 'WY',
        job_location: 'Cheyenne, WY; Denver, CO',
      },
    ],
    [
      'missing fields',
      'no evidence',
      {
        job_city: undefined,
        job_state: undefined,
        job_country: undefined,
        job_location: undefined,
      },
    ],
    ['null fields', 'no evidence', { ...blank, job_country: null }],
    [
      'empty fields',
      'no evidence',
      { job_city: '', job_state: ' ', job_country: '', job_location: '' },
    ],
    ['a number for the state', 'unreadable', { ...blank, job_state: 5 }],
    ['an object for the city', 'unreadable', { ...blank, job_city: {} }],
    [
      'a list for the location',
      'unreadable',
      { ...blank, job_location: ['Cheyenne, WY'] },
    ],
    ['a number for the country', 'unreadable', { ...blank, job_country: 5 }],
    [
      'anywhere and a malformed state',
      'unreadable',
      { ...blank, job_location: 'Anywhere', job_state: 5 },
    ],
    [
      'Wyoming and a malformed state',
      'outside Colorado',
      { ...blank, job_location: 'Cheyenne, WY', job_state: 5 },
    ],
    [
      'Denver and a malformed state',
      'in the area',
      { ...blank, job_location: 'Denver, CO', job_state: 5 },
    ],
    [
      'Pueblo and a malformed location',
      'elsewhere in Colorado',
      { job_city: 'Pueblo', job_state: 'CO', job_location: 5 },
    ],
    [
      'Cheyenne, WY city beside Denver, CO location',
      'in the area',
      { ...blank, job_city: 'Cheyenne, WY', job_location: 'Denver, CO' },
    ],
    [
      'Denver, CO city beside Cheyenne, WY location',
      'in the area',
      { ...blank, job_city: 'Denver, CO', job_location: 'Cheyenne, WY' },
    ],
    [
      'Cheyenne, WY structured beside Denver, CO location',
      'in the area',
      {
        ...blank,
        job_city: 'Cheyenne',
        job_state: 'WY',
        job_location: 'Denver, CO',
      },
    ],
    [
      'Denver, CO structured beside Cheyenne, WY location',
      'in the area',
      {
        ...blank,
        job_city: 'Denver',
        job_state: 'CO',
        job_location: 'Cheyenne, WY',
      },
    ],
    [
      'Cheyenne city without state beside Denver, CO location',
      'in the area',
      { ...blank, job_city: 'Cheyenne', job_location: 'Denver, CO' },
    ],
    [
      'Denver city without state beside Boulder, CO location',
      'elsewhere in Colorado',
      { ...blank, job_city: 'Denver', job_location: 'Boulder, CO' },
    ],
    [
      'Aurora city without state beside Cheyenne, WY location',
      'outside Colorado',
      { ...blank, job_city: 'Aurora', job_location: 'Cheyenne, WY' },
    ],
    [
      'Cheyenne, WY structured beside Colorado location',
      'outside Colorado',
      {
        ...blank,
        job_city: 'Cheyenne',
        job_state: 'WY',
        job_location: 'Colorado',
      },
    ],
    [
      'Cheyenne, WY city beside Colorado location',
      'outside Colorado',
      { ...blank, job_city: 'Cheyenne, WY', job_location: 'Colorado' },
    ],
    [
      'Cheyenne, WY city beside Colorado state',
      'elsewhere in Colorado',
      { ...blank, job_city: 'Cheyenne, WY', job_state: 'CO' },
    ],
    [
      'Colorado state beside Cheyenne, WY location',
      'elsewhere in Colorado',
      { ...blank, job_state: 'CO', job_location: 'Cheyenne, WY' },
    ],
    [
      'Aurora, IL structured beside Cheyenne, WY location',
      'outside Colorado',
      {
        ...blank,
        job_city: 'Aurora',
        job_state: 'IL',
        job_location: 'Cheyenne, WY',
      },
    ],
    [
      'Cheyenne, WY structured beside Aurora, IL location',
      'outside Colorado',
      {
        ...blank,
        job_city: 'Cheyenne',
        job_state: 'WY',
        job_location: 'Aurora, IL',
      },
    ],
    [
      'a malformed city beside Denver, CO location',
      'in the area',
      { ...blank, job_city: 5, job_location: 'Denver, CO' },
    ],
    [
      'a malformed city beside Cheyenne, WY location',
      'outside Colorado',
      { ...blank, job_city: 5, job_location: 'Cheyenne, WY' },
    ],
    [
      'a malformed country beside Denver, CO location',
      'in the area',
      { ...blank, job_country: 5, job_location: 'Denver, CO' },
    ],
    [
      'a malformed country beside Cheyenne, WY location',
      'outside Colorado',
      { ...blank, job_country: 5, job_location: 'Cheyenne, WY' },
    ],
    [
      'Pueblo, CO beside malformed country and location',
      'elsewhere in Colorado',
      { job_city: 'Pueblo', job_state: 'CO', job_country: 5, job_location: 5 },
    ],
    [
      'Cheyenne, WY beside malformed country and location',
      'outside Colorado',
      {
        job_city: 'Cheyenne',
        job_state: 'WY',
        job_country: 5,
        job_location: 5,
      },
    ],
  ])('%s: %s, remote or not', async (_name, evidence, job) => {
    expect(
      await keptFrom('jsearch', (remote) =>
        jsearchBody([jsearchJob({ ...job, job_is_remote: remote })]),
      ),
    ).toEqual(KEPT[evidence]);
  });
});

describe('location wording', () => {
  test.each<[Evidence, string[]]>([
    [
      'no evidence',
      [
        'Remote',
        'Remote - US',
        'Remote (US)',
        'Remote US',
        'US Remote',
        'Remote in USA',
        'United States (Remote)',
        'Anywhere in the USA',
        'ANYWHERE IN THE US',
        'Anywhere in the U.S. (remote job)',
        'United States of America',
        'U.S.A.',
        'Fully Remote',
        'Work from home',
        'Nationwide - Remote',
        'Remote; Nationwide',
      ],
    ],
    [
      'in the area',
      [
        'Denver, CO (Remote)',
        'Remote - Denver, CO',
        'Denver, CO; Cheyenne, WY',
        'Cheyenne, WY; Denver, CO',
        'Cheyenne, WY | Denver, CO',
        'Cheyenne, WY or Denver, CO',
        'Denver, CO, 80202',
        'Denver, Colorado, 80202-1234',
        'Denver CO',
        'Denver CO 80202',
        'Denver Colorado',
        'Denver, CO, U.S.',
        'Denver, CO, United States of America',
      ],
    ],
    [
      'elsewhere in Colorado',
      [
        'Colorado (Remote)',
        'Colorado - Remote',
        'Remote - Colorado',
        'Remote in Colorado',
        'Pueblo, CO; Cheyenne, WY',
        'Portland, OR; Pueblo, CO',
      ],
    ],
    [
      'outside Colorado',
      [
        'Remote - Texas',
        'Remote IN',
        'Remote IN 46001',
        'Anywhere in Texas',
        'Remote - Canada',
        'Remote or Canada',
        'Cheyenne, WY; Aurora, IL',
        'Portland, OR',
        'Portland OR 97201',
        'Truth or Consequences, NM',
        'Colorado City TX',
        'Colorado City, TX',
        'Colorado City',
        'Acme co',
        'Cheyenne, WY, 82001',
        'U.S. Virgin Islands',
        'Washington, D.C.',
      ],
    ],
    ['unreadable', ['80202', 'Remote, 80202', 'Remote; -', ' ; ']],
  ])('%s: %j', async (evidence, locations) => {
    for (const job_location of locations)
      expect({
        job_location,
        kept: await keptFrom('jsearch', (remote) =>
          jsearchBody([
            jsearchJob({
              job_city: null,
              job_state: null,
              job_location,
              job_is_remote: remote,
            }),
          ]),
        ),
      }).toEqual({ job_location, kept: KEPT[evidence] });
  });
});

describe('Jooble locations', () => {
  test.each<[string, Evidence, unknown]>([
    ['a city in the area', 'in the area', 'Denver, CO'],
    ['a city elsewhere in Colorado', 'elsewhere in Colorado', 'Pueblo, CO'],
    ['a city in Wyoming', 'outside Colorado', 'Cheyenne, WY'],
    ['a city and no state', 'outside Colorado', 'Denver'],
    ['a missing location', 'no evidence', undefined],
    ['a null location', 'no evidence', null],
    ['an empty location', 'no evidence', ''],
    ['a blank location', 'no evidence', '  '],
    ['a number', 'unreadable', 5],
    ['a list', 'unreadable', ['Denver, CO']],
    ['an object', 'unreadable', { city: 'Cheyenne' }],
    ['punctuation', 'unreadable', ','],
    ['Wyoming and Denver', 'in the area', 'Cheyenne, WY; Denver, CO'],
    ['Denver and Wyoming', 'in the area', 'Denver, CO; Cheyenne, WY'],
    ['Wyoming or Pueblo', 'elsewhere in Colorado', 'Cheyenne, WY | Pueblo, CO'],
    ['Pueblo or Wyoming', 'elsewhere in Colorado', 'Pueblo, CO | Cheyenne, WY'],
    [
      'Wyoming or Aurora, IL',
      'outside Colorado',
      'Cheyenne, WY or Aurora, IL',
    ],
    [
      'Aurora, IL or Wyoming',
      'outside Colorado',
      'Aurora, IL or Cheyenne, WY',
    ],
    ['unreadable and Wyoming', 'outside Colorado', '80202; Cheyenne, WY'],
    ['Wyoming and unreadable', 'outside Colorado', 'Cheyenne, WY; 80202'],
    ['unreadable and Denver', 'in the area', '80202; Denver, CO'],
    ['Denver and unreadable', 'in the area', 'Denver, CO; 80202'],
    [
      'Wyoming, unreadable and Denver',
      'in the area',
      'Cheyenne, WY; -; Denver, CO',
    ],
    [
      'Denver, unreadable and Wyoming',
      'in the area',
      'Denver, CO; -; Cheyenne, WY',
    ],
    [
      'Wyoming and nationwide',
      'outside Colorado',
      'Cheyenne, WY; Nationwide',
    ],
    [
      'nationwide and Wyoming',
      'outside Colorado',
      'Nationwide; Cheyenne, WY',
    ],
  ])('%s: %s, remote or not', async (_name, evidence, location) => {
    expect(
      await keptFrom('jooble', (remote) =>
        joobleBody([
          joobleJob({ location, title: remote ? 'Clerk (Remote)' : 'Clerk' }),
        ]),
      ),
    ).toEqual(KEPT[evidence]);
  });

  test.each<[string, string, Kept]>([
    ['Remote beside Wyoming', 'Remote; Cheyenne, WY', NEITHER],
    ['Wyoming beside Remote', 'Cheyenne, WY; Remote', NEITHER],
    ['Remote beside Pueblo', 'Remote; Pueblo, CO', BOTH],
    ['Pueblo beside Remote', 'Pueblo, CO; Remote', BOTH],
    ['Remote beside unreadable', 'Remote; -', NEITHER],
    ['unreadable beside Remote', '-; Remote', NEITHER],
    ['Wyoming, unreadable and Remote', 'Cheyenne, WY; -; Remote', NEITHER],
    ['Remote and nationwide', 'Remote; Nationwide', BOTH],
  ])(
    '%s (%p) treats the Opening as remote under the location rules',
    async (_name, location, expected) => {
      expect(
        await keptFrom('jooble', () =>
          joobleBody([joobleJob({ location, title: 'Clerk' })]),
        ),
      ).toEqual({ local: expected, remote: expected });
    },
  );
});
