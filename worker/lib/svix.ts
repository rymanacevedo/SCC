const SECRET_PREFIX = 'whsec_';
const TOLERANCE_SECONDS = 5 * 60;
const encoder = new TextEncoder();

// Matches a Svix signing secret: `whsec_` and a base64 key.
export const SVIX_SECRET_PATTERN = /^whsec_[A-Za-z0-9+/]+={0,2}$/;

function base64Bytes(value: string) {
  try {
    return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

export type SvixDelivery = {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
  body: string;
};

// Verifies a Svix webhook delivery: `HMAC-SHA256(<id>.<timestamp>.<body>)`
// under the base64 key after `whsec_`, against any `v1,<base64>` entry of the
// space-separated signature header, with the timestamp (Unix seconds) within
// five minutes of now. The comparison runs inside `crypto.subtle.verify`.
export async function verifySvixSignature(
  secret: string,
  { id, timestamp, signature, body }: SvixDelivery,
  now: number,
) {
  if (!id || !timestamp || !signature) return false;
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_SECONDS)
    return false;
  const keyBytes = base64Bytes(secret.slice(SECRET_PREFIX.length));
  if (!secret.startsWith(SECRET_PREFIX) || !keyBytes?.byteLength)
    throw new Error('Malformed Svix signing secret');
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const signed = encoder.encode(`${id}.${timestamp}.${body}`);
  for (const entry of signature.split(' ')) {
    const [version, value, ...rest] = entry.split(',');
    if (version !== 'v1' || !value || rest.length > 0) continue;
    const candidate = base64Bytes(value);
    if (
      candidate &&
      (await crypto.subtle.verify('HMAC', key, candidate, signed))
    )
      return true;
  }
  return false;
}
