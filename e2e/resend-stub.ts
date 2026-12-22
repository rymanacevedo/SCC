export interface CapturedEmail {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string | null;
}

const refusal = (statusCode: number, name: string, message: string) =>
  Response.json({ statusCode, name, message }, { status: statusCode });

const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

export function createResendStub() {
  const emails: CapturedEmail[] = [];

  async function capture(request: Request) {
    if (!/^Bearer \S+$/.test(request.headers.get('Authorization') ?? ''))
      return refusal(401, 'missing_api_key', 'Missing API key');
    const body = (await request.json().catch(() => undefined)) as
      | Record<string, unknown>
      | undefined;
    const { from, to, subject, html } = body ?? {};
    if (
      !text(from) ||
      !Array.isArray(to) ||
      !to.length ||
      !to.every(text) ||
      !text(subject) ||
      !text(body?.text) ||
      !text(html)
    )
      return refusal(422, 'validation_error', 'Invalid email');
    emails.push({
      from,
      to,
      subject,
      text: body.text,
      html,
      idempotencyKey: request.headers.get('Idempotency-Key'),
    });
    return Response.json({ id: crypto.randomUUID() });
  }

  return {
    handle(request: Request, url: URL) {
      if (url.pathname !== '/emails') return undefined;
      if (request.method === 'POST') return capture(request);
      if (request.method !== 'GET') return undefined;
      const to = url.searchParams.get('to');
      return Response.json(
        to === null ? emails : emails.filter((email) => email.to.includes(to)),
      );
    },
  };
}
