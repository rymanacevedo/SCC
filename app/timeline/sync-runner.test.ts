import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  builderRequest,
  info,
  summary,
  summaryUser,
} from '../../test/builder-fixtures.ts';
import { requestBodyText, requestUrl } from '../../test/request-text.ts';
import { createSessionStorageMock } from '../../test/storage.ts';
import { createAppRouter } from '../router.tsx';
import { createUserStorage, STORAGE_KEY, type User } from '../user.ts';
import { createSyncRunner, withSync } from './sync-runner.ts';
import { createSyncStorage, SYNC_KEY } from './sync-state.ts';

const SAVE_PATH = '/api/timeline/versions';
const TIMEOUT_MS = 15_000;
const START = Date.UTC(2026, 11, 20, 12);

type Call = {
  path?: string;
  body: Record<string, unknown>;
  signal?: AbortSignal | null;
};
type Reply = Response | 'hang' | 'offline';

let calls: Call[] = [];
let replies: Reply[] = [];
let hanging: ((response: Response) => void)[] = [];
const original = globalThis.fetch;

const version = (id: string) => ({
  latest: { id, createdAt: '2026-12-20T12:00:00.000Z', description: 'Saved' },
});
const saved = (id: string, status = 201) =>
  Response.json(version(id), { status });
const refused = (status: number, headers?: Record<string, string>) =>
  Response.json({ error: 'private' }, { status, headers });
const settle = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  calls = [];
  replies = [];
  hanging = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const path = requestUrl(input);
    expect(path.split('?')[0]).toBe(SAVE_PATH);
    calls = [
      ...calls,
      {
        path,
        body: JSON.parse(requestBodyText(init?.body)),
        signal: init?.signal,
      },
    ];
    const reply = replies.shift();
    if (reply === undefined) throw new Error('Unexpected save request');
    if (reply === 'offline') return Promise.reject(new TypeError('offline'));
    if (reply !== 'hang') return Promise.resolve(reply);
    return new Promise<Response>((resolve, reject) => {
      hanging = [...hanging, resolve];
      init?.signal?.addEventListener('abort', () =>
        reject(new DOMException('Aborted', 'AbortError')),
      );
    });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = original;
});

