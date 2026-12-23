import { describe, expect, test } from 'bun:test';
import { APICallError, NoOutputGeneratedError, RetryError } from 'ai';
import { UpstreamTimeoutError } from '../worker/lib/deadline.ts';
import {
  GeneratedOutputLimitError,
  OutputTokenLimitError,
} from '../worker/services/generation.ts';
import {
  classifyGenerationFailure,
  isRateLimitError,
  runWithConcurrency,
  withRateLimitBackoff,
} from './execution.ts';

const apiError = (statusCode: number) =>
  new APICallError({
    message: `HTTP ${statusCode}`,
    url: 'https://api.example.com',
    requestBodyValues: {},
    statusCode,
    isRetryable: statusCode === 429,
  });

describe('runWithConcurrency', () => {
  test('clamps concurrency >= 1 and preserves deterministic result order', async () => {
    let active = 0;
    let peak = 0;
    const delays = [30, 5, 15, 1];

    const results = await runWithConcurrency(delays, 2, async (delay, idx) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, delay));
      active -= 1;
      return `${idx}:${delay}`;
    });

    expect(peak).toBeLessThanOrEqual(2);
    expect(results).toEqual(['0:30', '1:5', '2:15', '3:1']);
    expect(
      await runWithConcurrency([10, 20], 0, async (value) => value * 2),
    ).toEqual([20, 40]);
  });
});

describe('isRateLimitError', () => {
  test('detects APICallError 429 and RetryError wrapping 429', () => {
    const wrapped = new RetryError({
      message: 'Failed after retries',
      reason: 'maxRetriesExceeded',
      errors: [apiError(429), apiError(429)],
    });
    expect(isRateLimitError(apiError(429))).toBe(true);
    expect(isRateLimitError(wrapped)).toBe(true);
    expect(isRateLimitError(apiError(500))).toBe(false);
    expect(isRateLimitError(new Error('nope'))).toBe(false);
  });
});

describe('withRateLimitBackoff', () => {
  test('retries 429 errors with exponential backoff until succeeding', async () => {
    const sleeps: number[] = [];
    let calls = 0;

    const result = await withRateLimitBackoff(
      async () => {
        calls += 1;
        if (calls < 3) throw apiError(429);
        return 'ok';
      },
      {
        maxAttempts: 3,
        baseDelayMs: 100,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    );

    expect(result).toBe('ok');
    expect(calls).toBe(3);
    expect(sleeps).toEqual([100, 200]);
  });

  test('does not retry non-429 errors', async () => {
    let calls = 0;
    const sleeps: number[] = [];

    await expect(
      withRateLimitBackoff(
        async () => {
          calls += 1;
          throw apiError(500);
        },
        {
          maxAttempts: 3,
          baseDelayMs: 50,
          sleep: async (ms) => {
            sleeps.push(ms);
          },
        },
      ),
    ).rejects.toThrow('HTTP 500');

    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);
  });
});

describe('classifyGenerationFailure', () => {
  test('maps known model-fault errors and ignores provider errors', () => {
    expect(
      classifyGenerationFailure(
        new OutputTokenLimitError(6000, 6000, undefined),
      ),
    ).toBe('token_limit');
    expect(classifyGenerationFailure(new GeneratedOutputLimitError())).toBe(
      'over_limit',
    );
    expect(
      classifyGenerationFailure(new UpstreamTimeoutError('provider', 15_000)),
    ).toBe('timeout');
    expect(classifyGenerationFailure(new NoOutputGeneratedError())).toBe(
      'invalid_output',
    );
    expect(classifyGenerationFailure(apiError(429))).toBeUndefined();
  });
});
