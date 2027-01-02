import { summaries, summaryResponse } from './fixtures.ts';
import {
  analyzeOpenings,
  createJobProvidersStub,
  suggestRoleIdeas,
} from './job-search-stub.ts';
import modelFailure from './model-failure.json' with { type: 'json' };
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

export function serveStub(port: number) {
  const resend = createResendStub();
  const jobProviders = createJobProvidersStub();
  const failModel = process.env.SCC_STUB_MODEL_FAILURES === '1';
  let modelRequests = 0;
  return Bun.serve({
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
        modelRequests += 1;
        if (failModel && modelRequests % modelFailure.every === 0)
          return Response.json(
            { error: { message: modelFailure.message, type: 'server_error' } },
            { status: 500 },
          );
        const request = (await req.json()) as {
          input?: unknown;
          text?: {
            format?: { schema?: { properties?: Record<string, unknown> } };
          };
        };
        const properties = request.text?.format?.schema?.properties ?? {};
        const reply = () => {
          if ('summaries' in properties) return { summaries };
          if ('ideas' in properties) return suggestRoleIdeas(request.input);
          if ('matches' in properties) return analyzeOpenings(request.input);
          return { expertRecommended: ['Teamwork'], other: [] };
        };
        return Response.json(completionResponse(reply()));
      }
      return new Response('not found', { status: 404 });
    },
  });
}
if (import.meta.main) {
  const { port } = serveStub(Number(process.env.PORT ?? 8788));
  console.log(`loopback stub listening on http://127.0.0.1:${port}`);
}