function setup({
  mock = createSessionStorageMock(),
  random = () => 1,
}: { mock?: Storage; random?: () => number } = {}) {
  const storage = createUserStorage(
    () => mock,
    () => {},
  );
  const sync = createSyncStorage(() => mock);
  const target = new EventTarget();
  const clock = { now: START };
  let timers: { run: () => void; delayMs: number }[] = [];
  const runner = createSyncRunner({
    sync,
    user: () => {
      const stored = storage.read();
      return stored.ok ? stored.value.user : undefined;
    },
    schedule(run, delayMs) {
      const timer = { run, delayMs };
      timers = [...timers, timer];
      return () => {
        timers = timers.filter((candidate) => candidate !== timer);
      };
    },
    random,
    now: () => clock.now,
    target: () => target,
  });
  const router = createAppRouter(withSync(storage, runner));
  return {
    mock,
    storage,
    sync,
    runner,
    router,
    target,
    clock,
    delays: () => timers.map(({ delayMs }) => delayMs),
    retryDelay: () =>
      timers.find(({ delayMs }) => delayMs !== TIMEOUT_MS)?.delayMs,
    async fire(delayMs: number) {
      const timer = timers.find((candidate) => candidate.delayMs === delayMs);
      if (!timer) throw new Error(`No ${delayMs}ms timer`);
      timers = timers.filter((candidate) => candidate !== timer);
      timer.run();
      await settle();
    },
    async fireRetry() {
      const timer = timers.find(({ delayMs }) => delayMs !== TIMEOUT_MS);
      if (!timer) throw new Error('No retry timer');
      timers = timers.filter((candidate) => candidate !== timer);
      timer.run();
      await settle();
    },
    signedIn(user: User = summaryUser) {
      for (const section of Object.keys(user) as (keyof User)[])
        storage.write(section, user[section]!);
      sync.signIn();
      sync.markSaved('version-1', user);
      runner.start();
    },
    submitSummary: (text: string) =>
      router.fetch(builderRequest('/summary', { summary: text })),
    leaveWarning() {
      const event = new Event('beforeunload', { cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    },
  };
}

const longer = (suffix: string) => `${summary} ${suffix}`;

test('a signed-in Builder submission navigates at once and saves in the background', async () => {
  const app = setup();
  app.signedIn();
  replies = ['hang'];

  const response = await app.submitSummary(summary);
  expect(response.status).toBe(303);
  expect(response.headers.get('Location')).toBe('/finish-up');
  expect(calls).toHaveLength(1);
  expect(calls[0].body).toEqual({
    saveId: expect.any(String),
    baseVersionId: 'version-1',
    resume: { ...summaryUser, summary: { summary } },
  });
  expect(app.runner.status()).toBe('saving');

  hanging[0](saved('version-2'));
  await settle();
  expect(app.runner.status()).toBe('saved');
  expect(app.sync.baseVersionId()).toBe('version-2');
  expect(calls).toHaveLength(1);
});

test('an anonymous submission stays local', async () => {
  const app = setup();
  for (const section of Object.keys(summaryUser) as (keyof User)[])
    app.storage.write(section, summaryUser[section]!);
  expect((await app.submitSummary(summary)).status).toBe(303);
  expect(calls).toEqual([]);
  expect(app.runner.status()).toBe('not-saved');
  expect(app.mock.getItem(SYNC_KEY)).toBeNull();
  expect(app.leaveWarning()).toBe(false);
});

test('an unchanged submission and a validation error send nothing', async () => {
  const app = setup();
  app.signedIn({ ...summaryUser, summary: { summary } });
  expect((await app.submitSummary(summary)).status).toBe(303);
  expect((await app.submitSummary('')).status).toBe(400);
  expect((await app.router.fetch(builderRequest('/info', info))).status).toBe(
    303,
  );
  expect(calls).toEqual([]);
  expect(app.runner.status()).toBe('saved');
});

test('deleting an entry on a Hub page saves the shorter Resume', async () => {
  const app = setup();
  app.signedIn();
  replies = [saved('version-2')];
  const response = await app.router.fetch(
    builderRequest('/education-summary', {
      intent: 'delete',
      educationId: 'school-1',
    }),
  );
  expect(response.status).toBe(303);
  await settle();
  expect(calls.map(({ body }) => body.resume)).toEqual([
    { ...summaryUser, education: [] },
  ]);
  expect(app.runner.status()).toBe('saved');
});

test('submissions made while a save is in flight coalesce into one following save', async () => {
  const app = setup();
  app.signedIn();
  replies = ['hang', saved('version-3')];
  await app.submitSummary(summary);
  await app.submitSummary(longer('Second.'));
  await app.router.fetch(
    builderRequest('/info', { ...info, city: 'Cambridge' }),
  );
  expect(calls).toHaveLength(1);

  hanging[0](saved('version-2'));
  await settle();
  expect(calls).toHaveLength(2);
  expect(calls[1].body).toEqual({
    saveId: expect.any(String),
    baseVersionId: 'version-2',
    resume: {
      ...summaryUser,
      info: { ...info, city: 'Cambridge' },
      summary: { summary: longer('Second.') },
    },
  });
  expect(calls[1].body.saveId).not.toBe(calls[0].body.saveId);
  expect(app.runner.status()).toBe('saved');
  expect(app.sync.baseVersionId()).toBe('version-3');
});

test('one User snapshot and compact sync metadata are all that session storage holds', async () => {
  const app = setup();
  app.signedIn();
  replies = ['offline'];
  await app.submitSummary(summary);
  await settle();

  const metadata = JSON.parse(app.mock.getItem(SYNC_KEY)!);
  expect(metadata).toEqual({
    baseVersionId: 'version-1',
    savedContent: expect.any(String),
    localRevision: 1,
    save: {
      id: calls[0].body.saveId,
      content: expect.any(String),
      revision: 1,
    },
  });
  expect(app.mock.getItem(SYNC_KEY)!.length).toBeLessThan(300);
  expect(app.mock.getItem(SYNC_KEY)).not.toContain('Lovelace');
  expect(app.mock.length).toBe(2);
  expect(app.mock.getItem(STORAGE_KEY)).toContain('Lovelace');
});

test('a failed save retries with capped, jittered backoff and the same save id', async () => {
  const app = setup({ random: () => 1 });
  app.signedIn();
  replies = Array.from({ length: 9 }, () => 'offline' as const);
  await app.submitSummary(summary);
  await settle();
  expect(app.runner.status()).toBe('unsaved');

  const delays = [app.retryDelay()];
  for (let attempt = 0; attempt < 7; attempt += 1) {
    await app.fireRetry();
    delays[delays.length] = app.retryDelay();
  }
  expect(delays).toEqual([
    1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000,
  ]);
  expect(new Set(calls.map(({ body }) => body.saveId)).size).toBe(1);
  expect(
    calls.every(
      ({ body }) =>
        body.previousSaveId === undefined &&
        body.supersededSaveIds === undefined,
    ),
  ).toBe(true);

  replies = [saved('version-2')];
  await app.fireRetry();
  expect(app.runner.status()).toBe('saved');
  expect(app.delays()).toEqual([]);

  replies = ['offline'];
  await app.submitSummary(longer('Again.'));
  await settle();
  expect(app.retryDelay()).toBe(1_000);
});

test('jitter spreads a retry between half and the whole of its backoff', async () => {
  const app = setup({ random: () => 0 });
  app.signedIn();
  replies = ['offline', refused(500)];
  await app.submitSummary(summary);
  await settle();
  expect(app.retryDelay()).toBe(500);
  await app.fireRetry();
  expect(app.retryDelay()).toBe(1_000);
});

test('a 429 or 503 waits for Retry-After, in seconds or as an HTTP date', async () => {
  const app = setup();
  app.signedIn();
  replies = [
    refused(429, { 'Retry-After': '7' }),
    refused(503, {
      'Retry-After': new Date(START + 90_000).toUTCString(),
    }),
    refused(503),
  ];
  await app.submitSummary(summary);
  await settle();
  expect(app.retryDelay()).toBe(7_000);

  await app.submitSummary(longer('Sooner.'));
  app.target.dispatchEvent(new Event('online'));
  app.runner.retry();
  await settle();
  expect(calls).toHaveLength(1);
  expect(app.retryDelay()).toBe(7_000);

  await app.fireRetry();
  expect(calls).toHaveLength(2);
  expect(app.retryDelay()).toBe(90_000);
  await app.fireRetry();
  expect(app.retryDelay()).toBe(4_000);
});

for (const status of [412, 409, 401, 400]) {
  test(`automatic retries stop on a ${status}`, async () => {
    const app = setup();
    app.signedIn();
    replies = [refused(status)];
    await app.submitSummary(summary);
    await settle();
    expect(app.delays()).toEqual([]);
    expect(app.runner.status()).toBe(
      status === 409 ? 'full' : status === 412 ? 'conflict' : 'unsaved',
    );
    app.target.dispatchEvent(new Event('online'));
    await settle();
    expect(calls).toHaveLength(1);
    expect(app.leaveWarning()).toBe(true);
    expect(JSON.parse(app.mock.getItem(STORAGE_KEY)!).user.summary).toEqual({
      summary,
    });

    replies = [saved('version-2')];
    app.runner.retry();
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1].body.saveId).toBe(calls[0].body.saveId);
    expect(app.runner.status()).toBe('saved');
  });
}

