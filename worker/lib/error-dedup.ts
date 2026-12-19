export const DEDUP_CLAIM_TTL_MS = 30_000;
export const DEDUP_RECHECK_TTL_MS = 3_600_000;

const ENTRY_KEY = 'entry';

export type DedupEntry =
  | {
      status: 'open';
      issueNumber: number | null;
      verifiedAt: number;
    }
  | {
      status: 'pending';
      claimToken: string;
      expiresAt: number;
      previousIssueNumber?: number | null;
      previousVerifiedAt?: number;
    };

export type DedupStorage = {
  get(key: string): unknown;
  put(key: string, value: DedupEntry): void;
  delete(key: string): boolean;
};

export type DedupClaimDecision =
  | { action: 'deduped'; issueNumber: number | undefined }
  | { action: 'claim'; claimToken: string }
  | { action: 'recheck'; claimToken: string; issueNumber: number };

export type ErrorDedupStub = {
  claim(): PromiseLike<DedupClaimDecision>;
  confirmOpen(
    claimToken: string,
    issueNumber: number | null,
  ): PromiseLike<void>;
  release(
    claimToken: string,
    options?: { discardPrevious?: boolean },
  ): PromiseLike<void>;
};

export type ErrorDedupNamespace = {
  getByName(name: string): ErrorDedupStub;
};

export function errorDedupKey(repo: string, fingerprint: string): string {
  return `${repo}:${fingerprint}`;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function normalizeIssueNumber(value: unknown): number | null {
  return isPositiveInteger(value) ? value : null;
}

function readEntry(storage: DedupStorage): DedupEntry | undefined {
  const raw = storage.get(ENTRY_KEY);
  if (typeof raw !== 'object' || raw === null || !('status' in raw)) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  if (record.status === 'open' && typeof record.verifiedAt === 'number') {
    const issueNumber =
      record.issueNumber === null
        ? null
        : isPositiveInteger(record.issueNumber)
          ? record.issueNumber
          : undefined;
    if (issueNumber !== undefined) {
      return { status: 'open', issueNumber, verifiedAt: record.verifiedAt };
    }
  }
  if (
    record.status === 'pending' &&
    typeof record.claimToken === 'string' &&
    typeof record.expiresAt === 'number'
  ) {
    const hasPrevious =
      typeof record.previousVerifiedAt === 'number' &&
      (record.previousIssueNumber === null ||
        isPositiveInteger(record.previousIssueNumber));
    return {
      status: 'pending',
      claimToken: record.claimToken,
      expiresAt: record.expiresAt,
      ...(hasPrevious
        ? {
            previousIssueNumber: record.previousIssueNumber as number | null,
            previousVerifiedAt: record.previousVerifiedAt as number,
          }
        : {}),
    };
  }
  return undefined;
}

export function claimEntry(
  storage: DedupStorage,
  now: number,
  nextToken: () => string = () => crypto.randomUUID(),
): DedupClaimDecision {
  const entry = readEntry(storage);

  if (entry?.status === 'pending') {
    if (now < entry.expiresAt) {
      return {
        action: 'deduped',
        issueNumber: entry.previousIssueNumber ?? undefined,
      };
    }
    const claimToken = nextToken();
    if (
      typeof entry.previousIssueNumber === 'number' &&
      typeof entry.previousVerifiedAt === 'number'
    ) {
      storage.put(ENTRY_KEY, {
        status: 'pending',
        claimToken,
        expiresAt: now + DEDUP_CLAIM_TTL_MS,
        previousIssueNumber: entry.previousIssueNumber,
        previousVerifiedAt: entry.previousVerifiedAt,
      });
      return {
        action: 'recheck',
        claimToken,
        issueNumber: entry.previousIssueNumber,
      };
    }
    storage.put(ENTRY_KEY, {
      status: 'pending',
      claimToken,
      expiresAt: now + DEDUP_CLAIM_TTL_MS,
    });
    return { action: 'claim', claimToken };
  }

  if (entry?.status === 'open') {
    if (now - entry.verifiedAt < DEDUP_RECHECK_TTL_MS) {
      return { action: 'deduped', issueNumber: entry.issueNumber ?? undefined };
    }
    const claimToken = nextToken();
    if (typeof entry.issueNumber === 'number') {
      storage.put(ENTRY_KEY, {
        status: 'pending',
        claimToken,
        expiresAt: now + DEDUP_CLAIM_TTL_MS,
        previousIssueNumber: entry.issueNumber,
        previousVerifiedAt: entry.verifiedAt,
      });
      return { action: 'recheck', claimToken, issueNumber: entry.issueNumber };
    }
    storage.put(ENTRY_KEY, {
      status: 'pending',
      claimToken,
      expiresAt: now + DEDUP_CLAIM_TTL_MS,
    });
    return { action: 'claim', claimToken };
  }

  const claimToken = nextToken();
  storage.put(ENTRY_KEY, {
    status: 'pending',
    claimToken,
    expiresAt: now + DEDUP_CLAIM_TTL_MS,
  });
  return { action: 'claim', claimToken };
}

export function confirmOpenEntry(
  storage: DedupStorage,
  claimToken: string,
  issueNumber: number | null,
  now: number,
): void {
  const entry = readEntry(storage);
  if (entry?.status !== 'pending' || entry.claimToken !== claimToken) {
    return;
  }
  storage.put(ENTRY_KEY, {
    status: 'open',
    issueNumber: normalizeIssueNumber(issueNumber),
    verifiedAt: now,
  });
}

export function releaseEntry(
  storage: DedupStorage,
  claimToken: string,
  options?: { discardPrevious?: boolean },
): void {
  const entry = readEntry(storage);
  if (entry?.status !== 'pending' || entry.claimToken !== claimToken) {
    return;
  }
  if (
    !options?.discardPrevious &&
    entry.previousIssueNumber !== undefined &&
    typeof entry.previousVerifiedAt === 'number'
  ) {
    storage.put(ENTRY_KEY, {
      status: 'open',
      issueNumber: entry.previousIssueNumber,
      verifiedAt: entry.previousVerifiedAt,
    });
    return;
  }
  storage.delete(ENTRY_KEY);
}
