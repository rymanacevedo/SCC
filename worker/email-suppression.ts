import { DurableObject } from 'cloudflare:workers';
import {
  createEmailSuppression,
  type SuppressionReason,
} from './lib/email-suppression.ts';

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
