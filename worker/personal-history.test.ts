import {
  afterEach,
  beforeEach,
  expect,
  jest,
  mock,
  spyOn,
  test,
} from 'bun:test';
import {
  AUTH_PATHS,
  TIMELINE_PATH,
  TIMELINE_VERSIONS_PATH,
  timelineVersionPath,
} from '../shared/routes.ts';
import { OWNER_HEADER } from '../shared/schemas/timeline.ts';
import { CHALLENGE_HEADER } from '../shared/visitor.ts';
import { withSignal } from '../test/abortable-request.ts';
import {
  contractRequest as bareRequest,
  createMemoryResumeTimeline,
  unlimitedBudget,
  createMemoryEmailSuppression,
} from '../test/contract-request.ts';
import { requestBodyText, requestUrl } from '../test/request-text.ts';
import { worstCaseResume } from '../test/worst-case-resume.ts';
import { saveRequestBodyLimit } from './lib/body.ts';
import { createApiRouter } from './router.ts';
import { createWorker } from './worker.ts';

const PEPPER = 'contract-test-pepper-0123456789abcdef';
const EMAIL = 'ada@example.com';
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const START = Date.UTC(2026, 11, 20, 12);
const RESUME = {
  info: {
    firstName: 'Ada',
    lastName: 'Lovelace',
    city: 'Boston',
    state: 'MA',
    zipCode: '02110',
    phone: '6175550100',
    email: 'ada.contact@example.com',
  },
  summary: { summary: 'Analyst who documents every engine she studies.' },
};

function withHeaders(base: HeadersInit, extra?: HeadersInit): Headers {
  const headers = new Headers(base);
  if (extra)
    new Headers(extra).forEach((value, key) => headers.set(key, value));
  return headers;
}

const contractRequest: typeof bareRequest = (path, body, init) =>
  bareRequest(path, body, {
    ...init,
    headers: withHeaders({ [CHALLENGE_HEADER]: 'proof' }, init?.headers),
  });

type Sent = { headers: Headers; body: Record<string, unknown> };

let now = START;
let retentionMs = 180 * DAY_MS;
let timelines = createTimelines();
let sent: Sent[] = [];
let resendReplies: (() => Response | Promise<Response>)[] = [];
const originalFetch = globalThis.fetch;

function createTimelines() {
  return createMemoryResumeTimeline({
    clock: () => now,
    pepper: PEPPER,
    retentionMs: () => retentionMs,
  });
}

function environment(overrides: Record<string, unknown> = {}) {
  return {
    ALLOWED_COUNTRIES: 'US',
    EMAIL_HASH_PEPPER: PEPPER,
    RESEND_API_KEY: 're_contract_key',
    TURNSTILE_SITE_KEY: 'public',
    TURNSTILE_SECRET_KEY: 'private',
    REQUEST_BUDGET: unlimitedBudget,
    RESUME_TIMELINE: timelines,
    EMAIL_SUPPRESSION: createMemoryEmailSuppression(),
    ...overrides,
  };
}

function api(overrides?: Record<string, unknown>) {
  return createApiRouter(environment(overrides));
}

beforeEach(() => {
  now = START;
  retentionMs = 180 * DAY_MS;
  timelines = createTimelines();
  sent = [];
  resendReplies = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.startsWith('https://challenges.cloudflare.com/'))
      return Response.json({
        success: true,
        hostname: 'scc.example',
        action: 'email-code',
      });
    expect(url).toBe('https://api.resend.com/emails');
    expect(init?.method).toBe('POST');
    sent.push({
      headers: new Headers(init?.headers),
      body: JSON.parse(requestBodyText(init?.body)),
    });
    const reply = resendReplies.shift();
    return reply ? reply() : Response.json({ id: 'email-1' });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  jest.useRealTimers();
  mock.restore();
  globalThis.fetch = originalFetch;
});

const resendStatus = (status: number) => () =>
  Response.json({ name: 'provider_detail', message: 'private' }, { status });

function codeIn(message: Sent | undefined) {
  const match = String(message?.body.text).match(/\b(\d{3}) (\d{3})\b/);
  if (!match) throw new Error('No Verification code in the email');
  return `${match[1]}${match[2]}`;
}

async function requestCode(email = EMAIL, router = api()) {
  const response = await router.fetch(
    contractRequest(AUTH_PATHS.requestCode, { email }),
  );
  const body = (await response.json()) as { challengeId: string };
  return { response, challengeId: body.challengeId, code: codeIn(sent.at(-1)) };
}

function verify(challengeId: string, code: string, email = EMAIL) {
  return api().fetch(
    contractRequest(AUTH_PATHS.verifyCode, { email, challengeId, code }),
  );
}

const ownerTags = new Map<string, string>();

async function remember(response: Response) {
  const cookie = (response.headers.get('Set-Cookie') ?? '').split(';')[0];
  const { owner } = (await response.clone().json()) as { owner: string };
  ownerTags.set(cookie, owner);
  return cookie;
}

function ownerHeaders(cookie: string | undefined): Record<string, string> {
  return cookie
    ? { Cookie: cookie, [OWNER_HEADER]: ownerTags.get(cookie) ?? '' }
    : {};
}

async function signIn(email = EMAIL) {
  const { challengeId, code } = await requestCode(email);
  const response = await verify(challengeId, code, email);
  expect(response.status).toBe(200);
  const setCookie = response.headers.get('Set-Cookie') ?? '';
  return {
    response,
    setCookie,
    cookie: await remember(response),
    body: (await response.json()) as { latest: unknown },
  };
}

function save(cookie: string | undefined, body: Record<string, unknown>) {
  return api().fetch(
    contractRequest(TIMELINE_VERSIONS_PATH, body, {
      headers: ownerHeaders(cookie),
    }),
  );
}

const wrongCode = (code: string) => (code === '000000' ? '000001' : '000000');

test('a configured Resend base URL receives the Verification code email instead of Resend', async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.startsWith('https://challenges.cloudflare.com/'))
      return Response.json({
        success: true,
        hostname: 'scc.example',
        action: 'email-code',
      });
    urls.push(url);
    sent.push({
      headers: new Headers(init?.headers),
      body: JSON.parse(requestBodyText(init?.body)),
    });
    return Response.json({ id: 'email-1' });
  }) as unknown as typeof fetch;

  const { response, code } = await requestCode(
    EMAIL,
    api({ RESEND_BASE_URL: 'http://127.0.0.1:8788' }),
  );

  expect(response.status).toBe(200);
  expect(urls).toEqual(['http://127.0.0.1:8788/emails']);
  expect(code).toMatch(/^\d{6}$/);
});

test('requesting a code emails a minimal message and stores only a salted challenge', async () => {
  const { response, challengeId, code } = await requestCode(
    '  Ada.Test@Example.COM ',
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('Set-Cookie')).toBeNull();
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(code).toMatch(/^\d{6}$/);

  expect(sent).toHaveLength(1);
  const [{ headers, body }] = sent;
  expect(headers.get('Authorization')).toBe('Bearer re_contract_key');
  expect(headers.get('Idempotency-Key')).toBe(
    `verification-code/${challengeId}`,
  );
  expect(Object.keys(body).sort()).toEqual([
    'from',
    'html',
    'subject',
    'text',
    'to',
  ]);
  expect(body.from).toBe(
    'SCC Resume Builder <login@auth.avocadotechgroup.com>',
  );
  expect(body.to).toEqual(['ada.test@example.com']);
  expect(body.subject).toBe('Your SCC verification code');
  const shown = `${code.slice(0, 3)} ${code.slice(3)}`;
  expect(body.text).toContain(shown);
  expect(body.html).toContain(shown);
  expect(body.text).toContain('15 minutes');
  for (const part of [body.text, body.html])
    expect(String(part)).not.toMatch(/https?:|www\.|<a\b|<img\b|href=|src=/i);

  const [name] = timelines.names();
  expect(timelines.names()).toHaveLength(1);
  expect(name).toMatch(/^[a-f0-9]{64}$/);
  const stored = timelines.stored(name);
  expect(Object.keys(stored)).toEqual(['challenge']);
  expect(stored.challenge).toEqual({
    id: challengeId,
    salt: expect.any(String),
    hash: expect.stringMatching(/^[a-f0-9]{64}$/),
    attempts: 0,
    expiresAt: START + 15 * MINUTE_MS,
  });
  const dump = JSON.stringify([name, stored]);
  expect(dump).not.toContain(code);
  expect(dump.toLowerCase()).not.toContain('ada.test');
  expect(timelines.alarmAt(name)).toBe(START + 15 * MINUTE_MS);
});

