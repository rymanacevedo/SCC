# Worker — Context Glossary

The Worker is a Cloudflare Workers service  that turns a user's answers to a resume **section** into AI-generated content, and reports issues to GitHub. Use these terms exactly; prefer them over generic synonyms ("service", "handler", "AI client", "boundary").

## Resume domain

### Section
One step of the resume builder — e.g. Summary, Skills, Experience. The user answers simple questions for a section; the Worker generates content for that section. "One section at a time" is the app's whole shape (see the root `AGENTS.md`).

### Section generator
A function that maps one section's input to AI-generated content. There are three, in `services/ai.ts`: `createSummaries`, `createSkills`, `createExperience`. Each takes the user's `prompt` (their section answers, already serialized to the `<job>…</job>` string the frontend builds) and returns structured output validated by a Zod schema. Each generator's prompt — system text, few-shot examples, the Blacklist — is co-located with it. Its output schema is the API contract: it lives in the shared context and is the one declaration both the generator and the API client use.

### Blacklist
A safety constant in `services/generation.ts` listing roles the generators must not write resume content for; on a match the generator returns general advice instead. Interpolated into every section generator's system prompt. Safety-critical — editing it changes what the product will and won't produce. Steers the model's *output*; refusing *input* is the Profanity filter's job.

### Profanity filter
A guard that refuses a request whose extracted text contains a disallowed word or role, before any model is called. Refuses input; the Blacklist, by contrast, steers output. One copy, on the Worker, so every caller is covered: each route supplies a text extractor and, optionally, the Error envelope `code` to refuse with. The three Section generation routes scan the prompt and any `previous` Suggestions, and send no `code`. Job search scans the target role and every text in the selected Sections; Role idea generation scans the interests and the same Sections. Both send `filtered`. A refusal names the matched term in the Error envelope.

## API surface

### Generation request
The body a builder page sends to a generation route: `{ prompt }` with a non-empty string prompt of at most `MAX_PROMPT_LENGTH` (50,000) code units, the section answers already serialized by the frontend. When regenerating Summary Suggestions, the request also includes the immediately preceding Suggestions as `previous` to guide variation. Only the job information supplies facts.

### Error envelope
The one shape every non-2xx `/api/*` response carries: `{ error }`, plus `issues` on every 400 (Zod 4 `flattenError` output, `{ formErrors, fieldErrors }`, both empty for a filtered request) and an optional machine-readable `code` when a status code covers distinct client-handled refusals (e.g. `owner-changed`, `filtered`). The status code (plus `code` when present) is the discriminator; the `error` text is for logs and tests, never shown to the user verbatim.

### Same-origin guard
The middleware that replaces CORS now that UI and API share one origin: rejects requests marked `Sec-Fetch-Site: cross-site` with 403 and bodies without the `application/json` content type with 415. Absent fetch-site metadata is accepted, including command-line callers. No configuration, no allowed-origin variable.

### Body limit
The per-route byte cap on an `/api/*` JSON request body, sized from the route's schema limits so every valid payload reaches validation while oversized payloads are rejected without buffering (see [ADR-0004](docs/adr/0004-bounded-json-body-limits.md)).

### Generated output limit
The server-side size cap enforced on the items and text every Section generator, Match analysis and Role idea generation returns, before the Worker responds (see [ADR-0003](docs/adr/0003-upstream-bounds-and-cancellation.md)).

### Output-token limit
The ceiling on tokens a model may produce for one generation, set per Section, for Match analysis and for Role ideas, sized to leave room for reasoning tokens as well as visible output (see [ADR-0003](docs/adr/0003-upstream-bounds-and-cancellation.md)).

## Reporting

### Error telemetry
The automatic report the app sends to `/api/errors` when a page throws: timestamp, URL, message and optional stack. The Worker turns it into an `auto-reported` GitHub issue, deduplicated through the Fingerprint index.
_Avoid_: crash report, error log

### Fingerprint index
The durable, per-fingerprint record (`ERROR_DEDUP`) that tracks an `auto-reported` GitHub issue and grants an atomic claim before the Worker creates one. Repeat reports dedupe without calling GitHub during the recheck window, reconcile against the tracked issue once that window elapses (filing a new issue if it was closed), and bound any cold-miss GitHub lookup to one page (see [ADR-0002](docs/adr/0002-durable-error-dedup.md)).
_Avoid_: dedup cache, issue scan

