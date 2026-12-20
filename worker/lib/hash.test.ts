import { expect, test } from 'bun:test';
import { constantTimeEqual, emailHash, hmacHex, sha256Hex } from './hash.ts';

test('SHA-256 and HMAC-SHA256 match the published test vectors', async () => {
  expect(await sha256Hex('abc')).toBe(
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  expect(await hmacHex('Jefe', 'what do ya want for nothing?')).toBe(
    '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
  );
});

test('an email hash is separated by domain and never contains the address', async () => {
  const pepper = 'pepper-pepper-pepper-pepper-pepper';
  const timeline = await emailHash(pepper, 'timeline', 'ada@example.com');
  expect(timeline).toMatch(/^[a-f0-9]{64}$/);
  expect(timeline).toBe(await hmacHex(pepper, 'timeline:ada@example.com'));
  expect(timeline).not.toBe(
    await emailHash(pepper, 'suppression', 'ada@example.com'),
  );
  expect(timeline).not.toBe(
    await emailHash(`${pepper}!`, 'timeline', 'ada@example.com'),
  );
});

test('constant-time comparison accepts only identical strings', () => {
  expect(constantTimeEqual('abc123', 'abc123')).toBe(true);
  expect(constantTimeEqual('abc123', 'abc124')).toBe(false);
  expect(constantTimeEqual('abc123', 'abc12')).toBe(false);
  expect(constantTimeEqual('abc', 'abcabc')).toBe(false);
  expect(constantTimeEqual('', '')).toBe(true);
  expect(constantTimeEqual('a', '')).toBe(false);
});
