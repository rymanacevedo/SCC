# ADR-0003: Bounded upstream calls, dual output schemas, and client cancellation

- **Status:** Accepted
- **Date:** 2026-12-20
- **Context scope:** Worker (`worker`)

## Context

The Worker makes outbound calls to these upstreams, among others: the model provider (three Section generators, Match analysis and Role ideas), the Job providers (USAJOBS, JSearch and Jooble), GitHub (auto-reported and user-reported issues), and Turnstile (visitor verification). Left unbounded, those calls fail in four ways:

1. **Hung or uncancelled requests.** A slow upstream or a client that navigates away mid-generation wastes Worker wall time and provider spend unless deadlines and client disconnects abort in-flight calls—even when an upstream library ignores `AbortSignal`.
2. **Provider strict-mode schema rejections vs. unbounded output.** Strict-mode structured outputs may reject JSON Schema constraints such as `maxItems` and `maxLength`, yet trusting unconstrained model output risks oversized payloads and unbounded downstream processing.
3. **Reasoning-token truncation and retry costs.** Reasoning models count reasoning tokens against `maxOutputTokens`, so tight output caps truncate visible JSON (`finishReason === 'length'`). Unrestricted SDK retries would burn the request deadline and multiply provider spend; conversely, retrying a timed-out GitHub `POST /issues` can file duplicate issues (especially on `/api/report-issue`, which has no Fingerprint index).
4. **Misclassified failures.** Client disconnects logged as route errors pollute failure alerts, and exhausted SDK retries wrapped in `RetryError` hide the underlying provider HTTP status (such as `429`).

## Decision

**1. Every upstream call runs under `withDeadline`, which races an abort promise.** `worker/lib/deadline.ts` aborts the call's `AbortSignal` on timeout and settles immediately via `Promise.race` with `UpstreamTimeoutError`, so an upstream that ignores `AbortSignal` cannot keep the Worker request open.

- **Section generators (`worker/services/ai.ts`, through `generateStructured` in `worker/services/generation.ts`):** `45s` deadline (`SECTION_GENERATION_DEADLINE_MS`) spanning the initial attempt plus `1` retry (`SECTION_GENERATION_MAX_RETRIES = 1`). One retry absorbs transient `429`/`5xx` errors without burning the deadline or multiplying cost, and matches the `2`-attempt upfront budget reservation (`1 + SECTION_GENERATION_MAX_RETRIES`) in `worker/router.ts`. Timeouts return a `504` Error envelope (`timeout`).
- **Match analysis (`worker/services/job-match.ts`, through `generateStructured`):** `15s` deadline (`JOB_MATCH_DEADLINE_MS`) and **no retries** (`JOB_MATCH_MAX_RETRIES = 0`), because the user waits for one synchronous search that has already spent up to `6s` on retrieval. Each search therefore reserves one budget unit (`1 + JOB_MATCH_MAX_RETRIES`). Timeouts return a `504` Error envelope (`timeout`).
- **Role ideas (`worker/services/role-ideas.ts`, through `generateStructured`):** `10s` deadline (`ROLE_IDEAS_DEADLINE_MS`) and **no retries** (`ROLE_IDEAS_MAX_RETRIES = 0`), because the user waits for it and can ask again. Each request reserves one budget unit in the `role-ideas` bucket. Timeouts return a `504` Error envelope (`timeout`).
- **Job providers (`worker/services/jobs/`):** one attempt each, **no retries**: USAJOBS `4s` (`USAJOBS_DEADLINE_MS`), JSearch `3.5s` (`JSEARCH_DEADLINE_MS`), Jooble `4s` (`JOOBLE_DEADLINE_MS`). Each tier also has one shared `6s` deadline (`RETRIEVAL_DEADLINE_MS`), so a failover gets only the time that is left. An answer may hold at most `2 MiB` (`PROVIDER_RESPONSE_MAX_BYTES`), counted while it streams through the limiter of [ADR-0004](0004-bounded-json-body-limits.md), whatever `Content-Length` says. A longer one is cancelled before parsing and is a provider failure without a cooldown. An answer is asked to hold 10 Openings (JSearch, USAJOBS) or 20 (Jooble), so the cap leaves about 200 KiB or 100 KiB for each. The project has no documented field sizes from the providers, so the cap is a generous estimate, far above the 600 characters of description that are kept. Raise it if live answers come near it. Failover, cooldowns and the choice between `502` and `504` are in [ADR-0008](0008-hybrid-colorado-job-sourcing.md).
- **GitHub (`worker/services/github.ts`):** `10s` deadline (`GITHUB_REQUEST_DEADLINE_MS`) per call and **no retries**, so an issue creation that timed out after landing on GitHub is never sent twice. For `/api/errors`, the bounded fallback in [ADR-0002](0002-durable-error-dedup.md) recovers any timed-out create on a later report. Timeouts return a `502` Error envelope (`github_timeout`).
- **Turnstile (`worker/lib/turnstile.ts`):** `8s` deadline, no retries, sharing the request's `AbortSignal`.

