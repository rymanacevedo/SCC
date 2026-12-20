export const SUPPRESSION_REASONS = ['hard_bounce', 'complaint'] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];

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
    suppress(reason: SuppressionReason) {
      if (store.get(KEY) !== undefined) return;
      store.put(KEY, { reason, suppressedAt: now() });
    },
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
