import { expect, test } from 'bun:test';
import { retryAfterMs } from './retry-after.ts';

const NOW = Date.UTC(2026, 11, 20, 12);

test('reads delay seconds', () => {
  expect(retryAfterMs('42', NOW)).toBe(42_000);
  expect(retryAfterMs(' 0 ', NOW)).toBe(0);
});

test('reads an HTTP date as the time left until it', () => {
  expect(retryAfterMs('Sun, 20 Dec 2026 12:00:42 GMT', NOW)).toBe(42_000);
});

test('a date already past means no wait', () => {
  expect(retryAfterMs('Sun, 20 Dec 2026 11:59:00 GMT', NOW)).toBe(0);
});

test.each([[undefined], [''], ['soon'], ['-5'], ['1.5']])(
  'ignores %p',
  (value) => {
    expect(retryAfterMs(value, NOW)).toBeUndefined();
  },
);