test('coming back online, a new submission and Retry all join one save', async () => {
  const app = setup();
  app.signedIn();
  replies = ['offline', 'hang'];
  await app.submitSummary(summary);
  await settle();
  expect(app.retryDelay()).toBe(1_000);

  app.target.dispatchEvent(new Event('online'));
  expect(calls).toHaveLength(2);
  expect(app.retryDelay()).toBeUndefined();
  app.target.dispatchEvent(new Event('online'));
  app.runner.retry();
  await app.submitSummary(longer('More.'));
  expect(calls).toHaveLength(2);
  expect(app.runner.status()).toBe('saving');

  replies = [saved('version-3')];
  hanging[0](saved('version-2'));
  await settle();
  expect(calls).toHaveLength(3);
  expect(app.runner.status()).toBe('saved');
});

test('a save that times out is retried unchanged under the same save id', async () => {
  const app = setup();
  app.signedIn();
  replies = ['hang', saved('version-2', 200)];
  await app.submitSummary(summary);
  await app.fire(TIMEOUT_MS);
  expect(calls[0].signal?.aborted).toBe(true);
  expect(app.runner.status()).toBe('unsaved');

  await app.fireRetry();
  expect(calls[1].body).toEqual(calls[0].body);
  expect(app.runner.status()).toBe('saved');
});

