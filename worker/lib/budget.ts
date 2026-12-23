const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const COOLDOWN_PREFIX = 'provider-cooldown:';

export type BudgetPolicy = {
  pool: string;
  bucket?: string;
  dailyUnits: number;
  unitsPerRequest: number;
  visitorRequests: number;
  networkRequestsPerMinute?: number;
  requireVerification?: boolean;
};

export type Visitor = {
  session: string | undefined;
  resume: string;
  network: string;
  verified: boolean;
};

type Counters = {
  get(key: string): unknown;
  put(key: string, value: number): void;
  list(options?: { prefix?: string }): Iterable<[string, unknown]>;
  delete(key: string): boolean;
};

function activeCooldowns(counters: Counters, now: number) {
  const cooldowns: Record<string, number> = {};
  for (const [key, until] of counters.list({ prefix: COOLDOWN_PREFIX }))
    if (key.startsWith(COOLDOWN_PREFIX) && Number(until) > now)
      cooldowns[key.slice(COOLDOWN_PREFIX.length)] = Number(until);
  return cooldowns;
}

// One synchronous transaction per pool. Only admitted requests create entries.
export function reserveBudget(
  counters: Counters,
  policy: BudgetPolicy,
  route: string,
  visitor: Visitor,
  now: number,
) {
  const day = Math.floor(now / DAY_MS);
  if (counters.get('day') !== day) {
    for (const [key, value] of Array.from(counters.list()))
      if (!key.startsWith(COOLDOWN_PREFIX) || Number(value) <= now)
        counters.delete(key);
    counters.put('day', day);
  }
  const retryAfter = Math.ceil(((day + 1) * DAY_MS - now) / 1000);
  const { bucket } = policy;
  const usedKey = bucket ? `used:${bucket}` : 'used';
  const networkPrefix = bucket ? `network:${bucket}` : 'network';
  const used = Number(counters.get(usedKey) ?? 0);
  if (used + policy.unitsPerRequest > policy.dailyUnits)
    return { allowed: false, scope: 'global', retryAfter } as const;

  let networkKey: string | undefined;
  let networkRequests = 0;
  if (policy.networkRequestsPerMinute !== undefined) {
    const minute = Math.floor(now / MINUTE_MS);
    networkKey = `${networkPrefix}:${minute}:${visitor.network}`;
    networkRequests = Number(counters.get(networkKey) ?? 0);
    if (networkRequests >= policy.networkRequestsPerMinute)
      return {
        allowed: false,
        scope: 'network',
        retryAfter: Math.ceil(((minute + 1) * MINUTE_MS - now) / 1000),
      } as const;
  }

  if (policy.requireVerification === false) {
    const key = `${route}:${visitor.network}`;
    const requests = Number(counters.get(key) ?? 0);
    if (requests >= policy.visitorRequests)
      return { allowed: false, scope: 'visitor', retryAfter } as const;
    if (networkKey) counters.put(networkKey, networkRequests + 1);
    counters.put(key, requests + 1);
    counters.put(usedKey, used + policy.unitsPerRequest);
    return {
      allowed: true,
      newSession: undefined,
      cooldowns: activeCooldowns(counters, now),
    } as const;
  }

  // A new resume on a shared workstation needs its own verification. Neither
  // a client-selected resume ID nor a fabricated cookie grants an allowance.
  const known =
    visitor.session && counters.get(`session:${visitor.session}`) === 1;
  const session = known ? visitor.session : undefined;
  if (
    !visitor.verified &&
    (!session || counters.get(`resume:${session}:${visitor.resume}`) !== 1)
  )
    return { allowed: false, scope: 'challenge' } as const;
  const id = session ?? crypto.randomUUID();
  const key = `${route}:${id}:${visitor.resume}`;
  const requests = Number(counters.get(key) ?? 0);
  if (requests >= policy.visitorRequests)
    return { allowed: false, scope: 'visitor', retryAfter } as const;

  if (!session) counters.put(`session:${id}`, 1);
  if (visitor.verified) counters.put(`resume:${id}:${visitor.resume}`, 1);
  if (networkKey) counters.put(networkKey, networkRequests + 1);
  counters.put(key, requests + 1);
  counters.put(usedKey, used + policy.unitsPerRequest);
  return {
    allowed: true,
    newSession: session ? undefined : id,
    cooldowns: activeCooldowns(counters, now),
  } as const;
}

/** Keeps the later of the stored and the given expiry. Run it in one transaction. */
export function recordProviderCooldown(
  counters: Counters,
  provider: string,
  until: number,
) {
  const key = `${COOLDOWN_PREFIX}${provider}`;
  if (until > Number(counters.get(key) ?? 0)) counters.put(key, until);
}
