import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { contractRequest } from '../test/contract-request.ts';
import {
  jobSearchBody,
  jobSearchEnv,
  setUpJobSearch,
} from '../test/job-search.ts';
import { requestUrl } from '../test/request-text.ts';
import { createApiRouter } from '../worker/router.ts';
import { serveStub } from './openai-stub.ts';

setUpJobSearch();

let stub: ReturnType<typeof serveStub>;
let stubOrigin: string;
let requestedOrigins: Set<string>;
beforeEach(() => {
  stub = serveStub(0);
  stubOrigin = `http://127.0.0.1:${stub.port}`;
  requestedOrigins = new Set();
  const realFetch = globalThis.fetch;
  // Bun's fetch refuses the AbortSignal that happy-dom installs for Tests.
  globalThis.fetch = mock(
    (
      input: RequestInfo | URL,
      { signal: _signal, ...init }: RequestInit = {},
    ) => {
      requestedOrigins.add(new URL(requestUrl(input)).origin);
      return realFetch(input, init);
    },
  ) as unknown as typeof fetch;
});
afterEach(() => stub.stop(true));

async function send(path: string, body: unknown) {
  const router = createApiRouter({
    ...jobSearchEnv,
    OPENAI_API_KEY: 'flow-stub',
    OPENAI_BASE_URL: `${stubOrigin}/v1`,
    USAJOBS_API_KEY: 'flow-stub',
    USAJOBS_USER_AGENT: 'flow-stub',
    USAJOBS_BASE_URL: stubOrigin,
    JSEARCH_API_KEY: 'flow-stub',
    JSEARCH_BASE_URL: stubOrigin,
    JOOBLE_API_KEY: 'flow-stub',
    JOOBLE_BASE_URL: stubOrigin,
  });
  const response = await router.fetch(contractRequest(path, body));
  return { status: response.status, body: await response.json() };
}

test('the loopback stub answers POST /api/jobs/role-ideas the same way each time', async () => {
  const request = {
    interests: 'hands-on work',
    resume: jobSearchBody.resume,
  };
  const first = await send('/api/jobs/role-ideas', request);
  expect(first).toEqual({
    status: 200,
    body: {
      ideas: [
        {
          title: 'Inventory Clerk',
          whyItTransfers:
            'Your order picking carries over to counting and tracking stock.',
        },
        {
          title: 'Maintenance Helper',
          whyItTransfers:
            'Your work with a pallet jack shows you handle equipment safely.',
        },
        {
          title: 'Safety Assistant',
          whyItTransfers:
            'Your experience training new hires on safety carries over well.',
        },
      ],
    },
  });
  expect(await send('/api/jobs/role-ideas', request)).toEqual(first);
  expect([...requestedOrigins]).toEqual([stubOrigin]);
});

test('the loopback stub answers POST /api/jobs/search with Matched openings', async () => {
  const { status, body } = await send('/api/jobs/search', {
    ...jobSearchBody,
    targetRole: 'Inventory Clerk',
  });
  expect(status).toBe(200);
  expect(body.results.map(({ title }: { title: string }) => title)).toEqual([
    'Warehouse Associate',
    'Supply Clerk',
    'Forklift Trainer',
  ]);
  expect([...requestedOrigins]).toEqual([stubOrigin]);
});
