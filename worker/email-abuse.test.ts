import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { AUTH_PATHS } from '../shared/routes.ts';
import { CHALLENGE_HEADER } from '../shared/visitor.ts';
import {
  historyFlags,
  contractRequest,
  createMemoryEmailBudget,
  createMemoryEmailSuppression,
  createMemoryResumeTimeline,
} from '../test/contract-request.ts';
import { requestBodyText, requestUrl } from '../test/request-text.ts';
import { createApiRouter } from './router.ts';

const PEPPER = 'contract-test-pepper-0123456789abcdef';
const EMAIL = 'ada@example.com';
const IP = '192.0.2.1';
const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const START = Date.UTC(2026, 11, 20, 12);
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RESEND = 'https://api.resend.com/emails';

type Reply = () => Response | Promise<Response>;

let now = START;
let timelines = createTimelines();
let budget = createMemoryEmailBudget(() => now);
let upstream: string[] = [];
let emails: Record<string, unknown>[] = [];
let resendReplies: Reply[] = [];
let siteverify: Reply | undefined;
const originalFetch = globalThis.fetch;

function createTimelines() {
  return createMemoryResumeTimeline({
    clock: () => now,
    pepper: PEPPER,
    retentionMs: () => 180 * DAY_MS,
  });
}

function api(overrides: Record<string, unknown> = {}) {
  return createApiRouter({
    ALLOWED_COUNTRIES: 'US',
    FLAGS: historyFlags,
    EMAIL_HASH_PEPPER: PEPPER,
    RESEND_API_KEY: 're_contract_key',
    TURNSTILE_SITE_KEY: 'public',
    TURNSTILE_SECRET_KEY: 'private',
    RESUME_TIMELINE: timelines,
    REQUEST_BUDGET: budget,
    EMAIL_SUPPRESSION: createMemoryEmailSuppression(),
    ...overrides,
  });
}

beforeEach(() => {
  now = START;
  timelines = createTimelines();
  budget = createMemoryEmailBudget(() => now);
  upstream = [];
  emails = [];
  resendReplies = [];
  siteverify = undefined;
  spyOn(console, 'log').mockImplementation(() => {});
  spyOn(console, 'error').mockImplementation(() => {});
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    upstream = [...upstream, url];
    if (url === SITEVERIFY) {
      if (siteverify) return siteverify();
      const form = init?.body as URLSearchParams;
      expect(form.get('secret')).toBe('private');
      const token = form.get('response');
      return Response.json({
        success: token !== 'invalid',
        hostname: token === 'wrong-host' ? 'other.example' : 'scc.example',
        action: token === 'suggestions-token' ? 'suggestions' : 'email-code',
      });
    }
    expect(url).toBe(RESEND);
    emails = [...emails, JSON.parse(requestBodyText(init?.body))];
    const reply = resendReplies.shift();
    return reply ? reply() : Response.json({ id: 'email-1' });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  mock.restore();
  globalThis.fetch = originalFetch;
});

function requestCode({
  email = EMAIL,
  ip = IP,
  token = 'proof',
  router = api(),
}: {
  email?: string;
  ip?: string;
  token?: string;
  router?: ReturnType<typeof api>;
} = {}) {
  return router.fetch(
    contractRequest(
      AUTH_PATHS.requestCode,
      { email },
      { headers: { 'CF-Connecting-IP': ip, [CHALLENGE_HEADER]: token } },
    ),
  );
}

function verifyCode(ip = IP, challengeId = 'challenge', code = '000000') {
  return api().fetch(
    contractRequest(
      AUTH_PATHS.verifyCode,
      { email: EMAIL, challengeId, code },
      { headers: { 'CF-Connecting-IP': ip } },
    ),
  );
}

async function refusal(response: Response) {
  const body = (await response.json()) as { error: string; code?: string };
  return {
    status: response.status,
    code: body.code,
    retryAfter: response.headers.get('Retry-After'),
    text: JSON.stringify(body),
  };
}

