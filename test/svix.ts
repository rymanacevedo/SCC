import { createHmac } from 'node:crypto';

export function signSvix(
  body: string,
  { id, timestamp, secret }: { id: string; timestamp: number; secret: string },
) {
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}
