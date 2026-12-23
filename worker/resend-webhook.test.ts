import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { RESEND_WEBHOOK_PATH } from '../shared/routes.ts';
import {
  createMemoryEmailSuppression,
  createMemoryResumeTimeline,
} from '../test/contract-request.ts';
import { requestUrl } from '../test/request-text.ts';
import { signSvix } from '../test/svix.ts';
import { emailHash } from './lib/hash.ts';
import { createApiRouter } from './router.ts';

const PEPPER = 'contract-test-pepper-0123456789abcdef';
const svixKey = (seed: string) =>
  `whsec_${Buffer.from(seed.padEnd(24, '.')).toString('base64')}`;
const SECRET = svixKey('contract-test-webhook');
const EMAIL = 'ada@example.com';
const OTHER_EMAIL = 'grace@example.com';
const START = Date.UTC(2026, 11, 20, 12);
const MINUTE_MS = 60_000;
const KIB = 1024;

let now = START;
let suppressions = createMemoryEmailSuppression(() => now);
let timelines = createTimelines();
let upstream: string[] = [];
let logged: ReturnType<typeof spyOn>[] = [];
const originalFetch = globalThis.fetch;

function createTimelines() {
  return createMemoryResumeTimeline({
    clock: () => now,
    pepper: PEPPER,
    retentionMs: () => 180 * 24 * 60 * MINUTE_MS,
  });
}

function api(overrides: Record<string, unknown> = {}) {
  return createApiRouter({
    ALLOWED_COUNTRIES: 'US',
    EMAIL_HASH_PEPPER: PEPPER,
    RESEND_WEBHOOK_SECRET: SECRET,
    EMAIL_SUPPRESSION: suppressions,
    RESUME_TIMELINE: timelines,
    ...overrides,
  });
}

beforeEach(() => {
  now = START;
  suppressions = createMemoryEmailSuppression(() => now);
  timelines = createTimelines();
  upstream = [];
  spyOn(Date, 'now').mockImplementation(() => now);
  logged = [
    spyOn(console, 'log').mockImplementation(() => {}),
    spyOn(console, 'error').mockImplementation(() => {}),
    spyOn(console, 'warn').mockImplementation(() => {}),
  ];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    upstream = [...upstream, requestUrl(input)];
    return Response.json({});
  }) as unknown as typeof fetch;
});

afterEach(() => {
  mock.restore();
  globalThis.fetch = originalFetch;
});

function sign(
  body: string,
  { id = 'msg_contract', timestamp = Math.floor(now / 1000), secret = SECRET },
) {
  return signSvix(body, { id, timestamp, secret });
}

function deliver(
  event: unknown,
  {
    id = 'msg_contract',
    timestamp = Math.floor(now / 1000),
    signature,
    headers = {},
    router = api(),
  }: {
    id?: string;
    timestamp?: number | string;
    signature?: string;
    headers?: Record<string, string>;
    router?: ReturnType<typeof api>;
  } = {},
) {
  const body = typeof event === 'string' ? event : JSON.stringify(event);
  const sent = new Headers({
    'Content-Type': 'application/json',
    'svix-id': id,
    'svix-timestamp': String(timestamp),
    'svix-signature':
      signature ?? sign(body, { id, timestamp: Number(timestamp) }),
    ...headers,
  });
  for (const [name, value] of Object.entries(headers))
    if (value === '') sent.delete(name);
  return router.fetch(
    new Request(`https://scc.example${RESEND_WEBHOOK_PATH}`, {
      method: 'POST',
      headers: sent,
      body,
    }),
  );
}

const bounced = (
  to: string[],
  type: 'Permanent' | 'Transient' | 'Undetermined' = 'Permanent',
) => ({
  type: 'email.bounced',
  created_at: '2026-12-20T12:00:00.000Z',
  data: {
    email_id: '56761188-7520-42d8-8898-ff6fc54ce618',
    from: 'SCC Resume Builder <login@auth.avocadotechgroup.com>',
    to,
    subject: 'Your SCC verification code',
    bounce: {
      message: `The recipient's mail server permanently rejected ${to[0]}.`,
      subType: type === 'Permanent' ? 'Suppressed' : 'General',
      type,
    },
  },
});

const complained = (to: string[]) => ({
  type: 'email.complained',
  created_at: '2026-12-20T12:00:00.000Z',
  data: {
    email_id: '56761188-7520-42d8-8898-ff6fc54ce618',
    from: 'SCC Resume Builder <login@auth.avocadotechgroup.com>',
    to,
    subject: 'Your SCC verification code',
  },
});

const suppressionKey = (email: string) =>
  emailHash(PEPPER, 'suppression', email);

