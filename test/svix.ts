import { createHmac } from 'node:crypto';

// The signature Svix (Resend's webhook sender) puts on a delivery: `v1,` and
// the base64 HMAC-SHA256 of `<id>.<timestamp>.<body>`, keyed by the base64
// bytes after `whsec_`. `timestamp` is in Unix seconds.
export function signSvix(
  body: string,
  { id, timestamp, secret }: { id: string; timestamp: number; secret: string },
) {
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}
