import { z } from 'zod';
import { readBoundedJson } from './lib/body.ts';

// Browser reports can include full URLs, referrers and source text. Only
// retain a fixed directive name, even when the sender forges a report.
const reportSchema = z.object({
  'csp-report': z.object({
    'effective-directive': z.enum([
      'base-uri',
      'connect-src',
      'font-src',
      'form-action',
      'frame-ancestors',
      'frame-src',
      'img-src',
      'manifest-src',
      'media-src',
      'object-src',
      'script-src',
      'script-src-attr',
      'script-src-elem',
      'style-src',
      'style-src-attr',
      'style-src-elem',
      'worker-src',
    ]),
  }),
});

export async function handleCspReport(request: Request) {
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site')
    return new Response(null, { status: 403 });
  if (
    request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !==
    'application/csp-report'
  )
    return new Response(null, { status: 415 });

  const body = await readBoundedJson(request, 8192).catch(() => null);
  if (!body) return new Response(null, { status: 400 });
  if (!body.ok) return new Response(null, { status: 413 });
  const report = reportSchema.safeParse(body.value);
  if (!report.success) return new Response(null, { status: 400 });

  // oxlint-disable-next-line no-console
  console.log({
    event: 'csp_violation',
    directive: report.data['csp-report']['effective-directive'],
  });
  return new Response(null, { status: 204 });
}