const address = (index: number) => `owner-${index}@example.com`;
const resendStatus = (status: number) => () =>
  Response.json({ name: 'provider_detail' }, { status });

test('a code request without a fresh email-code Turnstile token is challenged and nothing is counted or sent', async () => {
  for (const token of ['', 'invalid', 'wrong-host', 'suggestions-token']) {
    const response = await requestCode({ token });
    expect(response.status).toBe(401);
    expect(response.headers.get(CHALLENGE_HEADER)).toBe('public');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  }
  expect(emails).toEqual([]);
  expect(budget.names()).toEqual([]);
  expect(timelines.names()).toEqual([]);

  expect((await requestCode()).status).toBe(200);
  expect(emails).toHaveLength(1);
});

test('every code request spends its own Turnstile token', async () => {
  await requestCode({ email: address(1) });
  await requestCode({ email: address(2) });
  expect(upstream).toEqual([SITEVERIFY, RESEND, SITEVERIFY, RESEND]);
});

test.each([
  ['answers 500', () => new Response('down', { status: 500 })],
  [
    'cannot be reached',
    () => {
      throw new TypeError('connection refused');
    },
  ],
])(
  'a code request fails closed when Turnstile %s',
  async (_name, outage: Reply) => {
    siteverify = outage;
    const response = await requestCode();
    expect(await refusal(response)).toMatchObject({
      status: 503,
      code: 'check-unavailable',
    });
    expect(emails).toEqual([]);
    expect(budget.names()).toEqual([]);
    expect(timelines.names()).toEqual([]);
  },
);

test('a code request fails closed when Turnstile is not configured', async () => {
  const response = await requestCode({
    router: api({ TURNSTILE_SECRET_KEY: undefined }),
  });
  expect(response.status).toBe(503);
  expect(emails).toEqual([]);
});

test('a stubbed model does not skip Turnstile for codes sent through a real email provider', async () => {
  const stubbedModel = {
    OPENAI_BASE_URL: 'http://127.0.0.1:8788/v1',
    OPENAI_API_KEY: 'flow-stub',
  };
  for (const overrides of [
    stubbedModel,
    { ...stubbedModel, RESEND_BASE_URL: 'http://127.0.0.1:8788' },
    { ...stubbedModel, RESEND_API_KEY: 'flow-stub' },
  ]) {
    const response = await requestCode({ token: '', router: api(overrides) });
    expect(response.status).toBe(401);
  }
  expect(emails).toEqual([]);
});

test('checks run in order: email, then Turnstile, then limits, then the daily cap and the send', async () => {
  const invalid = await requestCode({ email: 'ada at example', token: '' });
  expect(invalid.status).toBe(400);
  expect(upstream).toEqual([]);

  expect((await requestCode()).status).toBe(200);
  expect((await requestCode({ token: '' })).status).toBe(401);
  expect((await refusal(await requestCode())).code).toBe('cooldown');

  const capped = api({ EMAIL_DAILY_LIMIT: '1' });
  expect((await refusal(await requestCode({ router: capped }))).code).toBe(
    'cooldown',
  );
  expect(
    (await refusal(await requestCode({ email: address(1), router: capped })))
      .code,
  ).toBe('busy');
  expect(emails).toHaveLength(1);
});

test('one Sign-in email waits 60 seconds between codes, and cancelling does not reset the wait', async () => {
  const first = await requestCode();
  const { challengeId } = (await first.json()) as { challengeId: string };
  now += 18 * SECOND_MS;
  expect(await refusal(await requestCode())).toMatchObject({
    status: 429,
    code: 'cooldown',
    retryAfter: '42',
  });

  const cancelled = await api().fetch(
    contractRequest(AUTH_PATHS.cancelCode, { email: EMAIL, challengeId }),
  );
  expect(cancelled.status).toBe(200);
  expect(timelines.names()).toEqual([]);
  expect(await refusal(await requestCode())).toMatchObject({
    code: 'cooldown',
    retryAfter: '42',
  });

  expect(
    (await refusal(await requestCode({ email: ' ADA@Example.com ' }))).code,
  ).toBe('cooldown');
  expect((await requestCode({ email: address(1) })).status).toBe(200);

  now += 42 * SECOND_MS;
  expect((await requestCode()).status).toBe(200);
  expect(emails).toHaveLength(3);
});

