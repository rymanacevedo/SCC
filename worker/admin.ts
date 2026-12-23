import { z } from 'zod';
import {
  ADMIN_DAYS,
  MONTH_PATTERN,
  ADMIN_SESSION_SECONDS,
  type DashboardQuery,
} from '../shared/admin.ts';
import type { ExportReport } from '../shared/exports.ts';
import type { JobFunnelCount } from '../shared/job-funnel.ts';
import { ADMIN_PATHS } from '../shared/routes.ts';
import {
  validateAdminEnvironment,
  validateTimelineEnvironment,
} from './lib/environment.ts';
import { randomToken, sha256Hex } from './lib/hash.ts';
import { apiError } from './lib/response.ts';
import type { createPersonalHistory } from './personal-history.ts';
import { sendEmail } from './services/resend.ts';

// SHA-256 of the canonical sign-in address. Keep personal addresses out of source.
const ADMIN_EMAIL_DIGEST =
  '403c57a0a345ebd7c6d83b8af1a4bfec9b9c8238ed9d082b0ba6b6836a8a51e0';
const noStore = { 'Cache-Control': 'no-store' };
const cookie = (secret: string, seconds: number) => ({
  ...noStore,
  'Set-Cookie': `__Host-scc-admin=${secret}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${seconds}`,
});
const session = (request: Request) =>
  request.headers
    .get('Cookie')
    ?.match(/(?:^|;\s*)__Host-scc-admin=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];
const accepted = () => Response.json({ ok: true }, { headers: noStore });
function parseHttpsOrigin(value?: string): URL | null {
  if (!value) return null;
  try {
    const origin = new URL(value);
    return origin.protocol === 'https:' ? origin : null;
  } catch {
    return null;
  }
}
export const redeemSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export const dashboardSchema = z.object({
  monthly: z
    .strictObject({ month: z.string().regex(MONTH_PATTERN).optional() })
    .optional(),
  days: z.literal(ADMIN_DAYS),
  filter: z.enum(['All', 'Submissions', 'Failures']),
  before: z.int().positive().optional(),
  visitor: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional(),
});

export function createAdmin(
  env: object,
  history: Pick<
    ReturnType<typeof createPersonalHistory>,
    'emailCheck' | 'reserveEmail'
  >,
) {
  function store() {
    const namespace = (env as Partial<Env>).ADMIN;
    if (!namespace) throw new Error('Missing admin binding');
    return namespace.getByName('dashboard');
  }
  return {
    async recordExport(report: ExportReport) {
      const visitor = (await sha256Hex(report.visitor)).slice(0, 16);
      await store().recordExport({ ...report, visitor });
      return accepted();
    },
    async countJobFunnel(count: JobFunnelCount) {
      await store().countJobFunnel(count);
      return accepted();
    },
    async link({ email }: { email: string }, request: Request) {
      const origin = parseHttpsOrigin(
        (env as { ADMIN_ORIGIN?: string }).ADMIN_ORIGIN,
      );
      if (!origin || origin.origin !== new URL(request.url).origin)
        return apiError(403, 'Use the configured admin origin');
      const check = await history.emailCheck(request);
      if (check) return check;
      const { resendApiKey, resendBaseUrl, emailFrom } =
        validateTimelineEnvironment(env);
      const { adminEmailDigests } = validateAdminEnvironment(env);
      const allowedDigests = new Set([
        ADMIN_EMAIL_DIGEST,
        ...adminEmailDigests,
      ]);
      if (!allowedDigests.has(await sha256Hex(email))) return accepted();
      const refund = await history.reserveEmail(
        email,
        request,
        ADMIN_PATHS.link,
      );
      if (refund instanceof Response) return accepted();
      const token = randomToken();
      const digest = await sha256Hex(token);
      const url = `${origin.origin}/admin#${token}`;
      let sent = false;
      try {
        await store().issue(digest);
        const delivery = await sendEmail(
          {
            apiKey: resendApiKey,
            baseUrl: resendBaseUrl,
            from: emailFrom,
            to: email,
            challengeId: crypto.randomUUID(),
            signal: request.signal,
          },
          {
            subject: 'Sign in to SCC admin',
            text: `Open this link to sign in to SCC admin. It works once and expires in 15 minutes. Ignore this email if you did not request it.\n\n${url}`,
          },
        );
        sent = delivery.ok;
        return accepted();
      } finally {
        if (!sent) {
          await refund();
          await store().revoke(digest);
        }
      }
    },
    async redeem({ token }: { token: string }) {
      const secret = randomToken();
      if (
        !(await store().redeem(await sha256Hex(token), await sha256Hex(secret)))
      )
        return apiError(401, 'Invalid or expired link', { headers: noStore });
      return Response.json(
        { ok: true },
        { headers: cookie(secret, ADMIN_SESSION_SECONDS) },
      );
    },
    async dashboard(query: DashboardQuery, request: Request) {
      const secret = session(request);
      const data =
        secret && (await store().read(await sha256Hex(secret), query));
      return data
        ? Response.json(data, { headers: noStore })
        : apiError(401, 'Admin sign-in required', { headers: noStore });
    },
    async logout(_: object, request: Request) {
      const secret = session(request);
      if (secret) await store().revoke(await sha256Hex(secret));
      return Response.json({ ok: true }, { headers: cookie('', 0) });
    },
  };
}
