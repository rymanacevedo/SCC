const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

type Window = { limit: number; windowMs: number };

export const EMAIL_BUDGET_LIMITS = {
  address: [
    { limit: 5, windowMs: HOUR_MS },
    { limit: 10, windowMs: DAY_MS },
  ],
  networkSends: [
    { limit: 10, windowMs: MINUTE_MS },
    { limit: 60, windowMs: HOUR_MS },
  ],
  networkVerifyAttempts: [{ limit: 30, windowMs: 15 * MINUTE_MS }],
  networkCancels: [{ limit: 30, windowMs: 15 * MINUTE_MS }],
} as const satisfies Record<string, readonly Window[]>;

export const EMAIL_BUDGET_POOL = 'email-code';

type Store = {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): boolean;
  list(): Iterable<[string, unknown]>;
};

export type EmailSender = {
  network: string;
  address: string;
  cooldownMs: number;
};

type Refused<Scope extends string> = {
  allowed: false;
  scope: Scope;
  retryAfter: number;
};
export type SendAdmission =
  | { allowed: true; at: number }
  | Refused<'network' | 'cooldown' | 'address'>;
export type DailyReservation =
  | { allowed: true; day: number }
  | Refused<'global'>;
export type VerifyAdmission = { allowed: true } | Refused<'network'>;
export type CancelAdmission = VerifyAdmission;

export type EmailBudget = {
  admitSend(sender: EmailSender): SendAdmission;
  reserveDailySend(
    address: string,
    at: number,
    dailyLimit: number,
  ): DailyReservation;
  refundSend(address: string, at: number, day?: number): void;
  admitVerifyAttempt(network: string): VerifyAdmission;
  admitCancel(network: string): CancelAdmission;
};
export type EmailBudgetNamespace = {
  getByName(name: string): {
    [K in keyof EmailBudget]: (
      ...args: Parameters<EmailBudget[K]>
    ) => PromiseLike<Awaited<ReturnType<EmailBudget[K]>>>;
  };
};

const seconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

function log(store: Store, key: string, now: number) {
  const stored = store.get(key);
  return (Array.isArray(stored) ? (stored as number[]) : []).filter(
    (at) => at > now - DAY_MS,
  );
}

function wait(times: number[], windows: readonly Window[], now: number) {
  let longest = 0;
  for (const { limit, windowMs } of windows) {
    const inWindow = times.filter((at) => at > now - windowMs);
    if (inWindow.length >= limit)
      longest = Math.max(
        longest,
        inWindow[inWindow.length - limit] + windowMs - now,
      );
  }
  return longest;
}

function sweep(store: Store, now: number) {
  const day = Math.floor(now / DAY_MS);
  if (store.get('swept') === day) return;
  for (const [key, value] of Array.from(store.list())) {
    if (Array.isArray(value)) {
      if (!value.some((at) => at > now - DAY_MS)) store.delete(key);
    } else if (key.startsWith('sent:') && key !== `sent:${day}`)
      store.delete(key);
  }
  store.put('swept', day);
}

const refused = <Scope extends string>(scope: Scope, waitMs: number) =>
  ({ allowed: false, scope, retryAfter: seconds(waitMs) }) as const;

export function createEmailBudget(
  store: Store,
  clock: () => number,
): EmailBudget {
  function admitNetwork(
    key: string,
    windows: readonly Window[],
  ): VerifyAdmission {
    const now = clock();
    sweep(store, now);
    const attempts = log(store, key, now);
    const attemptWait = wait(attempts, windows, now);
    if (attemptWait) return refused('network', attemptWait);
    store.put(key, [...attempts, now]);
    return { allowed: true };
  }
  return {
    admitSend({ network, address, cooldownMs }) {
      const now = clock();
      sweep(store, now);
      const networkKey = `sends:${network}`;
      const addressKey = `address:${address}`;
      const networkSends = log(store, networkKey, now);
      const addressSends = log(store, addressKey, now);
      const networkWait = wait(
        networkSends,
        EMAIL_BUDGET_LIMITS.networkSends,
        now,
      );
      if (networkWait) return refused('network', networkWait);
      const last = addressSends.at(-1);
      const cooldown = last === undefined ? 0 : last + cooldownMs - now;
      const addressWait = wait(addressSends, EMAIL_BUDGET_LIMITS.address, now);
      if (addressWait) return refused('address', addressWait);
      if (cooldown > 0) return refused('cooldown', cooldown);
      store.put(networkKey, [...networkSends, now]);
      store.put(addressKey, [...addressSends, now]);
      return { allowed: true, at: now };
    },

    reserveDailySend(address, at, dailyLimit) {
      const now = clock();
      const day = Math.floor(now / DAY_MS);
      const key = `sent:${day}`;
      const sent = Number(store.get(key) ?? 0);
      if (sent >= dailyLimit) {
        this.refundSend(address, at);
        return refused('global', (day + 1) * DAY_MS - now);
      }
      store.put(key, sent + 1);
      return { allowed: true, day };
    },

    refundSend(address, at, day) {
      const now = clock();
      const addressKey = `address:${address}`;
      const addressSends = log(store, addressKey, now);
      const index = addressSends.lastIndexOf(at);
      if (index >= 0) store.put(addressKey, addressSends.toSpliced(index, 1));
      if (day === undefined) return;
      const sent = Number(store.get(`sent:${day}`) ?? 0);
      if (sent > 0) store.put(`sent:${day}`, sent - 1);
    },

    admitVerifyAttempt: (network) =>
      admitNetwork(
        `verify:${network}`,
        EMAIL_BUDGET_LIMITS.networkVerifyAttempts,
      ),
    admitCancel: (network) =>
      admitNetwork(`cancel:${network}`, EMAIL_BUDGET_LIMITS.networkCancels),
  };
}
