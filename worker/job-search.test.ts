import { describe, expect, jest, mock, setSystemTime, test } from 'bun:test';
import { APICallError } from 'ai';
import { CHALLENGE_HEADER, RESUME_HEADER } from '../shared/visitor.ts';
import { withSignal } from '../test/abortable-request.ts';
import { createMemoryAdminStore } from '../test/admin-store.ts';
import {
  jobSearchBody,
  jobSearchEnv,
  jobSearchRequest,
  matchFor,
  stubUsaJobs,
  usaJobsBody,
  usaJobsItem,
  type UsaJobsItemOptions,
  everyMatch,
  setUpJobSearch,
  type JobSearchAnswer,
} from '../test/job-search.ts';
import { createMockJsonModel } from '../test/mock-model.ts';
import {
  type BudgetPolicy,
  reserveBudget,
  type Visitor,
} from './lib/budget.ts';
import { createApiRouter } from './router.ts';

const { errorLog, logged, usageLogs } = setUpJobSearch();

async function search({
  items = [usaJobsItem()],
  matches,
  body = {},
  env = {},
}: {
  items?: unknown[];
  matches?: unknown[];
  body?: object;
  env?: object;
} = {}) {
  const calls = stubUsaJobs(() => Response.json(usaJobsBody(items)));
  const model = createMockJsonModel({
    matches: matches ?? everyMatch.slice(0, items.length),
  });
  const response = await createApiRouter(
    { ...jobSearchEnv, ...env },
    { resolveModel: () => model },
  ).fetch(jobSearchRequest({ ...jobSearchBody, ...body }));
  return {
    response,
    calls,
    model,
    body: (await response.json()) as JobSearchAnswer,
  };
}

async function titlesFor(items: UsaJobsItemOptions[], body: object = {}) {
  const result = await search({
    items: items.map((item, index) =>
      usaJobsItem({ id: String(index), ...item }),
    ),
    matches: [matchFor('0')],
    body,
  });
  expect(result.response.status).toBe(200);
  const prompt = JSON.stringify(result.model.doGenerateCalls[0]?.prompt ?? '');
  return items
    .map(({ title = '' }) => title)
    .filter((title) => prompt.includes(title));
}

test('a search returns a USAJOBS Opening with its verbatim facts and Match analysis', async () => {
  const { response, calls, model, body } = await search();

  expect(response.status).toBe(200);
  expect(body as unknown).toEqual({
    searchedAt: '2026-01-10T12:00:00.000Z',
    partialSources: false,
    attributions: [
      { provider: 'usajobs', label: 'USAJOBS', url: 'https://www.usajobs.gov' },
    ],
    results: [
      {
        id: expect.stringMatching(/^usajobs:[0-9a-f]{16}$/),
        title: 'Records Clerk',
        employer: 'Veterans Health Administration',
        location: 'Denver, Colorado',
        workMode: 'unknown',
        provider: 'usajobs',
        source: 'USAJOBS',
        sourceUrl: 'https://www.usajobs.gov:443/GetJob/ViewDetails/1',
        urlType: 'direct_employer',
        fairChance: 'unknown',
        compensation: '$41,000–$53,000 per year',
        postedAt: '2026-01-01T00:00:00.000Z',
        closesAt: '2026-01-20T23:59:59.997Z',
        match: {
          fitLevel: 'strong',
          whyItFits: 'Your records work lines up with this role.',
          matchedSkills: ['Filing'],
          qualificationGaps: [],
        },
      },
    ],
  });
  expect(calls).toHaveLength(1);
  const [{ url, headers }] = calls;
  expect(headers.get('Authorization-Key')).toBe('usajobs-key');
  expect(headers.get('User-Agent')).toBe('registered@example.com');
  expect(url.pathname).toBe('/api/search');
  expect(url.searchParams.get('Keyword')).toBe('Records Clerk');
  expect(url.searchParams.get('LocationName')).toContain('Denver, Colorado');
  expect(url.searchParams.get('ResultsPerPage')).toBe('10');
  expect(url.searchParams.has('RemoteIndicator')).toBe(false);
  expect(model.doGenerateCalls).toHaveLength(1);
});

describe('query construction', () => {
  test('a remote search asks USAJOBS for remote Openings only', async () => {
    const { calls } = await search({ body: { workMode: 'remote' } });
    expect(calls[0].url.searchParams.get('RemoteIndicator')).toBe('True');
  });

  test('a statewide search asks for Colorado', async () => {
    const { calls } = await search({ body: { area: 'all-colorado' } });
    expect(calls[0].url.searchParams.get('LocationName')).toBe('Colorado');
  });

  test.each([undefined, '', '  '])(
    'the role %p sends no keyword and nothing from the Resume',
    async (targetRole) => {
      const { calls } = await search({
        body: {
          targetRole,
          resume: {
            ...jobSearchBody.resume,
            skills: { expertRecommended: ['Welding'], other: [] },
            education: [{ degree: 'Nursing' }],
          },
        },
      });
      expect(calls[0].url.searchParams.has('Keyword')).toBe(false);
      expect(calls[0].url.href).not.toMatch(/Office|Welding|Nursing/);
    },
  );
});

