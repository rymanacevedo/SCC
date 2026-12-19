const DAY_MS = 86_400_000;

export type BudgetPolicy = {
  pool: string;
  dailyUnits: number;
  unitsPerRequest: number;
  visitorRequests: number;
};

type Counters = {
  get(key: string): unknown;
  put(key: string, value: number): void;
  list(): Iterable<[string, unknown]>;
  delete(key: string): boolean;
};

// The caller runs both checks and writes in one synchronous storage transaction.
// Each pool owns a separate object. Only admitted visitors create entries.
export function reserveBudget(
  counters: Counters,
  policy: BudgetPolicy,
  route: string,
  visitor: string,
  now: number,
) {
  const day = Math.floor(now / DAY_MS);
  if (counters.get('day') !== day) {
    for (const [key] of Array.from(counters.list())) counters.delete(key);
    counters.put('day', day);
  }
  const retryAfter = Math.ceil(((day + 1) * DAY_MS - now) / 1000);
  const key = `${route}:${visitor}`;
  const used = Number(counters.get('used') ?? 0);
  if (used + policy.unitsPerRequest > policy.dailyUnits)
    return { allowed: false, scope: 'global', retryAfter } as const;
  const requests = Number(counters.get(key) ?? 0);
  if (requests >= policy.visitorRequests)
    return { allowed: false, scope: 'visitor', retryAfter } as const;

  counters.put(key, requests + 1);
  counters.put('used', used + policy.unitsPerRequest);
  return { allowed: true } as const;
}