test('the configured sender replaces the default', async () => {
  await requestCode(
    EMAIL,
    api({ EMAIL_FROM: 'SCC Staging <codes@staging.example>' }),
  );
  expect(sent[0].body.from).toBe('SCC Staging <codes@staging.example>');
});

test('every Verification code is six digits, leading zeros kept', async () => {
  spyOn(crypto, 'getRandomValues').mockImplementation(((buffer: unknown) => {
    if (buffer instanceof Uint32Array) buffer[0] = 4_000_000_042;
    else if (buffer instanceof Uint8Array) buffer.fill(7);
    return buffer;
  }) as typeof crypto.getRandomValues);
  const { code } = await requestCode();
  expect(code).toBe('000042');
});

test('a code draw outside the unbiased range is drawn again', async () => {
  const draws = [4_294_967_295, 4_294_000_000, 123_456];
  spyOn(crypto, 'getRandomValues').mockImplementation(((buffer: unknown) => {
    if (buffer instanceof Uint32Array) buffer[0] = draws.shift() ?? 0;
    else if (buffer instanceof Uint8Array) buffer.fill(7);
    return buffer;
  }) as typeof crypto.getRandomValues);
  const { code } = await requestCode();
  expect(code).toBe('123456');
  expect(draws).toEqual([]);
});

test.each([[''], ['ada'], ['ada@example'], [`${'a'.repeat(250)}@example.com`]])(
  'an invalid Sign-in email %p is a 400 that sends nothing',
  async (email) => {
    const response = await api().fetch(
      contractRequest(AUTH_PATHS.requestCode, { email }),
    );
    expect(response.status).toBe(400);
    expect(sent).toHaveLength(0);
    expect(timelines.names()).toEqual([]);
  },
);

test('auth and save routes sit behind the Same-origin guard, geo-restriction and POST', async () => {
  for (const path of [...Object.values(AUTH_PATHS), TIMELINE_VERSIONS_PATH]) {
    const crossSite = await api().fetch(
      contractRequest(
        path,
        { email: EMAIL },
        { headers: { 'Sec-Fetch-Site': 'cross-site' } },
      ),
    );
    expect(crossSite.status).toBe(403);
    const abroad = await api().fetch(
      contractRequest(path, { email: EMAIL }, { country: 'FR' }),
    );
    expect(abroad.status).toBe(403);
    const get = await api().fetch(contractRequest(path, {}, { method: 'GET' }));
    expect(get.status).toBe(405);
    expect(get.headers.get('Allow')).toBe('POST');
  }
  expect(sent).toHaveLength(0);
});

test('the right code signs in once with a self-routing browser-session cookie', async () => {
  const { challengeId, code } = await requestCode();
  const [name] = timelines.names();
  const response = await verify(
    challengeId,
    ` ${code.slice(0, 3)}-${code.slice(3)} `,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    latest: null,
    owner: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(response.headers.get('Cache-Control')).toBe('no-store');

  const setCookie = response.headers.get('Set-Cookie') ?? '';
  const [pair, ...attributes] = setCookie.split('; ');
  expect(attributes.sort()).toEqual([
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    'Secure',
  ]);
  const [cookieName, value] = pair.split('=');
  expect(cookieName).toBe('__Host-scc-session');
  const [ownerKey, sessionId, secret] = value.split('.');
  expect(ownerKey).toBe(name);
  expect(secret.length).toBeGreaterThanOrEqual(43);

  const stored = timelines.stored(name);
  expect(stored.challenge).toBeUndefined();
  const session = stored[`session:${sessionId}`] as { secretHash: string };
  const digest = new Bun.CryptoHasher('sha256').update(secret).digest('hex');
  expect(session.secretHash).toBe(digest);
  expect(JSON.stringify(stored)).not.toContain(secret);

  expect((await verify(challengeId, code)).status).toBe(410);
});

test('four wrong codes can be retried; the fifth invalidates the code and leaves nothing behind', async () => {
  const { challengeId, code } = await requestCode();
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const response = await verify(challengeId, wrongCode(code));
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toMatch(/\d/);
  }
  expect((await verify(challengeId, wrongCode(code))).status).toBe(410);
  expect(timelines.names()).toEqual([]);
  expect((await verify(challengeId, code)).status).toBe(410);
});

test('a wrong code before the limit still lets the right code through', async () => {
  const { challengeId, code } = await requestCode();
  for (let attempt = 1; attempt <= 4; attempt += 1)
    expect((await verify(challengeId, wrongCode(code))).status).toBe(400);
  expect((await verify(challengeId, code)).status).toBe(200);
});

test.each([['12345'], ['1234567'], ['12345a'], ['']])(
  'a malformed code %p is a 400 that spends no attempt',
  async (malformed) => {
    const { challengeId, code } = await requestCode();
    for (let attempt = 1; attempt <= 6; attempt += 1)
      expect((await verify(challengeId, malformed)).status).toBe(400);
    expect((await verify(challengeId, code)).status).toBe(200);
  },
);

test('a code expires after 15 minutes and its unverified challenge is deleted', async () => {
  const { challengeId, code } = await requestCode();
  const [name] = timelines.names();
  now = START + 15 * MINUTE_MS - 1;
  expect((await verify(challengeId, wrongCode(code))).status).toBe(400);
  now = START + 15 * MINUTE_MS;
  expect((await verify(challengeId, code)).status).toBe(410);
  expect(timelines.names()).toEqual([]);

  const second = await requestCode();
  now += 15 * MINUTE_MS;
  await timelines.runAlarm(name);
  expect(timelines.names()).toEqual([]);
  expect((await verify(second.challengeId, second.code)).status).toBe(410);
});

test('a new code supersedes the unused one', async () => {
  const first = await requestCode();
  const second = await requestCode();
  expect(second.challengeId).not.toBe(first.challengeId);
  expect((await verify(first.challengeId, first.code)).status).toBe(410);
  expect((await verify(second.challengeId, second.code)).status).toBe(200);
});

test('a code for another Sign-in email does not verify', async () => {
  const { challengeId, code } = await requestCode();
  expect((await verify(challengeId, code, 'grace@example.com')).status).toBe(
    410,
  );
  expect((await verify(challengeId, code)).status).toBe(200);
});

test('cancelling deletes the challenge; another challenge id cancels nothing', async () => {
  const { challengeId, code } = await requestCode();
  const cancel = (id: string) =>
    api().fetch(
      contractRequest(AUTH_PATHS.cancelCode, { email: EMAIL, challengeId: id }),
    );
  const other = await cancel(crypto.randomUUID());
  expect(other.status).toBe(200);
  expect(timelines.names()).toHaveLength(1);

  const response = await cancel(challengeId);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(timelines.names()).toEqual([]);
  expect((await verify(challengeId, code)).status).toBe(410);
});

test('Resend refusing the address is a 400 after one attempt, with the challenge deleted', async () => {
  const log = spyOn(console, 'error').mockImplementation(() => {});
  resendReplies = [resendStatus(422)];
  const response = await api().fetch(
    contractRequest(AUTH_PATHS.requestCode, { email: EMAIL }),
  );
  expect(response.status).toBe(400);
  const body = (await response.json()) as { issues: unknown };
  expect(body.issues).toEqual({
    formErrors: [],
    fieldErrors: { email: [expect.any(String)] },
  });
  expect(JSON.stringify(body)).not.toContain('private');
  expect(sent).toHaveLength(1);
  expect(timelines.names()).toEqual([]);
  expect(log).toHaveBeenCalledWith({
    route: '/api/auth/request-code',
    category: 'resend_rejected',
    resendStatus: 422,
    attempts: 1,
  });
});

