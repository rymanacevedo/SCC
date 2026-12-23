import { describe, expect, jest, setSystemTime, test } from 'bun:test';
import { jobSearchResponseSchema } from '../shared/schemas/jobs.ts';
import { z } from '../shared/zod.ts';
import { withSignal } from '../test/abortable-request.ts';
import { createMemoryRequestBudget } from '../test/contract-request.ts';
import {
  joobleBody,
  joobleJob,
  jobSearchBody,
  jobSearchRequest,
  jsearchBody,
  jsearchJob,
  everyMatch,
  stubJobProviders,
  threeProviderEnv,
  usaJobsBody,
  usaJobsItem,
  setUpJobSearch,
  type JobSearchAnswer,
  type Respond,
  type Responders,
  stalled,
} from '../test/job-search.ts';
import { createMockJsonModel } from '../test/mock-model.ts';
import { createApiRouter } from './router.ts';

const NOW = Date.parse('2026-01-10T12:00:00.000Z');
const HOUR = 3_600_000;
const joobleOnly = {
  USAJOBS_API_KEY: undefined,
  USAJOBS_USER_AGENT: undefined,
  JSEARCH_API_KEY: undefined,
};
const { errorLog, logged, usage } = setUpJobSearch();

type SearcherOptions = {
  respond?: Responders;
  env?: object;
  cooldowns?: Record<string, number>;
};

function searcher({
  respond = {},
  env = {},
  cooldowns = {},
}: SearcherOptions = {}) {
  const calls = stubJobProviders({
    usajobs: () => Response.json(usaJobsBody([usaJobsItem()])),
    jsearch: () => Response.json(jsearchBody([jsearchJob()])),
    jooble: () => Response.json(joobleBody([joobleJob()])),
    ...respond,
  });
  const budget = createMemoryRequestBudget();
  for (const [provider, until] of Object.entries(cooldowns))
    budget.entries.set(`provider-cooldown:${provider}`, until);
  const tasks: Promise<unknown>[] = [];
  const model = createMockJsonModel({
    matches: everyMatch,
  });
  const router = createApiRouter(
    { ...threeProviderEnv, REQUEST_BUDGET: budget, ...env },
    { resolveModel: () => model, waitUntil: (task) => tasks.push(task) },
  );
  return {
    calls,
    budget,
    tasks,
    model,
    router,
    callsTo: (host: string) =>
      calls.filter(({ url }) => url.hostname === host).length,
    send: async (body: object = {}) => {
      const response = await router.fetch(
        jobSearchRequest({ ...jobSearchBody, ...body }),
      );
      return { response, body: (await response.json()) as JobSearchAnswer };
    },
  };
}

const JSEARCH_HOST = 'api.openwebninja.com';
const JOOBLE_HOST = 'jooble.org';
const providersOf = (entries: { provider?: unknown }[]) =>
  entries.map(({ provider }) => provider);
const status =
  (code: number, headers: Record<string, string> = {}) =>
  () =>
    new Response('no', { status: code, headers });

async function joobleSearch(job: object = {}, body: object = {}) {
  const { send, calls, model } = searcher({
    env: joobleOnly,
    respond: { jooble: () => Response.json(joobleBody([joobleJob(job)])) },
  });
  const answer = await send(body);
  expect(answer.response.status).toBe(200);
  return {
    body: answer.body,
    call: calls[0],
    result: answer.body.results.at(0),
    prompt: () => JSON.stringify(model.doGenerateCalls[0].prompt),
  };
}

test('a search returns a Jooble Opening with its verbatim facts and attribution', async () => {
  const { body, call } = await joobleSearch({
    salary: ' $18 - $22  per hour ',
  });
  expect(body.partialSources).toBe(false);
  expect(body.attributions).toEqual([
    { provider: 'jooble', label: 'Jooble', url: 'https://jooble.org' },
  ]);
  expect(body.results).toEqual([
    {
      id: expect.stringMatching(/^jooble:[0-9a-f]{16}$/),
      title: 'Line Cook',
      employer: 'Mile High Diner',
      location: 'Denver, CO',
      workMode: 'unknown',
      provider: 'jooble',
      source: 'kitchens.example',
      sourceUrl: 'https://jooble.org/desc/1?ckey=cook',
      urlType: 'vendor_redirect',
      fairChance: 'unknown',
      compensation: '$18 - $22 per hour',
      match: expect.any(Object),
    },
  ]);
  expect(call.method).toBe('POST');
  expect(call.url.href).toBe('https://jooble.org/api/jooble-key');
  expect(call.headers.get('Content-Type')).toBe('application/json');
  expect(call.body).toEqual({
    keywords: 'Records Clerk',
    location: 'Denver, Colorado',
    radius: '40',
    ResultOnPage: 20,
  });
});