describe('search keywords', () => {
  const keywordFor = async (body: object) => {
    const { calls } = await search({ body });
    return calls[0].url.searchParams.get('Keyword');
  };

  test.each([
    ['C++ Developer', 'C++ Developer'],
    ['R&D Lab Tech', 'R&D Lab Tech'],
    ['A/V Tech', 'A/V Tech'],
    ['C# / .NET Developer, Sr.', 'C# / .NET Developer, Sr.'],
    ["Driver's Helper", "Driver's Helper"],
    ['Driver\u2019s Helper', "Driver's Helper"],
    ['T\u00e9cnico de ba\u00f1os', 'T\u00e9cnico de ba\u00f1os'],
    ['Cafe\u0301 Manager', 'Cafe\u0301 Manager'],
    ['Cook (Line)\n\t2nd  shift', 'Cook Line 2nd shift'],
    ['<script>alert(1)</script>', 'script alert 1 /script'],
    ["Clerk'; DROP TABLE jobs", "Clerk' DROP TABLE jobs"],
    ['Baker\u0000%00', 'Baker 00'],
  ])('the role %p is searched as %p', async (targetRole, keyword) => {
    expect(await keywordFor({ targetRole })).toBe(keyword);
  });

  test('a role with no letters or digits sends no keyword', async () => {
    expect(
      await keywordFor({
        targetRole: '(***) --',
        resume: { summary: { summary: 'I work hard.' } },
      }),
    ).toBeNull();
  });
});