test.each([
  [429, 503],
  [401, 502],
  [403, 502],
])(
  'Resend answering %i fails fast as a %i without a retry',
  async (status, expected) => {
    spyOn(console, 'error').mockImplementation(() => {});
    resendReplies = [resendStatus(status)];
    const response = await api().fetch(
      contractRequest(AUTH_PATHS.requestCode, { email: EMAIL }),
    );
    expect(response.status).toBe(expected);
    expect(JSON.stringify(await response.json())).not.toContain('private');
    expect(sent).toHaveLength(1);
    expect(timelines.names()).toEqual([]);
  },
);

test('a Resend 5xx is retried once with the same Idempotency-Key', async () => {
  resendReplies = [resendStatus(503)];
  const { response, challengeId, code } = await requestCode();
  expect(response.status).toBe(200);
  expect(sent).toHaveLength(2);
  expect(sent.map(({ headers }) => headers.get('Idempotency-Key'))).toEqual([
    `verification-code/${challengeId}`,
    `verification-code/${challengeId}`,
  ]);
  expect(sent[1].body).toEqual(sent[0].body);
  expect((await verify(challengeId, code)).status).toBe(200);
});

test('two Resend failures are a 502 that deletes the unsent challenge', async () => {
  const log = spyOn(console, 'error').mockImplementation(() => {});
  resendReplies = [
    resendStatus(500),
    () => {
      throw new TypeError('connection reset');
    },
  ];
  const response = await api().fetch(
    contractRequest(AUTH_PATHS.requestCode, { email: EMAIL }),
  );
  expect(response.status).toBe(502);
  expect(sent).toHaveLength(2);
  expect(timelines.names()).toEqual([]);
  expect(log).toHaveBeenCalledWith(
    expect.objectContaining({ category: 'resend_unavailable', attempts: 2 }),
  );
});

test('each Resend attempt has an 8 second deadline and a timeout is retried once', async () => {
  spyOn(console, 'error').mockImplementation(() => {});
  jest.useFakeTimers();
  let started = Promise.withResolvers<void>();
  const hang = () => {
    started.resolve();
    return new Promise<Response>(() => {});
  };
  resendReplies = [hang, hang];
  const response = api().fetch(
    contractRequest(AUTH_PATHS.requestCode, { email: EMAIL }),
  );
  await started.promise;
  started = Promise.withResolvers<void>();
  jest.advanceTimersByTime(7_999);
  expect(sent).toHaveLength(1);
  jest.advanceTimersByTime(1);
  await started.promise;
  expect(sent).toHaveLength(2);
  jest.advanceTimersByTime(8_000);
  expect((await response).status).toBe(502);
  expect(timelines.names()).toEqual([]);
});

test('a failed send to an existing owner deletes only the challenge', async () => {
  spyOn(console, 'error').mockImplementation(() => {});
  const { cookie } = await signIn();
  const saved = await save(cookie, { saveId: 'save-1', resume: RESUME });
  expect(saved.status).toBe(201);
  const [name] = timelines.names();

  resendReplies = [resendStatus(422)];
  const response = await api().fetch(
    contractRequest(AUTH_PATHS.requestCode, { email: EMAIL }),
  );
  expect(response.status).toBe(400);
  expect(timelines.stored(name).challenge).toBeUndefined();
  const again = await signIn();
  expect(again.body.latest).toEqual(
    expect.objectContaining({ description: 'First version' }),
  );
});

test('a client that disconnects mid-send gets a 499 and its challenge stays valid', async () => {
  spyOn(console, 'log').mockImplementation(() => {});
  const client = new AbortController();
  const started = Promise.withResolvers<void>();
  resendReplies = [
    () => {
      started.resolve();
      return new Promise<Response>(() => {});
    },
  ];
  const response = createWorker(api()).fetch(
    withSignal(
      contractRequest(AUTH_PATHS.requestCode, { email: EMAIL }),
      client.signal,
    ),
  );
  await started.promise;
  client.abort();
  expect((await response).status).toBe(499);
  expect(sent).toHaveLength(1);

  const [name] = timelines.names();
  const { id } = timelines.stored(name).challenge as { id: string };
  expect((await verify(id, codeIn(sent[0]))).status).toBe(200);
});

test('the first save after signing in becomes First version, and a repeat of its save id confirms it', async () => {
  const { cookie } = await signIn();
  now += 5_000;
  const response = await save(cookie, { saveId: 'save-1', resume: RESUME });
  expect(response.status).toBe(201);
  const { latest } = (await response.json()) as {
    latest: { id: string; createdAt: string; description: string };
  };
  expect(latest).toEqual({
    id: expect.any(String),
    createdAt: new Date(START + 5_000).toISOString(),
    description: 'First version',
  });

  now += 5_000;
  const retry = await save(cookie, { saveId: 'save-1', resume: RESUME });
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual({ latest });

  const returning = await signIn();
  expect(returning.body.latest).toEqual(latest);
});

test('a first save with zero submitted Sections is rejected, while removing the last Section from an existing version still succeeds', async () => {
  const { cookie } = await signIn();
  const emptyPayloads = [
    { saveId: 'empty-1', resume: {} },
    {
      saveId: 'empty-2',
      resume: {
        experience: [],
        education: [],
        skills: { expertRecommended: [], other: [] },
        summary: { summary: '' },
      },
    },
    { saveId: 'empty-3', previousSaveId: 'lost-first', resume: {} },
  ];
  for (const payload of emptyPayloads) {
    const response = await save(cookie, payload);
    expect(response.status).toBe(400);
  }
  expect(await listed(cookie)).toEqual([]);

  const first = await saved(cookie, { saveId: 'k1', resume: RESUME });
  const cleared = await save(cookie, {
    saveId: 'k2',
    previousSaveId: 'k1',
    baseVersionId: first.id,
    resume: {},
  });
  expect(cleared.status).toBe(201);
  expect((await latestOf(cleared)).description).toBe(
    'Removed Info and Summary',
  );
});

test('a save needs the session cookie the Worker issued', async () => {
  const { cookie } = await signIn();
  const body = { saveId: 'save-1', resume: RESUME };
  const [ownerKey, sessionId, secret] = cookie.split('=')[1].split('.');
  const forged = `${secret.slice(0, -1)}${secret.endsWith('A') ? 'B' : 'A'}`;
  for (const candidate of [
    undefined,
    '__Host-scc-session=not-a-session',
    `__Host-scc-session=${ownerKey}.${sessionId}.${forged}`,
    `__Host-scc-session=${ownerKey}.${crypto.randomUUID()}.${secret}`,
    `__Host-scc-session=${'0'.repeat(64)}.${sessionId}.${secret}`,
  ]) {
    const response = await save(candidate, body);
    expect(response.status).toBe(401);
  }
  const [name] = timelines.names();
  expect(timelines.names()).toHaveLength(1);
  expect(
    Object.keys(timelines.stored(name)).some((key) =>
      key.startsWith('version:'),
    ),
  ).toBe(false);
  expect((await save(cookie, body)).status).toBe(201);
});

test('a save is checked against Latest: stale base 412, unchanged no-op, change described by the Worker', async () => {
  const { cookie } = await signIn();
  const first = await save(cookie, { saveId: 'save-1', resume: RESUME });
  const { latest } = (await first.json()) as { latest: { id: string } };

  const initialAgain = await save(cookie, { saveId: 'save-2', resume: RESUME });
  expect(initialAgain.status).toBe(412);
  expect(await initialAgain.json()).toEqual({
    error: expect.any(String),
    latest,
  });

  const unchanged = await save(cookie, {
    saveId: 'save-3',
    baseVersionId: latest.id,
    resume: RESUME,
  });
  expect(unchanged.status).toBe(200);
  expect(await unchanged.json()).toEqual({ latest });

  const changed = await save(cookie, {
    saveId: 'save-4',
    baseVersionId: latest.id,
    resume: {
      ...RESUME,
      skills: { expertRecommended: ['Mathematics'], other: [] },
    },
  });
  expect(changed.status).toBe(201);
  expect(await changed.json()).toEqual({
    latest: {
      id: expect.any(String),
      createdAt: expect.any(String),
      description: 'Added Skills',
    },
  });
});

