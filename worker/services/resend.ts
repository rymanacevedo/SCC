import { withDeadline } from '../lib/deadline.ts';

export const RESEND_ATTEMPT_DEADLINE_MS = 8_000;
export const RESEND_MAX_ATTEMPTS = 2;
export const VERIFICATION_EMAIL_SUBJECT = 'Your SCC verification code';

export type SendOutcome =
  | { ok: true }
  | {
      ok: false;
      reason: 'rejected' | 'rate_limited' | 'unavailable';
      status: number | undefined;
      attempts: number;
    };

export function formatVerificationCode(code: string) {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

export function verificationEmail(code: string) {
  const shown = formatVerificationCode(code);
  const lines = [
    'Enter this code in the tab where you asked for it. It expires in 15 minutes and works once.',
    'Asking for a new code replaces this one.',
    "If you didn't ask for this code, you can ignore this email.",
  ];
  return {
    subject: VERIFICATION_EMAIL_SUBJECT,
    text: [`Your SCC verification code is ${shown}`, ...lines].join('\n\n'),
    html: [
      '<p>Your SCC verification code is</p>',
      `<p style="font-size:28px;font-weight:bold;letter-spacing:2px">${shown}</p>`,
      ...lines.map((line) => `<p>${line}</p>`),
    ].join(''),
  };
}

export async function sendVerificationCode({
  apiKey,
  baseUrl,
  from,
  to,
  code,
  challengeId,
  signal,
}: {
  apiKey: string;
  // Resend's API origin, or the loopback stub of an offline Flow test.
  baseUrl: string;
  from: string;
  to: string;
  code: string;
  challengeId: string;
  signal: AbortSignal;
}): Promise<SendOutcome> {
  const body = JSON.stringify({ from, to: [to], ...verificationEmail(code) });
  let status: number | undefined;
  for (let attempts = 1; ; attempts += 1) {
    const last = attempts >= RESEND_MAX_ATTEMPTS;
    try {
      status = await withDeadline(
        { upstream: 'resend', timeoutMs: RESEND_ATTEMPT_DEADLINE_MS, signal },
        async (attemptSignal) => {
          const response = await fetch(`${baseUrl}/emails`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
              'Idempotency-Key': `verification-code/${challengeId}`,
            },
            body,
            signal: attemptSignal,
          });
          await response.body?.cancel();
          return response.status;
        },
      );
    } catch (error) {
      if (signal.aborted) throw error;
      status = undefined;
    }
    if (status !== undefined && status >= 200 && status < 300)
      return { ok: true };
    if (status === 422)
      return { ok: false, reason: 'rejected', status, attempts };
    if (status === 429)
      return { ok: false, reason: 'rate_limited', status, attempts };
    if (last || (status !== undefined && status < 500))
      return { ok: false, reason: 'unavailable', status, attempts };
  }
}
