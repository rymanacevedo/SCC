import { AUTH_PATHS } from '../shared/routes.ts';
import {
  AUTH_REFUSALS,
  type SaveVersionRequest,
  timelineIdSchema,
} from '../shared/schemas/timeline.ts';
import { EMAIL_CODE_ACTION } from '../shared/visitor.ts';
import { isClientAbort } from './lib/abort.ts';
import {
  EMAIL_BUDGET_POOL,
  type EmailBudgetNamespace,
} from './lib/email-budget.ts';
import type { EmailSuppressionNamespace } from './lib/email-suppression.ts';
import { validateTimelineEnvironment } from './lib/environment.ts';
import { emailHash } from './lib/hash.ts';
import { lazy } from './lib/lazy.ts';
import { describeErrorForLog } from './lib/log.ts';
import { networkHash } from './lib/network.ts';
import { apiError } from './lib/response.ts';
import type {
  ResumeTimelineNamespace,
  SessionCredentials,
} from './lib/resume-timeline.ts';
import { challenge, verifyVisitor } from './lib/turnstile.ts';
import { sendVerificationCode } from './services/resend.ts';

export const SESSION_COOKIE = '__Host-scc-session';
const SESSION_COOKIE_PATTERN =
  /(?:^|;\s*)__Host-scc-session=([a-f0-9]{64})\.([a-f0-9-]{36})\.([A-Za-z0-9_-]{43})(?:;|$)/;
const SESSION_COOKIE_ATTRIBUTES = 'Path=/; Secure; HttpOnly; SameSite=Lax';
const CLEAR_SESSION_COOKIE = `${SESSION_COOKIE}=; ${SESSION_COOKIE_ATTRIBUTES}; Max-Age=0`;
const NO_STORE = { 'Cache-Control': 'no-store' };

const ok = (body: unknown, init?: ResponseInit) =>
  Response.json(body, {
    ...init,
    headers: { ...NO_STORE, ...init?.headers },
  });

// A refusal the app tells apart by `code`; its `error` text is never shown.
const refuse = (
  status: number,
  code: (typeof AUTH_REFUSALS)[keyof typeof AUTH_REFUSALS],
  error: string,
  retryAfter?: number,
) =>
  Response.json(
    { error, code },
    {
      status,
      headers: {
        ...NO_STORE,
        ...(retryAfter === undefined
          ? {}
          : { 'Retry-After': String(retryAfter) }),
      },
    },
  );

const REFUSALS = {
  cooldown: [AUTH_REFUSALS.cooldown, 'Wait before sending a new code'],
  address: [AUTH_REFUSALS.addressLimit, 'Too many codes sent to this email'],
  network: [AUTH_REFUSALS.busy, 'Verification is temporarily busy'],
  global: [AUTH_REFUSALS.busy, 'Verification is temporarily busy'],
} as const;

function limited(
  route: string,
  { scope, retryAfter }: { scope: keyof typeof REFUSALS; retryAfter: number },
) {
  // oxlint-disable-next-line no-console
  console.log({ category: 'budget_rejected', route, scope, retryAfter });
  const [code, error] = REFUSALS[scope];
  return refuse(429, code, error, retryAfter);
}