### User report
The signal a user sends from the Report an issue dialog to `/api/report-issue`: the page and the time, nothing typed. The Worker turns it into a `user-reported` GitHub issue.
_Avoid_: feedback, ticket

### Report sanitizing
Reducing a report to its structure: a canonical timestamp, the URL as the app route pattern it matched under the synthetic `https://app.invalid` origin (`/[unknown-route]` for any other path; the patterns are one list, `shared/routes.ts`), the error class name and canonical stack frames: no function name, a bounded line and column, and a file the client build published (`report-assets.json`), a known Node.js built-in or `[redacted]`. Free text (an error message, an upstream response body) is never kept; it becomes a placeholder with only its length, such as `[message omitted: 142 characters]`. Every field fits its report field limit (`REPORT_FIELD_LIMITS`). Both passes hold frames to the same published list, which the browser reads from its own origin and the Worker through its `ASSETS` binding; an unreadable list redacts every asset file. The browser's callers run it before sending; the Worker runs it again before any issue, fingerprint or log line (see [ADR-0001](../docs/adr/0001-reports-are-redacted-before-storage.md), system-wide).
_Avoid_: scrubbing, anonymizing

## Generation architecture

### Generation seam
The boundary where structured user input becomes AI output: the three Section generators, `Match analysis` (`analyzeMatches`) and `Role idea` generation (`brainstormRoleIdeas`, or `generateRoleIdeas` for the answer before its titles are cleaned). It is the surface Evals and Tests drive — a generator called in isolation, with no HTTP and no environment, fully exercises generation. Each generator takes its input plus an injected `LanguageModel` and optional `AbortSignal` (the injected model is the seam's second half; API routes pass the request's signal so a client disconnect cancels the provider call; see [ADR-0001](docs/adr/0001-env-driven-model-selection.md) and [ADR-0008](docs/adr/0008-hybrid-colorado-job-sourcing.md)).

### Model adapter (`resolveModel`)
The single place that turns validated environment config into a concrete `LanguageModel` — the only module that may name a concrete provider or model id. The section generators never do. It reads `OPENAI_API_KEY`, optional `OPENAI_BASE_URL` (omit → OpenAI cloud; set → a self-hosted or local OpenAI-compatible endpoint such as Ollama/LM Studio), and optional `OPENAI_MODEL` (omit → `DEFAULT_MODEL`). For a job match or a Role idea it prefers optional `JOBS_OPENAI_MODEL`, then `OPENAI_MODEL`, then `DEFAULT_MODEL`. The API router composes it once, on the first generation request, from validated environment and reuses it for that env; evals compose it (or any `LanguageModel`) themselves and wrap it for tracing/caching.

Introduced by [ADR-0001](docs/adr/0001-env-driven-model-selection.md) — **accepted and implemented.**

## Personal history

### Email suppression
The permanent, hash-keyed record that blocks SCC from sending further Verification codes to an address after a permanent bounce or spam complaint. One `EmailSuppression` Durable Object per address, named by its `suppression` hash and written only by the Resend webhook (see [ADR-0007](docs/adr/0007-email-suppression-per-hash-object.md)).
_Avoid_: blocklist, bounce list, unsubscribe

### Owner key
The domain-separated HMAC-SHA256 of a canonical Sign-in email under `EMAIL_HASH_PEPPER`. It names the owner's `ResumeTimeline` Durable Object, so no raw address appears in a name or in routing.
_Avoid_: email hash, user id

### Verification challenge
The one pending Verification code an Owner key can hold: a challenge id, a per-challenge salted hash of the code, the wrong-attempt count and a 15-minute expiry. A new one supersedes the last; it is deleted when used, cancelled, expired or guessed wrong five times.
_Avoid_: login attempt, pending code

### Owner session
A signed-in browser's access to one Resume timeline, carried by a browser-session cookie that names the Owner key, a session id and a secret. The Worker keeps only the secret's SHA-256. An owner holds at most ten; each ends after 80 idle minutes. Only a foreground request counts as activity: a read marked `?background=1` (a clean tab checking for a newer Latest) is authenticated without sliding the idle expiry.
_Avoid_: login, token

