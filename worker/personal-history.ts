import { AUTH_PATHS } from '../shared/routes.ts';
import {
  type SaveVersionRequest,
  timelineIdSchema,
} from '../shared/schemas/timeline.ts';
import { validateTimelineEnvironment } from './lib/environment.ts';
import { emailHash } from './lib/hash.ts';
import { lazy } from './lib/lazy.ts';
import { apiError } from './lib/response.ts';
import type {
  ResumeTimelineNamespace,
  SessionCredentials,
} from './lib/resume-timeline.ts';
import { sendVerificationCode } from './services/resend.ts';

export const SESSION_COOKIE = '__Host-scc-session';
const SESSION_COOKIE_PATTERN =
  /(?:^|;\s*)__Host-scc-session=([a-f0-9]{64})\.([a-f0-9-]{36})\.([A-Za-z0-9_-]{43})(?:;|$)/;
const NO_STORE = { 'Cache-Control': 'no-store' };

const ok = (body: unknown, init?: ResponseInit) =>
  Response.json(body, {
    ...init,
    headers: { ...NO_STORE, ...init?.headers },
  });

export function createPersonalHistory(env: object) {
  const config = lazy(() => validateTimelineEnvironment(env));
  function owners() {
    const namespace: ResumeTimelineNamespace | undefined = (env as Partial<Env>)
      .RESUME_TIMELINE;
    if (!namespace) throw new Error('Missing Resume timeline binding');
    return namespace;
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
  // A clean tab checking for a newer Latest says so, and the check does not
  // count as the owner being active.
  const readOptions = (request: Request) => ({
    foreground: !new URL(request.url).searchParams.has('background'),
  });

  return {
    async requestCode({ email }: { email: string }, request: Request) {
      const { resendApiKey, emailFrom } = config();
      const { owner } = await ownerFor(email);
      const { challengeId, code } = await owner.requestCode();
      const sent = await sendVerificationCode({
        apiKey: resendApiKey,
        from: emailFrom,
        to: email,
        code,
        challengeId,
        signal: request.signal,
      });
      if (sent.ok) return ok({ challengeId });
      await owner.discardChallenge(challengeId);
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

    async verifyCode({
      email,
      challengeId,
      code,
    }: {
      email: string;
      challengeId: string;
      code: string;
    }) {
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
            'Set-Cookie': `${SESSION_COOKIE}=${ownerKey}.${id}.${secret}; Path=/; Secure; HttpOnly; SameSite=Lax`,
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
        ? await signedIn.owner.saveVersion(signedIn.session, {
            resume,
            saveId,
            previousSaveId,
            baseVersionId,
          })
        : ({ status: 'unauthorized' } as const);
      switch (outcome.status) {
        case 'unauthorized':
          return unauthorized();
        case 'conflict':
          return Response.json(
            { error: 'Base version is not Latest', latest: outcome.latest },
            { status: 412, headers: NO_STORE },
          );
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