describe('Opening invariants', () => {
  test('drops http links and expired Openings, and keeps one that closes later today', async () => {
    expect(
      await titlesFor([
        { title: 'Insecure', url: 'http://www.usajobs.gov/job/1' },
        { title: 'Malformed', url: 'not a url' },
        { title: 'Username', url: 'https://usajobs.gov@phishing.example/1' },
        { title: 'Password', url: 'https://:secret@phishing.example/1' },
        { title: 'Expired', closes: '2026-01-10T11:59:59' },
        { title: 'ExpiredOffset', closes: '2026-01-10T11:59:59+0000' },
        { title: 'Closing', closes: '2026-01-10T12:00:01' },
        { title: 'ClosingOffset', closes: '2026-01-10T05:00:01-0700' },
      ]),
    ).toEqual(['Closing', 'ClosingOffset']);
  });

  test('omits dates that do not parse', async () => {
    const { body } = await search({
      items: [usaJobsItem({ posted: 'soon', closes: 'until filled' })],
    });
    expect(body.results).toHaveLength(1);
    expect(body.results[0]).not.toHaveProperty('postedAt');
    expect(body.results[0]).not.toHaveProperty('closesAt');
  });

  const placed: UsaJobsItemOptions[] = [
    { title: 'Aurora', places: [{ city: 'Aurora', state: 'Colorado' }] },
    { title: 'Pueblo', places: [{ city: 'Pueblo', state: 'CO' }] },
    { title: 'Cheyenne', places: [{ city: 'Cheyenne', state: 'Wyoming' }] },
    { title: 'Illinois', places: [{ city: 'Aurora', state: 'Illinois' }] },
    {
      title: 'Several',
      places: [
        { city: 'Cheyenne', state: 'Wyoming' },
        { city: 'Denver', state: 'Colorado' },
      ],
    },
    {
      title: 'StatewideRemote',
      remote: true,
      places: [{ city: 'Pueblo', state: 'Colorado' }],
    },
    {
      title: 'NationalRemote',
      remote: true,
      places: [{ city: 'Anywhere in the U.S. (remote job)' }],
    },
    {
      title: 'TexasRemote',
      remote: true,
      places: [{ city: 'Dallas', state: 'Texas' }],
    },
    {
      title: 'ForeignRemote',
      remote: true,
      places: [{ city: 'Berlin', country: 'Germany' }],
    },
  ];
  test.each([
    [
      'denver-metro',
      'any',
      ['Aurora', 'Several', 'StatewideRemote', 'NationalRemote'],
    ],
    ['denver-metro', 'onsite', ['Aurora', 'Several']],
    ['denver-metro', 'remote', ['StatewideRemote', 'NationalRemote']],
    ['pueblo', 'onsite', ['Pueblo']],
    [
      'all-colorado',
      'any',
      ['Aurora', 'Pueblo', 'Several', 'StatewideRemote', 'NationalRemote'],
    ],
  ])(
    'the Colorado scope for %s and %s keeps %p',
    async (area, workMode, expected) => {
      const items = placed.map((item) => ({
        ...item,
        title: `${item.title}#`,
      }));
      expect(await titlesFor(items, { area, workMode })).toEqual(
        expected.map((title) => `${title}#`),
      );
    },
  );

  test.each([
    ['any', ['Unknown#', 'Onsite#', 'Telework#', 'Remote#']],
    ['onsite', ['Unknown#', 'Onsite#', 'Telework#']],
    ['hybrid', ['Telework#']],
    ['remote', ['Remote#']],
  ])('the %s work arrangement keeps %p', async (workMode, expected) => {
    expect(
      await titlesFor(
        [
          { title: 'Unknown#' },
          { title: 'Onsite#', telework: false },
          { title: 'Telework#', telework: true },
          { title: 'Remote#', remote: true, telework: true },
        ],
        { workMode },
      ),
    ).toEqual(expected);
  });

  test.each([
    ['denver-metro', 'any', ['Remote#']],
    ['denver-metro', 'remote', ['Remote#']],
    ['denver-metro', 'onsite', []],
    ['all-colorado', 'any', ['Negotiable#', 'Remote#']],
  ])(
    'a negotiable location for %s and %s keeps %p',
    async (area, workMode, expected) => {
      const negotiable = {
        display: 'Location Negotiable After Selection',
        places: [{ city: 'Location Negotiable After Selection' }],
      };
      expect(
        await titlesFor(
          [
            { ...negotiable, title: 'Negotiable#' },
            { ...negotiable, title: 'Remote#', remote: true },
          ],
          { area, workMode },
        ),
      ).toEqual(expected);
    },
  );

  test.each([
    'Location Negotiable After Selection',
    'Location Negotiable After Selection, United States',
  ])('a remote search keeps a remote Opening at %p', async (place) => {
    expect(
      await titlesFor(
        [
          {
            title: 'Remote#',
            remote: true,
            display: 'Location Negotiable After Selection',
            places: [{ city: place }],
          },
        ],
        { workMode: 'remote' },
      ),
    ).toEqual(['Remote#']);
  });

  test.each([
    ['Cheyenne, Wyoming', []],
    ['Wyoming', []],
    ['Berlin, Germany', []],
    ['Pueblo, Colorado', ['Remote#']],
    ['Location Negotiable After Selection', ['Remote#']],
    ['Location Negotiable After Selection, United States', ['Remote#']],
    ['Anywhere in the U.S. (remote job)', ['Remote#']],
    ['Nationwide', ['Remote#']],
    ['Multiple Locations', ['Remote#']],
    ['United States', ['Remote#']],
    ['', ['Remote#']],
  ])(
    'a remote Opening with no structured location, shown at %p, leaves %p',
    async (display, expected) => {
      const item = { title: 'Remote#', remote: true, display, places: [] };
      expect(await titlesFor([item])).toEqual(expected);
    },
  );

  const cheyenne = { LocationName: 'Cheyenne, Wyoming', CityName: 'Cheyenne' };
  const denver = { LocationName: 'Denver, Colorado', CityName: 'Denver' };
  test.each<[string, Record<string, string>[], string, boolean]>([
    ['the state in LocationName only', [cheyenne], 'Multiple Locations', false],
    ['a Colorado LocationName only', [denver], 'Multiple Locations', true],
    [
      'the state in CityName only',
      [{ LocationName: 'Cheyenne', CityName: 'Cheyenne, Wyoming' }],
      'Multiple Locations',
      false,
    ],
    [
      'the state in CountrySubDivisionCode only',
      [{ CityName: 'Cheyenne', CountrySubDivisionCode: 'Wyoming' }],
      'Multiple Locations',
      false,
    ],
    [
      'a county between city and state',
      [{ LocationName: 'Fort Carson, El Paso County, Colorado' }],
      'Multiple Locations',
      true,
    ],
    [
      'a country in CountrySubDivisionCode and the state in LocationName',
      [{ ...cheyenne, CountrySubDivisionCode: 'United States' }],
      'Multiple Locations',
      false,
    ],
    [
      'a state alone in LocationName',
      [{ LocationName: 'Wyoming' }],
      'Multiple Locations',
      false,
    ],
    [
      'Colorado alone in LocationName',
      [{ LocationName: 'Colorado', CityName: 'Denver' }],
      'Multiple Locations',
      true,
    ],
    [
      'a city and no state anywhere',
      [{ LocationName: 'Cheyenne', CityName: 'Cheyenne' }],
      'Multiple Locations',
      false,
    ],
    [
      'a city whose state is in the display',
      [{ LocationName: 'Denver', CityName: 'Denver' }],
      'Denver, Colorado',
      true,
    ],
    [
      'an out-of-state location under a Colorado display',
      [cheyenne],
      'Denver, Colorado',
      false,
    ],
    [
      'a foreign country under a Colorado display',
      [{ CityName: 'Berlin', CountryCode: 'Germany' }],
      'Denver, Colorado',
      false,
    ],
    [
      'an out-of-state and a Colorado location',
      [cheyenne, denver],
      'Multiple Locations',
      true,
    ],
    [
      'an out-of-state location and an empty one',
      [cheyenne, {}],
      'Multiple Locations',
      false,
    ],
    [
      'an out-of-state location and a nationwide one',
      [cheyenne, { LocationName: 'Anywhere in the U.S. (remote job)' }],
      'Multiple Locations',
      false,
    ],
    [
      'two out-of-state locations',
      [cheyenne, { LocationName: 'Dallas, Texas', CityName: 'Dallas' }],
      'Multiple Locations',
      false,
    ],
    [
      'only a nationwide location',
      [{ LocationName: 'Nationwide', CityName: 'Nationwide' }],
      'Multiple Locations',
      true,
    ],
  ])(
    'a remote Opening with %s (%j, shown at %p) is kept: %p',
    async (_name, locations, display, kept) => {
      const item = usaJobsItem({ remote: true, display });
      item.MatchedObjectDescriptor.PositionLocation = locations as never;
      expect((await search({ items: [item] })).body.results).toHaveLength(
        kept ? 1 : 0,
      );
    },
  );

  test('a location with no fields falls back to the display location', async () => {
    const item = usaJobsItem({ remote: true, display: 'Cheyenne, Wyoming' });
    item.MatchedObjectDescriptor.PositionLocation = [{} as never];
    expect((await search({ items: [item] })).body.results).toEqual([]);
  });

  test('collapses copies by link and by employer, title and city, keeping the richer one', async () => {
    const { body, model } = await search({
      items: [
        usaJobsItem({ id: '1', pay: { min: '0', max: '0', code: 'WC' } }),
        usaJobsItem({ id: '2', employer: 'veterans  health administration' }),
        usaJobsItem({
          id: '2',
          title: 'Same link',
          url: 'https://www.usajobs.gov/GetJob/ViewDetails/2?utm_source=x#apply',
          pay: { min: '0', max: '0', code: 'WC' },
        }),
        usaJobsItem({
          id: '3',
          display: 'Aurora, Colorado',
          places: [{ city: 'Aurora', state: 'Colorado' }],
        }),
      ],
      matches: [matchFor('0'), matchFor('1')],
    });
    expect(body.results.map(({ sourceUrl }) => sourceUrl)).toEqual([
      'https://www.usajobs.gov:443/GetJob/ViewDetails/2',
      'https://www.usajobs.gov:443/GetJob/ViewDetails/3',
    ]);
    expect(JSON.stringify(model.doGenerateCalls[0].prompt)).not.toContain(
      'Same link',
    );
    expect(usageLogs()[0]).toMatchObject({ dedupedCount: 2 });
  });
});