function everythingKept() {
  return JSON.stringify({
    logs: logged.flatMap((spy) => spy.mock.calls),
    names: suppressions.names(),
    stored: suppressions.names().map((name) => suppressions.stored(name)),
  });
}

test('a permanent bounce suppresses every recipient under its hash, with no raw email stored or logged', async () => {
  const response = await deliver(bounced([EMAIL, ' Grace@Example.com ']));

  expect(response.status).toBe(200);
  expect(suppressions.names().sort()).toEqual(
    [await suppressionKey(EMAIL), await suppressionKey(OTHER_EMAIL)].sort(),
  );
  expect(suppressions.stored(await suppressionKey(EMAIL))).toEqual({
    suppression: { reason: 'hard_bounce', suppressedAt: START },
  });
  const kept = everythingKept().toLowerCase();
  expect(kept).not.toContain('ada@');
  expect(kept).not.toContain('grace@');
  expect(kept).not.toContain('example.com');
  expect(kept).not.toContain('permanently rejected');
});

test('a spam complaint suppresses the recipient as a complaint', async () => {
  const response = await deliver(complained([EMAIL]));

  expect(response.status).toBe(200);
  expect(suppressions.stored(await suppressionKey(EMAIL))).toEqual({
    suppression: { reason: 'complaint', suppressedAt: START },
  });
});

test('a redelivered event keeps the first suppression', async () => {
  await deliver(bounced([EMAIL]));
  now += 10 * MINUTE_MS;
  const response = await deliver(complained([EMAIL]));

  expect(response.status).toBe(200);
  expect(suppressions.stored(await suppressionKey(EMAIL))).toEqual({
    suppression: { reason: 'hard_bounce', suppressedAt: START },
  });
});

test('the suppression key is separate from the Owner key and the rate key', async () => {
  await deliver(bounced([EMAIL]));

  expect(suppressions.names()).not.toContain(
    await emailHash(PEPPER, 'timeline', EMAIL),
  );
  expect(suppressions.names()).not.toContain(
    await emailHash(PEPPER, 'rate', EMAIL),
  );
});

test.each([
  ['a transient bounce', bounced([EMAIL], 'Transient')],
  ['an undetermined bounce', bounced([EMAIL], 'Undetermined')],
  [
    'a bounce without a bounce type',
    { ...complained([EMAIL]), type: 'email.bounced' },
  ],
  ['a delivery', { ...complained([EMAIL]), type: 'email.delivered' }],
  [
    'a delivery delay',
    { ...complained([EMAIL]), type: 'email.delivery_delayed' },
  ],
  ['a contact event', { type: 'contact.created', data: { email: EMAIL } }],
  ['a payload that is not an event', ['email.complained', EMAIL]],
  ['a body that is not JSON', `email.complained ${EMAIL}`],
])('%s is acknowledged without suppressing anyone', async (_case, event) => {
  const response = await deliver(event);

  expect(response.status).toBe(200);
  expect(suppressions.names()).toEqual([]);
  expect(everythingKept()).not.toContain('example.com');
});

test('a body changed after signing is refused', async () => {
  const body = JSON.stringify(complained([EMAIL]));
  const response = await deliver(`${body} `, { signature: sign(body, {}) });

  expect(response.status).toBe(401);
  expect(suppressions.names()).toEqual([]);
});

test('one matching signature among several is enough', async () => {
  const body = JSON.stringify(complained([EMAIL]));
  const response = await deliver(body, {
    signature: `v1,${'A'.repeat(43)}= v2,ignored ${sign(body, {})}`,
  });

  expect(response.status).toBe(200);
  expect(suppressions.names()).toHaveLength(1);
});

test('a valid signature among 8 entries or at length 1024 is accepted', async () => {
  const body = JSON.stringify(complained([EMAIL]));
  const valid = sign(body, {});
  const eightEntries = [
    ...Array.from({ length: 7 }, () => `v1,${'A'.repeat(43)}=`),
    valid,
  ].join(' ');
  expect(eightEntries.split(' ')).toHaveLength(8);
  expect((await deliver(body, { signature: eightEntries })).status).toBe(200);
  expect(suppressions.names()).toHaveLength(1);

  suppressions = createMemoryEmailSuppression(() => now);
  const padded1024 = `v2,${'x'.repeat(1024 - valid.length - ' v2,'.length)} ${valid}`;
  expect(padded1024.length).toBe(1024);
  expect((await deliver(body, { signature: padded1024 })).status).toBe(200);
  expect(suppressions.names()).toHaveLength(1);
});