**2. Client disconnects abort upstream calls and return `499`, not route failures.** `wrangler.jsonc` enables `enable_request_signal` (explicit on `compatibility_date` `2026-10-13`; becomes default on `2026-11-17`). Generation routes and Turnstile pass `request.signal` into `withDeadline`. `isClientAbort` (`worker/lib/abort.ts`) matches either `error === request.signal.reason` or `error.name === 'AbortError'` (since providers/fetch may throw a `DOMException` rather than the original reason). Route error middleware (`worker/middleware/errors.ts`) rethrows client aborts without logging a route failure, and the Worker entry (`worker/worker.ts`) logs `client_aborted` once and returns `499`.

**3. Generation output schemas are declared once and built twice, with generous token ceilings.** `shared/schemas/generation.ts` derives an unbounded schema (`SummarySchema`, `SkillsSchema`, `ExperienceSchema`) sent to the provider and a bounded schema (`BoundedSummarySchema`, `BoundedSkillsSchema`, `BoundedExperienceSchema`, capped at `GENERATED_OUTPUT_LIMITS`: 50 items and 2,000 code units) enforced by the Worker on the returned object before responding; over-limit output throws `GeneratedOutputLimitError` (`502`, `generated_output_limit`). Per-section `SECTION_MAX_OUTPUT_TOKENS` (`6000` summaries, `3000` skills, `4000` experience) sit well above the visible JSON so reasoning models have room to think. Match analysis follows the same pattern in `shared/schemas/jobs.ts`: `JobMatchAnalysisSchema` goes to the provider and `BoundedJobMatchAnalysisSchema` enforces `JOB_MATCH_LIMITS` (8 matches; 400 code units of `whyItFits`; 6 matched skills of 80; 4 qualification gaps of 240) under a `6000`-token ceiling (`JOB_MATCH_MAX_OUTPUT_TOKENS`). If generation stops with `finishReason === 'length'` and yields no usable output, the generator throws `OutputTokenLimitError` (`502`, `token_limit`). Match analysis throws it for every `length` finish (`refuseTruncated`), even when the JSON parses, because a cut-off list of matches can look complete. Role ideas do the same in `shared/schemas/role-ideas.ts` and `worker/services/role-ideas.ts`: `RoleIdeasSchema` goes to the provider and `BoundedRoleIdeasSchema` enforces `ROLE_IDEA_LIMITS` (3 to 5 ideas, or none; a searchable title of 120 code units; 240 of `whyItTransfers`) under a `4000`-token ceiling (`ROLE_IDEAS_MAX_OUTPUT_TOKENS`), refusing every `length` finish. Route error classification unwraps `RetryError.lastError` so exhausted provider retries still classify as `provider` (`502`) with their HTTP status and attempt count.

## Consequences

- Every outbound call has a hard wall-clock bound, and generation retries stay tightly coupled to the daily provider-attempt budget.
- Client disconnects stop in-flight generation work early without triggering error telemetry or 5xx alerts.
- Changing `SECTION_GENERATION_MAX_RETRIES`, `JOB_MATCH_MAX_RETRIES` or `ROLE_IDEAS_MAX_RETRIES` also changes `unitsPerRequest` in `worker/router.ts` and the effective daily generation capacity.
- Switching to a model with higher reasoning-token usage may require revisiting `SECTION_MAX_OUTPUT_TOKENS`, and loosening provider strict-mode compatibility in the future would still keep server-side bounded validation as defense in depth.
- A timed-out GitHub call fails the current request rather than retrying; for `/api/report-issue` the user can resubmit, and for `/api/errors` the Fingerprint index releases its claim so the next report reconciles against GitHub.

## Alternatives considered

- **Send bounded schemas (`maxItems`/`maxLength`) directly to the provider.** Rejected: strict-mode structured outputs can reject those JSON Schema keywords, causing provider-side 400s.
- **Retry GitHub issue creation on timeout.** Rejected: `POST /repos/{repo}/issues` is not idempotent, so a timeout after GitHub accepted the write would file duplicate issues.
- **Rely on `fetch`'s `signal` without racing an abort promise in `withDeadline`.** Rejected: a provider SDK or stub that ignores or swallows `AbortSignal` would hold the Worker request open past the deadline.
- **Log client disconnects in route error middleware as 500/502.** Rejected: user navigation during generation is normal behavior and would drown real upstream errors in logs.

Decided in https://github.com/rymanacevedo/SCC/issues/276.
