import type { Middleware } from 'remix/router';
import type { BudgetPolicy } from '../lib/budget.ts';
import { apiError } from '../lib/response.ts';

export function createBudgetGuard(
  env: object,
  route: string,
  policy: BudgetPolicy,
): Middleware {
  return async ({ request }, next) => {
    const namespace = (env as Partial<Env>).REQUEST_BUDGET;
    if (!namespace) throw new Error('Missing request budget binding');
    // Cloudflare supplies this header. Missing identities share one allowance.
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(ip),
    );
    const visitor = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    const budget = namespace.getByName(policy.pool);
    const decision = await budget.reserve(policy, route, visitor);
    if (decision.allowed) return next();

    // oxlint-disable-next-line no-console
    console.log({
      category: 'budget_rejected',
      route,
      scope: decision.scope,
      retryAfter: decision.retryAfter,
    });
    return apiError(
      429,
      'Request limit reached. Please try again later.',
      undefined,
      {
        'Retry-After': String(decision.retryAfter),
      },
    );
  };
}
