import { expect, test } from 'bun:test';
import { createTimelineOwner, VERSION_LIMIT } from './resume-timeline.ts';

const DAY_MS = 24 * 60 * 60_000;

function ownerObject() {
  const store = new Map<string, unknown>();
  const writes: string[] = [];
  let clock = Date.UTC(2026, 11, 20, 12);
  const owner = createTimelineOwner(
    {
      kv: {
        get: (key) => structuredClone(store.get(key)),
        put(key, value) {
          writes.push(`put ${key}`);
          store.set(key, structuredClone(value));
        },
        delete(key) {
          writes.push(`delete ${key}`);
          return store.delete(key);
        },
        list: ({ prefix = '' } = {}) =>
          [...store].filter(([key]) => key.startsWith(prefix)),
      },
      transaction: (run) => run(),
      now: () => clock,
      async setAlarm() {
        writes.push('setAlarm');
      },
      async deleteAll() {
        writes.push('deleteAll');
        store.clear();
      },
    },
    { pepper: 'contract-test-pepper-0123456789abcdef', retentionMs: DAY_MS },
  );
  return {
    owner,
    store,
    writes,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

test('cancelling a code for an email that has no Resume timeline or challenge writes nothing', async () => {
  const { owner, writes } = ownerObject();
  await owner.discardChallenge(crypto.randomUUID());
  expect(writes).toEqual([]);
});

test('cancelling another challenge id leaves a pending challenge untouched and writes nothing', async () => {
  const { owner, store, writes } = ownerObject();
  const { challengeId } = await owner.requestCode();
  const before = Object.fromEntries(store);
  writes.length = 0;

  await owner.discardChallenge(crypto.randomUUID());
  expect(writes).toEqual([]);
  expect(Object.fromEntries(store)).toEqual(before);

  await owner.discardChallenge(challengeId);
  expect(writes).toContain('deleteAll');
  expect(store.size).toBe(0);
});

async function signedInSession(owner: ReturnType<typeof ownerObject>['owner']) {
  const { challengeId, code } = await owner.requestCode();
  const verified = await owner.verifyCode('ada@example.com', challengeId, code);
  if (verified.status !== 'verified') throw new Error('expected verified');
  return verified.session;
}

const RESUME = { summary: { summary: 'Initial summary.' } };
const UPDATED = { summary: { summary: 'Updated summary.' } };

test('an empty first save is refused without updating timelineExpiresAt or writing tombstones', async () => {
  const { owner, store, writes } = ownerObject();
  const session = await signedInSession(owner);
  const before = structuredClone(store.get('owner'));
  writes.length = 0;

  const result = await owner.saveVersion(
    session,
    { saveId: 'empty-1', previousSaveId: 'lost-1', resume: {} },
    { foreground: false },
  );

  expect(result).toEqual({ status: 'empty' });
  expect(store.get('owner')).toEqual(before);
  expect(store.has('save:lost-1')).toBe(false);
  expect(writes.filter((entry) => entry.startsWith('put '))).toEqual([]);
});

test('a 412 conflict does not update timelineExpiresAt or write neverArrived tombstones', async () => {
  const { owner, store, writes, advance } = ownerObject();
  const session = await signedInSession(owner);
  const first = await owner.saveVersion(session, {
    saveId: 'k1',
    resume: RESUME,
  });
  expect(first.status).toBe('created');
  const before = structuredClone(store.get('owner'));

  advance(60_000);
  writes.length = 0;
  const conflict = await owner.saveVersion(
    session,
    {
      saveId: 'k2',
      previousSaveId: 'lost-2',
      baseVersionId: 'stale-version',
      resume: UPDATED,
    },
    { foreground: false },
  );

  expect(conflict.status).toBe('conflict');
  expect(store.get('owner')).toEqual(before);
  expect(store.has('save:lost-2')).toBe(false);
  expect(writes.filter((entry) => entry.startsWith('put '))).toEqual([]);
});

test('a 409 full refusal does not update timelineExpiresAt or write neverArrived tombstones', async () => {
  const { owner, store, writes, advance } = ownerObject();
  const session = await signedInSession(owner);
  let base: string | undefined;
  for (let index = 0; index < VERSION_LIMIT; index += 1) {
    const created = await owner.saveVersion(session, {
      saveId: `fill-${index}`,
      baseVersionId: base,
      resume: { summary: { summary: `Summary ${index}` } },
    });
    if (created.status !== 'created') throw new Error('expected created');
    base = created.latest.id;
  }
  const before = structuredClone(store.get('owner'));

  advance(60_000);
  writes.length = 0;
  const full = await owner.saveVersion(
    session,
    {
      saveId: 'over-cap',
      previousSaveId: 'lost-over-cap',
      baseVersionId: base,
      resume: UPDATED,
    },
    { foreground: false },
  );

  expect(full).toEqual({ status: 'full' });
  expect(store.get('owner')).toEqual(before);
  expect(store.has('save:lost-over-cap')).toBe(false);
  expect(writes.filter((entry) => entry.startsWith('put '))).toEqual([]);
});

test('unchanged and confirmed saves preserve tombstone and keepAlive behavior', async () => {
  const { owner, store, advance } = ownerObject();
  const session = await signedInSession(owner);
  const first = await owner.saveVersion(session, {
    saveId: 'k1',
    resume: RESUME,
  });
  if (first.status !== 'created') throw new Error('expected created');
  const firstExpiry = (store.get('owner') as { timelineExpiresAt: number })
    .timelineExpiresAt;

  advance(60_000);
  const unchanged = await owner.saveVersion(
    session,
    {
      saveId: 'k2',
      previousSaveId: 'lost-unchanged',
      baseVersionId: first.latest.id,
      resume: RESUME,
    },
    { foreground: false },
  );
  expect(unchanged).toEqual({ status: 'unchanged', latest: first.latest });
  expect(store.has('save:lost-unchanged')).toBe(true);
  const unchangedExpiry = (store.get('owner') as { timelineExpiresAt: number })
    .timelineExpiresAt;
  expect(unchangedExpiry).toBe(firstExpiry + 60_000);

  advance(60_000);
  const confirmed = await owner.saveVersion(
    session,
    { saveId: 'k1', resume: RESUME },
    { foreground: false },
  );
  expect(confirmed).toEqual({ status: 'confirmed', latest: first.latest });
  expect(
    (store.get('owner') as { timelineExpiresAt: number }).timelineExpiresAt,
  ).toBe(unchangedExpiry + 60_000);
});
