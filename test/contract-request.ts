import {
  type BudgetPolicy,
  recordProviderCooldown,
  reserveBudget,
  type Visitor,
} from '../worker/lib/budget.ts';
import {
  createEmailBudget,
  type EmailBudgetNamespace,
} from '../worker/lib/email-budget.ts';
import {
  createEmailSuppression,
  type EmailSuppressionNamespace,
} from '../worker/lib/email-suppression.ts';
import {
  claimEntry,
  confirmOpenEntry,
  type DedupEntry,
  type ErrorDedupNamespace,
  releaseEntry,
} from '../worker/lib/error-dedup.ts';
import {
  createTimelineOwner,
  type ResumeTimelineNamespace,
} from '../worker/lib/resume-timeline.ts';

export function contractRequest(
  path: string,
  body: unknown = { prompt: '<job>Software Developer</job>' },
  { country = 'US', ...init }: RequestInit & { country?: string | null } = {},
) {
  const method = init.method ?? 'POST';
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type'))
    headers.set('Content-Type', 'application/json');
  const request = new Request(`https://scc.example${path}`, {
    ...init,
    method,
    headers,
    ...(method === 'GET' || method === 'HEAD'
      ? {}
      : { body: init.body ?? JSON.stringify(body) }),
  });
  if (country !== null)
    Object.defineProperty(request, 'cf', { value: { country } });
  return request;
}

export const unlimitedBudget = {
  getByName: () => ({
    reserve: async () => ({ allowed: true, cooldowns: {} }),
    recordProviderCooldown: async () => {},
    admitSend: async () => ({ allowed: true, at: 0 }) as const,
    reserveDailySend: async () => ({ allowed: true, day: 0 }) as const,
    refundSend: async () => {},
    admitVerifyAttempt: async () => ({ allowed: true }) as const,
    admitCancel: async () => ({ allowed: true }) as const,
  }),
};

/** One in-memory Request budget pool that treats every visitor as verified. */
export function createMemoryRequestBudget(
  clock: () => number = () => Date.now(),
) {
  const entries = new Map<string, number>();
  const counters = {
    get: (key: string) => entries.get(key),
    put: (key: string, value: number) => entries.set(key, value),
    list: ({ prefix = '' }: { prefix?: string } = {}) =>
      [...entries].filter(([key]) => key.startsWith(prefix)),
    delete: (key: string) => entries.delete(key),
  };
  return {
    entries,
    getByName: (_pool: string) => ({
      reserve: async (policy: BudgetPolicy, route: string, visitor: Visitor) =>
        reserveBudget(
          counters,
          policy,
          route,
          { ...visitor, verified: true },
          clock(),
        ),
      recordProviderCooldown: async (provider: string, until: number) =>
        recordProviderCooldown(counters, provider, until),
    }),
  };
}

export function createMemoryEmailBudget(
  clock: () => number = () => Date.now(),
): EmailBudgetNamespace & {
  names: () => string[];
  stored: (name: string) => Record<string, unknown>;
} {
  const stores = new Map<string, Map<string, unknown>>();
  return {
    getByName: (name) => {
      let entries = stores.get(name);
      if (!entries) {
        entries = new Map<string, unknown>();
        stores.set(name, entries);
      }
      const store = entries;
      const budget = createEmailBudget(
        {
          get: (key) => structuredClone(store.get(key)),
          put: (key, value) => {
            store.set(key, structuredClone(value));
          },
          delete: (key) => store.delete(key),
          list: () => [...store],
        },
        clock,
      );
      return {
        admitSend: async (sender) => budget.admitSend(sender),
        reserveDailySend: async (address, at, dailyLimit) =>
          budget.reserveDailySend(address, at, dailyLimit),
        refundSend: async (address, at, day) =>
          budget.refundSend(address, at, day),
        admitVerifyAttempt: async (network) =>
          budget.admitVerifyAttempt(network),
        admitCancel: async (network) => budget.admitCancel(network),
      };
    },
    names: () => [...stores.keys()],
    stored: (name) => Object.fromEntries(stores.get(name) ?? []),
  };
}