describe('Jooble query', () => {
  test.each([
    [
      { area: 'all-colorado' },
      { keywords: 'Records Clerk', location: 'Colorado' },
    ],
    [
      { workMode: 'remote' },
      { keywords: 'Records Clerk remote', location: 'Colorado' },
    ],
    [
      { workMode: 'hybrid', area: 'boulder-broomfield' },
      {
        keywords: 'Records Clerk hybrid',
        location: 'Boulder, Colorado',
        radius: '26',
      },
    ],
    [
      { targetRole: '', resume: { summary: { summary: 'I work hard.' } } },
      { keywords: 'jobs', location: 'Denver, Colorado', radius: '40' },
    ],
  ])('for %p sends %p', async (body, expected) => {
    expect((await joobleSearch({}, body)).call.body).toEqual({
      ...expected,
      ResultOnPage: 20,
    });
  });
});

describe('Jooble normalization', () => {
  test('gives the model plain text, cut to 600 characters after cleaning', async () => {
    const { prompt } = await joobleSearch({
      snippet: `<p>Cooks&nbsp;&amp; <b>pre</b>ps</p><br/>Bakes &#8211; &#x2019;til 9${'&amp;'.repeat(700)}`,
    });
    const text = 'Cooks & preps Bakes – ’til 9';
    expect(text).toHaveLength(28);
    expect(prompt()).toContain(`${text}${'&'.repeat(572)}`);
    expect(prompt()).not.toContain('&'.repeat(573));
  });

  test.each([
    ['$20 per hour', '$20 per hour'],
    ['  $55k -\n $60k ', '$55k - $60k'],
    ['$900 per week', '$900 per week'],
    ['$1,200 per week', '$1,200 per week'],
    ['$1.2k per week', '$1.2k per week'],
    ['$100 per week', '$100 per week'],
    ['40 hours, $900 per week', '40 hours, $900 per week'],
    ['$99.99 per week', undefined],
    ['$18 - $25 per week', undefined],
    ['22.50 Per Week', undefined],
    ['', undefined],
    ['   ', undefined],
    [null, undefined],
    ['Competitive', undefined],
    ['$0', undefined],
    [`$20 ${'x'.repeat(100)}`, `$20 ${'x'.repeat(76)}`],
  ])('shows salary %p as %p', async (salary, compensation) => {
    expect((await joobleSearch({ salary })).result?.compensation).toBe(
      compensation as string,
    );
  });

  test.each([
    [{ title: 'Support Agent (Remote)' }, 'remote'],
    [{ snippet: 'You will <b>work from home</b> full time.' }, 'remote'],
    [{ snippet: 'This is a fully remote position.' }, 'remote'],
    [{ location: 'Remote' }, 'remote'],
    [{ title: 'Hybrid Office Clerk' }, 'hybrid'],
    [
      { snippet: 'Hybrid schedule: remote work two days, on-site work three.' },
      'hybrid',
    ],
    [{ snippet: 'This is an on-site position.' }, 'onsite'],
    [{ snippet: 'This is an onsite role. No remote work.' }, 'onsite'],
    [
      {
        snippet:
          'This is an onsite role. No remote or hybrid work is available.',
      },
      'onsite',
    ],
    [{ snippet: 'This is not a remote position.' }, 'unknown'],
    [{ snippet: 'No remote or hybrid work is available.' }, 'unknown'],
    [{ snippet: 'No hybrid or remote work is available.' }, 'unknown'],
    [{ snippet: 'Not remote or hybrid.' }, 'unknown'],
    [{ snippet: 'Neither remote nor hybrid work is offered.' }, 'unknown'],
    [{ snippet: 'No remote/hybrid work is available.' }, 'unknown'],
    [{ snippet: 'No remote and hybrid work is available.' }, 'unknown'],
    [
      { snippet: 'No remote, hybrid, or on-site work is available.' },
      'unknown',
    ],
    [{ snippet: 'Hybrid work is available.' }, 'hybrid'],
    [{ snippet: 'Not fully remote, hybrid schedule available.' }, 'hybrid'],
    [{ snippet: 'No remote work. Hybrid work is available.' }, 'hybrid'],
    [{ snippet: 'Choose a remote role or an on-site role.' }, 'unknown'],
    [{ snippet: 'Repairs remote controls and hybrid vehicles.' }, 'unknown'],
    [{ title: 'Hybrid Vehicle Technician' }, 'unknown'],
    [{ type: 'Remote' }, 'unknown'],
  ])('reads the work mode of %p as %p', async (job, workMode) => {
    expect((await joobleSearch(job)).result?.workMode).toBe(workMode);
  });

  test.each([
    [{ location: 'Denver, CO 80202' }, true],
    [{ location: 'Aurora, Colorado' }, true],
    [{ location: 'Cheyenne, WY' }, false],
    [{ location: 'Pueblo, CO' }, false],
    [{ location: 'Austin, TX', title: 'Clerk (Remote)' }, false],
    [{ location: 'Pueblo, CO', title: 'Clerk (Remote)' }, true],
    [{ location: 'Wyoming', title: 'Clerk (Remote)' }, false],
    [{ location: 'Cheyenne', title: 'Clerk (Remote)' }, false],
    [
      { location: 'Cheyenne, WY, United States', title: 'Clerk (Remote)' },
      false,
    ],
    [{ location: 'Nationwide', title: 'Clerk (Remote)' }, true],
    [{ link: 'http://jooble.org/desc/1' }, false],
    [{ title: ' ' }, false],
    [{ company: null, updated: 'soon', source: null }, true],
  ])('for %p in Denver Metro keeps the Opening: %p', async (job, kept) => {
    expect((await joobleSearch(job)).body.results).toHaveLength(kept ? 1 : 0);
  });
});