test('two devices never overwrite each other: a stale save and a stale override are both refused', async () => {
  const laptop = await signIn();
  const phone = await signIn();
  const withSkills = (skill: string) => ({
    ...RESUME,
    skills: { expertRecommended: [skill], other: [] },
  });
  const first = await saved(laptop.cookie, { saveId: 'l-1', resume: RESUME });
  const fromPhone = await saved(phone.cookie, {
    saveId: 'p-1',
    baseVersionId: first.id,
    resume: withSkills('Mathematics'),
  });

  const stale = await save(laptop.cookie, {
    saveId: 'l-2',
    baseVersionId: first.id,
    resume: { ...RESUME, summary: { summary: 'Written on the laptop.' } },
  });
  expect(stale.status).toBe(412);
  expect(await stale.json()).toEqual({
    error: expect.any(String),
    latest: fromPhone,
  });

  const again = await saved(phone.cookie, {
    saveId: 'p-2',
    baseVersionId: fromPhone.id,
    resume: withSkills('Physics'),
  });
  const override = {
    saveId: 'l-2',
    resume: { ...RESUME, summary: { summary: 'Written on the laptop.' } },
  };
  const staleOverride = await save(laptop.cookie, {
    ...override,
    baseVersionId: fromPhone.id,
  });
  expect(staleOverride.status).toBe(412);
  expect(await staleOverride.json()).toEqual({
    error: expect.any(String),
    latest: again,
  });

  const kept = await saved(laptop.cookie, {
    ...override,
    baseVersionId: again.id,
  });
  const timeline = (await (
    await read(laptop.cookie, TIMELINE_PATH)
  ).json()) as { versions: { id: string }[] };
  expect(timeline.versions.map(({ id }) => id)).toEqual([
    first.id,
    fromPhone.id,
    again.id,
    kept.id,
  ]);
  const snapshot = (await (
    await read(laptop.cookie, timelineVersionPath(kept.id))
  ).json()) as { resume: Record<string, unknown> };
  expect(snapshot.resume).toEqual(override.resume);
});

test('a background read of a Resume version does not keep the session active', async () => {
  const { cookie } = await signIn();
  const { id } = await saved(cookie, { saveId: 'save-1', resume: RESUME });
  now = START + 70 * MINUTE_MS;
  const background = await read(
    cookie,
    `${timelineVersionPath(id)}?background=1`,
  );
  expect(background.status).toBe(200);
  now = START + 80 * MINUTE_MS;
  expect((await read(cookie, timelineVersionPath(id))).status).toBe(401);
});

test('the save Body limit admits the largest Resume and refuses a larger body unread', async () => {
  const { cookie } = await signIn();
  const largest = await save(cookie, {
    saveId: 's'.repeat(64),
    resume: worstCaseResume('\u{1F600}'.slice(0, 1)),
  });
  expect(largest.status).toBe(201);

  const oversized = await api().fetch(
    contractRequest(TIMELINE_VERSIONS_PATH, undefined, {
      headers: ownerHeaders(cookie),
      body: `{"saveId":"save-2","resume":{"summary":{"summary":"${'x'.repeat(saveRequestBodyLimit)}"}}}`,
    }),
  );
  expect(oversized.status).toBe(413);

  const invalid = await save(cookie, {
    saveId: 'save-3',
    resume: { summary: { summary: 'x'.repeat(2_001) } },
  });
  expect(invalid.status).toBe(400);
});

test('an owner keeps ten sessions; the least recently active one is evicted', async () => {
  const cookies: string[] = [];
  for (let device = 0; device < 10; device += 1) {
    now += MINUTE_MS;
    cookies.push((await signIn()).cookie);
  }
  now += MINUTE_MS;
  const first = await save(cookies[0], { saveId: 'save-1', resume: RESUME });
  expect(first.status).toBe(201);
  const { latest } = (await first.json()) as { latest: { id: string } };
  const followUp = (cookie: string, saveId: string) =>
    save(cookie, { saveId, baseVersionId: latest.id, resume: RESUME });

  now += MINUTE_MS;
  const eleventh = (await signIn()).cookie;
  expect((await followUp(cookies[1], 'save-2')).status).toBe(401);
  for (const cookie of [cookies[0], ...cookies.slice(2), eleventh])
    expect((await followUp(cookie, 'save-3')).status).toBe(200);
});

test('a session idle for 80 minutes no longer saves', async () => {
  const { cookie } = await signIn();
  now += 79 * MINUTE_MS;
  const first = await save(cookie, { saveId: 'save-1', resume: RESUME });
  expect(first.status).toBe(201);
  now += 80 * MINUTE_MS;
  expect(
    (await save(cookie, { saveId: 'save-1', resume: RESUME })).status,
  ).toBe(401);
});

function read(cookie: string | undefined, path: string, router = api()) {
  return router.fetch(
    contractRequest(path, undefined, {
      method: 'GET',
      headers: ownerHeaders(cookie),
    }),
  );
}

async function saved(cookie: string, body: Record<string, unknown>) {
  const response = await save(cookie, body);
  expect(response.status).toBe(201);
  const { latest } = (await response.json()) as {
    latest: { id: string; createdAt: string; description: string };
  };
  return latest;
}

test('the owner reads their Resume timeline oldest first, and each Resume version as it was saved', async () => {
  const { cookie } = await signIn();
  const empty = await read(cookie, TIMELINE_PATH);
  expect(empty.status).toBe(200);
  expect(empty.headers.get('Cache-Control')).toBe('no-store');
  expect(await empty.json()).toEqual({ versions: [] });

  const first = await saved(cookie, { saveId: 'save-1', resume: RESUME });
  now += MINUTE_MS;
  const edited = {
    ...RESUME,
    skills: { expertRecommended: ['Mathematics'], other: [] },
  };
  const second = await saved(cookie, {
    saveId: 'save-2',
    baseVersionId: first.id,
    resume: edited,
  });

  const timeline = await read(cookie, TIMELINE_PATH);
  expect(await timeline.json()).toEqual({
    versions: [
      {
        id: first.id,
        createdAt: new Date(START).toISOString(),
        description: 'First version',
      },
      {
        id: second.id,
        createdAt: new Date(START + MINUTE_MS).toISOString(),
        description: 'Added Skills',
      },
    ],
  });

  const earlier = await read(cookie, timelineVersionPath(first.id));
  expect(earlier.status).toBe(200);
  expect(earlier.headers.get('Cache-Control')).toBe('no-store');
  expect(await earlier.json()).toEqual({ version: first, resume: RESUME });
  const latest = await read(cookie, timelineVersionPath(second.id));
  expect(await latest.json()).toEqual({ version: second, resume: edited });

  const unknown = await read(cookie, timelineVersionPath(crypto.randomUUID()));
  expect(unknown.status).toBe(404);
  const tooLong = await read(cookie, timelineVersionPath('v'.repeat(65)));
  expect(tooLong.status).toBe(404);
});

test('a Resume timeline lists its versions in the order they were saved past the tenth', async () => {
  const { cookie } = await signIn();
  let ids: string[] = [];
  for (let index = 0; index < 12; index += 1) {
    now += MINUTE_MS;
    const version = await saved(cookie, {
      saveId: `save-${index}`,
      baseVersionId: ids.at(-1),
      resume: {
        summary: { summary: `Summary number ${index} of the Resume.` },
      },
    });
    ids = [...ids, version.id];
  }
  const { versions } = (await (await read(cookie, TIMELINE_PATH)).json()) as {
    versions: { id: string }[];
  };
  expect(versions.map(({ id }) => id)).toEqual(ids);
});

test('reading a Resume timeline needs the session cookie, and one owner never reads another', async () => {
  const ada = await signIn();
  const version = await saved(ada.cookie, { saveId: 'save-1', resume: RESUME });
  const grace = await signIn('grace@example.com');
  const [ownerKey, sessionId, secret] = ada.cookie.split('=')[1].split('.');
  const graceKey = grace.cookie.split('=')[1].split('.')[0];
  const forgedSession = `__Host-scc-session=${ownerKey}.${crypto.randomUUID()}.${secret}`;
  const borrowedSession = `__Host-scc-session=${graceKey}.${sessionId}.${secret}`;
  ownerTags.set(forgedSession, ownerTags.get(ada.cookie)!);
  ownerTags.set(borrowedSession, ownerTags.get(grace.cookie)!);
  for (const candidate of [
    undefined,
    '__Host-scc-session=not-a-session',
    forgedSession,
    borrowedSession,
  ])
    for (const path of [TIMELINE_PATH, timelineVersionPath(version.id)]) {
      const response = await read(candidate, path);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: expect.any(String) });
    }
  const other = await read(grace.cookie, timelineVersionPath(version.id));
  expect(other.status).toBe(404);
  expect(await (await read(grace.cookie, TIMELINE_PATH)).json()).toEqual({
    versions: [],
  });
});

