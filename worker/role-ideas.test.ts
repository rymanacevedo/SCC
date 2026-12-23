import { describe, expect, jest, mock, test } from 'bun:test';
import { APICallError } from 'ai';
import { CHALLENGE_HEADER, RESUME_HEADER } from '../shared/visitor.ts';
import { withSignal } from '../test/abortable-request.ts';
import {
  contractRequest,
  createMemoryRequestBudget,
} from '../test/contract-request.ts';
import {
  jobSearchBody,
  jobSearchEnv,
  jobSearchRequest,
  setUpJobSearch,
  stubUsaJobs,
  usaJobsBody,
} from '../test/job-search.ts';
import { createMockJsonModel } from '../test/mock-model.ts';
import { roleIdeas } from '../test/role-ideas.ts';
import { createApiRouter } from './router.ts';

const { errorLog, logged } = setUpJobSearch();

const body = { interests: 'working on cars', resume: jobSearchBody.resume };
const request = (
  value: unknown = body,
  init?: Parameters<typeof contractRequest>[2],
) => contractRequest('/api/jobs/role-ideas', value, init);

function setUp({
  env = {},
  model = createMockJsonModel({ ideas: roleIdeas(3) }),
}: { env?: object; model?: ReturnType<typeof createMockJsonModel> } = {}) {
  const tasks: Promise<unknown>[] = [];
  const record = mock(async (_event: unknown) => {});
  const resolveModel = mock((_env: unknown, _use?: string) => model);
  const router = createApiRouter(
    { ...jobSearchEnv, ADMIN: { getByName: () => ({ record }) }, ...env },
    { resolveModel, waitUntil: (task) => tasks.push(task) },
  );
  return {
    model,
    resolveModel,
    send: (...args: Parameters<typeof request>) =>
      router.fetch(request(...args)),
    fetch: (value: Request) => router.fetch(value),
    async recorded() {
      await Promise.all(tasks);
      return record.mock.calls.map(([event]) => event);
    },
  };
}

test('returns Role ideas from the job-match model without calling a Job provider', async () => {
  const calls = stubUsaJobs(() => Response.json(usaJobsBody([])));
  const { send, model, resolveModel, recorded } = setUp();
  const response = await send();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ideas: roleIdeas(3) });
  expect(resolveModel.mock.calls.map(([, use]) => use)).toEqual(['job-match']);
  expect(model.doGenerateCalls).toHaveLength(1);
  expect(calls).toHaveLength(0);
  expect(await recorded()).toEqual([
    { activity: 'RoleIdeas', status: 200, input: 10, output: 20 },
  ]);
  expect(logged()).not.toMatch(/working on cars|Filed patient records/);
});

describe('guards', () => {
  test('run in order: method, same origin, geo, flag, body, filter', async () => {
    const off = setUp({ env: { FLAGS: undefined } });
    const wrongMethod = await off.send({}, { method: 'GET' });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('Allow')).toBe('POST');
    const crossSite = { 'Sec-Fetch-Site': 'cross-site' };
    expect(
      (await off.send({}, { country: 'CA', headers: crossSite })).status,
    ).toBe(403);
    expect(
      (await off.send({}, { headers: { 'Content-Type': 'text/plain' } }))
        .status,
    ).toBe(415);
    expect((await off.send({}, { country: 'CA' })).status).toBe(403);
    expect((await off.send({}, { body: 'not json' })).status).toBe(404);
    expect((await off.send()).status).toBe(404);

    const on = setUp();
    expect((await on.send({}, { body: 'not json' })).status).toBe(400);
    const contact = await on.send({
      resume: { ...body.resume, info: { email: 'a@example.com' } },
    });
    expect(contact.status).toBe(400);
    expect(await contact.json()).toMatchObject({
      issues: { fieldErrors: { resume: [expect.any(String)] } },
    });
    for (const { model, recorded } of [off, on]) {
      expect(model.doGenerateCalls).toHaveLength(0);
      expect(await recorded()).toEqual([]);
    }
  });

  test('accepts a body of exactly its limit and refuses one byte over', async () => {
    const { send } = setUp();
    const limit = 292_734;
    const json = JSON.stringify(body);
    const status = async (bytes: number) =>
      (await send({}, { body: json + ' '.repeat(bytes - json.length) })).status;
    expect(await status(limit)).toBe(200);
    expect(await status(limit + 1)).toBe(413);
  });

  test.each([
    ['the interests', { interests: 'Stripper' }],
    ['a Section', { resume: { summary: { summary: 'Former stripper.' } } }],
  ])(
    'a disallowed term in %s is refused as filtered',
    async (_name, change) => {
      const { send, model } = setUp();
      const response = await send({ ...body, ...change });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        code: 'filtered',
        issues: { formErrors: [], fieldErrors: {} },
      });
      expect(model.doGenerateCalls).toHaveLength(0);
    },
  );
});

