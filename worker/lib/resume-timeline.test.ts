import { expect, test } from 'bun:test';
import { createTimelineOwner } from './resume-timeline.ts';

const DAY_MS = 24 * 60 * 60_000;

function ownerObject() {
  const store = new Map<string, unknown>();
  const writes: string[] = [];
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
      now: () => Date.UTC(2026, 11, 20, 12),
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
  return { owner, store, writes };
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
