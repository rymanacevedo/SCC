import { describe, expect, jest, test } from 'bun:test';
import { withSignal } from '../test/abortable-request.ts';
import {
  jobSearchBody,
  jobSearchRequest,
  jsearchBody,
  jsearchJob,
  everyMatch,
  stubJobProviders,
  twoProviderEnv,
  usaJobsBody,
  usaJobsItem,
  setUpJobSearch,
  type JobSearchAnswer,
  type Responders,
  stalled,
} from '../test/job-search.ts';
import { createMockJsonModel } from '../test/mock-model.ts';
import { createApiRouter } from './router.ts';

const jsearchOnly = {
  USAJOBS_API_KEY: undefined,
  USAJOBS_USER_AGENT: undefined,
};
const { errorLog, logged, usage } = setUpJobSearch();

async function search({
  jobs = [],
  items = [],
  respond = {},
  body = {},
  env = {},
}: {
  jobs?: unknown[];
  items?: unknown[];
  respond?: Responders;
  body?: object;
  env?: object;
} = {}) {
  const calls = stubJobProviders({
    usajobs: () => Response.json(usaJobsBody(items)),
    jsearch: () => Response.json(jsearchBody(jobs)),
    ...respond,
  });
  const model = createMockJsonModel({
    matches: everyMatch,
  });
  const response = await createApiRouter(
    { ...twoProviderEnv, ...env },
    { resolveModel: () => model },
  ).fetch(jobSearchRequest({ ...jobSearchBody, ...body }));
  return {
    response,
    calls,
    model,
    body: (await response.json()) as JobSearchAnswer,
  };
}

test('a search returns a JSearch Opening with its verbatim facts and no attribution', async () => {
  const { response, calls, body } = await search({
    jobs: [jsearchJob()],
    env: jsearchOnly,
  });

  expect(response.status).toBe(200);
  expect(body.partialSources).toBe(false);
  expect(body.attributions).toEqual([]);
  expect(body.results).toEqual([
    {
      id: expect.stringMatching(/^jsearch:[0-9a-f]{16}$/),
      title: 'Warehouse Associate',
      employer: 'Front Range Freight',
      location: 'Denver, CO',
      workMode: 'unknown',
      provider: 'jsearch',
      source: 'Indeed',
      sourceUrl: 'https://www.indeed.com/viewjob?jk=1',
      urlType: 'vendor_redirect',
      fairChance: 'unknown',
      postedAt: '2026-01-05T00:00:00.000Z',
      match: expect.any(Object),
    },
  ]);
  expect(calls).toHaveLength(1);
  const [{ url, headers }] = calls;
  expect(url.pathname).toBe('/jsearch/search-v2');
  expect(headers.get('x-api-key')).toBe('jsearch-key');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    query: 'Records Clerk in Denver, Colorado',
    num_pages: '1',
    country: 'us',
    date_posted: 'month',
    radius: '40',
  });
});

describe('JSearch query', () => {
  const queryFor = async (body: object) => {
    const { calls } = await search({ env: jsearchOnly, body });
    return Object.fromEntries(calls[0].url.searchParams);
  };

  test('a statewide search names Colorado and sends no radius', async () => {
    const query = await queryFor({ area: 'all-colorado' });
    expect(query.query).toBe('Records Clerk in Colorado');
    expect(query).not.toHaveProperty('radius');
    expect(query).not.toHaveProperty('work_from_home');
  });

  test('a remote search asks for remote Openings across Colorado', async () => {
    const query = await queryFor({ workMode: 'remote' });
    expect(query).toMatchObject({
      query: 'Records Clerk in Colorado',
      work_from_home: 'true',
    });
    expect(query).not.toHaveProperty('radius');
  });

  test('a Resume that names no role still sends the required query', async () => {
    const query = await queryFor({
      targetRole: '',
      resume: { summary: { summary: 'I work hard.' } },
    });
    expect(query.query).toBe('jobs in Denver, Colorado');
  });
});

