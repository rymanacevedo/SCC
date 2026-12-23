import {
  APICallError,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  RetryError,
} from 'ai';
import { UpstreamTimeoutError } from '../worker/lib/deadline.ts';
import {
  GeneratedOutputLimitError,
  OutputTokenLimitError,
} from '../worker/services/generation.ts';

export const FAILURE_REASONS = [
  'token_limit',
  'over_limit',
  'invalid_output',
  'timeout',
] as const;

export type FailureReason = (typeof FAILURE_REASONS)[number];

/** Maps model-fault generation errors to their recorded failure reason. */
export function classifyGenerationFailure(
  error: unknown,
): FailureReason | undefined {
  if (error instanceof OutputTokenLimitError) return 'token_limit';
  if (error instanceof GeneratedOutputLimitError) return 'over_limit';
  if (error instanceof UpstreamTimeoutError) return 'timeout';
  if (
    NoObjectGeneratedError.isInstance(error) ||
    NoOutputGeneratedError.isInstance(error)
  ) {
    return 'invalid_output';
  }
  return undefined;
}

export function isRateLimitError(error: unknown): boolean {
  if (APICallError.isInstance(error)) {
    return error.statusCode === 429;
  }
  if (RetryError.isInstance(error)) {
    if (isRateLimitError(error.lastError)) return true;
    return error.errors.some((entry) => isRateLimitError(entry));
  }
  return false;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function withRateLimitBackoff<T>(
  fn: () => Promise<T>,
  options: {
    maxAttempts?: number;
    baseDelayMs?: number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<T> {
  const maxAttempts = Number.isFinite(options.maxAttempts)
    ? Math.max(1, Math.floor(options.maxAttempts as number))
    : 3;
  const baseDelayMs = Number.isFinite(options.baseDelayMs)
    ? Math.max(0, options.baseDelayMs as number)
    : 1000;
  const sleep = options.sleep ?? defaultSleep;

  let attempt = 1;
  while (true) {
    try {
      return await fn();
    } catch (error) {
      if (!isRateLimitError(error) || attempt >= maxAttempts) {
        throw error;
      }
      await sleep(baseDelayMs * 2 ** (attempt - 1));
      attempt += 1;
    }
  }
}

/** Runs `worker` across `items` with bounded concurrency, preserving input order. */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Number.isFinite(concurrency)
    ? Math.max(1, Math.floor(concurrency))
    : 1;
  const results: R[] = Array.from({ length: items.length });
  let nextIndex = 0;

  const runner = async () => {
    while (true) {
      const index = nextIndex;
      if (index >= items.length) return;
      nextIndex += 1;
      results[index] = await worker(items[index] as T, index);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => runner()),
  );
  return results;
}
