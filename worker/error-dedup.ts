import { DurableObject } from 'cloudflare:workers';
import {
  claimEntry,
  confirmOpenEntry,
  releaseEntry,
} from './lib/error-dedup.ts';

export class ErrorDedup extends DurableObject {
  claim() {
    const storage = this.ctx.storage;
    return storage.transactionSync(() => claimEntry(storage.kv, Date.now()));
  }

  confirmOpen(claimToken: string, issueNumber: number | null) {
    const storage = this.ctx.storage;
    storage.transactionSync(() =>
      confirmOpenEntry(storage.kv, claimToken, issueNumber, Date.now()),
    );
  }

  release(claimToken: string, options?: { discardPrevious?: boolean }) {
    const storage = this.ctx.storage;
    storage.transactionSync(() =>
      releaseEntry(storage.kv, claimToken, options),
    );
  }
}