describe('JSearch normalization', () => {
  const resultFor = async (job: object, body: object = {}) => {
    const { response, body: answer } = await search({
      jobs: [jsearchJob(job)],
      env: jsearchOnly,
      body,
    });
    expect(response.status).toBe(200);
    return answer.results[0];
  };

  test.each([
    [
      'the first https direct option',
      {
        apply_options: [
          { publisher: 'A', apply_link: 'https://a.example/1' },
          { publisher: 'B', apply_link: 'http://b.example/1', is_direct: true },
          {
            publisher: 'C',
            apply_link: 'https://c.example/1',
            is_direct: true,
          },
          {
            publisher: 'D',
            apply_link: 'https://d.example/1',
            is_direct: true,
          },
        ],
      },
      ['https://c.example/1', 'direct_employer', 'C'],
    ],
    [
      'a job_apply_link when the direct link hides its host behind a username',
      {
        apply_options: [
          {
            publisher: 'A',
            apply_link: 'https://employer.example@phishing.example/1',
            is_direct: true,
          },
        ],
      },
      ['https://www.indeed.com/viewjob?jk=1', 'vendor_redirect', 'Indeed'],
    ],
    [
      'a job_apply_link when the direct link is over 2,048 characters',
      {
        apply_options: [
          {
            publisher: 'A',
            apply_link: 'https://a.example/'.padEnd(2_049, 'a'),
            is_direct: true,
          },
        ],
      },
      ['https://www.indeed.com/viewjob?jk=1', 'vendor_redirect', 'Indeed'],
    ],
    [
      'a direct job_apply_link',
      { job_apply_is_direct: true },
      ['https://www.indeed.com/viewjob?jk=1', 'direct_employer', 'Indeed'],
    ],
    [
      'a job_apply_link when no option is direct',
      {
        apply_options: [
          {
            publisher: 'A',
            apply_link: 'https://a.example/1',
            is_direct: false,
          },
        ],
      },
      ['https://www.indeed.com/viewjob?jk=1', 'vendor_redirect', 'Indeed'],
    ],
    [
      'a job_apply_link when the direct flags are not booleans',
      {
        job_apply_is_direct: 'true',
        apply_options: [{ apply_link: 'https://a.example/1', is_direct: 1 }],
      },
      ['https://www.indeed.com/viewjob?jk=1', 'vendor_redirect', 'Indeed'],
    ],
    [
      'a job_apply_link when there are no options',
      { apply_options: null },
      ['https://www.indeed.com/viewjob?jk=1', 'vendor_redirect', 'Indeed'],
    ],
  ])('links to %s', async (_name, job, expected) => {
    const { sourceUrl, urlType, source } = await resultFor(job);
    expect([sourceUrl, urlType, source]).toEqual(expected);
  });

  const pay = (min: unknown, max: unknown, period: unknown, text: unknown) => ({
    job_min_salary: min,
    job_max_salary: max,
    job_salary_period: period,
    job_salary_string: text,
  });
  test.each([
    [pay(18.5, 24, 'HOUR', 'ignored'), '$18.50–$24 per hour'],
    [pay(41000, 53000, 'YEAR', null), '$41,000–$53,000 per year'],
    [pay(200, 200, 'DAY', null), '$200 per day'],
    [pay(900, 1000, 'WEEK', null), '$900–$1,000 per week'],
    [pay(4000, 5000, 'MONTH', null), '$4,000–$5,000 per month'],
    [pay(null, null, null, ' $20–$25  an hour '), '$20–$25 an hour'],
    [pay(18, null, 'HOUR', '$18+ an hour'), '$18+ an hour'],
    [pay(18, 24, null, '18–24 an hour'), '18–24 an hour'],
    [pay(24, 18, 'HOUR', null), undefined],
    [pay(0, 0, 'YEAR', null), undefined],
    [pay(null, null, null, '  '), undefined],
  ])('shows pay %p as %p', async (job, compensation) => {
    expect((await resultFor(job)).compensation).toBe(compensation as string);
  });

  test.each([
    [{ job_state: 'CO' }, 'any', 'unknown'],
    [{ job_state: 'Colorado' }, 'onsite', 'unknown'],
    [{ job_state: null, job_city: null }, 'any', 'unknown'],
    [{ job_is_remote: true, job_city: 'Pueblo' }, 'remote', 'remote'],
    [
      {
        job_is_remote: true,
        job_city: null,
        job_state: null,
        job_location: 'Anywhere',
      },
      'any',
      'remote',
    ],
    [
      {
        job_is_remote: true,
        job_city: null,
        job_state: null,
        job_location: 'Colorado, United States',
      },
      'any',
      'remote',
    ],
    [
      {
        job_is_remote: true,
        job_city: 'Cheyenne',
        job_state: null,
        job_location: null,
      },
      'any',
      undefined,
    ],
    [
      {
        job_is_remote: true,
        job_city: null,
        job_state: null,
        job_location: 'Nationwide',
      },
      'any',
      'remote',
    ],
    [
      {
        job_is_remote: true,
        job_city: 'Cheyenne, WY',
        job_state: null,
        job_location: 'Multiple Locations',
      },
      'any',
      undefined,
    ],
    [
      {
        job_is_remote: true,
        job_city: 'Cheyenne',
        job_state: null,
        job_location: 'Anywhere',
      },
      'any',
      undefined,
    ],
    [
      {
        job_is_remote: true,
        job_city: 'Cheyenne',
        job_state: null,
        job_location: 'Cheyenne, WY',
      },
      'any',
      undefined,
    ],
    [
      {
        job_is_remote: true,
        job_city: 'Denver',
        job_state: null,
        job_location: 'Colorado',
      },
      'any',
      'remote',
    ],
    [{ job_is_remote: true }, 'onsite', undefined],
    [
      { job_state: 'Wyoming', job_city: 'Cheyenne', job_location: null },
      'any',
      undefined,
    ],
    [
      {
        job_is_remote: true,
        job_state: 'Texas',
        job_city: null,
        job_location: null,
      },
      'any',
      undefined,
    ],
    [
      {
        job_is_remote: true,
        job_city: null,
        job_state: null,
        job_location: 'Dallas, TX',
      },
      'any',
      undefined,
    ],
    [
      {
        job_is_remote: true,
        job_state: null,
        job_city: 'Bogotá',
        job_location: 'Bogotá',
        job_country: 'CO',
      },
      'any',
      undefined,
    ],
  ])(
    'the Colorado scope reads %p for %s as %p',
    async (job, workMode, expected) => {
      expect((await resultFor(job, { workMode }))?.workMode).toBe(expected);
    },
  );

  test('names the place from its city and state when the source gives no location', async () => {
    expect((await resultFor({ job_location: null })).location).toBe(
      'Denver, Colorado',
    );
  });

  test('sends the model at most 600 characters of collapsed description', async () => {
    const { model } = await search({
      jobs: [
        jsearchJob({ job_description: `Lifts \n\n boxes ${'x'.repeat(700)}` }),
      ],
      env: jsearchOnly,
    });
    const prompt = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(prompt).toContain(`Lifts boxes ${'x'.repeat(588)}`);
    expect(prompt).not.toContain('x'.repeat(589));
  });

  test.each([
    ['2025-01-01T00:00:00Z', []],
    ['2026-01-10T11:59:59.000Z', []],
    ['2026-01-10T12:00:01.000Z', ['2026-01-10T12:00:01.000Z']],
    ['2026-02-30', ['none']],
    ['2025-02-29', ['none']],
    ['2026-04-31', ['none']],
    ['2028-02-29T23:59:59Z', ['2028-02-29T23:59:59.000Z']],
    ['soon', ['none']],
    [1735689600, ['none']],
    [null, ['none']],
    [undefined, ['none']],
  ])(
    'an Opening that expires at %p is kept with closing dates %p',
    async (job_offer_expiration_datetime_utc, closing) => {
      const { body } = await search({
        jobs: [jsearchJob({ job_offer_expiration_datetime_utc })],
        env: jsearchOnly,
      });
      expect(body.results.map(({ closesAt = 'none' }) => closesAt)).toEqual(
        closing,
      );
    },
  );

  test.each([
    ['2026-02-30', undefined],
    ['2025-02-29', undefined],
    ['2026-04-31', undefined],
    ['2024-02-29', '2024-02-29T00:00:00.000Z'],
    ['2028-02-29T23:59:59Z', '2028-02-29T23:59:59.000Z'],
    ['2026-01-20T22:00:00-07:00', '2026-01-21T05:00:00.000Z'],
  ])(
    'reads posted date %p as %p',
    async (job_posted_at_datetime_utc, expected) => {
      expect((await resultFor({ job_posted_at_datetime_utc })).postedAt).toBe(
        expected,
      );
    },
  );

  test('skips malformed jobs and drops http links', async () => {
    const { body } = await search({
      jobs: [
        {},
        jsearchJob({ job_title: ' ' }),
        jsearchJob({ job_apply_link: 'http://insecure.example/1' }),
        jsearchJob({ job_title: 'Kept' }),
      ],
      env: jsearchOnly,
    });
    expect(body.results.map(({ title }) => title)).toEqual(['Kept']);
  });

  test('reads jobs listed directly under data', async () => {
    const { body } = await search({
      env: jsearchOnly,
      respond: {
        jsearch: () => Response.json({ status: 'OK', data: [jsearchJob()] }),
      },
    });
    expect(body.results).toHaveLength(1);
  });
});