test('one Sign-in email gets five codes an hour', async () => {
  for (let sends = 0; sends < 5; sends++) {
    expect((await requestCode({ ip: `198.51.100.${sends}` })).status).toBe(200);
    now += MINUTE_MS;
  }
  const response = await requestCode({ ip: '198.51.100.9' });
  expect(await refusal(response)).toMatchObject({
    status: 429,
    code: 'address-limit',
    retryAfter: String(55 * 60),
  });
  expect(emails).toHaveLength(5);

  now += 55 * MINUTE_MS;
  expect((await requestCode()).status).toBe(200);
});

test('one Sign-in email gets ten codes in 24 hours', async () => {
  for (let sends = 0; sends < 10; sends++) {
    expect((await requestCode()).status).toBe(200);
    now += 61 * MINUTE_MS;
  }
  expect(await refusal(await requestCode())).toMatchObject({
    status: 429,
    code: 'address-limit',
    retryAfter: String(830 * 60),
  });
  now += 830 * MINUTE_MS;
  expect((await requestCode()).status).toBe(200);
  expect(emails).toHaveLength(11);
});

test('one network sends ten codes a minute, and other networks are unaffected', async () => {
  for (let sends = 0; sends < 10; sends++)
    expect((await requestCode({ email: address(sends) })).status).toBe(200);
  now += 15 * SECOND_MS;
  expect(
    await refusal(await requestCode({ email: address(10) })),
  ).toMatchObject({ status: 429, code: 'busy', retryAfter: '45' });
  expect(
    (await requestCode({ email: address(10), ip: '203.0.113.7' })).status,
  ).toBe(200);
  now += 45 * SECOND_MS;
  expect((await requestCode({ email: address(11) })).status).toBe(200);
  expect(emails).toHaveLength(12);
});

test('one network sends sixty codes an hour', async () => {
  for (let sends = 0; sends < 60; sends++) {
    expect((await requestCode({ email: address(sends) })).status).toBe(200);
    now += 10 * SECOND_MS;
  }
  expect(
    await refusal(await requestCode({ email: address(60) })),
  ).toMatchObject({ status: 429, code: 'busy', retryAfter: String(50 * 60) });
  now += 50 * MINUTE_MS;
  expect((await requestCode({ email: address(60) })).status).toBe(200);
});

test('one network submits thirty Verification codes in 15 minutes', async () => {
  for (let attempts = 0; attempts < 30; attempts++) {
    expect((await verifyCode()).status).toBe(410);
    now += 10 * SECOND_MS;
  }
  expect(await refusal(await verifyCode())).toMatchObject({
    status: 429,
    code: 'busy',
    retryAfter: String(10 * 60),
  });
  expect((await verifyCode('203.0.113.7')).status).toBe(410);
  now += 10 * MINUTE_MS;
  expect((await verifyCode()).status).toBe(410);
});

test('one network cancels thirty codes in 15 minutes, and a refused cancel never reaches a Resume timeline', async () => {
  const cancel = (ip = IP, email = EMAIL) =>
    api().fetch(
      contractRequest(
        AUTH_PATHS.cancelCode,
        { email, challengeId: crypto.randomUUID() },
        { headers: { 'CF-Connecting-IP': ip } },
      ),
    );
  for (let attempts = 0; attempts < 30; attempts++) {
    expect((await cancel(IP, address(attempts))).status).toBe(200);
    now += 10 * SECOND_MS;
  }
  const named = timelines.names().length;
  expect(await refusal(await cancel(IP, address(30)))).toMatchObject({
    status: 429,
    code: 'busy',
    retryAfter: String(10 * 60),
  });
  expect(timelines.names()).toHaveLength(named);
  expect((await cancel('203.0.113.7')).status).toBe(200);
  expect((await verifyCode()).status).toBe(410);
  now += 10 * MINUTE_MS;
  expect((await cancel()).status).toBe(200);
});

