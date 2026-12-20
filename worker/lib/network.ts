import { sha256Hex } from './hash.ts';

// The client's network as RequestBudget counts it: a hash, never the raw IP.
export function networkHash(request: Request) {
  return sha256Hex(request.headers.get('CF-Connecting-IP') || 'unknown');
}