describe('USAJOBS hygiene', () => {
  test('takes at most ten Openings and skips malformed ones', async () => {
    const items = Array.from({ length: 12 }, (_, index) =>
      usaJobsItem({ id: String(index), title: `Role ${index}` }),
    );
    const { model } = await search({ items: [{}, ...items], matches: [] });
    const prompt = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(prompt).toContain('Role 8');
    expect(prompt).not.toContain('Role 9');
    expect(usageLogs()[0]).toMatchObject({ dedupedCount: 9 });
  });

  test('describes an Opening with 350 characters of duties and fills 600 from qualifications', async () => {
    const { model } = await search({
      items: [
        usaJobsItem({ duties: ['d'.repeat(500)], summary: 'q'.repeat(900) }),
      ],
    });
    const prompt = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(prompt).toContain(`${'d'.repeat(350)} ${'q'.repeat(249)}`);
    expect(prompt).not.toContain('d'.repeat(351));
    expect(prompt).not.toContain('q'.repeat(250));
  });

  test('drops placeholder announcements under 120 characters', async () => {
    expect(
      await titlesFor([
        {
          title: 'Placeholder#',
          duties: 'd'.repeat(60),
          summary: 'q'.repeat(59),
        },
        { title: 'Short#', duties: 'd'.repeat(60), summary: 'q'.repeat(60) },
      ]),
    ).toEqual(['Short#']);
  });

  test.each([
    [{ telework: true }, 'telework'],
    [{ telework: true, remote: true }, 'remote'],
    [{ telework: false }, 'onsite'],
    [{}, 'unknown'],
  ])('reads the work mode of %p as %p', async (options, workMode) => {
    const { body } = await search({ items: [usaJobsItem(options)] });
    expect(body.results[0].workMode).toBe(workMode);
  });

  test.each([
    [{ min: '1', max: '150000', code: 'PA' }, undefined],
    [{ min: '999', max: '1500', code: 'PA' }, undefined],
    [{ min: '1000', max: '1500', code: 'PA' }, '$1,000–$1,500 per year'],
    [{ min: '1', max: '40', code: 'PH' }, undefined],
    [{ min: '18.5', max: '24', code: 'PH' }, '$18.50–$24 per hour'],
    [{ min: '60000', max: '50000', code: 'PA' }, undefined],
    [{ min: '60000', max: '60000', code: 'PA' }, '$60,000 per year'],
    [{ min: '', max: '50000', code: 'PA' }, undefined],
    [{ min: '500', max: '900', code: 'WC' }, undefined],
  ])('shows pay %p as %p', async (pay, compensation) => {
    const { body } = await search({ items: [usaJobsItem({ pay })] });
    expect(body.results[0].compensation).toBe(compensation as string);
  });
});