test('timeline reads sit behind the cross-site check, geo-restriction and GET', async () => {
  const { cookie } = await signIn();
  for (const path of [TIMELINE_PATH, timelineVersionPath('version-1')]) {
    const request = (init: Parameters<typeof contractRequest>[2]) =>
      api().fetch(
        contractRequest(path, undefined, {
          method: 'GET',
          ...init,
          headers: withHeaders(ownerHeaders(cookie), init?.headers),
        }),
      );
    expect(
      (await request({ headers: { 'Sec-Fetch-Site': 'cross-site' } })).status,
    ).toBe(403);
    expect((await request({ country: 'FR' })).status).toBe(403);
    const put = await request({ method: 'PUT', body: '{}' });
    expect(put.status).toBe(405);
    expect(put.headers.get('Allow')).toBe('GET, DELETE');
  }
});

test('a foreground read keeps the session active; a background read does not', async () => {
  const { cookie } = await signIn();
  await saved(cookie, { saveId: 'save-1', resume: RESUME });
  now = START + 70 * MINUTE_MS;
  expect((await read(cookie, `${TIMELINE_PATH}?background=1`)).status).toBe(
    200,
  );
  now = START + 80 * MINUTE_MS;
  expect((await read(cookie, TIMELINE_PATH)).status).toBe(401);

  const again = await signIn();
  now += 70 * MINUTE_MS;
  expect((await read(again.cookie, TIMELINE_PATH)).status).toBe(200);
  now += 70 * MINUTE_MS;
  expect((await read(again.cookie, TIMELINE_PATH)).status).toBe(200);
});

test('timeline reads fail closed when the Resume timeline cannot be reached', async () => {
  const log = spyOn(console, 'error').mockImplementation(() => {});
  const { cookie } = await signIn();
  const version = await saved(cookie, { saveId: 'save-1', resume: RESUME });
  const failing = api({
    RESUME_TIMELINE: {
      getByName: () => {
        throw new Error(`storage failed for ${EMAIL} ${cookie}`);
      },
    },
  });
  for (const router of [failing, api({ RESUME_TIMELINE: undefined })])
    for (const path of [TIMELINE_PATH, timelineVersionPath(version.id)]) {
      const response = await read(cookie, path, router);
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        error: 'Failed to read Resume timeline',
      });
    }
  const output = JSON.stringify(log.mock.calls);
  expect(output).toContain('/api/timeline/versions/:versionId');
  for (const value of [EMAIL, version.id, ...cookie.split('=')[1].split('.')])
    expect(output).not.toContain(value);
});

test('deletions fail closed with their own message when the Resume timeline cannot be reached', async () => {
  spyOn(console, 'error').mockImplementation(() => {});
  const { cookie } = await signIn();
  const version = await saved(cookie, { saveId: 'save-1', resume: RESUME });
  const failing = api({ RESUME_TIMELINE: undefined });
  for (const [path, error] of [
    [TIMELINE_PATH, 'Failed to delete Resume timeline'],
    [
      deleteVersionPath(version.id, version.id),
      'Failed to delete Resume version',
    ],
  ]) {
    const response = await remove(cookie, path, failing);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error });
  }
});

test('an unfamiliar Sign-in email gets the same answers as a familiar one until its code is verified', async () => {
  const owner = await signIn();
  const version = await saved(owner.cookie, {
    saveId: 'save-1',
    resume: RESUME,
  });
  const shape = ({ response, challengeId }: typeof familiar) => ({
    status: response.status,
    headers: [...response.headers.keys()].sort(),
    challengeId: typeof challengeId,
  });

  const familiar = await requestCode(EMAIL);
  const unfamiliar = await requestCode('grace@example.com');
  expect(familiar.response.status).toBe(200);
  expect(shape(unfamiliar)).toEqual(shape(familiar));
  expect(sent.at(-1)?.body.subject).toBe(sent.at(-2)?.body.subject);

  const wrongFamiliar = await verify(
    familiar.challengeId,
    wrongCode(familiar.code),
  );
  const wrongUnfamiliar = await verify(
    unfamiliar.challengeId,
    wrongCode(unfamiliar.code),
    'grace@example.com',
  );
  expect(wrongUnfamiliar.status).toBe(wrongFamiliar.status);
  expect(await wrongUnfamiliar.json()).toEqual(await wrongFamiliar.json());

  const returning = await verify(familiar.challengeId, familiar.code);
  expect(await returning.json()).toMatchObject({ latest: version });
  const fresh = await verify(
    unfamiliar.challengeId,
    unfamiliar.code,
    'grace@example.com',
  );
  expect(fresh.status).toBe(200);
  expect(await fresh.json()).toMatchObject({ latest: null });
});

test('changing the contact email on the Resume leaves the Sign-in email as it was', async () => {
  const { cookie } = await signIn();
  const first = await saved(cookie, { saveId: 'save-1', resume: RESUME });
  const moved = await saved(cookie, {
    saveId: 'save-2',
    baseVersionId: first.id,
    resume: {
      ...RESUME,
      info: { ...RESUME.info, email: 'countess@example.com' },
    },
  });

  expect((await signIn('countess@example.com')).body.latest).toBeNull();
  const returning = await signIn();
  expect(returning.body.latest).toEqual(moved);
  const { versions } = (await (
    await read(returning.cookie, TIMELINE_PATH)
  ).json()) as { versions: unknown[] };
  expect(versions).toHaveLength(2);
});

test('a Resume timeline is deleted after the retention period without a sign-in or save', async () => {
  const { cookie } = await signIn();
  await save(cookie, { saveId: 'save-1', resume: RESUME });
  const [name] = timelines.names();

  now = START + 180 * DAY_MS - 1;
  await timelines.runAlarm(name);
  expect(timelines.names()).toEqual([name]);
  expect(timelines.alarmAt(name)).toBe(START + 180 * DAY_MS);

  now = START + 180 * DAY_MS;
  await timelines.runAlarm(name);
  expect(timelines.names()).toEqual([]);
  expect(timelines.alarmAt(name)).toBeUndefined();
});

test('an expired Resume timeline is refused even if its alarm never ran', async () => {
  const { cookie } = await signIn();
  await save(cookie, { saveId: 'save-1', resume: RESUME });
  now = START + 180 * DAY_MS;
  const returning = await signIn();
  expect(returning.body.latest).toBeNull();
});

test('a configured retention applies, and lowering it never shortens a promised period', async () => {
  retentionMs = 30 * DAY_MS;
  const grace = await signIn('grace@example.com');
  await saved(grace.cookie, { saveId: 'grace-1', resume: RESUME });
  const [graceName] = timelines.names();
  now = START + 30 * DAY_MS;
  await timelines.runAlarm(graceName);
  expect(timelines.names()).toEqual([]);

  now = START;
  retentionMs = 180 * DAY_MS;
  const ada = await signIn();
  await saved(ada.cookie, { saveId: 'ada-1', resume: RESUME });
  const [name] = timelines.names();
  retentionMs = 30 * DAY_MS;
  now = START + DAY_MS;
  await signIn();
  now = START + 180 * DAY_MS - 1;
  await timelines.runAlarm(name);
  expect(timelines.names()).toEqual([name]);
  now = START + 180 * DAY_MS;
  await timelines.runAlarm(name);
  expect(timelines.names()).toEqual([]);
});

test('missing email configuration fails closed as a 500 without calling Resend', async () => {
  const log = spyOn(console, 'error').mockImplementation(() => {});
  for (const missing of [
    'EMAIL_HASH_PEPPER',
    'RESEND_API_KEY',
    'RESUME_TIMELINE',
    'EMAIL_SUPPRESSION',
  ]) {
    const response = await api({ [missing]: undefined }).fetch(
      contractRequest(AUTH_PATHS.requestCode, { email: EMAIL }),
    );
    expect(response.status).toBe(500);
  }
  expect(sent).toHaveLength(0);
  expect(log).toHaveBeenCalledWith(
    expect.objectContaining({
      route: '/api/auth/request-code',
      category: 'config',
    }),
  );
});

