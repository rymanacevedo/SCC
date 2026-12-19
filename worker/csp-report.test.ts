import { expect, spyOn, test } from 'bun:test';
import { createApiRouter } from './router.ts';

function submit(body: string, headers: Record<string, string> = {}) {
  return createApiRouter({}).fetch(
    new Request('https://scc.example/api/csp-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/csp-report', ...headers },
      body,
    }),
  );
}

test('CSP reports log only a known directive and discard browser-supplied details', async () => {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    const body = JSON.stringify({
      'csp-report': {
        'effective-directive': 'script-src-elem',
        'document-uri': 'https://scc.example/?secret',
        'blocked-uri': 'https://secret.example',
        'script-sample': 'private text',
      },
    });
    expect((await submit(body)).status).toBe(204);
    expect(log.mock.calls).toEqual([
      [{ event: 'csp_violation', directive: 'script-src-elem' }],
    ]);
    log.mockClear();
    expect(
      (await submit(body.replace('script-src-elem', 'private text'))).status,
    ).toBe(400);
    expect((await submit('{')).status).toBe(400);
    expect((await submit(' '.repeat(8193))).status).toBe(413);
    expect(
      (await submit(body, { 'Content-Type': 'application/json' })).status,
    ).toBe(415);
    expect(
      (await submit(body, { 'Sec-Fetch-Site': 'cross-site' })).status,
    ).toBe(403);
    expect(log).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});
