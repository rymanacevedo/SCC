import { RESEND_COOLDOWN_SECONDS } from '../../shared/schemas/timeline.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

type Window = { limit: number; windowMs: number };

// Every limit on Verification code email. The per-IP windows are wide enough
// for a library or workshop behind one public address.
export const EMAIL_BUDGET_LIMITS = {
  resendCooldownMs: RESEND_COOLDOWN_SECONDS * 1000,
  address: [
    { limit: 5, windowMs: HOUR_MS },
    { limit: 10, windowMs: DAY_MS },
  ],
  networkSends: [
    { limit: 10, windowMs: MINUTE_MS },
    { limit: 60, windowMs: HOUR_MS },
  ],
  networkVerifyAttempts: [{ limit: 30, windowMs: 15 * MINUTE_MS }],
} as const satisfies Record<string, number | readonly Window[]>;

// The one RequestBudget instance that holds every email counter, so a send is
// admitted or refused in a single transaction.
export const EMAIL_BUDGET_POOL = 'email-code';

type Store = {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): boolean;
  list(): Iterable<[string, unknown]>;
};

// `network` is a hash of the client IP and `address` the `rate` hash of the
// Sign-in email: no raw IP or email reaches storage.
export type EmailSender = { network: string; address: string };

type Refused<Scope extends string> = {
  allowed: false;
  scope: Scope;
  retryAfter: number;
};
export type SendAdmission =
  | { allowed: true }
  | Refused<'network' | 'cooldown' | 'address'>;
export type DailyReservation =
  | { allowed: true; day: number }
  | Refused<'global'>;
export type VerifyAdmission = { allowed: true } | Refused<'network'>;

export type EmailBudget = {
  admitSend(sender: EmailSender): SendAdmission;
  reserveDailySend(address: string, dailyLimit: number): DailyReservation;
  refundSend(address: string, day?: number): void;
  admitVerifyAttempt(network: string): VerifyAdmission;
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

// Milliseconds until the sliding windows admit one more, or 0 when they do now.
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

// Once a day, drop the logs nobody has added to for 24 hours and the send
// counts of earlier days.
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

// One synchronous transaction each. Only admitted requests create entries.
export function createEmailBudget(
  store: Store,
  clock: () => number,
): EmailBudget {
  return {
    // Counts a send against its network and its Sign-in email, and starts the
    // resend cooldown. Nothing here is undone by cancelling a challenge.
    admitSend({ network, address }) {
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
      const cooldown =
        last === undefined
          ? 0
          : last + EMAIL_BUDGET_LIMITS.resendCooldownMs - now;
      const addressWait = wait(addressSends, EMAIL_BUDGET_LIMITS.address, now);
      // A capped address says so, rather than counting down to another refusal.
      if (addressWait) return refused('address', addressWait);
      if (cooldown > 0) return refused('cooldown', cooldown);
      store.put(networkKey, [...networkSends, now]);
      store.put(addressKey, [...addressSends, now]);
      return { allowed: true };
    },

    // The global circuit breaker. A send it refuses was never made, so the
    // address gets its cooldown and count back; the network keeps its count.
    reserveDailySend(address, dailyLimit) {
      const now = clock();
      const day = Math.floor(now / DAY_MS);
      const key = `sent:${day}`;
      const sent = Number(store.get(key) ?? 0);
      if (sent >= dailyLimit) {
        this.refundSend(address);
        return refused('global', (day + 1) * DAY_MS - now);
      }
      store.put(key, sent + 1);
      return { allowed: true, day };
    },

    // Gives back the address's latest send and, when a `day` is named, that
    // day's global unit.
    refundSend(address, day) {
      const now = clock();
      const addressKey = `address:${address}`;
      const addressSends = log(store, addressKey, now);
      if (addressSends.length) store.put(addressKey, addressSends.slice(0, -1));
      if (day === undefined) return;
      const sent = Number(store.get(`sent:${day}`) ?? 0);
      if (sent > 0) store.put(`sent:${day}`, sent - 1);
    },

    admitVerifyAttempt(network) {
      const now = clock();
      sweep(store, now);
      const key = `verify:${network}`;
      const attempts = log(store, key, now);
      const attemptWait = wait(
        attempts,
        EMAIL_BUDGET_LIMITS.networkVerifyAttempts,
        now,
      );
      if (attemptWait) return refused('network', attemptWait);
      store.put(key, [...attempts, now]);
      return { allowed: true };
    },
  };
}
