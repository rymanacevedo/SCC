import { createContextKey, type Middleware } from 'remix/router';
import { RESUME_HEADER } from '../../shared/visitor.ts';
import type { BudgetPolicy } from '../lib/budget.ts';
import { networkHash } from '../lib/network.ts';
import { apiError } from '../lib/response.ts';
import { challenge, verifyVisitor } from '../lib/turnstile.ts';

/** The provider cooldowns the admitted request's pool reported. */
export const providerCooldowns = createContextKey<
  Readonly<Record<string, number>>
>({});

const COOKIE = '__Host-scc-visitor';

export function createBudgetGuard(
  env: object,
  route: string,
  budgetPolicy: BudgetPolicy | (() => BudgetPolicy),
): Middleware {
  return async (context, next) => {
    const { request } = context;
    const namespace = (env as Partial<Env>).REQUEST_BUDGET;
    if (!namespace) throw new Error('Missing request budget binding');
    const policy =
      typeof budgetPolicy === 'function' ? budgetPolicy() : budgetPolicy;
    const requireVerification = policy.requireVerification !== false;
    let resume = '';
    let session: string | undefined;
    if (requireVerification) {
      resume = request.headers.get(RESUME_HEADER) ?? 'default';
      if (!/^[a-zA-Z0-9-]{1,64}$/.test(resume))
        return apiError(400, 'Invalid resume identifier.');
      session = request.headers
        .get('Cookie')
        ?.match(/(?:^|;\s*)__Host-scc-visitor=([a-f0-9-]{36})(?:;|$)/)?.[1];
    }
    const network = await networkHash(request);
    const verified = requireVerification
      ? await verifyVisitor(env, request)
      : false;
    const budget = namespace.getByName(policy.pool);
    const decision = await budget.reserve(policy, route, {
      network,
      session,
      resume,
      verified,
    });
    if (decision.allowed) {
      context.set(providerCooldowns, decision.cooldowns);
      const response = await next();
      if (decision.newSession)
        response.headers.append(
          'Set-Cookie',
          `${COOKIE}=${decision.newSession}; Path=/; Secure; HttpOnly; SameSite=Strict`,
        );
      return response;
    }
    if (decision.scope === 'challenge') return challenge(env);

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