test('no Sign-in email, Verification code, session token or Resume content reaches the logs', async () => {
  const lines: unknown[] = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const)
    spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args);
    });

  resendReplies = [resendStatus(500), resendStatus(500)];
  await api().fetch(contractRequest(AUTH_PATHS.requestCode, { email: EMAIL }));
  const { challengeId, code } = await requestCode();
  await verify(challengeId, wrongCode(code));
  const response = await verify(challengeId, code);
  const cookie = await remember(response);
  await save(cookie, { saveId: 'save-1', resume: RESUME });
  await save(cookie, { saveId: 'save-2', resume: RESUME });
  await save(`${cookie}x`, { saveId: 'save-3', resume: RESUME });
  const failing = api({
    RESUME_TIMELINE: {
      getByName: () => {
        throw new Error(`storage failed for ${EMAIL} ${code} ${cookie}`);
      },
    },
  });
  for (const [path, body] of [
    [AUTH_PATHS.requestCode, { email: EMAIL }],
    [AUTH_PATHS.verifyCode, { email: EMAIL, challengeId, code }],
    [AUTH_PATHS.cancelCode, { email: EMAIL, challengeId }],
  ] as const)
    expect((await failing.fetch(contractRequest(path, body))).status).toBe(500);
  const failedSave = await failing.fetch(
    contractRequest(
      TIMELINE_VERSIONS_PATH,
      { saveId: 'save-4', resume: RESUME },
      { headers: ownerHeaders(cookie) },
    ),
  );
  expect(failedSave.status).toBe(500);

  expect(lines.length).toBeGreaterThan(4);
  const output = JSON.stringify(lines);
  const [, sessionId, secret] = cookie.split('=')[1].split('.');
  for (const value of [
    EMAIL,
    'ada@',
    code,
    `${code.slice(0, 3)} ${code.slice(3)}`,
    wrongCode(code),
    secret,
    sessionId,
    challengeId,
    'Lovelace',
    'ada.contact',
    '6175550100',
    'Analyst who documents',
  ])
    expect(output).not.toContain(value);
});

const SKILLED = {
  ...RESUME,
  skills: { expertRecommended: ['Mathematics'], other: [] },
};
const REWRITTEN = {
  ...RESUME,
  summary: { summary: 'Mathematician who annotates analytical engines.' },
};

async function latestOf(response: Response) {
  const { latest } = (await response.json()) as {
    latest: { id: string; description: string };
  };
  return latest;
}

test('a newer save after a timed-out save that did commit lands on top of it without a conflict', async () => {
  const { cookie } = await signIn();
  const lost = await save(cookie, { saveId: 'k1', resume: RESUME });
  expect(lost.status).toBe(201);

  const coalesced = await save(cookie, {
    saveId: 'k2',
    previousSaveId: 'k1',
    resume: SKILLED,
  });
  expect(coalesced.status).toBe(201);
  expect((await latestOf(coalesced)).description).toBe('Added Skills');
  expect(await listed(cookie)).toHaveLength(2);
});

test('a newer save after a timed-out save that never arrived commits one version and blocks the late one', async () => {
  const { cookie } = await signIn();
  const base = await latestOf(
    await save(cookie, { saveId: 'k0', resume: RESUME }),
  );

  const coalesced = await save(cookie, {
    saveId: 'k2',
    previousSaveId: 'k1',
    baseVersionId: base.id,
    resume: SKILLED,
  });
  expect(coalesced.status).toBe(201);
  const latest = await latestOf(coalesced);
  expect(latest.description).toBe('Added Skills');

  const late = await save(cookie, {
    saveId: 'k1',
    baseVersionId: base.id,
    resume: REWRITTEN,
  });
  expect(late.status).toBe(412);
  expect(await latestOf(late)).toEqual(latest);
  expect(await listed(cookie)).toHaveLength(2);
});

test('an edit undone before its timed-out save arrived adds no version, even when that save turns up late', async () => {
  const { cookie } = await signIn();
  const base = await latestOf(
    await save(cookie, { saveId: 'k0', resume: RESUME }),
  );

  const undone = await save(cookie, {
    saveId: 'k2',
    previousSaveId: 'k1',
    baseVersionId: base.id,
    resume: RESUME,
  });
  expect(undone.status).toBe(200);
  expect(await latestOf(undone)).toEqual(base);

  const late = await save(cookie, {
    saveId: 'k1',
    baseVersionId: base.id,
    resume: SKILLED,
  });
  expect(late.status).toBe(412);
  expect(await listed(cookie)).toHaveLength(1);
});

test("a save after two lost replies lands on the owner's own committed save without a conflict", async () => {
  const { cookie } = await signIn();
  const lost = await save(cookie, { saveId: 'k1', resume: RESUME });
  expect(lost.status).toBe(201);

  const coalesced = await save(cookie, {
    saveId: 'k3',
    previousSaveId: 'k2',
    supersededSaveIds: ['k1'],
    resume: SKILLED,
  });
  expect(coalesced.status).toBe(201);
  const latest = await latestOf(coalesced);
  expect(latest.description).toBe('Added Skills');

  const late = await save(cookie, { saveId: 'k2', resume: REWRITTEN });
  expect(late.status).toBe(412);
  expect(await latestOf(late)).toEqual(latest);
  expect(await listed(cookie)).toHaveLength(2);
});

test('a timed-out save that committed but is no longer Latest is a conflict for the newer save', async () => {
  const { cookie } = await signIn();
  const first = await latestOf(
    await save(cookie, { saveId: 'k1', resume: RESUME }),
  );
  const other = await latestOf(
    await save(cookie, {
      saveId: 'other-device',
      baseVersionId: first.id,
      resume: REWRITTEN,
    }),
  );

  const coalesced = await save(cookie, {
    saveId: 'k2',
    previousSaveId: 'k1',
    resume: SKILLED,
  });
  expect(coalesced.status).toBe(412);
  expect(await latestOf(coalesced)).toEqual(other);
  expect(await listed(cookie)).toHaveLength(2);
});

test('a save id confirms its version for 24 hours and is pruned on the alarm', async () => {
  const { cookie } = await signIn();
  const first = await latestOf(
    await save(cookie, { saveId: 'k1', resume: RESUME }),
  );
  const [name] = timelines.names();

  now = START + DAY_MS - 1;
  const fresh = await signIn();
  const retry = await save(fresh.cookie, { saveId: 'k1', resume: RESUME });
  expect(retry.status).toBe(200);
  expect(await latestOf(retry)).toEqual(first);

  now += 81 * MINUTE_MS;
  await timelines.runAlarm(name);
  const returning = await signIn();
  const expired = await save(returning.cookie, {
    saveId: 'k1',
    resume: RESUME,
  });
  expect(expired.status).toBe(412);
  expect(await latestOf(expired)).toEqual(first);
  expect(await listed(returning.cookie)).toHaveLength(1);
});

test('the alarm wakes to prune a save id once its 24 hours are up', async () => {
  const { cookie } = await signIn();
  await save(cookie, { saveId: 'k1', resume: RESUME });
  const [name] = timelines.names();
  now = START + 80 * MINUTE_MS;
  await timelines.runAlarm(name);
  expect(timelines.alarmAt(name)).toBe(START + DAY_MS);
});

test('only the 500 most recent save ids are kept', async () => {
  const { cookie } = await signIn();
  const first = await latestOf(
    await save(cookie, { saveId: 'k1', resume: RESUME }),
  );
  for (let index = 0; index < 499; index += 1) {
    now += 1;
    const noop = await save(cookie, {
      saveId: `noop-${index}`,
      previousSaveId: `lost-${index}`,
      baseVersionId: first.id,
      resume: RESUME,
    });
    expect(noop.status).toBe(200);
  }
  const atCap = await save(cookie, { saveId: 'k1', resume: RESUME });
  expect(atCap.status).toBe(200);
  expect(await latestOf(atCap)).toEqual(first);

  now += 1;
  const overflow = await save(cookie, {
    saveId: 'noop-499',
    previousSaveId: 'lost-499',
    baseVersionId: first.id,
    resume: RESUME,
  });
  expect(overflow.status).toBe(200);

  const forgotten = await save(cookie, { saveId: 'k1', resume: RESUME });
  expect(forgotten.status).toBe(412);
  expect(await latestOf(forgotten)).toEqual(first);

  const retained = await save(cookie, {
    saveId: 'lost-0',
    baseVersionId: first.id,
    resume: SKILLED,
  });
  expect(retained.status).toBe(412);
  expect(await latestOf(retained)).toEqual(first);
  expect(await listed(cookie)).toHaveLength(1);
});