describe('Match analysis join', () => {
  const three = ['A', 'B', 'C'].map((title, index) =>
    usaJobsItem({ id: String(index), title }),
  );

  test('drops unknown and duplicate candidate ids and counts them', async () => {
    const { response, body } = await search({
      items: three,
      matches: [
        matchFor('1'),
        matchFor('9'),
        matchFor('1', { whyItFits: 'Again.' }),
        matchFor('__proto__'),
        matchFor('0'),
      ],
    });
    expect(response.status).toBe(200);
    expect(body.results.map(({ title }) => title)).toEqual(['B', 'A']);
    expect(usageLogs()[0]).toMatchObject({
      droppedCandidateIds: 3,
      matchCount: 2,
    });
  });

  test('is a 502 when no returned id maps to a candidate', async () => {
    const { response } = await search({ matches: [matchFor('7')] });
    expect(response.status).toBe(502);
    expect(errorLog()).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'invalid_grounding' }),
    );
    expect(usageLogs()[0]).toMatchObject({
      status: 502,
      droppedCandidateIds: 1,
      inputTokens: 10,
    });
  });

  test('returns no results when nothing fits', async () => {
    const { response, body } = await search({ matches: [] });
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ results: [], attributions: [] });
  });

  test('returns no results and calls no model when there are no candidates', async () => {
    const { response, body, model } = await search({ items: [] });
    expect(response.status).toBe(200);
    expect(body.results).toEqual([]);
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  test('orders by fit, cleans lists and drops a gap action without gaps', async () => {
    const { body } = await search({
      items: three,
      matches: [
        matchFor('0', { fitLevel: 'stretch', gapActionSection: 'skills' }),
        matchFor('1', {
          fitLevel: 'good',
          matchedSkills: [' Filing ', 'filing', '', 'Typing'],
          qualificationGaps: [' Forklift ', 'forklift'],
          gapActionSection: 'experience',
        }),
        matchFor('2', {
          fitLevel: 'good',
          qualificationGaps: ['  '],
          gapActionSection: 'summary',
        }),
      ],
    });
    expect(body.results.map(({ title }) => title)).toEqual(['B', 'C', 'A']);
    expect(body.results[0].match).toMatchObject({
      matchedSkills: ['Filing', 'Typing'],
      qualificationGaps: ['Forklift'],
      gapActionSection: 'experience',
    });
    expect(body.results[1].match).not.toHaveProperty('gapActionSection');
    expect(body.results[2].match).not.toHaveProperty('gapActionSection');
  });

  test('keeps an Opening id stable across searches', async () => {
    const first = await search({ items: three });
    const second = await search({ items: [three[2]] });
    expect(second.body.results[0].id).toBe(first.body.results[2].id);
  });
});

describe('upstream failures', () => {
  const run = async (
    respond: Parameters<typeof stubUsaJobs>[0],
    model = createMockJsonModel({ matches: [] }),
    request = jobSearchRequest(),
  ) => {
    stubUsaJobs(respond);
    return createApiRouter(jobSearchEnv, { resolveModel: () => model }).fetch(
      request,
    );
  };

  test.each([
    ['an HTTP error', () => new Response('no', { status: 503 }), 503],
    ['malformed JSON', () => new Response('<html>'), 200],
    ['an unexpected shape', () => Response.json({ ok: true }), 200],
    [
      'a network error',
      () => {
        throw new TypeError('fetch failed');
      },
      undefined,
    ],
  ])(
    '%s from the only Job provider is a 502',
    async (_name, respond, httpStatus) => {
      const model = createMockJsonModel({ matches: [] });
      const response = await run(respond, model);
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: 'Failed to search jobs' });
      expect(model.doGenerateCalls).toHaveLength(0);
      expect(errorLog()).toHaveBeenCalledWith(
        expect.objectContaining({ category: 'job_providers_failed' }),
      );
      const [{ providers }] = usageLogs() as {
        providers: { usajobs: Record<string, unknown> };
      }[];
      expect(providers.usajobs.status).toBe('error');
      expect(providers.usajobs.httpStatus).toBe(httpStatus);
    },
  );

  test('a USAJOBS call that never answers is a 504 at 4 seconds', async () => {
    jest.useFakeTimers();
    const started = Promise.withResolvers<void>();
    const response = run(() => {
      started.resolve();
      return new Promise(() => {});
    });
    await started.promise;
    jest.advanceTimersByTime(4_000);
    expect((await response).status).toBe(504);
    expect(errorLog()).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'timeout',
        upstream: 'usajobs',
        timeoutMs: 4_000,
      }),
    );
    expect(usageLogs()[0]).toMatchObject({
      status: 504,
      providers: { usajobs: { status: 'timeout' } },
    });
  });

  test('a model failure is a 502 and is not retried', async () => {
    const model = createMockJsonModel({});
    let attempts = 0;
    model.doGenerate = async () => {
      attempts += 1;
      throw new APICallError({
        message: 'overloaded',
        url: 'https://provider.example',
        requestBodyValues: {},
        statusCode: 503,
        isRetryable: true,
      });
    };
    const response = await run(
      () => Response.json(usaJobsBody([usaJobsItem()])),
      model,
    );
    expect(response.status).toBe(502);
    expect(attempts).toBe(1);
  });

  test.each(['the Job provider', 'the model'])(
    'a client disconnect during the call to %s aborts it and is logged as 499',
    async (stage) => {
      const controller = new AbortController();
      const model = createMockJsonModel({});
      let upstream: AbortSignal | null | undefined;
      const disconnect = (signal: AbortSignal | null | undefined) => {
        upstream = signal;
        setTimeout(() => controller.abort());
        return new Promise<never>(() => {});
      };
      model.doGenerate = ({ abortSignal }) => disconnect(abortSignal);
      await expect(
        run(
          (_url, init) =>
            stage === 'the model'
              ? Response.json(usaJobsBody([usaJobsItem()]))
              : disconnect(init?.signal),
          model,
          withSignal(jobSearchRequest(), controller.signal),
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      await Bun.sleep(1);
      expect(upstream?.aborted).toBe(true);
      expect(errorLog()).not.toHaveBeenCalled();
      expect(usageLogs()).toEqual([expect.objectContaining({ status: 499 })]);
    },
  );
});

