import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { CHALLENGE_HEADER, RESUME_HEADER } from '../shared/visitor.ts';
import { contractRequest } from '../test/contract-request.ts';
import { createMockJsonModel } from '../test/mock-model.ts';
import {
  type BudgetPolicy,
  type Visitor,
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
    expect(String(url)).toBe(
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

test('verified visitors on one IP have separate route limits, including after Start over', async () => {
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
  expect(responses.map((r) => r.status).sort()).toEqual([200, 429]);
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
