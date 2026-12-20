export type FailureCode =
  | 'storage'
  | 'validation'
  | 'aborted'
  | 'network'
  | 'forbidden'
  | 'not-found'
  | 'method'
  | 'media-type'
  | 'rate-limited'
  | 'server';
export type Result<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      error: FailureCode;
      status?: number;
      retryAfter?: string;
      // The `code` of the Worker's error body, when it names its refusal.
      code?: string;
    };