test.each([
  [
    'a signature header longer than 1024 characters',
    (valid: string) =>
      `${valid} v2,${'x'.repeat(1025 - valid.length - ' v2,'.length)}`,
  ],
  [
    '9 space-separated signature entries with valid first',
    (valid: string) =>
      [valid, ...Array.from({ length: 8 }, () => `v1,${'A'.repeat(43)}=`)].join(
        ' ',
      ),
  ],
  [
    '9 space-separated signature entries with valid last',
    (valid: string) =>
      [...Array.from({ length: 8 }, () => `v1,${'A'.repeat(43)}=`), valid].join(
        ' ',
      ),
  ],
])(
  '%s is rejected with 401 without suppressing anyone',
  async (_case, build) => {
    const body = JSON.stringify(complained([EMAIL]));
    const response = await deliver(body, { signature: build(sign(body, {})) });

    expect(response.status).toBe(401);
    expect(suppressions.names()).toEqual([]);
    expect(everythingKept()).not.toContain('example.com');
  },
);

test.each([
  [
    'a signature made with another secret',
    () => ({
      signature: sign(JSON.stringify(complained([EMAIL])), {
        secret: svixKey('another-endpoint'),
      }),
    }),
  ],
  [
    'a signature for another message id',
    () => ({
      signature: sign(JSON.stringify(complained([EMAIL])), { id: 'msg_other' }),
    }),
  ],
  [
    'a signature for another timestamp',
    () => ({
      signature: sign(JSON.stringify(complained([EMAIL])), {
        timestamp: Math.floor(now / 1000) - 1,
      }),
    }),
  ],
  ['a signature that is not base64', () => ({ signature: 'v1,not base64!' })],
  [
    'an unversioned signature',
    () => ({
      signature: sign(JSON.stringify(complained([EMAIL])), {}).slice(3),
    }),
  ],
  ['no signature', () => ({ headers: { 'svix-signature': '' } })],
  ['no message id', () => ({ headers: { 'svix-id': '' } })],
  ['no timestamp', () => ({ headers: { 'svix-timestamp': '' } })],
  ['a timestamp that is not a number', () => ({ timestamp: 'yesterday' })],
  [
    'a timestamp more than five minutes old',
    () => ({
      timestamp: Math.floor(now / 1000) - 5 * 60 - 1,
    }),
  ],
  [
    'a timestamp more than five minutes ahead',
    () => ({
      timestamp: Math.floor(now / 1000) + 5 * 60 + 1,
    }),
  ],
])('%s is refused before the payload is read', async (_case, options) => {
  const response = await deliver(complained([EMAIL]), options());

  expect(response.status).toBe(401);
  expect(suppressions.names()).toEqual([]);
  expect(everythingKept()).not.toContain('example.com');
});

test.each([
  ['five minutes old', -5 * 60],
  ['five minutes ahead', 5 * 60],
])('a signed event exactly %s is accepted', async (_case, offset) => {
  const response = await deliver(complained([EMAIL]), {
    timestamp: Math.floor(now / 1000) + offset,
  });

  expect(response.status).toBe(200);
  expect(suppressions.names()).toHaveLength(1);
});

test('the webhook answers Resend from any site, any country and any network', async () => {
  const response = await deliver(complained([EMAIL]), {
    headers: { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://resend.com' },
  });

  expect(response.status).toBe(200);
  expect(suppressions.names()).toHaveLength(1);
});

test('the webhook works without the geo-restriction being configured', async () => {
  const response = await deliver(complained([EMAIL]), {
    router: api({ ALLOWED_COUNTRIES: undefined }),
  });

  expect(response.status).toBe(200);
});

test('only POST is allowed', async () => {
  const response = await api().fetch(
    new Request(`https://scc.example${RESEND_WEBHOOK_PATH}`),
  );

  expect(response.status).toBe(405);
  expect(response.headers.get('Allow')).toBe('POST');
});

function padded(bytes: number) {
  const event = { ...complained([EMAIL]), padding: '' };
  const base = new TextEncoder().encode(JSON.stringify(event)).byteLength;
  return JSON.stringify({ ...event, padding: 'x'.repeat(bytes - base) });
}

test('a signed body of exactly 64 KiB is processed', async () => {
  const body = padded(64 * KIB);
  expect(new TextEncoder().encode(body).byteLength).toBe(65_536);

  const response = await deliver(body);

  expect(response.status).toBe(200);
  expect(suppressions.names()).toHaveLength(1);
});

test('a body one byte over 64 KiB is refused, even when correctly signed', async () => {
  const response = await deliver(padded(64 * KIB + 1));

  expect(response.status).toBe(413);
  expect(suppressions.names()).toEqual([]);
});

test('an over-long body with no declared length is cut off at 64 KiB', async () => {
  const body = padded(64 * KIB + 1);
  let pulled = 0;
  const bytes = new TextEncoder().encode(body);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = bytes.subarray(pulled, pulled + 16 * KIB);
      pulled += chunk.byteLength;
      if (chunk.byteLength === 0) controller.close();
      else controller.enqueue(chunk);
    },
  });
  const response = await api().fetch(
    new Request(`https://scc.example${RESEND_WEBHOOK_PATH}`, {
      method: 'POST',
      headers: {
        'svix-id': 'msg_contract',
        'svix-timestamp': String(Math.floor(now / 1000)),
        'svix-signature': sign(body, {}),
      },
      body: stream,
      duplex: 'half',
    } as RequestInit),
  );

  expect(response.status).toBe(413);
  expect(suppressions.names()).toEqual([]);
});