test('at 200 Resume versions a save is refused with 409 and nothing is pruned', async () => {
  const { cookie } = await signIn();
  let base: string | undefined;
  for (let index = 0; index < 200; index += 1) {
    const response = await save(cookie, {
      saveId: `fill-${index}`,
      baseVersionId: base,
      resume: { ...RESUME, summary: { summary: `Summary number ${index}` } },
    });
    expect(response.status).toBe(201);
    base = (await latestOf(response)).id;
  }

  const refused = await save(cookie, {
    saveId: 'one-more',
    baseVersionId: base,
    resume: SKILLED,
  });
  expect(refused.status).toBe(409);
  expect(await listed(cookie)).toHaveLength(200);
  const returning = await signIn();
  expect((returning.body.latest as { id: string }).id).toBe(base!);

  const confirmed = await save(cookie, {
    saveId: 'fill-199',
    baseVersionId: base,
    resume: SKILLED,
  });
  expect(confirmed.status).toBe(200);
});

function remove(cookie: string | undefined, path: string, router = api()) {
  return router.fetch(
    contractRequest(path, undefined, {
      method: 'DELETE',
      headers: ownerHeaders(cookie),
    }),
  );
}

const deleteVersionPath = (versionId: string, baseVersionId?: string) =>
  baseVersionId
    ? `${timelineVersionPath(versionId)}?baseVersionId=${baseVersionId}`
    : timelineVersionPath(versionId);

async function listed(cookie: string) {
  const response = await read(cookie, `${TIMELINE_PATH}?background=1`);
  const { versions } = (await response.json()) as {
    versions: { id: string }[];
  };
  return versions.map(({ id }) => id);
}

const RETITLED = { ...SKILLED, summary: { summary: 'Engine analyst.' } };

async function threeVersions(cookie: string) {
  const first = await saved(cookie, { saveId: 'save-1', resume: RESUME });
  const second = await saved(cookie, {
    saveId: 'save-2',
    baseVersionId: first.id,
    resume: SKILLED,
  });
  const third = await saved(cookie, {
    saveId: 'save-3',
    baseVersionId: second.id,
    resume: RETITLED,
  });
  return { first, second, third };
}

test('deleting an older Resume version leaves Latest and the rest of the timeline as they were', async () => {
  const { cookie } = await signIn();
  const { first, second, third } = await threeVersions(cookie);

  const response = await remove(cookie, deleteVersionPath(second.id));
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({ latest: third });

  expect(await listed(cookie)).toEqual([first.id, third.id]);
  expect((await read(cookie, timelineVersionPath(second.id))).status).toBe(404);
  const [name] = timelines.names();
  expect(JSON.stringify(timelines.stored(name))).not.toContain(second.id);

  const next = await save(cookie, {
    saveId: 'save-4',
    baseVersionId: third.id,
    resume: { ...RETITLED, summary: { summary: 'Engine analyst, retired.' } },
  });
  expect(next.status).toBe(201);
  expect((await remove(cookie, deleteVersionPath(second.id))).status).toBe(404);
});

test('deleting Latest needs its id as the base and promotes the version before it', async () => {
  const { cookie } = await signIn();
  const { first, second, third } = await threeVersions(cookie);

  for (const path of [
    deleteVersionPath(third.id),
    deleteVersionPath(third.id, second.id),
  ]) {
    const stale = await remove(cookie, path);
    expect(stale.status).toBe(412);
    expect(await stale.json()).toEqual({
      error: 'Base version is not Latest',
      latest: third,
    });
  }
  expect(await listed(cookie)).toEqual([first.id, second.id, third.id]);

  const response = await remove(cookie, deleteVersionPath(third.id, third.id));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ latest: second });
  expect(await listed(cookie)).toEqual([first.id, second.id]);
  expect((await signIn()).body.latest).toEqual(second);

  const lateCopy = await save(cookie, {
    saveId: 'save-3',
    baseVersionId: second.id,
    resume: RETITLED,
  });
  expect(lateCopy.status).toBe(412);
  expect(await listed(cookie)).toEqual([first.id, second.id]);
});

test('the only remaining Resume version is not deleted on its own', async () => {
  const { cookie } = await signIn();
  const first = await saved(cookie, { saveId: 'save-1', resume: RESUME });
  const response = await remove(cookie, deleteVersionPath(first.id, first.id));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({
    error: 'The only Resume version cannot be deleted on its own',
  });
  expect(await listed(cookie)).toEqual([first.id]);
});

test('deleting a Resume version needs the session cookie, and one owner never deletes from another', async () => {
  const owner = await signIn();
  const { first } = await threeVersions(owner.cookie);
  const other = await signIn('grace@example.com');
  await saved(other.cookie, { saveId: 'save-1', resume: RESUME });

  expect((await remove(undefined, deleteVersionPath(first.id))).status).toBe(
    401,
  );
  expect((await remove(other.cookie, deleteVersionPath(first.id))).status).toBe(
    404,
  );
  expect(
    (await remove(owner.cookie, deleteVersionPath('v'.repeat(65)))).status,
  ).toBe(404);
  expect(await listed(owner.cookie)).toHaveLength(3);
});

test('deletions sit behind the cross-site check and geo-restriction', async () => {
  const { cookie } = await signIn();
  const { first } = await threeVersions(cookie);
  for (const path of [TIMELINE_PATH, deleteVersionPath(first.id)]) {
    const request = (init: Parameters<typeof contractRequest>[2]) =>
      api().fetch(
        contractRequest(path, undefined, {
          method: 'DELETE',
          ...init,
          headers: withHeaders(ownerHeaders(cookie), init?.headers),
        }),
      );
    expect(
      (await request({ headers: { 'Sec-Fetch-Site': 'cross-site' } })).status,
    ).toBe(403);
    expect((await request({ country: 'FR' })).status).toBe(403);
    const put = await request({ method: 'PUT', body: '{}' });
    expect(put.status).toBe(405);
    expect(put.headers.get('Allow')).toBe('GET, DELETE');
  }
  expect(await listed(cookie)).toHaveLength(3);
});

const clearsCookie = (response: Response) =>
  expect(response.headers.get('Set-Cookie')).toBe(
    '__Host-scc-session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0',
  );

test('Delete all saved data empties the owner at once and ends every session', async () => {
  const here = await signIn();
  await threeVersions(here.cookie);
  const elsewhere = await signIn();
  await requestCode();
  const [name] = timelines.names();
  expect(timelines.alarmAt(name)).toBeDefined();

  expect((await remove(undefined, TIMELINE_PATH)).status).toBe(401);
  expect(timelines.names()).toEqual([name]);

  const response = await remove(here.cookie, TIMELINE_PATH);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({ ok: true });
  clearsCookie(response);
  expect(timelines.names()).toEqual([]);
  expect(timelines.alarmAt(name)).toBeUndefined();

  expect((await read(elsewhere.cookie, TIMELINE_PATH)).status).toBe(401);
  expect(
    (await read(elsewhere.cookie, `${TIMELINE_PATH}?background=1`)).status,
  ).toBe(401);
  expect(
    (await save(elsewhere.cookie, { saveId: 'save-9', resume: RESUME })).status,
  ).toBe(401);
  expect((await remove(here.cookie, TIMELINE_PATH)).status).toBe(401);
  expect(timelines.names()).toEqual([]);
  expect((await signIn()).body.latest).toBeNull();
});

function signOut(cookie: string | undefined, router = api()) {
  return router.fetch(
    contractRequest(AUTH_PATHS.signOut, {}, { headers: ownerHeaders(cookie) }),
  );
}

