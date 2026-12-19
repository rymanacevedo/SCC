import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { contractRequest } from '../test/contract-request.ts';
import { createMockJsonModel } from '../test/mock-model.ts';
import { type BudgetPolicy, reserveBudget } from './lib/budget.ts';
import { createApiRouter } from './router.ts';

afterEach(() => mock.restore());

function fixture() {
  const entries = new Map<string, number>();
  const counters = {
    get: (key: string) => entries.get(key),
    put: (key: string, value: number) => entries.set(key, value),
    list: () => entries.entries(),
    delete: (key: string) => entries.delete(key),
  };
  let now = Date.UTC(2026, 0, 1, 23, 59, 58, 500);
  const reserve = mock(
    async (policy: BudgetPolicy, route: string, visitor: string) =>
      reserveBudget(counters, policy, route, visitor, now),
  );
  const getByName = mock((_pool: string) => ({ reserve }));
  const model = createMockJsonModel({ expertRecommended: ['A'], other: [] });
  const router = createApiRouter(
    {
      ALLOWED_COUNTRIES: 'US',
      OPENAI_API_KEY: 'test',
      REQUEST_BUDGET: { getByName },
    },
    { resolveModel: () => model },
  );
  const send = (route: string, ip = '192.0.2.1') =>
    router.fetch(
      contractRequest(route, undefined, {
        headers: { 'CF-Connecting-IP': ip },
      }),
    );
  return {
    send,
    model,
    entries,
    reserve,
    getByName,
    advance: () => {
      now += 1500;
    },
  };
}

test('visitor limits are per route and reset at UTC midnight', async () => {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const { send, model, advance, entries } = fixture();
  for (let i = 0; i < 6; i++)
    expect((await send('/api/skills')).status).toBe(200);
  const response = await send('/api/skills');
  expect(response.status).toBe(429);
  expect(response.headers.get('Retry-After')).toBe('2');
  expect(await response.json()).toEqual({
    error: 'Request limit reached. Please try again later.',
  });
  expect(log).toHaveBeenCalledWith({
    category: 'budget_rejected',
    route: '/api/skills',
    scope: 'visitor',
    retryAfter: 2,
  });
  expect(model.doGenerateCalls).toHaveLength(6);
  expect(entries.get('used')).toBe(12);
  expect((await send('/api/experience')).status).toBe(200);
  expect((await send('/api/skills', '192.0.2.2')).status).toBe(200);
  advance();
  expect((await send('/api/skills')).status).toBe(200);
  expect(entries.get('used')).toBe(2);
});

test('visitors and routes compete for the last shared reservation including retries', async () => {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const { send, entries, getByName, model } = fixture();
  await send('/api/skills');
  entries.set('used', 498);
  const responses = await Promise.all([
    send('/api/skills'),
    send('/api/experience', '192.0.2.2'),
  ]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 429]);
  expect((await send('/api/summaries', '192.0.2.3')).status).toBe(429);
  expect(getByName.mock.calls).toEqual(Array(4).fill(['openai']));
  expect(entries.get('used')).toBe(500);
  expect(model.doGenerateCalls).toHaveLength(2);
  expect(log).toHaveBeenCalledWith(
    expect.objectContaining({ category: 'budget_rejected', scope: 'global' }),
  );
});

test('storage failure fails closed before generation', async () => {
  spyOn(console, 'error').mockImplementation(() => {});
  const { send, reserve, model } = fixture();
  reserve.mockRejectedValueOnce(new Error('unavailable'));
  expect((await send('/api/experience')).status).toBe(500);
  expect(model.doGenerateCalls).toHaveLength(0);
});
