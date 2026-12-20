export const SUPPRESSION_REASONS = ['hard_bounce', 'complaint'] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];

// Everything an Email suppression holds. The address itself is only ever the
// hashed name of the Durable Object.
export type Suppression = { reason: SuppressionReason; suppressedAt: number };

export type SuppressionStore = {
  get(key: string): unknown;
  put(key: string, value: Suppression): void;
};

const KEY = 'suppression';

export function createEmailSuppression(
  store: SuppressionStore,
  now: () => number,
) {
  return {
    // The first report stands: a redelivered or later event changes nothing,
    // and nothing here ever lifts a suppression.
    suppress(reason: SuppressionReason) {
      if (store.get(KEY) !== undefined) return;
      store.put(KEY, { reason, suppressedAt: now() });
    },
    // Callers learn only that an address is suppressed, never why.
    suppressed() {
      return store.get(KEY) !== undefined;
    },
  };
}

export type EmailSuppressionNamespace = {
  getByName(name: string): {
    suppress(reason: SuppressionReason): Promise<void>;
    suppressed(): Promise<boolean>;
  };
};
