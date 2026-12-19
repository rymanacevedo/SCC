import { describe, expect, test } from 'bun:test';
import {
  claimEntry,
  confirmOpenEntry,
  DEDUP_CLAIM_TTL_MS,
  DEDUP_RECHECK_TTL_MS,
  type DedupEntry,
  errorDedupKey,
  releaseEntry,
} from './error-dedup.ts';

function memoryStorage() {
  const map = new Map<string, DedupEntry>();
  return {
    get: (key: string) => map.get(key),
    put: (key: string, value: DedupEntry) => {
      map.set(key, value);
    },
    delete: (key: string) => map.delete(key),
    size: () => map.size,
  };
}

function tokenSequence() {
  let count = 0;
  return () => {
    count += 1;
    return `claim-${count}`;
  };
}

describe('error deduplication state machine', () => {
  test('pins the claim lease and recheck TTL constants', () => {
    expect(DEDUP_CLAIM_TTL_MS).toBe(30_000);
    expect(DEDUP_RECHECK_TTL_MS).toBe(3_600_000);
  });

  test('scopes durable object keys by repository and fingerprint', () => {
    expect(errorDedupKey('acme/scc', 'abc123')).toBe('acme/scc:abc123');
    expect(errorDedupKey('other/scc', 'abc123')).not.toBe(
      errorDedupKey('acme/scc', 'abc123'),
    );
  });

  test('grants one cold claim and dedupes concurrent callers until the lease expires', () => {
    const storage = memoryStorage();
    const tokens = tokenSequence();
    const t0 = 1_000_000;

    expect(claimEntry(storage, t0, tokens)).toEqual({
      action: 'claim',
      claimToken: 'claim-1',
    });
    expect(claimEntry(storage, t0 + 1, tokens)).toEqual({
      action: 'deduped',
      issueNumber: undefined,
    });
    expect(claimEntry(storage, t0 + 29_999, tokens)).toEqual({
      action: 'deduped',
      issueNumber: undefined,
    });
    expect(claimEntry(storage, t0 + 30_000, tokens)).toEqual({
      action: 'claim',
      claimToken: 'claim-2',
    });
  });

  test('dedupes confirmed open issues for one hour, then triggers one recheck', () => {
    const storage = memoryStorage();
    const tokens = tokenSequence();
    const t0 = 1_000_000;

    const first = claimEntry(storage, t0, tokens);
    expect(first).toEqual({ action: 'claim', claimToken: 'claim-1' });
    confirmOpenEntry(storage, 'claim-1', 42, t0 + 500);

    expect(claimEntry(storage, t0 + 500 + 3_599_999, tokens)).toEqual({
      action: 'deduped',
      issueNumber: 42,
    });
    expect(claimEntry(storage, t0 + 500 + 3_600_000, tokens)).toEqual({
      action: 'recheck',
      claimToken: 'claim-2',
      issueNumber: 42,
    });
    expect(claimEntry(storage, t0 + 500 + 3_600_001, tokens)).toEqual({
      action: 'deduped',
      issueNumber: 42,
    });
  });

  test('restores the previous open issue when a recheck fails, or discards it when closed', () => {
    const storage = memoryStorage();
    const tokens = tokenSequence();
    const t0 = 1_000_000;

    claimEntry(storage, t0, tokens);
    confirmOpenEntry(storage, 'claim-1', 42, t0);

    expect(claimEntry(storage, t0 + 3_600_000, tokens)).toEqual({
      action: 'recheck',
      claimToken: 'claim-2',
      issueNumber: 42,
    });
    releaseEntry(storage, 'claim-2');

    expect(claimEntry(storage, t0 + 3_600_001, tokens)).toEqual({
      action: 'recheck',
      claimToken: 'claim-3',
      issueNumber: 42,
    });
    releaseEntry(storage, 'claim-3', { discardPrevious: true });
    expect(storage.size()).toBe(0);

    expect(claimEntry(storage, t0 + 3_600_002, tokens)).toEqual({
      action: 'claim',
      claimToken: 'claim-4',
    });
  });

  test('reclaims an expired recheck lease without losing the prior open issue number', () => {
    const storage = memoryStorage();
    const tokens = tokenSequence();
    const t0 = 1_000_000;

    claimEntry(storage, t0, tokens);
    confirmOpenEntry(storage, 'claim-1', 77, t0);

    expect(claimEntry(storage, t0 + 3_600_000, tokens)).toEqual({
      action: 'recheck',
      claimToken: 'claim-2',
      issueNumber: 77,
    });
    expect(claimEntry(storage, t0 + 3_600_000 + 30_000, tokens)).toEqual({
      action: 'recheck',
      claimToken: 'claim-3',
      issueNumber: 77,
    });
  });

  test('ignores stale claim tokens on confirmOpen and release', () => {
    const storage = memoryStorage();
    const tokens = tokenSequence();
    const t0 = 1_000_000;

    claimEntry(storage, t0, tokens);
    expect(claimEntry(storage, t0 + 30_000, tokens)).toEqual({
      action: 'claim',
      claimToken: 'claim-2',
    });

    confirmOpenEntry(storage, 'claim-1', 10, t0 + 30_001);
    releaseEntry(storage, 'claim-1');

    expect(claimEntry(storage, t0 + 30_002, tokens)).toEqual({
      action: 'deduped',
      issueNumber: undefined,
    });

    confirmOpenEntry(storage, 'claim-2', 99, t0 + 30_003);
    expect(claimEntry(storage, t0 + 30_004, tokens)).toEqual({
      action: 'deduped',
      issueNumber: 99,
    });
  });

  test('falls back to a cold claim after TTL if a confirmed entry had no issue number', () => {
    const storage = memoryStorage();
    const tokens = tokenSequence();
    const t0 = 1_000_000;

    claimEntry(storage, t0, tokens);
    confirmOpenEntry(storage, 'claim-1', null, t0);

    expect(claimEntry(storage, t0 + 1_000, tokens)).toEqual({
      action: 'deduped',
      issueNumber: undefined,
    });
    expect(claimEntry(storage, t0 + 3_600_000, tokens)).toEqual({
      action: 'claim',
      claimToken: 'claim-2',
    });
  });
});