test('a refused Verification code submission is not checked against the code', async () => {
  for (let attempts = 0; attempts < 30; attempts++) await verifyCode();
  const sentCode = await requestCode();
  const { challengeId } = (await sentCode.json()) as { challengeId: string };
  const code = String(emails[0].text).match(/\b(\d{3}) (\d{3})\b/);
  if (!code) throw new Error('No Verification code in the email');
  const right = `${code[1]}${code[2]}`;
  expect((await verifyCode(IP, challengeId, right)).status).toBe(429);
  expect((await verifyCode('203.0.113.7', challengeId, right)).status).toBe(
    200,
  );
});

test('the global daily cap stops sends without revealing the quota, and costs the refused email nothing', async () => {
  const capped = api({ EMAIL_DAILY_LIMIT: '2' });
  for (let sends = 0; sends < 2; sends++)
    expect(
      (await requestCode({ email: address(sends), router: capped })).status,
    ).toBe(200);
  now += HOUR_MS;
  const response = await refusal(
    await requestCode({ ip: '203.0.113.7', router: capped }),
  );
  expect(response).toMatchObject({
    status: 429,
    code: 'busy',
    retryAfter: String(11 * 60 * 60),
  });
  expect(response.text).not.toMatch(/\b2\b|limit|quota|daily/i);
  expect(emails).toHaveLength(2);
  expect(timelines.names()).toHaveLength(2);

  expect((await requestCode({ ip: '203.0.113.7' })).status).toBe(200);

  now += 11 * HOUR_MS;
  expect(
    (await requestCode({ email: address(5), router: capped })).status,
  ).toBe(200);
});

test('the daily cap defaults to 100 sends', async () => {
  for (let sends = 0; sends < 100; sends++) {
    const response = await requestCode({
      email: address(sends),
      ip: `198.51.${Math.floor(sends / 10)}.1`,
    });
    expect(response.status).toBe(200);
  }
  expect((await refusal(await requestCode({ ip: '203.0.113.7' }))).code).toBe(
    'busy',
  );
  expect(emails).toHaveLength(100);
});

test.each([['0'], ['-5'], ['1.5'], ['many']])(
  'an EMAIL_DAILY_LIMIT of %p fails closed as a 500',
  async (limit) => {
    const response = await requestCode({
      router: api({ EMAIL_DAILY_LIMIT: limit }),
    });
    expect(response.status).toBe(500);
    expect(emails).toEqual([]);
  },
);

test.each([
  ['refuses the address', [resendStatus(422)], 400],
  ['fails twice', [resendStatus(500), resendStatus(500)], 502],
  ['is rate limited', [resendStatus(429)], 503],
])(
  'when Resend %s the cooldown, the per-address count and the daily unit are refunded',
  async (_name, replies, status) => {
    const capped = api({ EMAIL_DAILY_LIMIT: '1' });
    resendReplies = [...replies];
    expect((await requestCode({ router: capped })).status).toBe(status);
    expect((await requestCode({ router: capped })).status).toBe(200);
    expect(
      (await refusal(await requestCode({ email: address(1), router: capped })))
        .code,
    ).toBe('busy');
  },
);

test('failed sends are not counted against the Sign-in email', async () => {
  for (let failures = 0; failures < 5; failures++) {
    resendReplies = [resendStatus(422)];
    expect((await requestCode({ ip: `198.51.100.${failures}` })).status).toBe(
      400,
    );
  }
  expect((await requestCode()).status).toBe(200);
});

test('failed sends still count against the network', async () => {
  for (let failures = 0; failures < 10; failures++) {
    resendReplies = [resendStatus(422)];
    expect((await requestCode({ email: address(failures) })).status).toBe(400);
  }
  expect((await refusal(await requestCode({ email: address(10) }))).code).toBe(
    'busy',
  );
});