test('an Email suppression outage answers 500 so Resend redelivers', async () => {
  suppressions.failWith(new Error(`storage unavailable for ${EMAIL}`));

  const response = await deliver(bounced([EMAIL]));

  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain('example.com');
  expect(everythingKept()).not.toContain('example.com');

  suppressions.failWith(undefined);
  expect((await deliver(bounced([EMAIL]))).status).toBe(200);
  expect(suppressions.names()).toHaveLength(1);
});

test('a missing Email suppression binding answers 500', async () => {
  const response = await deliver(bounced([EMAIL]), {
    router: api({ EMAIL_SUPPRESSION: undefined }),
  });

  expect(response.status).toBe(500);
});

test.each([
  ['no webhook secret', { RESEND_WEBHOOK_SECRET: undefined }],
  [
    'a webhook secret that is not a Svix secret',
    { RESEND_WEBHOOK_SECRET: 'secret' },
  ],
  ['no pepper', { EMAIL_HASH_PEPPER: undefined }],
])('with %s nothing is accepted', async (_case, overrides) => {
  const response = await deliver(bounced([EMAIL]), { router: api(overrides) });

  expect(response.status).toBe(500);
  expect(suppressions.names()).toEqual([]);
});

test('the webhook never touches a Resume timeline or the network', async () => {
  const ownerKey = await emailHash(PEPPER, 'timeline', EMAIL);
  await timelines.getByName(ownerKey).requestCode();
  const before = JSON.stringify(timelines.stored(ownerKey));

  await deliver(bounced([EMAIL]));
  await deliver(complained([EMAIL]));

  expect(timelines.names()).toEqual([ownerKey]);
  expect(JSON.stringify(timelines.stored(ownerKey))).toBe(before);
  expect(upstream).toEqual([]);
});

test.each([
  [
    'bounce',
    (recipients: string[]) => bounced(recipients),
    'hard_bounce',
    51,
    1,
  ],
  [
    'complaint',
    (recipients: string[]) => complained(recipients),
    'complaint',
    52,
    2,
  ],
])(
  'a %s event with more than 50 recipients suppresses the first 50 and logs truncation',
  async (_kind, build, reason, count, truncated) => {
    const addresses = Array.from(
      { length: count },
      (_, index) => `owner-${index}@example.com`,
    );
    const response = await deliver(build(addresses));

    expect(response.status).toBe(200);
    const expected = await Promise.all(
      addresses.slice(0, 50).map(suppressionKey),
    );
    expect(suppressions.names().sort()).toEqual(expected.sort());
    expect(suppressions.names()).not.toContain(
      await suppressionKey(addresses[50]),
    );
    const logs = logged.flatMap((spy) => spy.mock.calls).flat();
    expect(logs).toContainEqual(
      expect.objectContaining({
        category: 'email_suppressed',
        reason,
        recipients: 50,
        truncated,
      }),
    );
    expect(everythingKept().toLowerCase()).not.toContain('example.com');
  },
);

test('a recipient with a display name is suppressed under its bare address, and an unparsable one is only counted', async () => {
  const response = await deliver(
    bounced([
      'Ada Lovelace <Ada@Example.com>',
      '"Grace" <grace@example.com>',
      'not an address',
    ]),
  );

  expect(response.status).toBe(200);
  expect(suppressions.names().sort()).toEqual(
    [await suppressionKey(EMAIL), await suppressionKey(OTHER_EMAIL)].sort(),
  );
  const logs = logged.flatMap((spy) => spy.mock.calls).flat();
  expect(logs).toContainEqual(
    expect.objectContaining({
      category: 'email_suppressed',
      recipients: 2,
      unparsable: 1,
    }),
  );
  const kept = everythingKept().toLowerCase();
  expect(kept).not.toContain('example.com');
  expect(kept).not.toContain('not an address');
});