describe('RequestBudget', () => {
  test('asks an unverified visitor for Turnstile, then accepts the proof', async () => {
    globalThis.fetch = mock(async () =>
      Response.json({
        success: true,
        hostname: 'scc.example',
        action: 'suggestions',
      }),
    ) as unknown as typeof fetch;
    const { send, model } = setUp({
      env: {
        TURNSTILE_SITE_KEY: 'public',
        TURNSTILE_SECRET_KEY: 'private',
        REQUEST_BUDGET: createMemoryRequestBudget(undefined, {
          trustVisitors: false,
        }),
      },
    });
    const headers = { [RESUME_HEADER]: 'one' };
    const challenged = await send(body, { headers });
    expect(challenged.status).toBe(401);
    expect(challenged.headers.get(CHALLENGE_HEADER)).toBe('public');
    expect(model.doGenerateCalls).toHaveLength(0);
    const verified = await send(body, {
      headers: { ...headers, [CHALLENGE_HEADER]: 'proof' },
    });
    expect(verified.status).toBe(200);
  });

  test('allows ten requests per visitor a day and leaves the job search limit untouched', async () => {
    stubUsaJobs(() => Response.json(usaJobsBody([])));
    const budget = createMemoryRequestBudget();
    const { send, fetch } = setUp({
      env: { REQUEST_BUDGET: budget, JOB_SEARCH_DAILY_LIMIT: '1' },
    });
    const first = await send();
    const cookie = first.headers.get('Set-Cookie')?.split(';')[0] ?? '';
    const headers = { Cookie: cookie };
    for (let index = 1; index < 10; index += 1)
      expect((await send(body, { headers })).status).toBe(200);
    const refused = await send(body, { headers });
    expect(refused.status).toBe(429);
    expect(refused.headers.get('Retry-After')).toBe(String(12 * 3600));
    expect(budget.entries.get('used:role-ideas')).toBe(10);
    expect(budget.entries.has('used:jobs')).toBe(false);
    expect(budget.entries.has('used')).toBe(false);

    const search = () =>
      fetch(jobSearchRequest(jobSearchBody, { headers })).then(
        ({ status }) => status,
      );
    expect(await search()).toBe(200);
    expect(await search()).toBe(429);
    expect(budget.entries.get('used:role-ideas')).toBe(10);
  });
});

describe('failures', () => {
  test('a model failure is a 502, is not retried and is recorded', async () => {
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
    const { send, recorded } = setUp({ model });
    const response = await send();
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: 'Failed to brainstorm role ideas',
    });
    expect(attempts).toBe(1);
    expect(await recorded()).toEqual([
      { activity: 'RoleIdeas', status: 502, input: null, output: null },
    ]);
  });

  test('an over-limit answer is a 502 and its tokens are recorded', async () => {
    const { send, recorded } = setUp({
      model: createMockJsonModel({ ideas: roleIdeas(6) }),
    });
    expect((await send()).status).toBe(502);
    expect(errorLog()).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'generated_output_limit' }),
    );
    expect(await recorded()).toEqual([
      { activity: 'RoleIdeas', status: 502, input: 10, output: 20 },
    ]);
  });

  test('a model that never answers is a 504 at 10 seconds', async () => {
    jest.useFakeTimers();
    const model = createMockJsonModel({});
    const started = Promise.withResolvers<void>();
    model.doGenerate = () => {
      started.resolve();
      return new Promise(() => {});
    };
    const { send, recorded } = setUp({ model });
    const response = send();
    await started.promise;
    jest.advanceTimersByTime(10_000);
    expect((await response).status).toBe(504);
    expect(await recorded()).toEqual([
      { activity: 'RoleIdeas', status: 504, input: null, output: null },
    ]);
  });

  test('a client disconnect aborts the model call and is recorded as 499', async () => {
    const controller = new AbortController();
    const model = createMockJsonModel({});
    let upstream: AbortSignal | undefined;
    model.doGenerate = ({ abortSignal }) => {
      upstream = abortSignal;
      setTimeout(() => controller.abort());
      return new Promise(() => {});
    };
    const { fetch, recorded } = setUp({ model });
    await expect(
      fetch(withSignal(request(), controller.signal)),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(upstream?.aborted).toBe(true);
    expect(errorLog()).not.toHaveBeenCalled();
    expect(await recorded()).toEqual([
      { activity: 'RoleIdeas', status: 499, input: null, output: null },
    ]);
  });
});
