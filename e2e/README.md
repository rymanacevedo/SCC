# Flow tests

Run `bun run test:e2e` from the repo root. It builds the app, installs Chrome for
Testing from `browser.json` into ignored `.cache/scc-chrome` on demand, starts the
loopback stub and Vite preview (Worker in workerd), runs the explicit `.e2e.ts`
paths, and restores `.dev.vars` and removes temporary downloads and state.

Ports 8788 and 5199 must be free. Test targets are fixed localhost URLs; no deployed
origin argument is accepted. The country file is supplied to Miniflare through
`CLOUDFLARE_CF_FETCH_PATH`. Model, email and Job provider
credentials are placeholders. Browser requests to third-party hosts are answered locally. Verify live Turnstile separately
using the [CSP rollout checks](../docs/runbooks/csp.md).

The loopback stub (`openai-stub.ts`, `127.0.0.1:8788`) answers the model's
`/v1/responses` and Resend's `POST /emails` (`resend-stub.ts`). The Worker reaches
it through `OPENAI_BASE_URL` and `RESEND_BASE_URL`; no email is sent. A Flow test
reads a Verification code from `GET /emails?to=<address>`.

It also answers USAJOBS, JSearch, Jooble, Match analysis and Role ideas
(`job-search-stub.ts`). Role ideas are always the same three. The providers are reached
through `USAJOBS_BASE_URL`, `JSEARCH_BASE_URL` and `JOOBLE_BASE_URL`. The
role focus picks the reply: `OUTAGE_ROLE` fails the first search and then answers
without JSearch, `EMPTY_ROLE` finds nothing, and any other role finds Openings.
`GET /job-provider-calls` lists the calls received. With the model and all three
providers on the stub, the Worker turns `jobSearchDemo` on for the run.

With the model pointed at the stub (`OPENAI_BASE_URL` and `OPENAI_API_KEY`), the
Worker skips Turnstile for Suggestions, job searches and Role ideas. Skipping
Turnstile for Verification codes requires both the OpenAI and Resend loopback stubs
(`OPENAI_BASE_URL`/`OPENAI_API_KEY` and `RESEND_BASE_URL`/`RESEND_API_KEY`).

Each run keeps its SQLite Durable Objects in a temporary directory of its own
(`SCC_E2E_STATE`), never in `.wrangler/state`, so it starts with no Resume
timelines, Email suppressions or spent email limits. The email pepper and webhook
secret are made up per run. The runner shortens the resend cooldown to 2 seconds
with `RESEND_COOLDOWN_SECONDS`, so `timeline.e2e.ts` waits seconds, not minutes.

`bun run test` does not discover the `.e2e.ts` filenames. It does run
`openai-stub.test.ts`, which checks the stub's job search and Role ideas replies through
the Worker API router. Flow tests are never in hooks.
Fixtures moved byte-for-byte from the baseline perf tooling. `fixtures.ts` adds
the new prerequisites only while seeding the versioned storage envelope.

## Exploration (Bombadil trial)

`bun run test:explore [time limit]` (default `5m`) starts the same environment as
the Flow tests (`environment.ts`) and runs [Bombadil](https://github.com/antithesishq/bombadil)
against the preview. It clicks, types, scrolls and navigates at random and checks
the properties in `bombadil/spec.ts` after every action: no HTTP error pages,
uncaught exceptions, unhandled rejections or console errors; a stored envelope
always parses; a busy region settles within 15 seconds; the generic error page
never shows. Now and then it seeds a complete resume and opens a later Step,
since random text never gets past Info. It stops at the first violation and
writes the trace to `.cache/bombadil/trace.bin`; the command it prints replays it.

This is a Radar trial (Projects #322), not a CI check. The flow environment sets
`GITHUB_REPO` to a placeholder, so issue reports made while exploring fail
instead of filing issues.
