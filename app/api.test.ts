import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import {
  sanitizeErrorTelemetry,
  sanitizeUserIssueReport,
} from '../shared/errorReporting.ts';
import { captureFetchBodies } from '../test/capture-fetch.ts';
import { jobSearchReply, matchedOpening } from '../test/matched-openings.ts';
import { requestBodyText, requestUrl } from '../test/request-text.ts';
import {
  expectNoSensitiveValues,
  KNOWN_TEST_ASSETS,
  SENSITIVE_MESSAGE,
  SENSITIVE_STACK,
  SENSITIVE_URL,
} from '../test/sensitive-reports.ts';
import {
  cancelCode,
  createExperience,
  createSkills,
  createSummaries,
  deleteTimeline,
  readTimeline,
  readVersion,
  reportError,
  reportIssue,
  onSessionEnded,
  requestCode,
  saveVersion,
  searchJobs,
  signOut,
} from './api.ts';
import { ownerTag } from './timeline/owner-tag.ts';

const original = globalThis.fetch;
afterEach(() => {
  mock.restore();
  globalThis.fetch = original;
});
function mockFetch(
  handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  globalThis.fetch = handler as typeof fetch;
}
test('both report senders post an already-sanitized report unchanged', async () => {
  const bodies = captureFetchBodies();
  const timestamp = new Date().toISOString();
  const telemetry = sanitizeErrorTelemetry(
    {
      timestamp,
      url: SENSITIVE_URL,
      message: SENSITIVE_MESSAGE,
      stackTrace: SENSITIVE_STACK,
    },
    { knownAssets: KNOWN_TEST_ASSETS },
  );
  const report = sanitizeUserIssueReport({ timestamp, url: SENSITIVE_URL });
  await reportError(telemetry);
  await reportIssue(report);
  expect(bodies).toEqual([JSON.stringify(telemetry), JSON.stringify(report)]);
  for (const body of bodies) {
    expectNoSensitiveValues(body);
    expect(JSON.parse(body).url).toBe('https://app.invalid/summary');
  }
});
test('API client sends JSON with signal and parses shared output schemas for all five routes', async () => {
  const signal = new AbortController().signal;
  const requests: string[] = [];
  mockFetch(async (path, init) => {
    requests.push(requestUrl(path));
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBe(signal);
    if (path === '/api/summaries')
      return Response.json([{ title: 'Developer', text: 'Suggestion' }]);
    if (path === '/api/skills' || path === '/api/experience')
      return Response.json({ expertRecommended: ['A'], other: [] });
    return Response.json({ ok: true });
  });
  expect(await createSummaries({ prompt: 'job' }, signal)).toEqual({
    ok: true,
    value: [{ title: 'Developer', text: 'Suggestion' }],
  });
  expect((await createSkills({ prompt: 'job' }, signal)).ok).toBe(true);
  expect((await createExperience({ prompt: 'job' }, signal)).ok).toBe(true);
  expect(
    (
      await reportError(
        sanitizeErrorTelemetry(
          {
            timestamp: new Date().toISOString(),
            message: 'error',
            url: '/info',
          },
          { knownAssets: KNOWN_TEST_ASSETS },
        ),
        signal,
      )
    ).ok,
  ).toBe(true);
  expect(
    (
      await reportIssue(
        sanitizeUserIssueReport({
          timestamp: new Date().toISOString(),
          url: 'https://scc.example',
        }),
        signal,
      )
    ).ok,
  ).toBe(true);
  expect(requests).toHaveLength(5);
});
for (const [status, error] of [
  [400, 'validation'],
  [403, 'forbidden'],
  [404, 'not-found'],
  [405, 'method'],
  [415, 'media-type'],
  [429, 'rate-limited'],
  [500, 'server'],
  [502, 'server'],
] as const) {
  test(`API status ${status} maps to ${error}`, async () => {
    mockFetch(async () =>
      Response.json({ error: 'private provider message' }, { status }),
    );
    expect(await createSummaries({ prompt: 'job' })).toEqual({
      ok: false,
      error,
      status,
    });
  });
}
test('schema mismatch, malformed JSON, network failure, and abort resolve without throwing', async () => {
  mockFetch(async () => Response.json({ unexpected: true }));
  expect(await createSummaries({ prompt: 'job' })).toEqual({
    ok: false,
    error: 'validation',
  });
  mockFetch(async () => new Response('{'));
  expect((await createSummaries({ prompt: 'job' })).ok).toBe(false);
  mockFetch(async () => {
    throw new Error('offline');
  });
  expect(await createSummaries({ prompt: 'job' })).toEqual({
    ok: false,
    error: 'network',
  });
  const controller = new AbortController();
  controller.abort();
  expect(await createSummaries({ prompt: 'job' }, controller.signal)).toEqual({
    ok: false,
    error: 'aborted',
  });
});

