import { DurableObject } from 'cloudflare:workers';
import {
  createEmailSuppression,
  type SuppressionReason,
} from './lib/email-suppression.ts';

// One per suppressed address, named by its suppression hash. It is a class of
// its own so that deleting a Resume timeline can never lift a suppression.
export class EmailSuppression extends DurableObject {
  private record = createEmailSuppression(this.ctx.storage.kv, () =>
    Date.now(),
  );

  suppress(reason: SuppressionReason) {
    this.ctx.storage.transactionSync(() => this.record.suppress(reason));
  }

  suppressed() {
    return this.record.suppressed();
  }
}
