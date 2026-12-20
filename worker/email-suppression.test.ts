import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { AUTH_PATHS } from '../shared/routes.ts';
import { CHALLENGE_HEADER } from '../shared/visitor.ts';
import {
  contractRequest,
  createMemoryEmailBudget,
  createMemoryEmailSuppression,
  createMemoryResumeTimeline,
} from '../test/contract-request.ts';
import type { SuppressionReason } from './lib/email-suppression.ts';
import { emailHash } from './lib/hash.ts';
import { createApiRouter } from './router.ts';

const PEPPER = 'contract-test-pepper-0123456789abcdef';
const EMAIL = 'ada@example.com';
const IP = '192.0.2.1';
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const START = Date.UTC(2026, 11, 20, 12);
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RESEND = 'https://api.resend.com/emails';

let now = START;
let timelines = createTimelines();
let budget = createMemoryEmailBudget(() => now);
let suppressions = createMemoryEmailSuppression(() => now);
let upstream: string[] = [];
let logged: ReturnType<typeof spyOn>[] = [];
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
    EMAIL_HASH_PEPPER: PEPPER,
    RESEND_API_KEY: 're_contract_key',
    TURNSTILE_SITE_KEY: 'public',
    TURNSTILE_SECRET_KEY: 'private',
    RESUME_TIMELINE: timelines,
    REQUEST_BUDGET: budget,
    EMAIL_SUPPRESSION: suppressions,
    ...overrides,
  });
}

beforeEach(() => {
  now = START;
  timelines = createTimelines();
  budget = createMemoryEmailBudget(() => now);
  suppressions = createMemoryEmailSuppression(() => now);
  upstream = [];
  logged = [
    spyOn(console, 'log').mockImplementation(() => {}),
    spyOn(console, 'error').mockImplementation(() => {}),
  ];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    upstream = [...upstream, url];
    if (url === SITEVERIFY)
      return Response.json({
        success: String(init?.body).includes('response=proof'),
        hostname: 'scc.example',
        action: 'email-code',
      });
    expect(url).toBe(RESEND);
    return Response.json({ id: 'email-1' });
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

async function suppress(
  email = EMAIL,
  reason: SuppressionReason = 'hard_bounce',
) {
  await suppressions
    .getByName(await emailHash(PEPPER, 'suppression', email))
    .suppress(reason);
}

const sends = () => upstream.filter((url) => url === RESEND).length;
const code = async (response: Response) =>
  ((await response.json()) as { code?: string }).code;
const address = (index: number) => `owner-${index}@example.com`;

test('a suppressed Sign-in email is refused without a challenge, a send or a daily unit', async () => {
  await suppress();
  const capped = api({ EMAIL_DAILY_LIMIT: '1' });

  const response = await requestCode({ router: capped });

  expect(response.status).toBe(422);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('Retry-After')).toBeNull();
  expect(await response.json()).toEqual({
    error: 'Verification codes cannot be sent to this email',
    code: 'suppressed',
  });
  expect(sends()).toBe(0);
  expect(timelines.names()).toEqual([]);
  // The day's single unit is still there for someone else.
  expect(
    (await requestCode({ email: address(1), router: capped })).status,
  ).toBe(200);
});

test('the refusal is the same for a bounce and a complaint, with or without a Resume timeline', async () => {
  // This address already owns a challenge-bearing Resume timeline object.
  expect((await requestCode({ email: address(1) })).status).toBe(200);
  await suppress(address(1), 'complaint');
  await suppress(address(2), 'hard_bounce');
  now += 2 * MINUTE_MS;

  const complaint = await requestCode({ email: address(1) });
  const bounce = await requestCode({ email: address(2) });

  expect(complaint.status).toBe(bounce.status);
  expect([...complaint.headers]).toEqual([...bounce.headers]);
  expect(await complaint.text()).toBe(await bounce.text());
});

test('addresses that are not suppressed still get their code, and asking stores nothing', async () => {
  await suppress(address(1));

  expect((await requestCode()).status).toBe(200);

  expect(sends()).toBe(1);
  expect(suppressions.names()).toHaveLength(1);
});

test('the suppression check comes after Turnstile and the rate limits', async () => {
  expect((await requestCode()).status).toBe(200);
  await suppress();

  // No token: challenged before anyone learns the address is suppressed.
  const unchecked = await requestCode({ token: '' });
  expect(unchecked.status).toBe(401);
  // Still inside the 60-second wait: the limit answers first.
  expect(await code(await requestCode())).toBe('cooldown');

  now += MINUTE_MS;
  expect(await code(await requestCode())).toBe('suppressed');
  expect(sends()).toBe(1);
});

test('a suppressed refusal costs the address nothing, so it never turns into a wait', async () => {
  await suppress();

  for (let attempt = 0; attempt < 12; attempt++)
    expect(await code(await requestCode({ ip: `198.51.100.${attempt}` }))).toBe(
      'suppressed',
    );
});

test('suppressed requests still count against the network', async () => {
  for (let index = 0; index < 10; index++) {
    await suppress(address(index));
    expect(await code(await requestCode({ email: address(index) }))).toBe(
      'suppressed',
    );
  }

  expect(await code(await requestCode({ email: address(10) }))).toBe('busy');
  expect(sends()).toBe(0);
});

test('an Email suppression that cannot be reached fails closed, and gives the address its turn back', async () => {
  suppressions.failWith(new Error(`storage unavailable for ${EMAIL}`));

  const response = await requestCode();

  expect(response.status).toBe(500);
  expect(sends()).toBe(0);
  expect(timelines.names()).toEqual([]);
  expect(JSON.stringify(logged.flatMap((spy) => spy.mock.calls))).not.toContain(
    'example.com',
  );

  suppressions.failWith(undefined);
  expect((await requestCode()).status).toBe(200);
});

test('without the Email suppression binding no code is sent', async () => {
  const response = await requestCode({
    router: api({ EMAIL_SUPPRESSION: undefined }),
  });

  expect(response.status).toBe(500);
  expect(sends()).toBe(0);
});

test('a suppressed refusal is logged without the Sign-in email or the reason', async () => {
  await suppress(EMAIL, 'complaint');
  await requestCode();

  expect(logged[0]).toHaveBeenCalledWith({
    category: 'email_suppressed_refused',
    route: '/api/auth/request-code',
  });
  const text = JSON.stringify(logged.flatMap((spy) => spy.mock.calls));
  expect(text).not.toContain('ada');
  expect(text).not.toContain('complaint');
});
