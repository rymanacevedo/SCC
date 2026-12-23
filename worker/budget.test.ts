import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { CHALLENGE_HEADER, RESUME_HEADER } from '../shared/visitor.ts';
import {
  contractRequest,
  createMemoryErrorDedup,
} from '../test/contract-request.ts';
import { createMockJsonModel } from '../test/mock-model.ts';
import { requestUrl } from '../test/request-text.ts';
import {
  type BudgetPolicy,
  type Visitor,
  recordProviderCooldown,
  reserveBudget,
} from './lib/budget.ts';
import { createApiRouter } from './router.ts';

const originalFetch = globalThis.fetch;
afterEach(() => {
  mock.restore();
  globalThis.fetch = originalFetch;
});

function fixture() {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const entries = new Map<string, number>();
  const counters = {
    get: (key: string) => entries.get(key),
    put: (key: string, value: number) => entries.set(key, value),
    list: () => entries.entries(),
    delete: (key: string) => entries.delete(key),
  };
  let now = Date.UTC(2026, 0, 1, 23, 58, 58, 500);
  const reserve = mock(
    async (policy: BudgetPolicy, route: string, visitor: Visitor) =>
      reserveBudget(counters, policy, route, visitor, now),
  );
  const getByName = mock((_pool: string) => ({ reserve }));
  const model = createMockJsonModel({ expertRecommended: ['A'], other: [] });
  const router = createApiRouter(
    {
      ALLOWED_COUNTRIES: 'US',
      OPENAI_API_KEY: 'test',
      TURNSTILE_SITE_KEY: 'public',
      TURNSTILE_SECRET_KEY: 'private',
      REQUEST_BUDGET: { getByName },
    },
    { resolveModel: () => model },
  );
  const verify = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(requestUrl(url)).toBe(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    );
    const body = init?.body as URLSearchParams;
    expect(body.get('secret')).toBe('private');
    const token = body.get('response');
    return Response.json({
      success: token !== 'invalid',
      hostname: token === 'wrong-host' ? 'other.example' : 'scc.example',
      action: token === 'wrong-action' ? 'other' : 'suggestions',
    });
  });
  globalThis.fetch = verify as unknown as typeof fetch;
  const send = ({
    route = '/api/skills',
    ip = '192.0.2.1',
    cookie = '',
    resume = 'one',
    token = '',
  } = {}) =>
    router.fetch(
      contractRequest(route, undefined, {
        headers: {
          'CF-Connecting-IP': ip,
          Cookie: cookie,
          [RESUME_HEADER]: resume,
          [CHALLENGE_HEADER]: token,
        },
      }),
    );
  return {
    send,
    model,
    entries,
    reserve,
    getByName,
    log,
    verify,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function session(response: Response) {
  expect(response.status).toBe(200);
  const value = response.headers.get('Set-Cookie');
  expect(value).toContain('Path=/; Secure; HttpOnly; SameSite=Strict');
  return value?.split(';')[0];
}

test('unknown cookies, failed checks and tokens for another host or action never grant access', async () => {
  const { send, model, entries } = fixture();
  for (const token of ['', 'invalid', 'wrong-host', 'wrong-action']) {
    const response = await send({
      cookie: '__Host-scc-visitor=' + crypto.randomUUID(),
      token,
    });
    expect(response.status).toBe(401);
    expect(response.headers.get(CHALLENGE_HEADER)).toBe('public');
    expect(response.headers.has('Set-Cookie')).toBe(false);
  }
  expect(model.doGenerateCalls).toHaveLength(0);
  expect(entries.has('used')).toBe(false);
});

test('verified visitors on one IP have separate route limits, including in a new tab', async () => {
  const { send, model, advance, entries, log, verify } = fixture();
  const cookie = session(await send({ token: 'valid' }));
  for (let i = 1; i < 6; i++) expect((await send({ cookie })).status).toBe(200);
  const response = await send({ cookie });
  expect(response.status).toBe(429);
  expect(response.headers.get('Retry-After')).toBe('62');
  expect(await response.json()).toEqual({
    error: 'Request limit reached. Please try again later.',
  });
  expect(log).toHaveBeenCalledWith({
    category: 'budget_rejected',
    route: '/api/skills',
    scope: 'visitor',
    retryAfter: 62,
  });
  expect(verify).toHaveBeenCalledTimes(1);
  expect(model.doGenerateCalls).toHaveLength(6);
  expect(entries.get('used')).toBe(12);
  expect((await send({ cookie, route: '/api/experience' })).status).toBe(200);
  expect((await send({ cookie, ip: '192.0.2.2' })).status).toBe(429);
  expect(session(await send({ token: 'another' }))).not.toBe(cookie);
  expect((await send({ cookie, resume: 'new' })).status).toBe(401);
  expect(
    (await send({ cookie, resume: 'new', token: 'verified' })).status,
  ).toBe(200);
  expect((await send({ cookie })).status).toBe(429);
  advance(61500);
  expect((await send({ cookie })).status).toBe(401);
  session(await send({ token: 'next-day' }));
  expect(entries.get('used')).toBe(2);
});

test('100 admissions in a UTC minute block only that network until the next minute', async () => {
  const { send, model, advance, entries, log } = fixture();
  const cookie = session(await send({ token: 'valid' }));
  const network = [...entries.keys()].find((key) => key.startsWith('network:'));
  if (!network) throw new Error('Missing network count');
  entries.set(network, 99);
  expect((await send({ cookie })).status).toBe(200);
  const response = await send({
    route: '/api/experience',
    token: 'new-visitor',
  });
  expect(response.status).toBe(429);
  expect(response.headers.get('Retry-After')).toBe('2');
  expect(log).toHaveBeenCalledWith(
    expect.objectContaining({ scope: 'network' }),
  );
  expect(model.doGenerateCalls).toHaveLength(2);
  expect((await send({ cookie, ip: '192.0.2.2' })).status).toBe(200);
  advance(1500);
  expect((await send({ cookie })).status).toBe(200);
});

test('visitors and routes compete for the last shared reservation including retries', async () => {
  const { send, entries, getByName, model, log } = fixture();
  const cookie = session(await send({ token: 'valid' }));
  entries.set('used', 498);
  const responses = await Promise.all([
    send({ cookie }),
    send({ route: '/api/experience', ip: '192.0.2.2', token: 'another' }),
  ]);
  expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([
    200, 429,
  ]);
  expect(
    (await send({ route: '/api/summaries', ip: '192.0.2.3' })).status,
  ).toBe(429);
  expect(getByName.mock.calls).toEqual(Array(4).fill(['openai']));
  expect(entries.get('used')).toBe(500);
  expect(model.doGenerateCalls).toHaveLength(2);
  expect(log).toHaveBeenCalledWith(
    expect.objectContaining({ category: 'budget_rejected', scope: 'global' }),
  );
});

test('storage and verification outages fail closed before generation', async () => {
  spyOn(console, 'error').mockImplementation(() => {});
  const { send, reserve, model, verify } = fixture();
  reserve.mockRejectedValueOnce(new Error('unavailable'));
  expect((await send()).status).toBe(500);
  verify.mockRejectedValueOnce(new Error('unavailable'));
  expect((await send({ token: 'valid' })).status).toBe(500);
  expect(model.doGenerateCalls).toHaveLength(0);
});

const reportingPayload = {
  timestamp: '2026-10-13T00:00:00.000Z',
  url: 'https://scc.example/summary',
  message: 'Application failure',
};

function reportingFixture() {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const pools = new Map<string, Map<string, number>>();
  const entriesFor = (pool: string) => {
    let entries = pools.get(pool);
    if (!entries) {
      entries = new Map<string, number>();
      pools.set(pool, entries);
    }
    return entries;
  };
  let now = Date.UTC(2026, 0, 1, 23, 58, 58, 500);
  const reserve = mock(
    async (policy: BudgetPolicy, route: string, visitor: Visitor) => {
      const entries = entriesFor(policy.pool);
      const counters = {
        get: (key: string) => entries.get(key),
        put: (key: string, value: number) => entries.set(key, value),
        list: () => entries.entries(),
        delete: (key: string) => entries.delete(key),
      };
      return reserveBudget(counters, policy, route, visitor, now);
    },
  );
  const getByName = mock((_pool: string) => ({ reserve }));
  const router = createApiRouter({
    ALLOWED_COUNTRIES: 'US',
    GITHUB_REPO: 'acme/scc',
    GITHUB_TOKEN: 'test',
    REQUEST_BUDGET: { getByName },
    ERROR_DEDUP: createMemoryErrorDedup(),
  });
  const github = mock(async (input: RequestInfo | URL) =>
    requestUrl(input).includes('?')
      ? Response.json([])
      : Response.json({ number: 1 }, { status: 201 }),
  );
  globalThis.fetch = github as unknown as typeof fetch;
  const send = (route: '/api/errors' | '/api/report-issue', ip = '192.0.2.1') =>
    router.fetch(
      contractRequest(route, reportingPayload, {
        headers: { 'CF-Connecting-IP': ip },
      }),
    );
  return {
    send,
    entriesFor,
    reserve,
    getByName,
    log,
    github,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test('reporting routes enforce independent per-visitor daily limits without Turnstile or GitHub calls on 429', async () => {
  const { send, entriesFor, github, log, advance } = reportingFixture();

  for (let i = 0; i < 3; i++) {
    const ok = await send('/api/report-issue');
    expect(ok.status).toBe(200);
    expect(ok.headers.has('Set-Cookie')).toBe(false);
  }
  const callsAfterUserReports = github.mock.calls.length;
  const userBlocked = await send('/api/report-issue');
  expect(userBlocked.status).toBe(429);
  expect(userBlocked.headers.get('Retry-After')).toBe('62');
  expect(await userBlocked.json()).toEqual({
    error: 'Request limit reached. Please try again later.',
  });
  expect(github.mock.calls.length).toBe(callsAfterUserReports);
  expect(log).toHaveBeenCalledWith({
    category: 'budget_rejected',
    route: '/api/report-issue',
    scope: 'visitor',
    retryAfter: 62,
  });

  // Exhausting /api/report-issue does not consume /api/errors's independent pool or visitor allowance.
  for (let i = 0; i < 10; i++) {
    const ok = await send('/api/errors');
    expect(ok.status).toBe(200);
    expect(ok.headers.has('Set-Cookie')).toBe(false);
  }
  const callsAfterAutoReports = github.mock.calls.length;
  const autoBlocked = await send('/api/errors');
  expect(autoBlocked.status).toBe(429);
  expect(autoBlocked.headers.get('Retry-After')).toBe('62');
  expect(await autoBlocked.json()).toEqual({
    error: 'Request limit reached. Please try again later.',
  });
  expect(github.mock.calls.length).toBe(callsAfterAutoReports);
  expect(log).toHaveBeenCalledWith({
    category: 'budget_rejected',
    route: '/api/errors',
    scope: 'visitor',
    retryAfter: 62,
  });
  expect(entriesFor('report-issue').get('used')).toBe(3);
  expect(entriesFor('errors').get('used')).toBe(10);

  // Counters reset on the next UTC day.
  advance(61_500);
  expect((await send('/api/report-issue')).status).toBe(200);
  expect((await send('/api/errors')).status).toBe(200);
  expect(entriesFor('report-issue').get('used')).toBe(1);
  expect(entriesFor('errors').get('used')).toBe(1);
});

test('reporting routes enforce independent global daily caps across visitors without calling GitHub', async () => {
  const { send, entriesFor, github, log } = reportingFixture();

  // Seed /api/report-issue at 19 of 20 global units.
  const userPool = entriesFor('report-issue');
  userPool.set(
    'day',
    Math.floor(Date.UTC(2026, 0, 1, 23, 58, 58, 500) / 86_400_000),
  );
  userPool.set('used', 19);
  expect((await send('/api/report-issue', '192.0.2.10')).status).toBe(200);
  const callsBeforeReject = github.mock.calls.length;
  const userGlobalReject = await send('/api/report-issue', '192.0.2.11');
  expect(userGlobalReject.status).toBe(429);
  expect(userGlobalReject.headers.get('Retry-After')).toBe('62');
  expect(github.mock.calls.length).toBe(callsBeforeReject);
  expect(log).toHaveBeenCalledWith({
    category: 'budget_rejected',
    route: '/api/report-issue',
    scope: 'global',
    retryAfter: 62,
  });

  // /api/errors remains open until its own 50-unit global cap is reached.
  expect((await send('/api/errors', '192.0.2.11')).status).toBe(200);
  const errorPool = entriesFor('errors');
  errorPool.set('used', 50);
  const callsBeforeAutoReject = github.mock.calls.length;
  const autoGlobalReject = await send('/api/errors', '192.0.2.12');
  expect(autoGlobalReject.status).toBe(429);
  expect(autoGlobalReject.headers.get('Retry-After')).toBe('62');
  expect(github.mock.calls.length).toBe(callsBeforeAutoReject);
  expect(log).toHaveBeenCalledWith({
    category: 'budget_rejected',
    route: '/api/errors',
    scope: 'global',
    retryAfter: 62,
  });
});

test('missing budget binding and storage outages fail closed on both reporting routes without calling GitHub', async () => {
  spyOn(console, 'error').mockImplementation(() => {});
  const github = mock(async () =>
    Response.json({ number: 1 }, { status: 201 }),
  );
  globalThis.fetch = github as unknown as typeof fetch;

  const routerWithoutBinding = createApiRouter({
    ALLOWED_COUNTRIES: 'US',
    GITHUB_REPO: 'acme/scc',
    GITHUB_TOKEN: 'test',
  });
  for (const route of ['/api/errors', '/api/report-issue'] as const) {
    const response = await routerWithoutBinding.fetch(
      contractRequest(route, reportingPayload),
    );
    expect(response.status).toBe(502);
  }

  const { send, reserve, github: fixtureGithub } = reportingFixture();
  for (const route of ['/api/errors', '/api/report-issue'] as const) {
    reserve.mockRejectedValueOnce(new Error('unavailable'));
    expect((await send(route)).status).toBe(502);
  }
  expect(github).not.toHaveBeenCalled();
  expect(fixtureGithub).not.toHaveBeenCalled();
});

const DAY_START = Date.UTC(2026, 0, 1);
const NEXT_DAY = Date.UTC(2026, 0, 2);
const sectionPolicy: BudgetPolicy = {
  pool: 'openai',
  dailyUnits: 4,
  unitsPerRequest: 2,
  visitorRequests: 10,
  networkRequestsPerMinute: 2,
};
const jobsPolicy: BudgetPolicy = {
  ...sectionPolicy,
  bucket: 'jobs',
  dailyUnits: 3,
  unitsPerRequest: 1,
};

function poolFixture() {
  const entries = new Map<string, number>();
  const counters = {
    get: (key: string) => entries.get(key),
    put: (key: string, value: number) => entries.set(key, value),
    list: ({ prefix = '' }: { prefix?: string } = {}) =>
      [...entries].filter(([key]) => key.startsWith(prefix)),
    delete: (key: string) => entries.delete(key),
  };
  return {
    entries,
    cooldown: (provider: string, until: number) =>
      recordProviderCooldown(counters, provider, until),
    reserve: (
      policy: BudgetPolicy,
      {
        now = DAY_START,
        session,
        network = 'a',
        verified = false,
      }: Partial<Visitor> & { now?: number } = {},
    ) =>
      reserveBudget(
        counters,
        policy,
        policy.bucket === 'jobs' ? '/api/jobs/search' : '/api/skills',
        { session, resume: 'one', network, verified },
        now,
      ),
  };
}

function newSession(decision: ReturnType<typeof reserveBudget>) {
  if (!decision.allowed || !decision.newSession)
    throw new Error('expected a new session');
  return decision.newSession;
}

test('a bucket keeps its own daily units and shares the verified session with its pool', () => {
  const { reserve, entries } = poolFixture();
  const session = newSession(reserve(sectionPolicy, { verified: true }));
  for (const network of ['a', 'b', 'c'])
    expect(reserve(jobsPolicy, { session, network })).toMatchObject({
      allowed: true,
      newSession: undefined,
    });
  expect(reserve(jobsPolicy, { session, network: 'd' })).toMatchObject({
    allowed: false,
    scope: 'global',
  });
  expect(entries.get('used')).toBe(2);
  expect(entries.get('used:jobs')).toBe(3);
  expect(reserve(sectionPolicy, { session }).allowed).toBe(true);
  expect(reserve(sectionPolicy, { session, network: 'b' })).toMatchObject({
    allowed: false,
    scope: 'global',
  });
});

test('a bucket keeps its own per-minute network count', () => {
  const { reserve, entries } = poolFixture();
  const session = newSession(reserve(jobsPolicy, { verified: true }));
  expect(reserve(jobsPolicy, { session }).allowed).toBe(true);
  expect(reserve(jobsPolicy, { session })).toMatchObject({
    allowed: false,
    scope: 'network',
    retryAfter: 60,
  });
  expect(entries.get(`network:jobs:${DAY_START / 60_000}:a`)).toBe(2);
  expect(reserve(sectionPolicy, { session }).allowed).toBe(true);
  expect(entries.get(`network:${DAY_START / 60_000}:a`)).toBe(1);
});

test('a provider cooldown outlives the UTC daily rollover and is reported until it expires', () => {
  const { reserve, cooldown, entries } = poolFixture();
  const session = newSession(reserve(jobsPolicy, { verified: true }));
  const until = NEXT_DAY + 3_600_000;
  cooldown('jsearch', until);
  cooldown('jooble', DAY_START);
  expect(reserve(jobsPolicy, { session })).toMatchObject({
    allowed: true,
    cooldowns: { jsearch: until },
  });

  const rolledOver = reserve(jobsPolicy, { now: NEXT_DAY, verified: true });
  expect(rolledOver).toMatchObject({ cooldowns: { jsearch: until } });
  expect(
    [...entries.keys()].filter((key) => key.startsWith('provider-cooldown:')),
  ).toEqual(['provider-cooldown:jsearch']);
  expect(newSession(rolledOver)).not.toBe(session);
  expect(entries.get('used:jobs')).toBe(1);
  expect(entries.has(`session:${session}`)).toBe(false);

  const expired = reserve(jobsPolicy, {
    now: until,
    session: newSession(rolledOver),
  });
  expect(expired).toMatchObject({ allowed: true });
  expect(expired).toHaveProperty('cooldowns', {});
});

test('a pool without verification reports provider cooldowns too', () => {
  const { reserve, cooldown } = poolFixture();
  cooldown('jsearch', NEXT_DAY);
  expect(reserve({ ...jobsPolicy, requireVerification: false })).toMatchObject({
    allowed: true,
    cooldowns: { jsearch: NEXT_DAY },
  });
});
