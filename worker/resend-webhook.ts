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
// Resend accepts at most 50 recipients on one email.
const MAX_RECIPIENTS = 50;

const recipients = z.array(z.string()).min(1).max(MAX_RECIPIENTS);
// Only what decides a suppression is read; the rest of the event is dropped.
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

function suppression(
  body: string,
): { reason: SuppressionReason; to: string[] } | undefined {
  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return undefined;
  }
  const parsed = suppressingEventSchema.safeParse(event);
  if (!parsed.success) return undefined;
  return {
    reason: parsed.data.type === 'email.bounced' ? 'hard_bounce' : 'complaint',
    to: parsed.data.data.to,
  };
}

// Resend reports a permanent bounce or a spam complaint; SCC stops sending
// Verification codes to that address. It reads no Resume timeline and
// deletes nothing.
export function createResendWebhook(env: object) {
  const config = lazy(() => validateWebhookEnvironment(env));
  // Fails closed: an event that cannot be recorded is not acknowledged.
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

    // A soft bounce, another event type or a shape SCC does not read: a
    // redelivery would change nothing, so Resend is told it arrived.
    const report = suppression(body.text);
    if (!report) return acknowledged();

    const namespace = suppressions();
    const keys = new Set<string>();
    for (const recipient of report.to) {
      const email = signInEmailSchema.safeParse(recipient);
      if (email.success)
        keys.add(await emailHash(emailHashPepper, 'suppression', email.data));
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
    });
    return acknowledged();
  };
}