test('edits after a timed-out save go out under a new save id that names the timed-out one', async () => {
  const app = setup();
  app.signedIn();
  replies = ['hang', 'offline', saved('version-3')];
  await app.submitSummary(summary);
  await app.fire(TIMEOUT_MS);
  const k1 = calls[0].body.saveId;

  await app.submitSummary(longer('Newer.'));
  await settle();
  expect(calls[1].body).toEqual({
    saveId: expect.any(String),
    previousSaveId: k1,
    baseVersionId: 'version-1',
    resume: { ...summaryUser, summary: { summary: longer('Newer.') } },
  });
  const k2 = calls[1].body.saveId;
  expect(k2).not.toBe(k1);

  await app.fireRetry();
  expect(calls[2].body).toEqual(calls[1].body);
  expect(app.runner.status()).toBe('saved');
  expect(JSON.parse(app.mock.getItem(SYNC_KEY)!).save).toBeUndefined();
});

test('edits after several lost saves name the newest as previous and up to 8 older ones, newest first', async () => {
  const app = setup();
  app.signedIn();
  replies = ['hang', 'offline', saved('version-3')];
  await app.submitSummary(summary);
  await app.fire(TIMEOUT_MS);
  await app.submitSummary(longer('Second.'));
  await settle();
  await app.submitSummary(longer('Third.'));
  await settle();
  expect(calls[2].body).toEqual({
    saveId: expect.any(String),
    previousSaveId: calls[1].body.saveId,
    supersededSaveIds: [calls[0].body.saveId],
    baseVersionId: 'version-1',
    resume: { ...summaryUser, summary: { summary: longer('Third.') } },
  });
  expect(app.runner.status()).toBe('saved');

  replies = Array.from({ length: 10 }, () => 'offline' as const);
  for (let edit = 0; edit < 10; edit += 1) {
    await app.submitSummary(longer(`Offline ${edit}.`));
    await settle();
  }
  const last = calls.at(-1)?.body;
  const sent = calls
    .slice(-10, -1)
    .map(({ body }) => body.saveId)
    .reverse();
  expect(last?.previousSaveId).toBe(sent[0]);
  expect(last?.supersededSaveIds).toEqual(sent.slice(1, 9));
});

test('an edit undone after its save timed out is reconciled, and one undone before any save sends nothing', async () => {
  const app = setup();
  app.signedIn({ ...summaryUser, summary: { summary } });
  replies = ['offline', saved('version-1', 200)];
  await app.submitSummary(longer('Tried.'));
  await settle();
  await app.submitSummary(summary);
  await settle();
  expect(calls[1].body).toEqual({
    saveId: expect.any(String),
    previousSaveId: calls[0].body.saveId,
    baseVersionId: 'version-1',
    resume: { ...summaryUser, summary: { summary } },
  });
  expect(app.runner.status()).toBe('saved');

  app.storage.write('summary', { summary: longer('Typed.') });
  app.storage.write('summary', { summary });
  app.runner.trigger();
  await settle();
  expect(calls).toHaveLength(2);
});

const newer = (id: string) => ({
  id,
  createdAt: '2026-12-20T12:05:00.000Z',
  description: 'Updated Skills',
});
const stale = (id: string) =>
  Response.json({ error: 'private', latest: newer(id) }, { status: 412 });

