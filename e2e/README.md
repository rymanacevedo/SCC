# Flow tests

Run `bun run test:e2e` from the repo root. It builds the app, installs Chrome for
Testing from `browser.json` into ignored `.cache/scc-chrome` on demand, starts the
loopback stub and Vite preview (Worker in workerd), runs the explicit `.e2e.ts`
paths, and restores `.dev.vars` and removes temporary downloads and state.

Ports 8788 and 5199 must be free. Test targets are fixed localhost URLs; no deployed
origin argument is accepted. The country file is supplied to Miniflare through
`CLOUDFLARE_CF_FETCH_PATH`. Model and email credentials are placeholders. Browser
requests to third-party hosts are answered locally. Verify live Turnstile separately
using the [CSP rollout checks](../docs/runbooks/csp.md).

The loopback stub (`openai-stub.ts`, `127.0.0.1:8788`) answers the model's
`/v1/responses` and Resend's `POST /emails` (`resend-stub.ts`). The Worker reaches
it through `OPENAI_BASE_URL` and `RESEND_BASE_URL`; no email is sent. A Flow test
reads a Verification code from `GET /emails?to=<address>`. With the model pointed
at the stub the Worker skips Turnstile, for Suggestions and for Verification codes
alike.

Each run keeps its SQLite Durable Objects in a temporary directory of its own
(`SCC_E2E_STATE`), never in `.wrangler/state`, so it starts with no Resume
timelines, Email suppressions or spent email limits. The email pepper and webhook
secret are made up per run. `timeline.e2e.ts` waits out two real 60-second resend
cooldowns, so it takes about two minutes.

`bun run test` does not discover these filenames. Flow tests are never in hooks.
Fixtures moved byte-for-byte from the baseline perf tooling. `fixtures.ts` adds
the new prerequisites only while seeding the versioned storage envelope.
