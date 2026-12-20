import { hmacHex } from '../../shared/hash.ts';
export { hmacHex, sha256Hex } from '../../shared/hash.ts';

export type EmailHashDomain = 'timeline' | 'suppression' | 'rate';

export function emailHash(
  pepper: string,
  domain: EmailHashDomain,
  canonicalEmail: string,
) {
  return hmacHex(pepper, `${domain}:${canonicalEmail}`);
}

export function constantTimeEqual(a: string, b: string) {
  let difference = a.length ^ b.length;
  for (let index = 0; index < a.length; index += 1)
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index % (b.length || 1));
  return difference === 0;
}

export function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}