### Owner tag
An opaque per-owner value, `HMAC-SHA256(EMAIL_HASH_PEPPER, "owner-tag:<Owner key>")`, that verify returns and a tab keeps in `sessionStorage` (`scc:owner`). Every owner request sends it as `X-SCC-Owner`, and the Worker refuses one that does not match the cookie's Owner key with `401` `owner-changed`, so a tab still bound to an earlier Sign-in email never reaches the owner the browser-wide cookie now names. It reveals neither the Sign-in email nor the Owner key.
_Avoid_: user id, account id

## Job matching

### Opening
A real, externally retrieved Colorado job opportunity whose factual fields come verbatim from its source.
_Avoid_: listing, posting, job result

### Fair-chance status
Whether an Opening's source has verified the employer as fair-chance (`verified`) or not (`unknown`). Set strictly by source provenance, never inferred from job text.
_Avoid_: felon-friendly, second-chance flag, background-friendly

### Telework eligible
The work mode of a USAJOBS Opening whose holder may telework but which is not remote. It promises no hybrid schedule, so it is its own value: it appears in Any, On-site and Hybrid searches, never Remote, and is not a search option.
_Avoid_: hybrid, partly remote

### Job provider
A deterministic external source adapter that returns normalized Openings for a Colorado query. The query holds the area, the work arrangement and the role focus, and nothing else from the Resume. There are three: USAJOBS for federal Openings, and JSearch then Jooble for private-sector ones. Each gets one attempt under its own deadline (see [ADR-0003](docs/adr/0003-upstream-bounds-and-cancellation.md) and [ADR-0008](docs/adr/0008-hybrid-colorado-job-sourcing.md)).
_Avoid_: scraper, feed client, job API

### Provider cooldown
The time until which job search skips a Job provider because its quota ran out. The Request budget stores it and reports the active ones with each admitted request.
_Avoid_: backoff, circuit breaker, lockout

### Colorado area
One of the seven closed choices a job search is scoped to: the whole state or one named region. `services/jobs/areas.ts` is the one table of the cities each region covers; every Job provider query and the scope check read it.
_Avoid_: region, metro, location filter

### Candidate opening
A normalized Opening that passed the deterministic checks (https link, not expired, Colorado area, work arrangement, not a copy) and is offered to Match analysis under a positional candidate ID. At most 20 are offered: 5 slots are reserved for USAJOBS and 15 for private-sector Job providers, and either side fills what the other leaves. It becomes a Matched opening only when the analysis returns that ID.
_Avoid_: raw job, prospect

### Match analysis
The bounded AI assessment of how a Resume fits an Opening—fit level, fit rationale, matched skills, and qualification gaps—joined to the Opening without altering its source facts. One model call assesses all Candidate openings of a search, with a 15-second deadline and no retry (see [ADR-0003](docs/adr/0003-upstream-bounds-and-cancellation.md)).
_Avoid_: AI summary, ranking result, job recommendation

### Role idea
A transferable career direction, a searchable title and one sentence on why the person's skills carry over, generated by `brainstormRoleIdeas` from the chosen Resume Sections and optional interests. `POST /api/jobs/role-ideas` returns three to five, or none when only blacklisted content remains. One model call makes them, with a 10-second deadline and no retry (see [ADR-0003](docs/adr/0003-upstream-bounds-and-cancellation.md)). It calls no Job provider and has its own Request budget bucket, so it never uses the job search limit. It is not an Opening and never claims that one exists.
_Avoid_: role suggestion, recommended role, career path

### Matched opening
An Opening paired with its nested Match analysis, returned by `POST /api/jobs/search` with source facts intact.
_Avoid_: job match, search result, scored listing

### Job-search funnel
The hourly totals of job-search activity AdminDashboard keeps: visits, searches with at least one Matched opening, Shortlist saves and apply clicks by fit level, and fair-chance board clicks. Each is a bare count per hour and metric, never tied to a visitor or an Opening. Nothing is counted while `jobSearchDemo` is off. Browser reports are unverified, so the totals are signals, not proof of visits.
_Avoid_: job analytics, user tracking, conversion events

## Quality measurement

Test, Component test, Controller test, Contract test, Flow test, Eval, and Bake-off are system-wide terms; they live in the root [`GLOSSARY.md`](../GLOSSARY.md). The generation seam is the surface Tests and Evals drive.
