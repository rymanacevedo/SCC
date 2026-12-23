# SCC — Resume builder

SCC helps people write a resume by answering simple questions section by section.
The Remix v3 migration begins with a client-rendered shell and a JSON API fallback;
builder pages and API routes follow in separate migration tickets.

Use Node 24 (at least 24.3.0) and Bun 1.4.3. Install from the root with `bun install`.

[`.env.schema`](.env.schema), the environment schema, lists every environment key
the repo reads, which are secrets and what each accepts. Local secrets go in `.dev.vars`,
which git ignores: `OPENAI_API_KEY` and `GITHUB_TOKEN` are required, and
`ALLOWED_COUNTRIES` and `GITHUB_REPO` come from `wrangler.jsonc`. Sandcastle reads
`GH_TOKEN` from `.sandcastle/.env`, which git also ignores. `@sensitive` keys are
stored in Bitwarden Secrets Manager and synced locally with `bun run secrets:pull`
or to Cloudflare with `bun run secrets:sync`
([ADR-0005](docs/adr/0005-bitwarden-secrets-manager-sync.md),
[runbook](docs/runbooks/secrets-manager.md)). Declare a new key
in the environment schema in the PR that first reads it
([ADR-0002](docs/adr/0002-varlock-environment-schema.md)).

Varlock also reads `.env` and `.env.local` at the repo root, and git ignores every
`.env*` file except `.env.schema`, so such a file does not show in `git status`. A key
in one of them that the environment schema does not declare is treated as a required
secret. Clear stray keys out of `.env.local` before running `bun run env:check`.

