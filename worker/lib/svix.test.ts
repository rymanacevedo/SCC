import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { signSvix } from '../../test/svix.ts';
import { verifySvixSignature } from './svix.ts';

const SECRET = `whsec_${Buffer.from('unit-test-svix-secret...').toString('base64')}`;
const NOW = Date.UTC(2026, 11, 20, 12);
const TIMESTAMP = Math.floor(NOW / 1000);
const ID = 'msg_unit_test';
const BODY = JSON.stringify({ type: 'email.complained' });
const DUMMY_V1 = `v1,${'A'.repeat(43)}=`;

afterEach(() => {
  mock.restore();
});

const validSignature = () =>
  signSvix(BODY, { id: ID, timestamp: TIMESTAMP, secret: SECRET });

const delivery = (signature: string) => ({
  id: ID,
  timestamp: String(TIMESTAMP),
  signature,
  body: BODY,
});

function paddedTo(targetLength: number, valid: string, validFirst: boolean) {
  const paddingLength = targetLength - valid.length - ' v2,'.length;
  const padding = `v2,${'x'.repeat(paddingLength)}`;
  return validFirst ? `${valid} ${padding}` : `${padding} ${valid}`;
}

test('rejects a signature header longer than 1024 characters before calling crypto.subtle.verify', async () => {
  const verify = spyOn(crypto.subtle, 'verify');
  const signature = paddedTo(1025, validSignature(), true);
  expect(signature.length).toBe(1025);

  expect(await verifySvixSignature(SECRET, delivery(signature), NOW)).toBe(
    false,
  );
  expect(verify).not.toHaveBeenCalled();
});

test('accepts a valid signature header of exactly 1024 characters', async () => {
  const verify = spyOn(crypto.subtle, 'verify');
  const signature = paddedTo(1024, validSignature(), false);
  expect(signature.length).toBe(1024);

  expect(await verifySvixSignature(SECRET, delivery(signature), NOW)).toBe(
    true,
  );
  expect(verify).toHaveBeenCalledTimes(1);
});

test('accepts up to 8 space-separated entries with the valid v1 signature last', async () => {
  const verify = spyOn(crypto.subtle, 'verify');
  const signature = [
    ...Array.from({ length: 7 }, () => DUMMY_V1),
    validSignature(),
  ].join(' ');
  expect(signature.split(' ')).toHaveLength(8);
  expect(signature.length).toBeLessThanOrEqual(1024);

  expect(await verifySvixSignature(SECRET, delivery(signature), NOW)).toBe(
    true,
  );
  expect(verify).toHaveBeenCalledTimes(8);
});

test.each([
  ['within the first 8 entries', true],
  ['as the 9th entry', false],
])(
  'rejects 9 space-separated entries before calling crypto.subtle.verify (valid signature %s)',
  async (_label, validFirst) => {
    const verify = spyOn(crypto.subtle, 'verify');
    const dummies = Array.from({ length: 8 }, () => DUMMY_V1);
    const signature = (
      validFirst
        ? [validSignature(), ...dummies]
        : [...dummies, validSignature()]
    ).join(' ');
    expect(signature.split(' ')).toHaveLength(9);
    expect(signature.length).toBeLessThanOrEqual(1024);

    expect(await verifySvixSignature(SECRET, delivery(signature), NOW)).toBe(
      false,
    );
    expect(verify).not.toHaveBeenCalled();
  },
);

test('rejects an oversized header before splitting or decoding even when the secret is malformed', async () => {
  const verify = spyOn(crypto.subtle, 'verify');
  const signature = 'a'.repeat(1025);

  expect(
    await verifySvixSignature('not-a-svix-secret', delivery(signature), NOW),
  ).toBe(false);
  expect(verify).not.toHaveBeenCalled();
});
