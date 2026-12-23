import { summaries, summaryResponse } from './fixtures.ts';
import { analyzeOpenings, createJobProvidersStub } from './job-search-stub.ts';
import { createResendStub } from './resend-stub.ts';

export { summaryResponse };

function completionResponse(value: unknown) {
  return {
    id: 'resp_perf',
    object: 'response',
    created_at: 0,
    model: 'perf-stub',
    status: 'completed',
    output: [
      {
        type: 'message',
        role: 'assistant',
        id: 'msg_perf',
        status: 'completed',
        content: [
          {
            type: 'output_text',
            text: JSON.stringify(value),
            annotations: [],
          },
        ],
      },
    ],
    usage: { input_tokens: 1, output_tokens: 1 },
  };
}
if (import.meta.main) {
  const port = Number(process.env.PORT ?? 8788);
  const resend = createResendStub();
  const jobProviders = createJobProvidersStub();
  Bun.serve({
    port,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/health') return new Response('ready');
      const email = resend.handle(req, url);
      if (email) return email;
      const openings = await jobProviders.handle(req, url);
      if (openings) return openings;
      if (req.method === 'POST' && url.pathname.endsWith('/responses')) {
        const request = (await req.json()) as {
          input?: unknown;
          text?: {
            format?: { schema?: { properties?: Record<string, unknown> } };
          };
        };
        const properties = request.text?.format?.schema?.properties ?? {};
        const reply = () => {
          if ('summaries' in properties) return { summaries };
          if ('matches' in properties) return analyzeOpenings(request.input);
          return { expertRecommended: ['Teamwork'], other: [] };
        };
        return Response.json(completionResponse(reply()));
      }
      return new Response('not found', { status: 404 });
    },
  });
  console.log(`loopback stub listening on http://127.0.0.1:${port}`);
}