test('reserves five federal and fifteen private slots in the pool of twenty', async () => {
  const { send, model } = searcher({
    env: { JSEARCH_API_KEY: undefined },
    respond: {
      usajobs: () =>
        Response.json(
          usaJobsBody(
            Array.from({ length: 10 }, (_, index) =>
              usaJobsItem({ id: String(index), title: `Federal ${index}#` }),
            ),
          ),
        ),
      jooble: () =>
        Response.json(
          joobleBody(
            Array.from({ length: 22 }, (_, index) =>
              joobleJob({
                title: `Private ${index}#`,
                link: `https://jooble.org/desc/${index}`,
              }),
            ),
          ),
        ),
    },
  });
  await send();
  const prompt = JSON.stringify(model.doGenerateCalls[0].prompt);
  expect(prompt.match(/Federal \d+#/g)).toHaveLength(5);
  expect(prompt.match(/Private \d+#/g)).toHaveLength(15);
  expect(usage()).toMatchObject({
    providers: { jooble: { rawCount: 22 } },
    dedupedCount: 30,
  });
});

describe('failover from JSearch to Jooble', () => {
  test('a working JSearch leaves Jooble unasked', async () => {
    const { send, callsTo } = searcher();
    const { body } = await send();
    expect(providersOf(body.results)).toEqual(['usajobs', 'jsearch']);
    expect(callsTo(JOOBLE_HOST)).toBe(0);
  });

  test('a hybrid search goes straight to Jooble, since JSearch cannot tell hybrid work', async () => {
    const { send, callsTo } = searcher({
      respond: {
        jooble: () =>
          Response.json(joobleBody([joobleJob({ title: 'Hybrid Clerk' })])),
      },
    });
    const { body } = await send({ workMode: 'hybrid' });
    expect(providersOf(body.results)).toContain('jooble');
    expect(body.partialSources).toBe(false);
    expect(callsTo(JSEARCH_HOST)).toBe(0);
    expect(callsTo(JOOBLE_HOST)).toBe(1);
    expect(usage()).not.toHaveProperty('providers.jsearch');
  });

  test('a hybrid search without Jooble says its USAJOBS results are partial', async () => {
    const { send, callsTo } = searcher({
      env: { JOOBLE_API_KEY: undefined },
      respond: {
        usajobs: () =>
          Response.json(usaJobsBody([usaJobsItem({ telework: true })])),
      },
    });
    const { response, body } = await send({ workMode: 'hybrid' });
    expect(response.status).toBe(200);
    expect(body.partialSources).toBe(true);
    expect(providersOf(body.results)).toEqual(['usajobs']);
    expect(callsTo(JSEARCH_HOST)).toBe(0);
    expect(usage()).toMatchObject({ partialSources: true });
  });

  test('a hybrid search with only JSearch configured is empty and partial, not a failure', async () => {
    const { send, calls } = searcher({
      env: { ...joobleOnly, JSEARCH_API_KEY: 'key', JOOBLE_API_KEY: undefined },
    });
    const { response, body } = await send({ workMode: 'hybrid' });
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ results: [], partialSources: true });
    expect(calls).toHaveLength(0);
  });

  test.each([429, 402])(
    'a %p falls back within the request and cools JSearch down for a day',
    async (code) => {
      const { send, callsTo, tasks } = searcher({
        respond: { jsearch: status(code) },
      });
      const { response, body } = await send();
      expect(response.status).toBe(200);
      expect(body.partialSources).toBe(false);
      expect(providersOf(body.results)).toEqual(['usajobs', 'jooble']);
      expect(providersOf(body.attributions)).toEqual(['usajobs', 'jooble']);
      expect(usage()).toMatchObject({
        partialSources: false,
        providers: {
          jsearch: { status: 'error', httpStatus: code },
          jooble: { status: 'ok', rawCount: 1 },
        },
      });
      await Promise.all(tasks);

      setSystemTime(new Date(NOW + 24 * HOUR - 1));
      expect((await send()).body.partialSources).toBe(false);
      expect(callsTo(JSEARCH_HOST)).toBe(1);
      expect(callsTo(JOOBLE_HOST)).toBe(2);
      expect(usage()).toMatchObject({
        providers: {
          jsearch: { status: 'cooldown' },
          jooble: { status: 'ok' },
        },
      });

      setSystemTime(new Date(NOW + 24 * HOUR));
      await send();
      expect(callsTo(JSEARCH_HOST)).toBe(2);
    },
  );

  test.each([
    ['7200', NOW + 2 * HOUR],
    ['Sat, 10 Jan 2026 15:00:00 GMT', NOW + 3 * HOUR],
    ['Sat, 10 Jan 2026 11:00:00 GMT', NOW + 24 * HOUR],
    ['0', NOW + 24 * HOUR],
    ['soon', NOW + 24 * HOUR],
    ['999999999999', NOW + 24 * HOUR],
  ])('Retry-After %p cools JSearch down until %p', async (value, until) => {
    const { send, budget, tasks } = searcher({
      respond: { jsearch: status(429, { 'Retry-After': value }) },
    });
    await send();
    await Promise.all(tasks);
    expect(budget.entries.get('provider-cooldown:jsearch')).toBe(until);
  });

  test('of two searches out of quota at once, the later expiry stays whichever is stored last', async () => {
    const replies = [
      Promise.withResolvers<Response>(),
      Promise.withResolvers<Response>(),
    ];
    const bothAsked = Promise.withResolvers<void>();
    let asked = 0;
    const { send, budget, tasks } = searcher({
      respond: {
        jsearch: () => {
          asked += 1;
          if (asked === 2) bothAsked.resolve();
          return replies[asked - 1].promise;
        },
      },
    });
    const quota = (seconds: string) =>
      status(429, { 'Retry-After': seconds })();
    const searches = [send(), send()];
    await bothAsked.promise;
    replies[1].resolve(quota('86400'));
    await searches[1];
    await Promise.all(tasks);
    replies[0].resolve(quota('60'));
    await searches[0];
    await Promise.all(tasks);
    expect(budget.entries.get('provider-cooldown:jsearch')).toBe(
      NOW + 24 * HOUR,
    );
  });

  test.each<[string, () => Response]>([
    ['an upstream error', status(503)],
    ['a rejected key', status(403, { 'Retry-After': '7200' })],
    ['a malformed body', () => new Response('<html>')],
    [
      'a network failure',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
  ])('%s falls back without a cooldown', async (_name, jsearch) => {
    const { send, budget, tasks } = searcher({ respond: { jsearch } });
    const { body } = await send();
    expect(providersOf(body.results)).toEqual(['usajobs', 'jooble']);
    expect(body.partialSources).toBe(false);
    await Promise.all(tasks);
    expect(budget.entries.has('provider-cooldown:jsearch')).toBe(false);
  });

  test('an answer does not wait for the cooldown write and survives its failure', async () => {
    const write = Promise.withResolvers<void>();
    const { send, tasks } = searcher({
      respond: { jsearch: status(429) },
      env: {
        REQUEST_BUDGET: {
          getByName: () => ({
            reserve: async () => ({ allowed: true, cooldowns: {} }),
            recordProviderCooldown: () => write.promise,
          }),
        },
      },
    });
    expect((await send()).response.status).toBe(200);
    write.reject(new Error('unavailable'));
    await Promise.all(tasks);
    expect(errorLog().mock.calls).toEqual([
      [{ category: 'provider_cooldown_unavailable', provider: 'jsearch' }],
    ]);
  });

  test('Jooble out of quota cools down until the next UTC midnight', async () => {
    const { send, budget, tasks } = searcher({
      env: { JSEARCH_API_KEY: undefined },
      respond: { jooble: status(429, { 'Retry-After': '60' }) },
    });
    expect((await send()).body.partialSources).toBe(true);
    await Promise.all(tasks);
    expect(budget.entries.get('provider-cooldown:jooble')).toBe(
      Date.parse('2026-01-11T00:00:00.000Z'),
    );
  });

  test('a rejected Jooble key is a failure, not a cooldown', async () => {
    const { send, budget, tasks } = searcher({
      env: { JSEARCH_API_KEY: undefined },
      respond: { jooble: status(403) },
    });
    await send();
    await Promise.all(tasks);
    expect(budget.entries.has('provider-cooldown:jooble')).toBe(false);
    expect(usage()).toMatchObject({
      providers: { jooble: { status: 'error', httpStatus: 403 } },
    });
  });

  test('without a Jooble key a failed JSearch leaves partial results', async () => {
    const { send, callsTo } = searcher({
      env: { JOOBLE_API_KEY: undefined },
      respond: { jsearch: status(503) },
    });
    const { body } = await send();
    expect(body.partialSources).toBe(true);
    expect(providersOf(body.results)).toEqual(['usajobs']);
    expect(callsTo(JOOBLE_HOST)).toBe(0);
  });
});

describe('when no private-sector Job provider answers', () => {
  const until = NOW + HOUR;

  test.each<[string, SearcherOptions]>([
    ['both fail', { respond: { jsearch: status(503), jooble: status(500) } }],
    ['both are cooling down', { cooldowns: { jsearch: until, jooble: until } }],
    [
      'one is cooling down and the other fails',
      { cooldowns: { jsearch: until }, respond: { jooble: status(500) } },
    ],
  ])('USAJOBS alone answers when %s', async (_name, options) => {
    const { response, body } = await searcher(options).send();
    expect(response.status).toBe(200);
    expect(body.partialSources).toBe(true);
    expect(providersOf(body.results)).toEqual(['usajobs']);
    expect(providersOf(body.attributions)).toEqual(['usajobs']);
  });

  test('is a 502 when every Job provider fails', async () => {
    const { response } = await searcher({
      respond: {
        usajobs: status(503),
        jsearch: status(429),
        jooble: status(500),
      },
    }).send();
    expect(response.status).toBe(502);
  });

  test('is a 502 when the only Job providers are cooling down', async () => {
    const { send, calls } = searcher({
      env: { USAJOBS_API_KEY: undefined },
      cooldowns: { jsearch: until, jooble: until },
    });
    expect((await send()).response.status).toBe(502);
    expect(calls).toHaveLength(0);
  });
});

describe('deadlines', () => {
  function clocked({ respond = {}, ...options }: SearcherOptions) {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    const asked = {
      usajobs: Promise.withResolvers<void>(),
      jsearch: Promise.withResolvers<void>(),
      jooble: Promise.withResolvers<void>(),
    };
    const announced =
      (provider: keyof typeof asked): Respond =>
      (url, init) => {
        asked[provider].resolve();
        return respond[provider]?.(url, init) ?? stalled();
      };
    const { send, callsTo } = searcher({
      ...options,
      respond: {
        usajobs: announced('usajobs'),
        jsearch: announced('jsearch'),
        jooble: announced('jooble'),
      },
    });
    let settled = false;
    const result = send().finally(() => {
      settled = true;
    });
    const advance = async (ms: number) => {
      jest.advanceTimersByTime(ms);
      for (let turn = 0; turn < 100; turn += 1) await Promise.resolve();
    };
    return { asked, advance, callsTo, result, settled: () => settled };
  }

  test('Jooble is not asked once JSearch has used up the shared 6 seconds', async () => {
    const { asked, advance, callsTo, result } = clocked({
      env: { USAJOBS_API_KEY: undefined },
    });
    await asked.jsearch.promise;
    await advance(6_000);
    expect((await result).response.status).toBe(504);
    expect(callsTo(JOOBLE_HOST)).toBe(0);
  });

  test('Jooble gets the 2.5 seconds JSearch leaves of the shared 6', async () => {
    const { asked, advance, result, settled } = clocked({
      env: { USAJOBS_API_KEY: undefined },
    });
    await asked.jsearch.promise;
    await advance(3_500);
    await asked.jooble.promise;
    await advance(2_499);
    expect(settled()).toBe(false);
    await advance(1);
    expect((await result).response.status).toBe(504);
    expect(usage()).toMatchObject({
      status: 504,
      providers: {
        jsearch: { status: 'timeout' },
        jooble: { status: 'timeout' },
      },
    });
  });

  test('retrieval ends at 6 seconds, cancels the stalled call and keeps what USAJOBS returned', async () => {
    let upstream: AbortSignal | null | undefined;
    const { asked, advance, result, settled } = clocked({
      respond: {
        usajobs: () => Response.json(usaJobsBody([usaJobsItem()])),
        jooble: (_url, init) => {
          upstream = init?.signal;
          return stalled();
        },
      },
    });
    await asked.jsearch.promise;
    await advance(3_500);
    await asked.jooble.promise;
    await advance(2_499);
    expect([settled(), upstream?.aborted]).toEqual([false, false]);
    await advance(1);
    expect(upstream?.aborted).toBe(true);
    const { response, body } = await result;
    expect(response.status).toBe(200);
    expect(body.partialSources).toBe(true);
    expect(providersOf(body.results)).toEqual(['usajobs']);
    expect(usage()).toMatchObject({
      providers: {
        usajobs: { status: 'ok' },
        jsearch: { status: 'timeout' },
        jooble: { status: 'timeout' },
      },
    });
  });

  test('a timed-out JSearch is replaced by Jooble without a partial notice', async () => {
    const { asked, advance, result } = clocked({
      respond: {
        usajobs: () => Response.json(usaJobsBody([usaJobsItem()])),
        jooble: () => Response.json(joobleBody([joobleJob()])),
      },
    });
    await asked.jsearch.promise;
    await advance(3_500);
    const { body } = await result;
    expect(body.partialSources).toBe(false);
    expect(providersOf(body.results)).toEqual(['usajobs', 'jooble']);
  });

  test('with JSearch cooling down Jooble is asked beside USAJOBS and given 4 seconds', async () => {
    const { asked, advance, result, settled } = clocked({
      cooldowns: { jsearch: NOW + HOUR },
    });
    await Promise.all([asked.usajobs.promise, asked.jooble.promise]);
    await advance(3_999);
    expect(settled()).toBe(false);
    await advance(1);
    expect((await result).response.status).toBe(504);
  });

  test('is a 504 when USAJOBS times out and the rest are cooling down', async () => {
    const { asked, advance, result } = clocked({
      cooldowns: { jsearch: NOW + HOUR, jooble: NOW + HOUR },
    });
    await asked.usajobs.promise;
    await advance(4_000);
    expect((await result).response.status).toBe(504);
  });

  test('is a 502 when USAJOBS fails and the rest are cooling down', async () => {
    const { response } = await searcher({
      respond: { usajobs: status(503) },
      cooldowns: { jsearch: NOW + HOUR, jooble: NOW + HOUR },
    }).send();
    expect(response.status).toBe(502);
  });
});

describe('oversized answers', () => {
  const MIB = 1024 * 1024;
  const padded = (body: unknown, bytes: number, headers?: HeadersInit) => {
    const json = new TextEncoder().encode(JSON.stringify(body));
    const chunk = new Uint8Array(MIB / 4).fill(0x20);
    let left = bytes - json.length;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (left > 0) {
          controller.enqueue(chunk.subarray(0, left));
          left -= chunk.length;
          return;
        }
        controller.enqueue(json);
        controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    return {
      answer: () => new Response(stream, { headers }),
      wasCancelled: () => cancelled,
    };
  };
  const bodies = {
    usajobs: usaJobsBody([usaJobsItem()]),
    jsearch: jsearchBody([jsearchJob()]),
    jooble: joobleBody([joobleJob()]),
  };
  const providers = ['usajobs', 'jsearch', 'jooble'] as const;

  test.each(
    providers.flatMap((provider) =>
      [undefined, '10', String(4 * MIB)].map(
        (length) => [provider, length] as const,
      ),
    ),
  )(
    'a %s answer over 2 MiB with Content-Length %p is cancelled and fails without a cooldown',
    async (provider, length) => {
      const { answer, wasCancelled } = padded(
        bodies[provider],
        4 * MIB,
        length ? { 'Content-Length': length } : undefined,
      );
      const { send, budget, tasks } = searcher({
        respond: { [provider]: answer },
        ...(provider === 'jooble' && { env: { JSEARCH_API_KEY: undefined } }),
      });
      const { response, body } = await send();
      await Promise.all(tasks);
      expect(response.status).toBe(200);
      expect(providersOf(body.results)).toEqual(
        {
          usajobs: ['jsearch'],
          jsearch: ['usajobs', 'jooble'],
          jooble: ['usajobs'],
        }[provider],
      );
      expect(wasCancelled()).toBe(true);
      expect(usage()).toMatchObject({
        providers: { [provider]: { status: 'error', httpStatus: 200 } },
      });
      expect(
        [...budget.entries.keys()].filter((key) => key.includes('cooldown')),
      ).toEqual([]);
    },
  );

  test.each(providers)(
    'a %s answer of exactly 2 MiB is read',
    async (provider) => {
      const { send } = searcher({
        respond: { [provider]: padded(bodies[provider], 2 * MIB).answer },
        ...(provider === 'jooble' && { env: { JSEARCH_API_KEY: undefined } }),
      });
      expect(providersOf((await send()).body.results)).toContain(provider);
    },
  );

  test('an answer that stalls part-way is cancelled at the deadline', async () => {
    jest.useFakeTimers();
    const asked = Promise.withResolvers<void>();
    let cancelled = false;
    const { send } = searcher({
      env: { JSEARCH_API_KEY: undefined, JOOBLE_API_KEY: undefined },
      respond: {
        usajobs: () =>
          new Response(
            new ReadableStream({
              pull: () => {
                asked.resolve();
                return new Promise(() => {});
              },
              cancel() {
                cancelled = true;
              },
            }),
          ),
      },
    });
    const result = send();
    await asked.promise;
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    jest.advanceTimersByTime(4_000);
    expect((await result).response.status).toBe(504);
    expect(cancelled).toBe(true);
  });
});

describe('Opening field lengths', () => {
  const long = (start: string) => start + 'x'.repeat(5_000);
  const place = `Denver, ${'x'.repeat(5_000)}, CO`;
  const responders: Record<string, (url?: string) => Responders> = {
    usajobs: (url) => ({
      usajobs: () =>
        Response.json(
          usaJobsBody([
            usaJobsItem({
              title: long('Clerk '),
              employer: long('Agency '),
              display: place,
              pay: { min: '20000', max: '1e300', code: 'PA' },
              ...(url && { url }),
            }),
          ]),
        ),
    }),
    jsearch: (url) => ({
      jsearch: () =>
        Response.json(
          jsearchBody([
            jsearchJob({
              job_title: long('Clerk '),
              employer_name: long('Freight '),
              job_location: place,
              job_publisher: long('Board '),
              job_salary_string: long('$20 '),
              ...(url && { job_apply_link: url }),
            }),
          ]),
        ),
    }),
    jooble: (url) => ({
      jooble: () =>
        Response.json(
          joobleBody([
            joobleJob({
              title: long('Clerk '),
              company: long('Diner '),
              location: place,
              source: long('kitchens '),
              salary: long('$20 '),
              ...(url && { link: url }),
            }),
          ]),
        ),
    }),
  };
  const only = (provider: string) => ({
    ...(provider !== 'usajobs' && { USAJOBS_API_KEY: undefined }),
    ...(provider !== 'jsearch' && { JSEARCH_API_KEY: undefined }),
    ...(provider !== 'jooble' && { JOOBLE_API_KEY: undefined }),
  });

  test.each([
    ['usajobs', 7],
    ['jsearch', 100],
    ['jooble', 100],
  ])(
    'a %s Opening is cut to the limits in the prompt and the response',
    async (provider, source) => {
      const { send, model } = searcher({
        env: only(provider),
        respond: responders[provider](),
      });
      const { body } = await send();
      expect(z.safeParse(jobSearchResponseSchema, body).success).toBe(true);
      const lengths = (opening: Record<string, unknown>) =>
        Object.fromEntries(
          ['title', 'employer', 'location', 'source', 'compensation'].map(
            (field) => [field, (opening[field] as string | undefined)?.length],
          ),
        );
      const expected = {
        title: 200,
        employer: 200,
        location: 200,
        compensation: 80,
      };
      expect(body.results.map(lengths)).toEqual([{ ...expected, source }]);
      const prompt = JSON.stringify(model.doGenerateCalls[0].prompt);
      const [block] = prompt.match(
        /<untrusted_openings>.*?<\/untrusted_openings>/,
      ) ?? [''];
      expect(block).toContain('Clerk xxx');
      expect(block.length).toBeLessThan(2_000);
    },
  );

  test.each(['usajobs', 'jsearch', 'jooble'])(
    'a %s link of 2,048 characters is kept whole and a longer one drops the Opening',
    async (provider) => {
      const url = 'https://jobs.example/'.padEnd(2_048, 'a');
      const linksFor = async (link: string) => {
        const { send } = searcher({
          env: only(provider),
          respond: responders[provider](link),
        });
        return (await send()).body.results.map(({ sourceUrl }) => sourceUrl);
      };
      expect(await linksFor(url)).toEqual([url]);
      expect(await linksFor(`${url}a`)).toEqual([]);
    },
  );

  test('Openings that differ only past the limit are not copies of each other', async () => {
    const title = 'x'.repeat(200);
    const { send } = searcher({
      env: only('jooble'),
      respond: {
        jooble: () =>
          Response.json(
            joobleBody([
              joobleJob({ title: `${title} day` }),
              joobleJob({
                title: `${title} night`,
                link: 'https://jooble.org/desc/2',
              }),
            ]),
          ),
      },
    });
    const { results } = (await send()).body;
    expect(results.map((result) => result.title)).toEqual([title, title]);
  });
});

test('a redirecting Job provider is a failure, and its key is not sent on', async () => {
  const follow =
    (body: unknown) =>
    (_url: URL, init?: RequestInit): Response =>
      init?.redirect === 'manual'
        ? status(302, { Location: 'https://elsewhere.example/' })()
        : Response.json(body);
  const { send, calls, budget, tasks } = searcher({
    respond: {
      usajobs: follow(usaJobsBody([usaJobsItem()])),
      jsearch: follow(jsearchBody([jsearchJob()])),
      jooble: follow(joobleBody([joobleJob()])),
    },
  });
  expect((await send()).response.status).toBe(502);
  expect(calls).toHaveLength(3);
  const failure = { status: 'error', httpStatus: 302 };
  expect(usage()).toMatchObject({
    providers: { usajobs: failure, jsearch: failure, jooble: failure },
  });
  await Promise.all(tasks);
  expect(
    [...budget.entries.keys()].filter((key) => key.includes('cooldown')),
  ).toEqual([]);
});

test('a client disconnect during JSearch does not start Jooble', async () => {
  const client = new AbortController();
  const { router, callsTo, budget, tasks } = searcher({
    env: { USAJOBS_API_KEY: undefined },
    respond: {
      jsearch: () => {
        setTimeout(() => client.abort());
        return stalled();
      },
    },
  });
  await expect(
    router.fetch(withSignal(jobSearchRequest(), client.signal)),
  ).rejects.toMatchObject({ name: 'AbortError' });
  await Bun.sleep(1);
  await Promise.all(tasks);
  expect([callsTo(JSEARCH_HOST), callsTo(JOOBLE_HOST)]).toEqual([1, 0]);
  expect(budget.entries.has('provider-cooldown:jsearch')).toBe(false);
  expect(usage()).toMatchObject({ status: 499 });
});

test.each<[string, (url: URL) => Response]>([
  ['an HTTP error', status(500)],
  [
    'a network failure that names the URL',
    (url) => {
      throw new TypeError(`fetch failed: ${url}`);
    },
  ],
  ['a malformed body', () => new Response('jooble-key')],
])('logs no Jooble key, link or query after %s', async (_name, jooble) => {
  const { send, tasks } = searcher({ env: joobleOnly, respond: { jooble } });
  expect((await send()).response.status).toBe(502);
  await Promise.all(tasks);
  const output = logged();
  for (const secret of ['jooble-key', 'jooble.org', 'Records Clerk'])
    expect(output).not.toContain(secret);
});
