import { DurableObject } from 'cloudflare:workers';
import {
  type BudgetPolicy,
  type Visitor,
  reserveBudget,
} from './lib/budget.ts';

export class RequestBudget extends DurableObject {
  reserve(policy: BudgetPolicy, route: string, visitor: Visitor) {
    const storage = this.ctx.storage;
    return storage.transactionSync(() =>
      reserveBudget(storage.kv, policy, route, visitor, Date.now()),
    );
  }
}