test('Sign out revokes this browser session and leaves other devices signed in', async () => {
  const here = await signIn();
  const first = await saved(here.cookie, { saveId: 'save-1', resume: RESUME });
  const elsewhere = await signIn();

  const response = await signOut(here.cookie);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({ ok: true });
  clearsCookie(response);

  expect((await read(here.cookie, TIMELINE_PATH)).status).toBe(401);
  expect(await listed(elsewhere.cookie)).toEqual([first.id]);

  for (const cookie of [here.cookie, undefined]) {
    const again = await signOut(cookie);
    expect(again.status).toBe(200);
    clearsCookie(again);
  }
  const forged = elsewhere.cookie.replace(/[^.]+$/, 'A'.repeat(43));
  await signOut(forged);
  expect(await listed(elsewhere.cookie)).toEqual([first.id]);
});

test('Sign out sits behind the Same-origin guard, geo-restriction and POST', async () => {
  const { cookie } = await signIn();
  const request = (init: Parameters<typeof contractRequest>[2]) =>
    api().fetch(
      contractRequest(
        AUTH_PATHS.signOut,
        {},
        { ...init, headers: withHeaders(ownerHeaders(cookie), init?.headers) },
      ),
    );
  expect(
    (await request({ headers: { 'Sec-Fetch-Site': 'cross-site' } })).status,
  ).toBe(403);
  expect(
    (await request({ headers: { 'Content-Type': 'text/plain' } })).status,
  ).toBe(415);
  expect((await request({ country: 'FR' })).status).toBe(403);
  expect((await request({ method: 'GET' })).status).toBe(405);
  expect((await read(cookie, TIMELINE_PATH)).status).toBe(200);
});

function backgroundSave(cookie: string, body: Record<string, unknown>) {
  return api().fetch(
    contractRequest(`${TIMELINE_VERSIONS_PATH}?background=1`, body, {
      headers: ownerHeaders(cookie),
    }),
  );
}

test('a background save retry commits its version without keeping the session active', async () => {
  const { cookie } = await signIn();
  const [name] = timelines.names();
  now = START + 70 * MINUTE_MS;
  const retried = await backgroundSave(cookie, {
    saveId: 'save-1',
    resume: RESUME,
  });
  expect(retried.status).toBe(201);
  const savedVersion = await latestOf(retried);
  expect(timelines.alarmAt(name)).toBe(START + 80 * MINUTE_MS);
  now = START + 80 * MINUTE_MS;
  expect((await read(cookie, TIMELINE_PATH)).status).toBe(401);
  expect(
    (await backgroundSave(cookie, { saveId: 'save-1', resume: RESUME })).status,
  ).toBe(401);

  now = START + 70 * MINUTE_MS + 180 * DAY_MS - 1;
  expect((await signIn()).body.latest).toEqual(savedVersion);
});

test('the alarm follows the earliest of the challenge, session and timeline expiries', async () => {
  const { cookie } = await signIn();
  await saved(cookie, { saveId: 'save-1', resume: RESUME });
  const [name] = timelines.names();
  expect(timelines.alarmAt(name)).toBe(START + 80 * MINUTE_MS);

  now = START + 10 * MINUTE_MS;
  await requestCode();
  expect(timelines.alarmAt(name)).toBe(START + 25 * MINUTE_MS);

  now = START + 25 * MINUTE_MS;
  await timelines.runAlarm(name);
  expect(Object.keys(timelines.stored(name))).not.toContain('challenge');
  expect(timelines.alarmAt(name)).toBe(START + 80 * MINUTE_MS);

  now = START + 80 * MINUTE_MS;
  await timelines.runAlarm(name);
  expect(
    Object.keys(timelines.stored(name)).filter((key) =>
      key.startsWith('session:'),
    ),
  ).toEqual([]);
  expect(timelines.alarmAt(name)).toBe(START + DAY_MS);
  now = START + DAY_MS;
  await timelines.runAlarm(name);
  expect(timelines.alarmAt(name)).toBe(START + 180 * DAY_MS);
  expect((await read(cookie, TIMELINE_PATH)).status).toBe(401);
});

test("a tab still bound to the previous owner neither reads, saves to, deletes nor signs out the browser's new owner", async () => {
  const ada = await signIn();
  const grace = await signIn('grace@example.com');
  const graceVersion = await saved(grace.cookie, {
    saveId: 'grace-1',
    resume: RESUME,
  });
  const staleTab = {
    Cookie: grace.cookie,
    [OWNER_HEADER]: ownerTags.get(ada.cookie)!,
  };
  const attempts = [
    contractRequest(TIMELINE_PATH, undefined, {
      method: 'GET',
      headers: staleTab,
    }),
    contractRequest(timelineVersionPath(graceVersion.id), undefined, {
      method: 'GET',
      headers: staleTab,
    }),
    contractRequest(
      TIMELINE_VERSIONS_PATH,
      { saveId: 'ada-1', resume: REWRITTEN },
      { headers: staleTab },
    ),
    contractRequest(
      `${timelineVersionPath(graceVersion.id)}?baseVersionId=${graceVersion.id}`,
      undefined,
      { method: 'DELETE', headers: staleTab },
    ),
    contractRequest(TIMELINE_PATH, undefined, {
      method: 'DELETE',
      headers: staleTab,
    }),
  ];
  for (const attempt of attempts) {
    const response = await api().fetch(attempt);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: expect.any(String),
      code: 'owner-changed',
    });
    expect(response.headers.get('Set-Cookie')).toBeNull();
  }

  const signedOut = await api().fetch(
    contractRequest(AUTH_PATHS.signOut, {}, { headers: staleTab }),
  );
  expect(signedOut.status).toBe(200);
  expect(signedOut.headers.get('Set-Cookie')).toBeNull();

  expect(await listed(grace.cookie)).toEqual([graceVersion.id]);
});

test('an owner request without the owner tag its sign-in returned is refused', async () => {
  const { cookie } = await signIn();
  const response = await api().fetch(
    contractRequest(TIMELINE_PATH, undefined, {
      method: 'GET',
      headers: { Cookie: cookie },
    }),
  );
  expect(response.status).toBe(401);
  expect(((await response.json()) as { code?: string }).code).toBe(
    'owner-changed',
  );
});

test('every session of one owner shares an owner tag that reveals neither the Sign-in email nor the Owner key', async () => {
  const first = await signIn();
  const second = await signIn();
  const other = await signIn('grace@example.com');
  const tag = ownerTags.get(first.cookie)!;
  expect(ownerTags.get(second.cookie)).toBe(tag);
  expect(ownerTags.get(other.cookie)).not.toBe(tag);
  const [ownerKey] = first.cookie.split('=')[1].split('.');
  expect(tag).not.toBe(ownerKey);
  expect(tag).not.toContain(EMAIL);
  expect((await listed(first.cookie)).length).toBe(0);
});

test('an owner with no Resume version keeps the Sign-in email only while a session lasts', async () => {
  const { cookie } = await signIn();
  const [name] = timelines.names();
  expect(JSON.stringify(timelines.stored(name))).toContain(EMAIL);
  expect(timelines.alarmAt(name)).toBe(START + 80 * MINUTE_MS);

  now = START + 80 * MINUTE_MS;
  await timelines.runAlarm(name);
  expect(timelines.names()).toEqual([]);
  expect((await read(cookie, TIMELINE_PATH)).status).toBe(401);
  expect((await signIn()).body.latest).toBeNull();
});

test('signing out of the last session of an owner with no Resume version deletes the owner', async () => {
  const first = await signIn();
  const second = await signIn();
  await signOut(first.cookie);
  expect(timelines.names()).toHaveLength(1);
  expect((await read(second.cookie, TIMELINE_PATH)).status).toBe(200);
  await signOut(second.cookie);
  expect(timelines.names()).toEqual([]);
});

test('the retention period starts at the first saved Resume version, not at sign-in', async () => {
  const { cookie } = await signIn();
  const [name] = timelines.names();
  now = START + 60 * MINUTE_MS;
  await saved(cookie, { saveId: 'save-1', resume: RESUME });
  await signOut(cookie);
  now = START + 60 * MINUTE_MS + 180 * DAY_MS - 1;
  await timelines.runAlarm(name);
  expect(timelines.names()).toEqual([name]);
  now = START + 60 * MINUTE_MS + 180 * DAY_MS;
  await timelines.runAlarm(name);
  expect(timelines.names()).toEqual([]);
});