test('aborting an in-flight request resolves to a failed Result', async () => {
  mockFetch(
    (_path, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      }),
  );
  const controller = new AbortController();
  const result = createSummaries({ prompt: 'job' }, controller.signal);
  controller.abort();
  expect(await result).toEqual({ ok: false, error: 'aborted' });
});

for (const [name, send] of [
  [
    'reportError',
    (signal?: AbortSignal) =>
      reportError(
        sanitizeErrorTelemetry(
          {
            url: 'https://scc.example/info',
            message: 'Failed',
            timestamp: new Date().toISOString(),
          },
          { knownAssets: KNOWN_TEST_ASSETS },
        ),
        signal,
      ),
  ],
  [
    'reportIssue',
    (signal?: AbortSignal) =>
      reportIssue(
        sanitizeUserIssueReport({
          url: 'https://scc.example/info',
          timestamp: new Date().toISOString(),
        }),
        signal,
      ),
  ],
] as const) {
  test(`${name} returns Results for success, non-2xx, malformed acknowledgement, network and abort`, async () => {
    mockFetch(async () => Response.json({ ok: true }));
    expect(await send()).toEqual({ ok: true, value: { ok: true } });
    mockFetch(async () =>
      Response.json({ error: 'GitHub failed' }, { status: 502 }),
    );
    expect(await send()).toEqual({ ok: false, error: 'server', status: 502 });
    mockFetch(async () => Response.json({ ok: false }));
    expect(await send()).toEqual({ ok: false, error: 'validation' });
    mockFetch(async () => {
      throw new Error('offline');
    });
    expect(await send()).toEqual({ ok: false, error: 'network' });
    mockFetch(
      (_path, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
    );
    const controller = new AbortController();
    const result = send(controller.signal);
    controller.abort();
    expect(await result).toEqual({ ok: false, error: 'aborted' });
  });
}

test('a verification challenge retries once with the same resume and removes the widget', async () => {
  const calls: Headers[] = [];
  mockFetch(async (_, init) => {
    calls.push(new Headers(init?.headers));
    return Response.json(
      { error: 'Verification required.' },
      { status: 401, headers: { 'X-SCC-Turnstile': 'public' } },
    );
  });
  let removed = false;
  const widget = {
    render(
      _element: HTMLElement,
      options: {
        callback: (token: string) => void;
        sitekey: string;
        action: string;
      },
    ) {
      expect(options.sitekey).toBe('public');
      expect(options.action).toBe('suggestions');
      expect(document.querySelector('dialog')?.textContent).toBe(
        'Verify to get suggestionsSkip suggestions',
      );
      options.callback('proof');
      return 'widget';
    },
    remove() {
      removed = true;
    },
  };
  const browser = window as Window & { turnstile?: typeof widget };
  browser.turnstile = widget;
  try {
    expect((await createSkills({ prompt: 'developer' })).ok).toBe(false);
    expect(calls).toHaveLength(2);
    expect(calls[0].get('X-SCC-Resume')).toBeTruthy();
    expect(calls[1].get('X-SCC-Resume')).toBe(calls[0].get('X-SCC-Resume'));
    expect(calls[0].has('X-SCC-Turnstile')).toBe(false);
    expect(calls[1].get('X-SCC-Turnstile')).toBe('proof');
    expect(removed).toBe(true);
  } finally {
    delete browser.turnstile;
  }
});

const jobSearch = {
  area: 'denver-metro' as const,
  workMode: 'any' as const,
  resume: { summary: { summary: 'Filed patient records.' } },
};

test('a job search posts through the verified-visitor flow and returns Matched openings', async () => {
  const signal = new AbortController().signal;
  const requests: { path: string; init?: RequestInit }[] = [];
  mockFetch(async (path, init) => {
    requests.push({ path: requestUrl(path), init });
    return Response.json(jobSearchReply());
  });
  const result = await searchJobs(jobSearch, signal);
  expect(result).toMatchObject({
    ok: true,
    value: { results: [{ title: 'Records Clerk' }] },
  });
  expect(requests.map(({ path }) => path)).toEqual(['/api/jobs/search']);
  const init = requests[0]?.init;
  expect(init?.method).toBe('POST');
  expect(init?.signal).toBe(signal);
  expect(new Headers(init?.headers).get('X-SCC-Resume')).toBeTruthy();
  expect(JSON.parse(requestBodyText(init?.body))).toEqual(jobSearch);
});

test('a job search returns refusals and invalid replies without throwing', async () => {
  mockFetch(async () =>
    Response.json(
      { error: 'Too many requests' },
      { status: 429, headers: { 'Retry-After': '60' } },
    ),
  );
  expect(await searchJobs(jobSearch)).toEqual({
    ok: false,
    error: 'rate-limited',
    status: 429,
    retryAfter: '60',
  });
  mockFetch(async () =>
    Response.json({ error: 'Refused', code: 'filtered' }, { status: 400 }),
  );
  expect(await searchJobs(jobSearch)).toEqual({
    ok: false,
    error: 'validation',
    status: 400,
    code: 'filtered',
  });
  mockFetch(async () =>
    Response.json(
      jobSearchReply([matchedOpening({ sourceUrl: 'javascript:alert(1)' })]),
    ),
  );
  expect(await searchJobs(jobSearch)).toEqual({
    ok: false,
    error: 'validation',
  });
  mockFetch(async () => {
    throw new TypeError('offline');
  });
  expect(await searchJobs(jobSearch)).toEqual({ ok: false, error: 'network' });
});

test('timeline reads are GET requests without a body, and a background read says so', async () => {
  const version = {
    id: 'version-1',
    createdAt: '2026-12-20T12:00:00.000Z',
    description: 'First version',
  };
  const requests: { path: string; init?: RequestInit }[] = [];
  mockFetch(async (path, init) => {
    const url = requestUrl(path);
    requests.splice(requests.length, 0, { path: url, init });
    return url.startsWith('/api/timeline/versions/')
      ? Response.json({ version, resume: { summary: { summary: 'Saved' } } })
      : Response.json({ versions: [version] });
  });
  const signal = new AbortController().signal;

  expect(await readTimeline({}, signal)).toEqual({
    ok: true,
    value: { versions: [version] },
  });
  expect(await readTimeline({ background: true })).toEqual({
    ok: true,
    value: { versions: [version] },
  });
  expect(await readVersion('version 1/..', signal)).toEqual({
    ok: true,
    value: { version, resume: { summary: { summary: 'Saved' } } },
  });

  expect(requests.map(({ path }) => path)).toEqual([
    '/api/timeline',
    '/api/timeline?background=1',
    '/api/timeline/versions/version%201%2F..',
  ]);
  for (const { init } of requests) {
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeUndefined();
  }
  expect(requests[0].init?.signal).toBe(signal);

  mockFetch(async () => Response.json({ error: 'private' }, { status: 401 }));
  expect(await readTimeline()).toEqual({
    ok: false,
    error: 'server',
    status: 401,
  });
});

test('a Verification code request whose Turnstile script cannot load keeps the challenge as its answer', async () => {
  let requests = 0;
  mockFetch(async () => {
    requests += 1;
    return Response.json(
      { error: 'Verification required.' },
      { status: 401, headers: { 'X-SCC-Turnstile': 'public' } },
    );
  });
  const scripts = () =>
    document.head.querySelectorAll<HTMLScriptElement>(
      'script[src^="https://challenges.cloudflare.com/turnstile/"]',
    );
  expect(scripts()).toHaveLength(0);
  spyOn(console, 'error').mockImplementation(() => {});
  const slot = document.createElement('div');
  const result = requestCode(
    { email: 'ada@example.com' },
    undefined,
    () => slot,
  );
  expect(await result).toEqual({ ok: false, error: 'server', status: 401 });
  expect(requests).toBe(1);
  expect(scripts()).toHaveLength(0);
  expect(slot.childElementCount).toBe(0);
});

test('a refusal carries the code and Retry-After the Worker named', async () => {
  mockFetch(async () =>
    Response.json(
      { error: 'Wait before sending a new code', code: 'cooldown' },
      { status: 429, headers: { 'Retry-After': '42' } },
    ),
  );
  expect(await requestCode({ email: 'ada@example.com' })).toEqual({
    ok: false,
    error: 'rate-limited',
    status: 429,
    retryAfter: '42',
    code: 'cooldown',
  });
});

test('a 401 ends the session only when the tab still holds the session the request was sent under', async () => {
  let ended: (string | undefined)[] = [];
  const stop = onSessionEnded((code) => {
    ended = [...ended, code];
  });
  let answer: (response: Response) => void = () => {};
  let owners: (string | null)[] = [];
  mockFetch(async (_path, init) => {
    owners = [...owners, new Headers(init?.headers).get('X-SCC-Owner')];
    return new Promise<Response>((resolve) => (answer = resolve));
  });
  const unauthorized = () =>
    Response.json({ error: 'private', code: 'session-ended' }, { status: 401 });
  try {
    for (const next of ['b'.repeat(64), 'a'.repeat(64)]) {
      ownerTag.hold('a'.repeat(64));
      const stale = readTimeline();
      ownerTag.clear();
      ownerTag.hold(next);
      answer(unauthorized());
      expect(await stale).toMatchObject({ ok: false, status: 401 });
    }
    const signedOut = readTimeline();
    ownerTag.clear();
    answer(unauthorized());
    await signedOut;
    expect(ended).toEqual([]);

    ownerTag.hold('a'.repeat(64));
    const current = readTimeline();
    answer(unauthorized());
    await current;
    expect(ended).toEqual(['session-ended']);
    expect(owners).toEqual(Array(4).fill('a'.repeat(64)));
  } finally {
    stop();
    ownerTag.clear();
  }
});

test('signOut sets keepalive: true while preserving X-SCC-Owner, JSON body, signal, and schema validation', async () => {
  const signal = new AbortController().signal;
  const owner = 'c'.repeat(64);
  const requests: { path: string; init?: RequestInit }[] = [];
  mockFetch(async (path, init) => {
    requests.push({ path: requestUrl(path), init });
    return Response.json({ ok: true });
  });

  expect(await signOut(owner, signal)).toEqual({
    ok: true,
    value: { ok: true },
  });

  ownerTag.hold('d'.repeat(64));
  try {
    expect(await signOut()).toEqual({ ok: true, value: { ok: true } });
  } finally {
    ownerTag.clear();
  }

  expect(requests).toHaveLength(2);
  expect(requests[0].path).toBe('/api/auth/sign-out');
  expect(requests[0].init?.method).toBe('POST');
  expect(requests[0].init?.keepalive).toBe(true);
  expect(requests[0].init?.signal).toBe(signal);
  expect(requests[0].init?.body).toBe('{}');
  const firstHeaders = new Headers(requests[0].init?.headers);
  expect(firstHeaders.get('Content-Type')).toBe('application/json');
  expect(firstHeaders.get('X-SCC-Owner')).toBe(owner);

  expect(requests[1].init?.keepalive).toBe(true);
  expect(new Headers(requests[1].init?.headers).get('X-SCC-Owner')).toBe(
    'd'.repeat(64),
  );

  mockFetch(async () => Response.json({ ok: false }));
  expect(await signOut(owner)).toEqual({ ok: false, error: 'validation' });
});

test('API client methods other than signOut do not set keepalive', async () => {
  const version = {
    id: 'version-1',
    createdAt: '2026-12-20T12:00:00.000Z',
    description: 'First version',
  };
  const captured: { path: string; init?: RequestInit }[] = [];
  mockFetch(async (path, init) => {
    const url = requestUrl(path);
    captured.push({ path: url, init });
    if (url === '/api/timeline' && init?.method === 'GET')
      return Response.json({ versions: [version] });
    if (url === '/api/timeline/versions')
      return Response.json({ latest: version });
    return Response.json({ ok: true });
  });

  expect(
    (
      await saveVersion({
        saveId: 'save-1',
        resume: { summary: { summary: 'Saved' } },
      })
    ).ok,
  ).toBe(true);
  expect((await readTimeline()).ok).toBe(true);
  expect((await deleteTimeline()).ok).toBe(true);
  expect(
    (await cancelCode({ email: 'ada@example.com', challengeId: 'chal-1' })).ok,
  ).toBe(true);

  expect(captured).toHaveLength(4);
  for (const { init } of captured) {
    expect(init?.keepalive).toBeUndefined();
    expect(init && 'keepalive' in init).toBe(false);
  }
});
