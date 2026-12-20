import { sha256Hex } from './hash.ts';

export function networkHash(request: Request) {
  return sha256Hex(request.headers.get('CF-Connecting-IP') || 'unknown');
}