- `bun run dev`: Vite client and Worker on http://localhost:5173.
- `bun run build` and `bun run preview`: build and serve in workerd.
- `bun run typecheck`: regenerate Worker types and check both TypeScript projects.
- `bun run env:check`: check values against the environment schema with
  [Varlock](https://varlock.dev), naming each key that is missing or malformed. Each
  value comes from `.dev.vars` if it is there, then from the `wrangler.jsonc` vars,
  then from the shell environment. A secret that is exported in the shell and absent
  from `.dev.vars` therefore passes, although the local Worker would not get it.
  A Worker key that is set to an empty string fails the check, because the Worker
  rejects it: leave an optional key such as `OPENAI_BASE_URL` out instead.
- `bun run preview:check`: read-only audit of Worker Preview build triggers,
  watch paths, pre-push build prediction, binding/secret isolation across
  Production, Previews Base, and a Named Preview, and Flagship feature flags;
  see [docs/runbooks/worker-previews.md](docs/runbooks/worker-previews.md).
- `bun run test`: deterministic Tests, with one shared happy-dom preload.
- `bun run test:e2e`: Flow tests in Chrome against loopback stubs; see
  [e2e/README.md](e2e/README.md).
- `bun run evals job-match --judge <model>`: measures Match analysis on paid models; see
  [evals/job-match.md](evals/job-match.md). Never part of Tests.
- `bun run evals role-ideas --judge <model>`: measures Role ideas the same way; see
  [evals/role-ideas.md](evals/role-ideas.md).

`app/` contains the browser application, `worker/` the API and generation seam,
`shared/` their schemas, `evals/` the model roster and corpus, and `test/` shared
Test support. Domain vocabulary starts at [GLOSSARY-MAP.md](GLOSSARY-MAP.md).
SCC uses Cloudflare request metrics. See [ADR-0003](docs/adr/0003-app-shell-csp.md)
for the analytics decision and [CSP rollout](docs/runbooks/csp.md) for verification.
Deployment and cutover remain dev-run; see [the runbook](docs/runbooks/remix-v3-cutover.md).

## Generation budget

Each verified resume gets 6 summary, 6 skills and 20 experience requests per UTC
day. Experience allows more requests because a resume can include several jobs.
The [route policies](worker/router.ts) share a ceiling of 100 admitted requests
per public IP in each UTC minute. Missing IPs share a fallback counter.

The first request for Suggestions prompts Turnstile verification. The Worker
checks the token, hostname and action before granting an allowance. A secure
HTTP-only session cookie and a random identifier in session storage link the
allowance to this resume. On a shared computer, close the browser tab between
visitors to discard answers, drafts, the backup and the identifier. Opening a
new tab requires verification even if the cookie remains. The Durable Object
stores identifiers, IP hashes and counters, clears them on the first request
after midnight UTC and never receives resume text.

Across visitors, 500 provider attempts are available per UTC day of admission.
Each generation reserves two attempts, including one possible retry. Reservations
are never refunded, even for failures, so at most 250 generations start per day.
Use a dedicated provider key for this deployment. Other deployments and evals
using the same key consume spend outside this counter.

Before rollout, size the attempt cap against the chosen model's rates and the
maximum prompt and output sizes. In Workers Logs, group `budget_rejected` by
`route` and `scope` and sum `generation_usage` input and output tokens for
completed calls. Use the provider's billing dashboard and alerts for actual
spend, including failures and retries. Token counts alone cannot enforce a
dollar limit.

### Deployment

1. Create a managed Turnstile widget for the app hostname. Set the Worker
   variable `TURNSTILE_SITE_KEY` and secret `TURNSTILE_SECRET_KEY` as a pair.
   For live local generation, set both in `.dev.vars` using a widget that allows
   localhost. The offline Flow test uses its loopback model stub without Turnstile.
2. Deploy the Worker with the `REQUEST_BUDGET` binding and SQLite migration in
   `wrangler.jsonc`. The first production migration requires `wrangler deploy`.
   Worker Previews ([runbook](docs/runbooks/worker-previews.md)) apply top-level
   SQLite migrations automatically to each preview's isolated Durable Objects.
3. Verify Suggestions on two browsers behind one IP and again in a new tab.
   Missing verification keys or unavailable storage block new paid sessions.
   Manual entry remains available.

## Reporting budgets

The two reporting routes reuse `REQUEST_BUDGET` with separate Durable Object
pools (`errors` and `report-issue`) so neither can starve the other or AI
generation, and without Turnstile challenges. The starting policies in
[worker/router.ts](worker/router.ts) reset at midnight UTC:

- `/api/errors`: 10 requests per hashed `CF-Connecting-IP` and 50 requests
  globally per UTC day.
- `/api/report-issue`: 3 requests per hashed `CF-Connecting-IP` and 20 requests
  globally per UTC day.

Missing IPs share one fallback bucket. Rejected requests return `429` with
`Retry-After`, log `budget_rejected` by `route` and `scope`, and never call
GitHub; missing bindings or storage errors fail closed before calling GitHub.
Direct GitHub activity (GitHub UI, `gh`, Sandcastle, or bots) does not pass
through the Worker and is unaffected. Scope `GITHUB_TOKEN` as a fine-grained
PAT limited strictly to `GITHUB_REPO` with `Issues: Read and write` only.

## Error deduplication

`/api/errors` deduplicates normalized error fingerprints through a dedicated
SQLite-backed Durable Object (`ERROR_DEDUP`, migration `v2` in `wrangler.jsonc`),
keyed by `${GITHUB_REPO}:${fingerprint}` ([ADR-0002](worker/docs/adr/0002-durable-error-dedup.md)):

- **Atomic claim:** The first report for an unindexed fingerprint claims a
  30-second lease; concurrent reports with the same fingerprint dedupe
  immediately (`200 { ok: true }`) without calling GitHub.
- **Bounded fallback:** On an index miss, the Worker checks at most one page
  (the newest 100 open `auto-reported` issues) under `GITHUB_REQUEST_DEADLINE_MS`
  to seed the index for pre-existing issues or timed-out creates, capping total
  work at 2 GitHub calls regardless of issue count.
- **Closed-issue policy:** Confirmed open issues dedupe in zero GitHub calls
  for 1 hour. After 1 hour, one report checks `GET /repos/{repo}/issues/{number}`;
  if still open the window refreshes, and if closed (or deleted) the Worker
  files a new issue and tracks it.
- **Fail closed:** Missing `ERROR_DEDUP` bindings or Durable Object errors
  return `502` on `/api/errors` without calling GitHub. Like `v1`, deploying
  migration `v2` requires `wrangler deploy`.