test('email counters hold no raw Sign-in email or IP address', async () => {
  await requestCode();
  await verifyCode();
  expect(budget.names()).toEqual(['email-code']);
  const stored = JSON.stringify(budget.stored('email-code'));
  expect(Object.keys(budget.stored('email-code')).length).toBeGreaterThan(2);
  expect(stored).not.toContain(EMAIL);
  expect(stored).not.toContain('ada');
  expect(stored).not.toContain(IP);
});

test('a RequestBudget that cannot be reached fails closed without sending', async () => {
  for (const REQUEST_BUDGET of [
    undefined,
    {
      getByName: () => {
        throw new Error('budget unavailable');
      },
    },
  ]) {
    expect(
      (await requestCode({ router: api({ REQUEST_BUDGET }) })).status,
    ).toBe(500);
    const verified = await api({ REQUEST_BUDGET }).fetch(
      contractRequest(AUTH_PATHS.verifyCode, {
        email: EMAIL,
        challengeId: 'challenge',
        code: '000000',
      }),
    );
    expect(verified.status).toBe(500);
  }
  expect(emails).toEqual([]);
});

test('rate-limit refusals are logged by scope without the Sign-in email', async () => {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  await requestCode();
  await requestCode();
  expect(log).toHaveBeenCalledWith({
    category: 'budget_rejected',
    route: '/api/auth/request-code',
    scope: 'cooldown',
    retryAfter: 60,
  });
  expect(JSON.stringify(log.mock.calls)).not.toContain('ada');
});

test('a failed send refunds its own spend, not a later send to the same Sign-in email', async () => {
  let rejectFirst: (response: Response) => void = () => {};
  resendReplies = [
    () =>
      new Promise<Response>((resolve) => {
        rejectFirst = resolve;
      }),
  ];
  const first = requestCode({ ip: '198.51.100.1' });
  while (emails.length === 0) await Bun.sleep(1);
  now += 61 * SECOND_MS;
  expect((await requestCode({ ip: '198.51.100.2' })).status).toBe(200);

  rejectFirst(resendStatus(422)());
  expect((await first).status).toBe(400);

  expect(
    await refusal(await requestCode({ ip: '198.51.100.3' })),
  ).toMatchObject({ status: 429, code: 'cooldown' });
});

test('a Resume timeline that cannot start a challenge refunds the Sign-in email and the daily cap', async () => {
  const broken = api({
    EMAIL_DAILY_LIMIT: '1',
    RESUME_TIMELINE: {
      getByName: () => ({
        requestCode: async () => {
          throw new Error('timeline unavailable');
        },
      }),
    },
  });
  expect((await requestCode({ router: broken })).status).toBe(500);
  expect(emails).toEqual([]);

  const capped = api({ EMAIL_DAILY_LIMIT: '1' });
  expect((await requestCode({ router: capped })).status).toBe(200);
  expect(emails).toHaveLength(1);
});

test('a configured resend cooldown replaces the 60-second wait', async () => {
  const quick = api({ RESEND_COOLDOWN_SECONDS: '5' });
  expect((await requestCode({ router: quick })).status).toBe(200);
  now += 3 * SECOND_MS;
  expect(await refusal(await requestCode({ router: quick }))).toMatchObject({
    status: 429,
    code: 'cooldown',
    retryAfter: '2',
  });
  now += 2 * SECOND_MS;
  expect((await requestCode({ router: quick })).status).toBe(200);
});

test.each([['0'], ['-5'], ['1.5'], ['soon']])(
  'a RESEND_COOLDOWN_SECONDS of %p fails closed as a 500',
  async (seconds) => {
    expect(
      (await requestCode({ router: api({ RESEND_COOLDOWN_SECONDS: seconds }) }))
        .status,
    ).toBe(500);
    expect(emails).toEqual([]);
  },
);