test('a 412 keeps the local edits and names the Latest the save was refused against', async () => {
  const app = setup();
  app.signedIn();
  replies = [stale('version-2')];
  await app.submitSummary(longer('here'));
  await settle();

  expect(app.runner.status()).toBe('conflict');
  expect(app.runner.conflict()).toEqual({
    latest: newer('version-2'),
    again: false,
  });
  expect(app.delays()).toEqual([]);
  expect(app.leaveWarning()).toBe(true);
  expect(JSON.parse(app.mock.getItem(STORAGE_KEY)!).user.summary).toEqual({
    summary: longer('here'),
  });
  expect(app.sync.baseVersionId()).toBe('version-1');
});

test('saving the local copy over a conflict is checked against the Latest that was reviewed', async () => {
  const app = setup();
  app.signedIn();
  replies = [stale('version-2')];
  await app.submitSummary(longer('here'));
  await settle();

  replies = [saved('version-3')];
  app.runner.saveOver(app.runner.conflict()!.latest);
  await settle();
  expect(calls).toHaveLength(2);
  expect(calls[1].body).toEqual({
    saveId: expect.any(String),
    baseVersionId: 'version-2',
    resume: { ...summaryUser, summary: { summary: longer('here') } },
  });
  expect(calls[1].body.saveId).not.toBe(calls[0].body.saveId);
  expect(app.runner.status()).toBe('saved');
  expect(app.runner.conflict()).toBeUndefined();
  expect(app.sync.baseVersionId()).toBe('version-3');
  expect(app.leaveWarning()).toBe(false);
});

