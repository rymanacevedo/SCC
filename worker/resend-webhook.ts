import { z } from 'zod';
import { RESEND_WEBHOOK_PATH } from '../shared/routes.ts';
import { signInEmailSchema } from '../shared/schemas/timeline.ts';
import { readBoundedBody } from './lib/body.ts';
import type {
  EmailSuppressionNamespace,
  SuppressionReason,
} from './lib/email-suppression.ts';
import { validateWebhookEnvironment } from './lib/environment.ts';
import { emailHash } from './lib/hash.ts';
import { lazy } from './lib/lazy.ts';
import { apiError } from './lib/response.ts';
import { verifySvixSignature } from './lib/svix.ts';

export const RESEND_WEBHOOK_BODY_LIMIT = 64 * 1024;
const MAX_RECIPIENTS = 50;

const recipients = z.array(z.string()).min(1);
const suppressingEventSchema = z.union([
  z.object({
    type: z.literal('email.bounced'),
    data: z.object({
      to: recipients,
      bounce: z.object({ type: z.literal('Permanent') }),
    }),
  }),
  z.object({
    type: z.literal('email.complained'),
    data: z.object({ to: recipients }),
  }),
]);

const acknowledged = () => Response.json({ ok: true });
const ANGLE_ADDRESS = /<([^<>]*)>\s*$/;
const bareAddress = (recipient: string) =>
  recipient.match(ANGLE_ADDRESS)?.[1] ?? recipient;

function suppression(
  body: string,
):
  | { reason: SuppressionReason; to: string[]; truncated?: number }
  | undefined {
  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return undefined;
  }
  const parsed = suppressingEventSchema.safeParse(event);
  if (!parsed.success) return undefined;
  const all = parsed.data.data.to;
  return {
    reason: parsed.data.type === 'email.bounced' ? 'hard_bounce' : 'complaint',
    to: all.slice(0, MAX_RECIPIENTS),
    ...(all.length > MAX_RECIPIENTS
      ? { truncated: all.length - MAX_RECIPIENTS }
      : {}),
  };
}

export function createResendWebhook(env: object) {
  const config = lazy(() => validateWebhookEnvironment(env));
  function suppressions() {
    const namespace: EmailSuppressionNamespace | undefined = (
      env as Partial<Env>
    ).EMAIL_SUPPRESSION;
    if (!namespace) throw new Error('Missing Email suppression binding');
    return namespace;
  }

  return async function handleResendWebhook(request: Request) {
    const { webhookSecret, emailHashPepper } = config();
    const body = await readBoundedBody(request, RESEND_WEBHOOK_BODY_LIMIT);
    if (!body.ok) return apiError(413, 'Request body too large');
    const signed = await verifySvixSignature(
      webhookSecret,
      {
        id: request.headers.get('svix-id'),
        timestamp: request.headers.get('svix-timestamp'),
        signature: request.headers.get('svix-signature'),
        body: body.text,
      },
      Date.now(),
    );
    if (!signed) {
      // oxlint-disable-next-line no-console
      console.log({
        route: RESEND_WEBHOOK_PATH,
        category: 'webhook_unsigned',
      });
      return apiError(401, 'Invalid webhook signature');
    }

    const report = suppression(body.text);
    if (!report) return acknowledged();

    const namespace = suppressions();
    const keys = new Set<string>();
    let unparsable = 0;
    for (const recipient of report.to) {
      const email = signInEmailSchema.safeParse(bareAddress(recipient));
      if (email.success)
        keys.add(await emailHash(emailHashPepper, 'suppression', email.data));
      else unparsable += 1;
    }
    await Promise.all(
      [...keys].map((key) => namespace.getByName(key).suppress(report.reason)),
    );
    // oxlint-disable-next-line no-console
    console.log({
      route: RESEND_WEBHOOK_PATH,
      category: 'email_suppressed',
      reason: report.reason,
      recipients: keys.size,
      ...(unparsable ? { unparsable } : {}),
      ...(report.truncated ? { truncated: report.truncated } : {}),
    });
    return acknowledged();
  };
}
