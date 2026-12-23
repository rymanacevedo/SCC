import { DurableObject } from 'cloudflare:workers';
import {
  type BudgetPolicy,
  type Visitor,
  recordProviderCooldown,
  reserveBudget,
} from './lib/budget.ts';
import { createEmailBudget, type EmailSender } from './lib/email-budget.ts';

export class RequestBudget extends DurableObject {
  private email = createEmailBudget(this.ctx.storage.kv, () => Date.now());

  admitSend(sender: EmailSender) {
    return this.ctx.storage.transactionSync(() => this.email.admitSend(sender));
  }

  reserveDailySend(address: string, at: number, dailyLimit: number) {
    return this.ctx.storage.transactionSync(() =>
      this.email.reserveDailySend(address, at, dailyLimit),
    );
  }

  refundSend(address: string, at: number, day?: number) {
    this.ctx.storage.transactionSync(() =>
      this.email.refundSend(address, at, day),
    );
  }

  admitVerifyAttempt(network: string) {
    return this.ctx.storage.transactionSync(() =>
      this.email.admitVerifyAttempt(network),
    );
  }

  admitCancel(network: string) {
    return this.ctx.storage.transactionSync(() =>
      this.email.admitCancel(network),
    );
  }

  reserve(policy: BudgetPolicy, route: string, visitor: Visitor) {
    const storage = this.ctx.storage;
    return storage.transactionSync(() =>
      reserveBudget(storage.kv, policy, route, visitor, Date.now()),
    );
  }

  recordProviderCooldown(provider: string, until: number) {
    const storage = this.ctx.storage;
    storage.transactionSync(() =>
      recordProviderCooldown(storage.kv, provider, until),
    );
  }
}