const unavailable = () => new Response('no', { status: 503 });

describe('USAJOBS and JSearch together', () => {
  test('both are asked before either answers, and both contribute', async () => {
    const started = [
      Promise.withResolvers<void>(),
      Promise.withResolvers<void>(),
    ];
    const respondAfterBoth = (index: number, body: unknown) => async () => {
      started[index].resolve();
      await Promise.all(started.map(({ promise }) => promise));
      return Response.json(body);
    };
    const { response, body } = await search({
      respond: {
        usajobs: respondAfterBoth(0, usaJobsBody([usaJobsItem()])),
        jsearch: respondAfterBoth(1, jsearchBody([jsearchJob()])),
      },
    });
    expect(response.status).toBe(200);
    expect(body.partialSources).toBe(false);
    expect(body.results.map(({ provider }) => provider)).toEqual([
      'usajobs',
      'jsearch',
    ]);
    expect(body.attributions.map(({ provider }) => provider)).toEqual([
      'usajobs',
    ]);
    expect(usage()).toMatchObject({
      providers: {
        usajobs: { status: 'ok', rawCount: 1, latencyMs: expect.any(Number) },
        jsearch: { status: 'ok', rawCount: 1, latencyMs: expect.any(Number) },
      },
      dedupedCount: 2,
      partialSources: false,
    });
  });

  test.each([
    [
      'JSearch',
      { jsearch: () => new Response('quota', { status: 429 }) },
      'usajobs',
      {
        usajobs: { status: 'ok', rawCount: 1 },
        jsearch: { status: 'error', httpStatus: 429 },
      },
    ],
    [
      'USAJOBS',
      { usajobs: unavailable },
      'jsearch',
      {
        usajobs: { status: 'error', httpStatus: 503 },
        jsearch: { status: 'ok', rawCount: 1 },
      },
    ],
  ])(
    'a failed %s leaves partial results from the other',
    async (_name, respond, provider, providers) => {
      const { response, body } = await search({
        items: [usaJobsItem()],
        jobs: [jsearchJob()],
        respond,
      });
      expect(response.status).toBe(200);
      expect(body.partialSources).toBe(true);
      expect(body.results.map((result) => result.provider)).toEqual([provider]);
      expect(usage()).toMatchObject({ partialSources: true, providers });
    },
  );

  test('a partial search that finds nothing still says so', async () => {
    const { response, body } = await search({
      respond: { jsearch: unavailable },
    });
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ partialSources: true, results: [] });
  });

  const searchWithClock = async (respond: Responders, ms: number) => {
    jest.useFakeTimers();
    const asked = Promise.withResolvers<void>();
    let waiting = 2;
    const counted = (provider: 'usajobs' | 'jsearch') => (url: URL) => {
      waiting -= 1;
      if (waiting === 0) asked.resolve();
      return respond[provider]?.(url) ?? stalled();
    };
    const result = search({
      respond: { usajobs: counted('usajobs'), jsearch: counted('jsearch') },
    });
    await asked.promise;
    jest.advanceTimersByTime(ms);
    return result;
  };

  test('JSearch is given up at 3.5 seconds and the search stays partial', async () => {
    const { response, body } = await searchWithClock(
      { usajobs: () => Response.json(usaJobsBody([usaJobsItem()])) },
      3_500,
    );
    expect(response.status).toBe(200);
    expect(body.partialSources).toBe(true);
    expect(usage()).toMatchObject({
      providers: { jsearch: { status: 'timeout' }, usajobs: { status: 'ok' } },
    });
  });

  test('is a 504 when both time out', async () => {
    const { response } = await searchWithClock({}, 4_000);
    expect(response.status).toBe(504);
    expect(errorLog()).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'timeout' }),
    );
    expect(usage()).toMatchObject({
      status: 504,
      providers: {
        jsearch: { status: 'timeout' },
        usajobs: { status: 'timeout' },
      },
    });
  });

  test('is a 502 when one times out and the other fails', async () => {
    const { response } = await searchWithClock({ usajobs: unavailable }, 3_500);
    expect(response.status).toBe(502);
    expect(errorLog()).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'job_providers_failed' }),
    );
  });

  test('is a 502 when both fail', async () => {
    const { response, calls } = await search({
      respond: { usajobs: unavailable, jsearch: unavailable },
    });
    expect(response.status).toBe(502);
    expect(calls).toHaveLength(2);
    expect(usage()).toMatchObject({ status: 502, matchCount: 0 });
  });

  test('a client disconnect aborts both calls and is logged as 499', async () => {
    const client = new AbortController();
    const signals: (AbortSignal | null | undefined)[] = [];
    const hold = (_url: URL, init?: RequestInit) => {
      signals.push(init?.signal);
      if (signals.length === 2) setTimeout(() => client.abort());
      return stalled();
    };
    stubJobProviders({ usajobs: hold, jsearch: hold });
    await expect(
      createApiRouter(twoProviderEnv, {
        resolveModel: () => createMockJsonModel({ matches: [] }),
      }).fetch(withSignal(jobSearchRequest(), client.signal)),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await Bun.sleep(1);
    expect(signals.map((signal) => signal?.aborted)).toEqual([true, true]);
    expect(usage()).toMatchObject({
      status: 499,
      providers: {
        usajobs: { status: 'aborted' },
        jsearch: { status: 'aborted' },
      },
    });
  });

  test('a copy with a direct link wins over a redirect with more detail', async () => {
    const { body } = await search({
      items: [
        usaJobsItem({ employer: 'City Hospital', title: 'Records Clerk' }),
      ],
      jobs: [
        jsearchJob({
          job_title: 'Records  clerk',
          employer_name: 'CITY HOSPITAL',
          job_description: 'x'.repeat(600),
          job_salary_string: '$25 an hour',
        }),
        jsearchJob({ job_apply_link: 'https://jobs.example/9?utm_source=a' }),
        jsearchJob({
          job_title: 'Same link, direct',
          job_apply_link: 'https://jobs.example/9#apply',
          job_apply_is_direct: true,
        }),
      ],
    });
    expect(
      body.results.map(({ provider, title }) => [provider, title]),
    ).toEqual([
      ['usajobs', 'Records Clerk'],
      ['jsearch', 'Same link, direct'],
    ]);
    expect(usage()).toMatchObject({ dedupedCount: 2 });
  });

  test('keeps symbol-distinguished technical titles distinct while collapsing true duplicates', async () => {
    const { body } = await search({
      env: jsearchOnly,
      jobs: [
        jsearchJob({
          job_title: 'C++ Developer',
          employer_name: 'Front Range Labs',
          job_apply_link: 'https://jobs.example/cpp-1',
        }),
        jsearchJob({
          job_title: 'C++  developer',
          employer_name: 'FRONT RANGE LABS',
          job_apply_link: 'https://jobs.example/cpp-2',
        }),
        jsearchJob({
          job_title: 'C# Developer',
          employer_name: 'Front Range Labs',
          job_apply_link: 'https://jobs.example/csharp',
        }),
        jsearchJob({
          job_title: 'C Developer',
          employer_name: 'Front Range Labs',
          job_apply_link: 'https://jobs.example/c',
        }),
        jsearchJob({
          job_title: 'Sr. Developer',
          employer_name: 'Front Range Labs',
          job_apply_link: 'https://jobs.example/sr-1',
        }),
        jsearchJob({
          job_title: 'Sr Developer',
          employer_name: 'Front Range Labs',
          job_apply_link: 'https://jobs.example/sr-2',
        }),
        jsearchJob({
          job_title: 'FT Developer',
          employer_name: 'Front Range Labs',
          job_apply_link: 'https://jobs.example/ft',
        }),
        jsearchJob({
          job_title: 'Fort Developer',
          employer_name: 'Front Range Labs',
          job_apply_link: 'https://jobs.example/fort',
        }),
      ],
    });
    expect(body.results.map(({ title }) => title)).toEqual([
      'C++ Developer',
      'C# Developer',
      'C Developer',
      'Sr. Developer',
      'FT Developer',
      'Fort Developer',
    ]);
    expect(usage()).toMatchObject({ dedupedCount: 6 });
  });

  test('fills the pool of twenty from ten federal and ten private Openings', async () => {
    const { model } = await search({
      items: Array.from({ length: 12 }, (_, index) =>
        usaJobsItem({ id: String(index), title: `Federal ${index}#` }),
      ),
      jobs: Array.from({ length: 12 }, (_, index) =>
        jsearchJob({
          job_title: `Private ${index}#`,
          job_apply_link: `https://jobs.example/${index}`,
        }),
      ),
    });
    const prompt = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(prompt.match(/Federal \d+#/g)).toHaveLength(10);
    expect(prompt.match(/Private \d+#/g)).toHaveLength(10);
    expect(usage()).toMatchObject({
      providers: { usajobs: { rawCount: 12 }, jsearch: { rawCount: 12 } },
      dedupedCount: 20,
    });
  });

  test('logs no key, link or source text', async () => {
    await search({
      jobs: [jsearchJob()],
      respond: { usajobs: unavailable },
    });
    const output = logged();
    for (const secret of [
      'jsearch-key',
      'openwebninja',
      'indeed.com',
      'Front Range Freight',
      'Records Clerk',
    ])
      expect(output).not.toContain(secret);
  });
});