describe('guards', () => {
  const send = (
    env: object,
    body?: unknown,
    init?: Parameters<typeof jobSearchRequest>[1],
  ) => createApiRouter(env).fetch(jobSearchRequest(body, init));
  const flagOff = { ...jobSearchEnv, FLAGS: undefined };

  test('run in order: method, same origin, geo, flag, body, filter, budget', async () => {
    const calls = stubUsaJobs(() => Response.json(usaJobsBody([])));
    const wrongMethod = await send(flagOff, {}, { method: 'GET' });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('Allow')).toBe('POST');
    expect(
      (
        await send(
          flagOff,
          {},
          { country: 'CA', headers: { 'Sec-Fetch-Site': 'cross-site' } },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await send(
          flagOff,
          {},
          { country: 'CA', headers: { 'Content-Type': 'text/plain' } },
        )
      ).status,
    ).toBe(415);
    expect((await send(flagOff, {}, { country: 'CA' })).status).toBe(403);
    expect((await send(flagOff, {}, { body: 'not json' })).status).toBe(404);
    expect((await send(flagOff)).status).toBe(404);
    const unconfigured = { ...jobSearchEnv, USAJOBS_API_KEY: undefined };
    expect((await send(unconfigured, {})).status).toBe(400);
    expect(
      (await send(unconfigured, { ...jobSearchBody, targetRole: 'Stripper' }))
        .status,
    ).toBe(400);
    expect((await send(unconfigured)).status).toBe(500);
    expect(errorLog()).toHaveBeenLastCalledWith(
      expect.objectContaining({ category: 'config' }),
    );
    expect(calls).toHaveLength(0);
    expect(usageLogs().map(({ status }) => status)).toEqual([400, 400, 500]);
  });

  test('refuses contact info with issues', async () => {
    const response = await send(jobSearchEnv, {
      ...jobSearchBody,
      resume: { ...jobSearchBody.resume, info: { email: 'a@example.com' } },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      issues: { fieldErrors: { resume: [expect.any(String)] } },
    });
  });

  test('accepts a body of exactly its limit and refuses one byte over', async () => {
    stubUsaJobs(() => Response.json(usaJobsBody([])));
    const limit = 292_309;
    const json = JSON.stringify(jobSearchBody);
    const padded = (bytes: number) => json + ' '.repeat(bytes - json.length);
    const router = createApiRouter(jobSearchEnv, {
      resolveModel: () => createMockJsonModel({ matches: [] }),
    });
    const status = async (bytes: number) =>
      (await router.fetch(jobSearchRequest({}, { body: padded(bytes) })))
        .status;
    expect(await status(limit)).toBe(200);
    expect(await status(limit + 1)).toBe(413);
  });

  test.each([
    ['the target role', { targetRole: 'Stripper' }],
    [
      'a Section',
      { resume: { summary: { summary: 'Former stripper and cook.' } } },
    ],
  ])(
    'a disallowed term in %s is refused as filtered',
    async (_name, change) => {
      const response = await send(jobSearchEnv, {
        ...jobSearchBody,
        ...change,
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        code: 'filtered',
        issues: { formErrors: [], fieldErrors: {} },
      });
    },
  );
});