test('saving over a deleted unconfirmed version mints a fresh save id instead of looping on 412', async () => {
  const app = setup();
  app.signedIn();
  const tombstoned = new Set<string>();
  replies = ['hang'];
  await app.submitSummary(longer('here'));
  const firstSaveId = calls[0].body.saveId as string;
  await app.fire(TIMEOUT_MS);

  // Another device deleted the committed version, tombstoning firstSaveId.
  tombstoned.add(firstSaveId);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(requestBodyText(init?.body));
    calls = [
      ...calls,
      { path: requestUrl(input), body, signal: init?.signal },
    ];
    if (tombstoned.has(body.saveId))
      return Promise.resolve(
        Response.json({ error: 'private', latest: null }, { status: 412 }),
      );
    return Promise.resolve(saved('version-2'));
  }) as unknown as typeof fetch;
  try {
    await app.fireRetry();
    expect(app.runner.status()).toBe('conflict');
    expect(app.runner.conflict()).toEqual({ latest: null, again: false });

    app.runner.saveOver(app.runner.conflict()!.latest);
    await settle();
    expect(calls).toHaveLength(3);
    expect(calls[2].body.saveId).not.toBe(firstSaveId);
    expect(calls[2].body.previousSaveId).toBeUndefined();
    expect(calls[2].body.supersededSaveIds).toBeUndefined();
    expect(calls[2].body.baseVersionId).toBeUndefined();
    expect(app.runner.status()).toBe('saved');
    expect(app.sync.baseVersionId()).toBe('version-2');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

for (const status of [401, 412, 409]) {
  test(`a ${status} with an edit made in flight pauses immediately without sending another request`, async () => {
    const app = setup();
    app.signedIn();
    replies = ['hang'];
    await app.submitSummary(summary);
    await app.submitSummary(longer('In flight.'));
    expect(calls).toHaveLength(1);

    hanging[0](status === 412 ? stale('version-2') : refused(status));
    await settle();
    expect(calls).toHaveLength(1);
    expect(app.delays()).toEqual([]);
    expect(app.runner.status()).toBe(
      status === 409 ? 'full' : status === 412 ? 'conflict' : 'unsaved',
    );
    if (status === 412)
      expect(app.runner.conflict()).toEqual({
        latest: newer('version-2'),
        again: false,
      });
  });
}

test('a 400 validation refusal with an edit made in flight retries with the new edit', async () => {
  const app = setup();
  app.signedIn();
  replies = ['hang', saved('version-2')];
  await app.submitSummary(summary);
  await app.submitSummary(longer('Valid now.'));
  expect(calls).toHaveLength(1);

  hanging[0](refused(400));
  await settle();
  expect(calls).toHaveLength(2);
  expect(calls[1].body.resume).toEqual({
    ...summaryUser,
    summary: { summary: longer('Valid now.') },
  });
  expect(app.runner.status()).toBe('saved');
});

test('an override that is itself stale asks again with the newer Latest and overwrites nothing', async () => {
  const app = setup();
  app.signedIn();
  replies = [stale('version-2')];
  await app.submitSummary(longer('here'));
  await settle();

  replies = [stale('version-3')];
  app.runner.saveOver(app.runner.conflict()!.latest);
  await settle();
  expect(app.runner.status()).toBe('conflict');
  expect(app.runner.conflict()).toEqual({
    latest: newer('version-3'),
    again: true,
  });
  expect(app.delays()).toEqual([]);
  expect(calls).toHaveLength(2);
});

test('a conflict survives a reload: the pending edits are refused again, not lost', async () => {
  const first = setup();
  first.signedIn();
  replies = [stale('version-2')];
  await first.submitSummary(longer('here'));
  await settle();
  first.runner.stop();

  const reloaded = setup({ mock: first.mock });
  replies = [stale('version-2')];
  reloaded.runner.start();
  await settle();
  expect(reloaded.runner.status()).toBe('conflict');
  expect(calls[1].body.saveId).toBe(calls[0].body.saveId);
  expect(calls[1].body.baseVersionId).toBe('version-1');
});

test('leaving is warned about only while saving or unsaved', async () => {
  const app = setup();
  app.signedIn();
  expect(app.leaveWarning()).toBe(false);

  replies = ['hang'];
  await app.submitSummary(summary);
  expect(app.leaveWarning()).toBe(true);
  hanging[0](refused(500));
  await settle();
  expect(app.runner.status()).toBe('unsaved');
  expect(app.leaveWarning()).toBe(true);

  replies = [saved('version-2')];
  await app.fireRetry();
  expect(app.leaveWarning()).toBe(false);
});

test('a reload of the same tab picks its pending edits up again', async () => {
  const first = setup();
  first.signedIn();
  replies = ['offline'];
  await first.submitSummary(summary);
  await settle();
  first.runner.stop();

  const reloaded = setup({ mock: first.mock });
  expect(reloaded.runner.status()).toBe('unsaved');
  replies = [saved('version-2', 200)];
  reloaded.runner.start();
  expect(reloaded.leaveWarning()).toBe(true);
  await settle();
  expect(calls[1].body).toEqual(calls[0].body);
  expect(reloaded.runner.status()).toBe('saved');
  expect(reloaded.leaveWarning()).toBe(false);
});

test('at the version cap the local edits stay put and a later submission tries again', async () => {
  const app = setup();
  app.signedIn();
  replies = [refused(409), refused(409)];
  await app.submitSummary(summary);
  await settle();
  expect(app.runner.status()).toBe('full');
  expect(app.storage.read()).toMatchObject({
    ok: true,
    value: { user: { summary: { summary } } },
  });

  await app.submitSummary(longer('Still here.'));
  await settle();
  expect(calls).toHaveLength(2);
  expect(app.runner.status()).toBe('full');
});

test('subscribers hear every change of save status', async () => {
  const app = setup();
  app.signedIn();
  let seen: string[] = [];
  const unsubscribe = app.runner.subscribe(() => {
    seen = [...seen, app.runner.status()];
  });
  replies = [saved('version-2')];
  await app.submitSummary(summary);
  await settle();
  expect(seen).toEqual(['saving', 'saved']);
  unsubscribe();
  replies = [saved('version-3')];
  await app.submitSummary(longer('Quiet.'));
  await settle();
  expect(seen).toHaveLength(2);
});

test('only a submission or Retry is sent as the owner being active; timers, reconnects and reloads are background saves', async () => {
  const app = setup();
  app.signedIn();
  replies = ['offline', 'offline', 'offline', 'offline', saved('version-2')];

  await app.submitSummary(summary);
  await settle();
  await app.fireRetry();
  app.target.dispatchEvent(new Event('online'));
  await settle();
  app.runner.retry();
  await settle();
  app.runner.stop();
  app.runner.start();
  await settle();

  expect(calls.map(({ path }) => path)).toEqual([
    SAVE_PATH,
    `${SAVE_PATH}?background=1`,
    `${SAVE_PATH}?background=1`,
    SAVE_PATH,
    `${SAVE_PATH}?background=1`,
  ]);
  expect(app.runner.status()).toBe('saved');
});

test('a submission that joins a background save is followed by a foreground one', async () => {
  const app = setup();
  app.signedIn();
  replies = ['offline', 'hang', saved('version-3')];
  await app.submitSummary(summary);
  await settle();
  void app.fireRetry();
  await settle();
  await app.submitSummary(longer('More.'));
  hanging[0](saved('version-2'));
  await settle();
  expect(calls.map(({ path }) => path)).toEqual([
    SAVE_PATH,
    `${SAVE_PATH}?background=1`,
    SAVE_PATH,
  ]);
});

function fullSyncStorage() {
  const mock = createSessionStorageMock();
  const state = { full: false };
  const storage: Storage = {
    get length() {
      return mock.length;
    },
    key: (index) => mock.key(index),
    getItem: (key) => mock.getItem(key),
    setItem(key, value) {
      if (state.full && key === SYNC_KEY)
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      mock.setItem(key, value);
    },
    removeItem: (key) => mock.removeItem(key),
    clear: () => mock.clear(),
  };
  return { storage, state };
}

test('a save whose confirmation cannot be stored pauses as unsaved instead of sending it again', async () => {
  const { storage, state } = fullSyncStorage();
  const app = setup({ mock: storage });
  app.signedIn();
  replies = ['hang'];
  await app.submitSummary(summary);
  await settle();
  state.full = true;
  hanging[0](saved('version-2'));
  await settle();
  await settle();

  expect(calls).toHaveLength(1);
  expect(app.runner.status()).toBe('unsaved');
  expect(app.retryDelay()).toBeUndefined();

  state.full = false;
  replies = [saved('version-2', 200)];
  app.runner.retry();
  await settle();
  expect(calls[1].body.saveId).toBe(calls[0].body.saveId);
  expect(app.runner.status()).toBe('saved');
});

test('a save whose plan cannot be stored is not sent, and Retry sends it once storage has room', async () => {
  const { storage, state } = fullSyncStorage();
  const app = setup({ mock: storage });
  app.signedIn();
  state.full = true;
  await app.submitSummary(summary);
  await settle();

  expect(calls).toEqual([]);
  expect(app.runner.status()).toBe('unsaved');
  expect(app.retryDelay()).toBeUndefined();

  state.full = false;
  replies = [saved('version-2')];
  app.runner.retry();
  await settle();
  expect(calls).toHaveLength(1);
  expect(app.runner.status()).toBe('saved');
});

test('a Resume over a cap from before the caps is held locally, not sent, until it is corrected', async () => {
  const app = setup();
  app.signedIn();
  const schools = ['a', 'b', 'c', 'd'].map((educationId) => ({ educationId }));
  const raw = JSON.parse(app.mock.getItem(STORAGE_KEY) ?? '{}');
  app.mock.setItem(
    STORAGE_KEY,
    JSON.stringify({ ...raw, user: { ...raw.user, education: schools } }),
  );
  app.runner.retry();
  await settle();
  expect(calls).toEqual([]);
  expect(app.runner.status()).toBe('over-limit');
  expect(app.leaveWarning()).toBe(true);

  replies = [saved('version-2')];
  const response = await app.router.fetch(
    builderRequest('/education-summary', {
      intent: 'delete',
      educationId: 'd',
    }),
  );
  expect(response.status).toBe(303);
  await settle();
  expect(calls.map(({ body }) => body.resume)).toEqual([
    { ...summaryUser, education: schools.slice(0, 3) },
  ]);
  expect(app.runner.status()).toBe('saved');
});
