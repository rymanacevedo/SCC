import { DurableObject } from 'cloudflare:workers';
import { type BudgetPolicy, reserveBudget } from './lib/budget.ts';

export class RequestBudget extends DurableObject {
  reserve(policy: BudgetPolicy, route: string, visitor: string) {
    const storage = this.ctx.storage;
    return storage.transactionSync(() =>
      reserveBudget(storage.kv, policy, route, visitor, Date.now()),
    );
  }
}