describe('RequestBudget', () => {
  function budgeted(env: object = {}) {
    const entries = new Map<string, number>();
    const counters = {
      get: (key: string) => entries.get(key),
      put: (key: string, value: number) => entries.set(key, value),
      list: ({ prefix = '' }: { prefix?: string } = {}) =>
        [...entries].filter(([key]) => key.startsWith(prefix)),
      delete: (key: string) => entries.delete(key),
    };
    const pools: string[] = [];
    const router = createApiRouter(
      {
        ...jobSearchEnv,
        TURNSTILE_SITE_KEY: 'public',
        TURNSTILE_SECRET_KEY: 'private',
        REQUEST_BUDGET: {
          getByName: (pool: string) => {
            pools.push(pool);
            return {
              reserve: async (
                policy: BudgetPolicy,
                route: string,
                visitor: Visitor,
              ) => reserveBudget(counters, policy, route, visitor, Date.now()),
            };
          },
        },
        ...env,
      },
      {
        resolveModel: () =>
          createMockJsonModel({ expertRecommended: [], other: [] }),
      },
    );
    let upstreamCalls = 0;
    globalThis.fetch = mock(async (input: string | URL) => {
      if (String(input).startsWith('https://challenges.cloudflare.com/'))
        return Response.json({
          success: true,
          hostname: 'scc.example',
          action: 'suggestions',
        });
      upstreamCalls += 1;
      return Response.json(usaJobsBody([]));
    }) as unknown as typeof fetch;
    const send = ({ token = '', cookie = '', ip = '192.0.2.1' } = {}) =>
      router.fetch(
        jobSearchRequest(jobSearchBody, {
          headers: {
            'CF-Connecting-IP': ip,
            Cookie: cookie,
            [RESUME_HEADER]: 'one',
            [CHALLENGE_HEADER]: token,
          },
        }),
      );
    const cookieOf = (response: Response) =>
      response.headers.get('Set-Cookie')?.split(';')[0] ?? '';
    return { send, cookieOf, pools, entries, calls: () => upstreamCalls };
  }

  test('asks an unverified visitor for Turnstile before any upstream call', async () => {
    const { send, calls, pools } = budgeted();
    const response = await send();
    expect(response.status).toBe(401);
    expect(response.headers.get(CHALLENGE_HEADER)).toBe('public');
    expect(calls()).toBe(0);
    expect(pools).toEqual(['openai']);
  });

  test('allows ten searches per visitor a day in its own bucket', async () => {
    const { send, cookieOf, entries } = budgeted();
    const first = await send({ token: 'ok' });
    expect(first.status).toBe(200);
    const cookie = cookieOf(first);
    for (let index = 1; index < 10; index += 1)
      expect((await send({ cookie })).status).toBe(200);
    const refused = await send({ cookie });
    expect(refused.status).toBe(429);
    expect(refused.headers.get('Retry-After')).toBe(String(12 * 3600));
    expect(entries.get('used:jobs')).toBe(10);
    expect(entries.has('used')).toBe(false);
  });

  test('allows twenty searches per network a minute', async () => {
    const { send } = budgeted();
    for (let index = 0; index < 20; index += 1)
      expect((await send({ token: 'ok' })).status).toBe(200);
    const refused = await send({ token: 'ok' });
    expect(refused.status).toBe(429);
    expect(refused.headers.get('Retry-After')).toBe('60');
    expect((await send({ token: 'ok', ip: '198.51.100.1' })).status).toBe(200);
  });

  test.each([
    [undefined, 100],
    ['3', 3],
  ])(
    'with JOB_SEARCH_DAILY_LIMIT %p allows %p searches a day',
    async (limit, allowed) => {
      const { send } = budgeted({ JOB_SEARCH_DAILY_LIMIT: limit });
      for (let index = 0; index < allowed; index += 1)
        expect(
          (await send({ token: 'ok', ip: `192.0.2.${index % 100}` })).status,
        ).toBe(200);
      expect((await send({ token: 'ok', ip: '198.51.100.1' })).status).toBe(
        429,
      );
    },
  );

  test('does not refund a failed search', async () => {
    const { send, entries } = budgeted();
    const withBudgetFetch = globalThis.fetch;
    globalThis.fetch = mock(async (input: string | URL) =>
      String(input).startsWith('https://challenges.cloudflare.com/')
        ? withBudgetFetch(input)
        : new Response('', { status: 503 }),
    ) as unknown as typeof fetch;
    expect((await send({ token: 'ok' })).status).toBe(502);
    expect(entries.get('used:jobs')).toBe(1);
  });
});