export function createPersonalHistory(env: object) {
  const config = lazy(() => validateTimelineEnvironment(env));
  function owners() {
    const namespace: ResumeTimelineNamespace | undefined = (env as Partial<Env>)
      .RESUME_TIMELINE;
    if (!namespace) throw new Error('Missing Resume timeline binding');
    return namespace;
  }
  // Fails closed: without the binding nothing is sent or verified.
  function emailBudget() {
    const namespace: EmailBudgetNamespace | undefined = (env as Partial<Env>)
      .REQUEST_BUDGET;
    if (!namespace) throw new Error('Missing request budget binding');
    return namespace.getByName(EMAIL_BUDGET_POOL);
  }
  // Fails closed: without the binding no code is sent to anyone.
  function suppressions() {
    const namespace: EmailSuppressionNamespace | undefined = (
      env as Partial<Env>
    ).EMAIL_SUPPRESSION;
    if (!namespace) throw new Error('Missing Email suppression binding');
    return namespace;
  }
  // A fresh Managed Turnstile token for every code. An outage refuses the
  // request rather than letting unchecked email through.
  async function emailCheck(request: Request) {
    try {
      return (await verifyVisitor(env, request, EMAIL_CODE_ACTION))
        ? undefined
        : challenge(env);
    } catch (error) {
      if (isClientAbort(request, error)) throw error;
      // oxlint-disable-next-line no-console
      console.error({
        route: AUTH_PATHS.requestCode,
        category: 'turnstile_unavailable',
        ...describeErrorForLog(error),
      });
      return refuse(
        503,
        AUTH_REFUSALS.checkUnavailable,
        'Verification check unavailable',
      );
    }
  }
  async function ownerFor(email: string) {
    const ownerKey = await emailHash(
      config().emailHashPepper,
      'timeline',
      email,
    );
    return { ownerKey, owner: owners().getByName(ownerKey) };
  }
  function sessionFor(request: Request) {
    const match = request.headers.get('Cookie')?.match(SESSION_COOKIE_PATTERN);
    if (!match) return undefined;
    const [, ownerKey, id, secret] = match;
    return {
      owner: owners().getByName(ownerKey),
      session: { id, secret } satisfies SessionCredentials,
    };
  }
  const unauthorized = () =>
    apiError(401, 'Sign in to continue', undefined, NO_STORE);
  const conflict = (latest: unknown) =>
    Response.json(
      { error: 'Base version is not Latest', latest },
      { status: 412, headers: NO_STORE },
    );
  const signedOut = () =>
    ok({ ok: true }, { headers: { 'Set-Cookie': CLEAR_SESSION_COOKIE } });
  // A clean tab checking for a newer Latest, or a save retried on a timer,
  // says so, and the request does not count as the owner being active.
  const readOptions = (request: Request) => ({
    foreground: !new URL(request.url).searchParams.has('background'),
  });

  return {
    async requestCode({ email }: { email: string }, request: Request) {
      const {
        resendApiKey,
        resendBaseUrl,
        emailFrom,
        emailHashPepper,
        emailDailyLimit,
      } = config();
      const unchecked = await emailCheck(request);
      if (unchecked) return unchecked;

      const budget = emailBudget();
      const address = await emailHash(emailHashPepper, 'rate', email);
      const admission = await budget.admitSend({
        network: await networkHash(request),
        address,
      });
      if (!admission.allowed) return limited(AUTH_PATHS.requestCode, admission);

      // An address that bounced or complained gets no email, no challenge and
      // no daily unit. Either way out, it gets its wait and its count back;
      // only the network keeps its count.
      let suppressed: boolean;
      try {
        suppressed = await suppressions()
          .getByName(await emailHash(emailHashPepper, 'suppression', email))
          .suppressed();
      } catch (error) {
        await budget.refundSend(address);
        throw error;
      }
      if (suppressed) {
        await budget.refundSend(address);
        // oxlint-disable-next-line no-console
        console.log({
          category: 'email_suppressed_refused',
          route: AUTH_PATHS.requestCode,
        });
        return refuse(
          422,
          AUTH_REFUSALS.suppressed,
          'Verification codes cannot be sent to this email',
        );
      }

      const reservation = await budget.reserveDailySend(
        address,
        emailDailyLimit,
      );
      if (!reservation.allowed)
        return limited(AUTH_PATHS.requestCode, reservation);

      const { owner } = await ownerFor(email);
      const { challengeId, code } = await owner.requestCode();
      const sent = await sendVerificationCode({
        apiKey: resendApiKey,
        baseUrl: resendBaseUrl,
        from: emailFrom,
        to: email,
        code,
        challengeId,
        signal: request.signal,
      });
      if (sent.ok) return ok({ challengeId });
      await owner.discardChallenge(challengeId);
      // The email never went out: only the network keeps its count.
      await budget.refundSend(address, reservation.day);
      // oxlint-disable-next-line no-console
      console.error({
        route: AUTH_PATHS.requestCode,
        category: `resend_${sent.reason}`,
        resendStatus: sent.status,
        attempts: sent.attempts,
      });
      if (sent.reason === 'rejected')
        return apiError(400, 'Sign-in email rejected', {
          formErrors: [],
          fieldErrors: { email: ['Invalid email address'] },
        });
      return apiError(
        sent.reason === 'rate_limited' ? 503 : 502,
        'Verification code could not be sent',
      );
    },

    async verifyCode(
      {
        email,
        challengeId,
        code,
      }: {
        email: string;
        challengeId: string;
        code: string;
      },
      request: Request,
    ) {
      const admission = await emailBudget().admitVerifyAttempt(
        await networkHash(request),
      );
      if (!admission.allowed) return limited(AUTH_PATHS.verifyCode, admission);
      const { ownerKey, owner } = await ownerFor(email);
      const outcome = await owner.verifyCode(email, challengeId, code);
      if (outcome.status === 'wrong')
        return apiError(400, 'Verification code did not match', {
          formErrors: [],
          fieldErrors: { code: ['Verification code did not match'] },
        });
      if (outcome.status === 'invalid')
        return apiError(410, 'Verification code is no longer valid');
      const { id, secret } = outcome.session;
      return ok(
        { latest: outcome.latest },
        {
          headers: {
            'Set-Cookie': `${SESSION_COOKIE}=${ownerKey}.${id}.${secret}; ${SESSION_COOKIE_ATTRIBUTES}`,
          },
        },
      );
    },

    async cancelCode({
      email,
      challengeId,
    }: {
      email: string;
      challengeId: string;
    }) {
      const { owner } = await ownerFor(email);
      await owner.discardChallenge(challengeId);
      return ok({ ok: true });
    },

    async saveVersion(
      { resume, saveId, previousSaveId, baseVersionId }: SaveVersionRequest,
      request: Request,
    ) {
      const signedIn = sessionFor(request);
      const outcome = signedIn
        ? await signedIn.owner.saveVersion(
            signedIn.session,
            { resume, saveId, previousSaveId, baseVersionId },
            readOptions(request),
          )
        : ({ status: 'unauthorized' } as const);
      switch (outcome.status) {
        case 'unauthorized':
          return unauthorized();
        case 'conflict':
          return conflict(outcome.latest);
        case 'full':
          return apiError(409, 'Resume timeline is full', undefined, NO_STORE);
        default:
          return ok(
            { latest: outcome.latest },
            { status: outcome.status === 'created' ? 201 : 200 },
          );
      }
    },

    async readTimeline(request: Request) {
      const signedIn = sessionFor(request);
      const outcome = signedIn
        ? await signedIn.owner.readTimeline(
            signedIn.session,
            readOptions(request),
          )
        : ({ status: 'unauthorized' } as const);
      return outcome.status === 'found'
        ? ok({ versions: outcome.versions })
        : unauthorized();
    },

    // Ends this browser's session only. The answer is the same whether or
    // not there was one, and always drops the cookie.
    async signOut(_: object, request: Request) {
      const signedIn = sessionFor(request);
      if (signedIn) await signedIn.owner.signOut(signedIn.session);
      return signedOut();
    },

    async deleteTimeline(request: Request) {
      const signedIn = sessionFor(request);
      const outcome = signedIn
        ? await signedIn.owner.deleteTimeline(signedIn.session)
        : ({ status: 'unauthorized' } as const);
      return outcome.status === 'deleted' ? signedOut() : unauthorized();
    },

    async deleteVersion(request: Request, versionId: string) {
      const signedIn = sessionFor(request);
      if (!signedIn) return unauthorized();
      const id = timelineIdSchema.safeParse(versionId);
      const base = timelineIdSchema.safeParse(
        new URL(request.url).searchParams.get('baseVersionId'),
      );
      const outcome = await signedIn.owner.deleteVersion(
        signedIn.session,
        id.success ? id.data : '',
        base.success ? base.data : undefined,
      );
      switch (outcome.status) {
        case 'unauthorized':
          return unauthorized();
        case 'missing':
          return apiError(404, 'Resume version not found', undefined, NO_STORE);
        case 'conflict':
          return conflict(outcome.latest);
        case 'last':
          return apiError(
            409,
            'The only Resume version cannot be deleted on its own',
            undefined,
            NO_STORE,
          );
        default:
          return ok({ latest: outcome.latest });
      }
    },

    async readVersion(request: Request, versionId: string) {
      const signedIn = sessionFor(request);
      if (!signedIn) return unauthorized();
      const id = timelineIdSchema.safeParse(versionId);
      const outcome = await signedIn.owner.readVersion(
        signedIn.session,
        id.success ? id.data : '',
        readOptions(request),
      );
      switch (outcome.status) {
        case 'unauthorized':
          return unauthorized();
        case 'missing':
          return apiError(404, 'Resume version not found', undefined, NO_STORE);
        default:
          return ok({ version: outcome.version, resume: outcome.resume });
      }
    },
  };
}
