import {
  CHALLENGE_ACTION,
  CHALLENGE_HEADER,
  EMAIL_CODE_ACTION,
} from '../../shared/visitor.ts';
import { withDeadline } from './deadline.ts';
import { type EnvSchema, turnstileEnvironmentSchema } from './environment.ts';
import { apiError } from './response.ts';

export function challenge(env: object) {
  const { TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY } =
    turnstileEnvironmentSchema.parse(env);
  if (!TURNSTILE_SITE_KEY || !TURNSTILE_SECRET_KEY)
    throw new Error('Missing Turnstile configuration');
  return apiError(401, 'Verification required.', undefined, {
    [CHALLENGE_HEADER]: TURNSTILE_SITE_KEY,
    'Cache-Control': 'no-store',
  });
}

const FLOW_STUB = 'http://127.0.0.1:8788';
const FLOW_STUB_KEY = 'flow-stub';

export function flowStubbed(env: Partial<EnvSchema>, action: string) {
  const model =
    env.OPENAI_BASE_URL === `${FLOW_STUB}/v1` &&
    env.OPENAI_API_KEY === FLOW_STUB_KEY;
  if (action !== EMAIL_CODE_ACTION) return model;
  return (
    model &&
    env.RESEND_BASE_URL?.replace(/\/+$/, '') === FLOW_STUB &&
    env.RESEND_API_KEY === FLOW_STUB_KEY
  );
}

export async function verifyVisitor(
  env: Partial<EnvSchema>,
  request: Request,
  action: string = CHALLENGE_ACTION,
) {
  if (flowStubbed(env, action)) return true;
  const token = request.headers.get(CHALLENGE_HEADER);
  if (!token || token.length > 2048) return false;
  const { TURNSTILE_SECRET_KEY: secret, TURNSTILE_SITE_KEY } =
    turnstileEnvironmentSchema.parse(env);
  if (!secret || !TURNSTILE_SITE_KEY)
    throw new Error('Missing Turnstile configuration');
  return withDeadline(
    { upstream: 'turnstile', timeoutMs: 8000, signal: request.signal },
    async (signal) => {
      const response = await fetch(
        'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        {
          method: 'POST',
          body: new URLSearchParams({ secret, response: token }),
          signal,
        },
      );
      if (!response.ok) throw new Error('Turnstile unavailable');
      const result = (await response.json()) as {
        success?: boolean;
        hostname?: string;
        action?: string;
      };
      return (
        result.success === true &&
        result.hostname === new URL(request.url).hostname &&
        result.action === action
      );
    },
  );
}