describe('observability', () => {
  test('logs one usage entry without user content or links', async () => {
    await search({
      body: {
        targetRole: 'Secret Role',
        resume: { summary: { summary: 'Private summary' } },
      },
    });
    expect(usageLogs()).toEqual([
      {
        category: 'job_search_usage',
        status: 200,
        area: 'denver-metro',
        workMode: 'any',
        providers: {
          usajobs: {
            status: 'ok',
            latencyMs: expect.any(Number),
            rawCount: 1,
          },
        },
        dedupedCount: 1,
        matchCount: 1,
        partialSources: false,
        droppedCandidateIds: 0,
        inputTokens: 10,
        outputTokens: 20,
        llmLatencyMs: expect.any(Number),
        totalLatencyMs: expect.any(Number),
      },
    ]);
    const output = logged();
    for (const secret of [
      'Secret Role',
      'Private summary',
      'usajobs.gov',
      'registered@example.com',
      'usajobs-key',
    ])
      expect(output).not.toContain(secret);
  });

  const slowBudget = (decision: () => object) => ({
    getByName: () => ({
      reserve: async () => {
        setSystemTime(new Date(Date.now() + 250));
        return decision();
      },
    }),
  });

  test('logs one usage entry for each refused search, with the preferences once they are known', async () => {
    const tasks: Promise<unknown>[] = [];
    const record = mock(async (_event: unknown) => {});
    let decision: object = { allowed: false, scope: 'challenge' };
    const router = createApiRouter(
      {
        ...jobSearchEnv,
        FLAGS: { getBooleanValue: async () => true },
        ADMIN: { getByName: () => ({ record }) },
        TURNSTILE_SITE_KEY: 'public',
        TURNSTILE_SECRET_KEY: 'private',
        REQUEST_BUDGET: slowBudget(() => decision),
      },
      { waitUntil: (task) => tasks.push(task) },
    );
    const refuse = async (body: unknown, init?: RequestInit) => {
      const before = usageLogs().length;
      const { status } = await router.fetch(
        jobSearchRequest(body, {
          ...init,
          headers: { 'CF-Connecting-IP': '192.0.2.77' },
        }),
      );
      const entries = usageLogs().slice(before);
      expect(entries).toHaveLength(1);
      expect(entries[0].status).toBe(status);
      return entries[0];
    };
    const secret = { ...jobSearchBody, targetRole: 'Secret Role' };
    const unknown = {
      category: 'job_search_usage',
      providers: {},
      dedupedCount: 0,
      matchCount: 0,
      partialSources: false,
      droppedCandidateIds: 0,
      inputTokens: null,
      outputTokens: null,
      llmLatencyMs: null,
      totalLatencyMs: 0,
    };
    const known = { ...unknown, area: 'denver-metro', workMode: 'any' };

    expect(await refuse({ ...secret, area: 'Secret Area' })).toStrictEqual({
      ...unknown,
      status: 400,
    });
    expect(await refuse({}, { body: 'Secret text' })).toStrictEqual({
      ...unknown,
      status: 400,
    });
    expect(await refuse({}, { body: 'x'.repeat(292_310) })).toStrictEqual({
      ...unknown,
      status: 413,
    });
    expect(
      await refuse({ ...secret, targetRole: 'Secret Role Stripper' }),
    ).toStrictEqual({ ...known, status: 400 });
    expect(await refuse(secret)).toStrictEqual({
      ...known,
      status: 401,
      totalLatencyMs: 250,
    });
    decision = { allowed: false, scope: 'visitor', retryAfter: 60 };
    expect(await refuse(secret)).toStrictEqual({
      ...known,
      status: 429,
      totalLatencyMs: 250,
    });

    await Promise.all(tasks);
    expect(record).not.toHaveBeenCalled();
    expect(logged()).not.toMatch(/Secret|192\.0\.2\.77/);
  });

  test('counts the time before a search is admitted in its total latency', async () => {
    await search({
      env: {
        REQUEST_BUDGET: slowBudget(() => ({ allowed: true, cooldowns: {} })),
      },
    });
    expect(usageLogs()).toEqual([
      expect.objectContaining({ status: 200, totalLatencyMs: 250 }),
    ]);
  });

  test.each([
    ['a match', [matchFor('0')], 200],
    ['an ungrounded answer', [matchFor('5')], 502],
  ])('records a JobSearch event for %s', async (_name, matches, status) => {
    stubUsaJobs(() => Response.json(usaJobsBody([usaJobsItem()])));
    const tasks: Promise<unknown>[] = [];
    const record = mock(async (_event: unknown) => {});
    await createApiRouter(
      {
        ...jobSearchEnv,
        FLAGS: { getBooleanValue: async () => true },
        ADMIN: { getByName: () => ({ record }) },
      },
      {
        resolveModel: () => createMockJsonModel({ matches }),
        waitUntil: (task) => tasks.push(task),
      },
    ).fetch(jobSearchRequest());
    await Promise.all(tasks);
    expect(record.mock.calls).toEqual([
      [{ activity: 'JobSearch', status, input: 10, output: 20 }],
    ]);
  });
});

describe('job-search funnel', () => {
  async function searchCounted(
    items: unknown[],
    env: object,
    matches?: unknown[],
  ) {
    stubUsaJobs(() => Response.json(usaJobsBody(items)));
    const tasks: Promise<unknown>[] = [];
    const response = await createApiRouter(
      { ...jobSearchEnv, ...env },
      {
        resolveModel: () =>
          createMockJsonModel({
            matches: matches ?? everyMatch.slice(0, items.length),
          }),
        waitUntil: (task) => tasks.push(task),
      },
    ).fetch(jobSearchRequest());
    await Promise.all(tasks);
    return response;
  }

  test('only a search with at least one Matched opening counts, once however many it returns', async () => {
    const { store, db } = createMemoryAdminStore();
    const env = { ADMIN: { getByName: () => store } };
    await store.issue('link');
    store.redeem('link', 'session');
    const counted = () =>
      store.read('session', { days: 1, filter: 'All' })?.jobFunnel;
    try {
      expect((await searchCounted([], env)).status).toBe(200);
      expect((await searchCounted([usaJobsItem()], env, [])).status).toBe(200);
      expect(counted()?.searchesWithResults).toBe(0);
      const found = await searchCounted(
        [usaJobsItem({ id: '1' }), usaJobsItem({ id: '2', title: 'Clerk' })],
        env,
      );
      expect(((await found.json()) as JobSearchAnswer).results).toHaveLength(2);
      expect(counted()).toMatchObject({ visits: 0, searchesWithResults: 1 });
    } finally {
      db.close();
    }
  });

  test('a search still returns its Matched openings when the count cannot be stored', async () => {
    const response = await searchCounted([usaJobsItem()], {
      ADMIN: {
        getByName: () => {
          throw new Error('unavailable');
        },
      },
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as JobSearchAnswer).results).toHaveLength(
      1,
    );
  });
});

test('job search resolves the job-match model', async () => {
  stubUsaJobs(() => Response.json(usaJobsBody([])));
  const resolveModel = mock((_env: unknown, _use?: string) =>
    createMockJsonModel({ matches: [] }),
  );
  await createApiRouter(jobSearchEnv, { resolveModel }).fetch(
    jobSearchRequest(),
  );
  expect(resolveModel.mock.calls.map(([, use]) => use)).toEqual(['job-match']);
});