export function createMemoryEmailSuppression(
  clock: () => number = () => Date.now(),
): EmailSuppressionNamespace & {
  names: () => string[];
  stored: (name: string) => Record<string, unknown>;
  failWith: (error: Error | undefined) => void;
} {
  const stores = new Map<string, Map<string, unknown>>();
  let failure: Error | undefined;
  return {
    getByName: (name) => {
      const record = createEmailSuppression(
        {
          get: (key) => structuredClone(stores.get(name)?.get(key)),
          put: (key, value) => {
            const store = stores.get(name) ?? new Map<string, unknown>();
            stores.set(name, store);
            store.set(key, structuredClone(value));
          },
        },
        clock,
      );
      return {
        suppress: async (reason) => {
          if (failure) throw failure;
          record.suppress(reason);
        },
        suppressed: async () => {
          if (failure) throw failure;
          return record.suppressed();
        },
      };
    },
    names: () => [...stores.keys()],
    stored: (name) => Object.fromEntries(stores.get(name) ?? []),
    failWith: (error) => {
      failure = error;
    },
  };
}

export function createMemoryErrorDedup(
  clock: () => number = () => Date.now(),
): ErrorDedupNamespace & { clear: () => void; keys: () => string[] } {
  const stores = new Map<string, Map<string, DedupEntry>>();
  const storageFor = (name: string) => {
    let entries = stores.get(name);
    if (!entries) {
      entries = new Map<string, DedupEntry>();
      stores.set(name, entries);
    }
    return {
      get: (key: string) => entries.get(key),
      put: (key: string, value: DedupEntry) => {
        entries.set(key, value);
      },
      delete: (key: string) => entries.delete(key),
    };
  };
  return {
    getByName: (name: string) => {
      const storage = storageFor(name);
      return {
        claim: async () => claimEntry(storage, clock()),
        confirmOpen: async (claimToken, issueNumber) => {
          confirmOpenEntry(storage, claimToken, issueNumber, clock());
        },
        release: async (claimToken, options) => {
          releaseEntry(storage, claimToken, options);
        },
      };
    },
    clear: () => {
      stores.clear();
    },
    keys: () => [...stores.keys()],
  };
}

export function createMemoryResumeTimeline({
  clock = () => Date.now(),
  pepper,
  retentionMs,
}: {
  clock?: () => number;
  pepper: string;
  retentionMs: () => number;
}): ResumeTimelineNamespace & {
  names: () => string[];
  stored: (name: string) => Record<string, unknown>;
  alarmAt: (name: string) => number | undefined;
  runAlarm: (name: string) => Promise<void>;
} {
  const stores = new Map<string, Map<string, unknown>>();
  const alarms = new Map<string, number>();
  const ownerFor = (name: string) => {
    let entries = stores.get(name);
    if (!entries) {
      entries = new Map<string, unknown>();
      stores.set(name, entries);
    }
    const store = entries;
    return createTimelineOwner(
      {
        kv: {
          get: (key) => structuredClone(store.get(key)),
          put: (key, value) => {
            store.set(key, structuredClone(value));
          },
          delete: (key) => store.delete(key),
          list: ({ prefix = '' } = {}) =>
            [...store]
              .filter(([key]) => key.startsWith(prefix))
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([key, value]) => [key, structuredClone(value)]),
        },
        transaction: (run) => run(),
        now: clock,
        setAlarm: async (at) => {
          alarms.set(name, at);
        },
        deleteAll: async () => {
          stores.delete(name);
          alarms.delete(name);
        },
      },
      { pepper, retentionMs: retentionMs() },
    );
  };
  return {
    getByName: ownerFor,
    names: () => [...stores.keys()],
    stored: (name) => Object.fromEntries(stores.get(name) ?? []),
    alarmAt: (name) => alarms.get(name),
    runAlarm: (name) => ownerFor(name).alarm(),
  };
}

export const historyFlags = {
  getBooleanValue: async (key: string) => key === 'personalHistory',
};
