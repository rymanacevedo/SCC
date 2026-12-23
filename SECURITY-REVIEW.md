# Security review concerns

The repo-specific concern is the lethal trifecta for AI agents. SCC holds
private data, takes in untrusted content, and talks to external services,
and the three must never be reachable from one another without a human in
between. Each bullet below records the code paths involved, what is in
place today and what is still a gap.

- **Private data stays in the worker.** `OPENAI_API_KEY`, `GITHUB_TOKEN` and
  `GITHUB_REPO` are read only through `worker/lib/environment.ts` and used
  only in `worker/services/model.ts` and `worker/services/github.ts`. Nothing
  under `app/` or `shared/` names them, and no response body, thrown error,
  log line or GitHub issue body carries their values. The user's resume
  answers, posted to `/api/summaries`, `/api/skills` and `/api/experience`
  (`worker/router.ts`), go to the model and come back to the same user; they
  are not persisted, logged, or copied into any other outbound call.
- **Untrusted content drives no outbound action.** Request bodies, model
  output and browser telemetry are all untrusted. The generation routes in
  `worker/services/ai.ts` give the model no tools, and its text goes back to
  the client only. The gap would open if model output could pick a URL, a
  label, a recipient or a follow-up call.
- **The GitHub write path.** `/api/errors` and `/api/report-issue` write
  browser-controlled payloads into GitHub issues with the repo token
  (`worker/services/github.ts`). In place: labels are fixed server-side
  (`bug` plus `auto-reported` or `user-reported`); the user-reported title is
  the constant `User-reported issue`; the auto-reported title is the error
  class name and path (`Auto-reported error: TypeError at /summary`), cut
  to the 256-character GitHub limit;
  auto-reported issues are deduplicated by fingerprint before a create;
  `buildAutoReportedIssueBody`, `buildUserReportedIssueBody` and the route
  error log store structure only: a canonical timestamp, the page's app
  route pattern under a synthetic origin (`shared/routes.ts`, checked
  against the app router by a test; any other path is `[unknown-route]`),
  the error class name and canonical stack frames with no function name, a
  bounded line and column, and a file the client build published
  (`report-assets.json`, read by the browser from its own origin before it
  sends and by the Worker through its `ASSETS` binding; no shape rule
  keeps an unpublished file), a known Node.js built-in or `[redacted]`. Worker log paths are API route
  patterns, from a second list checked against the Worker router.
  Error messages and GitHub error bodies are free text and are never
  stored, only their length, and a User report asks for no text at all
  (`shared/telemetryRedaction.ts`,
  `shared/stackFrames.ts`,
  `docs/adr/0001-reports-are-redacted-before-storage.md`); every
  field fits its `REPORT_FIELD_LIMITS` cap, the schemas refuse a field over
  that cap, and the route body limit is derived from them. No real host or
  path the browser chose is kept. Gaps: the token's scope is set in the
  Cloudflare dashboard, not checked in code. Issue bodies are later read by
  triage agents through `gh`; with free text, paths and function names
  gone, the browser chooses no word in them, only among fixed values and
  bounded numbers, which both body builders still fence as code
  (`worker/lib/markdown.ts`), and agents must still treat them as
  untrusted.
- **Public reads leak nothing.** Unauthenticated routes such as `GET
  /api/flags` (`worker/flags-route.ts`) return fixed, enumerated data and
  never echo `env`, request headers or free-form input.

## Accepted risks

Each entry is a risk the owner has decided to carry: what is accepted, what
is not, the bounds that must still hold, and the issue that records the
decision. The security brief says how reviewers rate findings against an
entry; this file does not. Add an entry in its own PR, never in the PR it
covers.

- **CI caches a pull request writes and then reads back**
  (rymanacevedo/Projects#160).
  - **Accepted:** `.github/workflows/ci.yml` runs on `pull_request` and may
    restore caches that an earlier run of the same pull request wrote: the
    Bun executable, which `oven-sh/setup-bun` caches by default, and Bun's
    package cache (`~/.bun/install/cache`), cached under an exact `bun.lock`
    key. Neither is checked against a digest after restore, and
    `bun install --frozen-lockfile` links cached packages as they are.
    Someone who can push to a pull request's branch can have one commit
    leave a changed executable or package in the cache; a later commit on
    that pull request then runs with it, and its `ci` result no longer
    depends on that commit alone.
  - **Covers:** findings that one of those two caches, the Bun executable
    cache or the Bun package cache, restores content written by an earlier
    run of the same pull request. Any other cache step in `ci.yml` is
    outside this entry.
  - **Does not cover:** a cache that a run on `main` or on another pull
    request can restore; a cache restored by a workflow that holds a secret
    or whose token has any write permission; a `restore-keys` or prefix
    match; a workflow triggered by `pull_request_target` or `workflow_run`.
    Each of those is rated on its own merits.
  - **Bounds:**
    - `ci.yml` triggers on `pull_request` only, so GitHub scopes every cache
      it writes to `refs/pull/<number>/merge`;
    - its job token is `contents: read`, and the job reads no secret,
      uploads no artifact and deploys nothing. The `GITHUB_TOKEN` and
      `OPENAI_API_KEY` its `env:check` step sets are stub strings written
      in the workflow, not `secrets` values;
    - every cache key is exact, with no `restore-keys`;
    - `ci.yml` is the only workflow file in `.github/workflows/`, and no
      other workflow restores these caches.
- **Shared per-network verify-code limit exhaustion** (#373).
  - **Accepted:** `POST /api/auth/verify-code` charges the per-network limit
    (`30` attempts per 15 minutes in `RequestBudget`) before checking
    whether the named `Verification challenge` exists, so an unauthenticated
    caller on a shared IP can exhaust that window for other users on the
    same IP until it resets.
  - **Covers:** availability findings where unauthenticated `verify-code`
    requests exhaust the shared per-network verify window on one IP.
  - **Does not cover:** bypassing the per-challenge 5-attempt limit;
    exhausting verify limits across other networks or globally; waking or
    writing arbitrary `ResumeTimeline` Durable Objects ahead of a network
    limit; or leaking whether a `Sign-in email` has a `Resume timeline` or
    pending `Verification challenge`.
  - **Bounds:**
    - the per-network `verify-code` limit is `30` attempts in a sliding
      15-minute window and is checked before calling `ResumeTimeline`;
    - per-challenge failed attempts remain capped at `5`, after which the
      `Verification challenge` is deleted;
    - `cancel-code` keeps its own separate per-network window (`30` /
      15 min) so cancellations cannot spend verify attempts.
- **Code requests replacing another user's pending Verification challenge**
  (#373).
  - **Accepted:** `POST /api/auth/request-code` stores a single pending
    `Verification challenge` per `Owner key` and replaces it on each
    accepted request without proving control of the `Sign-in email`, so a
    caller who knows the address and passes Turnstile can invalidate a
    `Verification code` the owner is typing and consume the address's hourly
    (`5`) and daily (`10`) send limits.
  - **Covers:** availability/griefing findings where a Turnstile-verified
    caller who knows a `Sign-in email` replaces a pending
    `Verification challenge` or consumes that address's send quota.
  - **Does not cover:** sending codes without a fresh `email-code` Turnstile
    token; bypassing the 60-second cooldown, per-address, per-network, or
    global daily send limits; revealing whether a `Sign-in email` has an
    existing `Resume timeline` or pending challenge; or granting an
    `Owner session` without the 6-digit `Verification code`.
  - **Bounds:**
    - every `request-code` requires a fresh Turnstile token scoped to action
      `email-code` and fails closed (`503`) on Turnstile outages;
    - per-address limits (60 s default cooldown, 5/hour, 10/24-hour sliding
      window), per-network limits (10/min, 60/hour), and global
      `EMAIL_DAILY_LIMIT` (default 100/UTC day; 10 in previews) remain
      enforced before creating a challenge or sending email;
    - unverified `request-code` responses reveal nothing about whether the
      address has an existing `Resume timeline` or pending challenge.
- **Suppressed-address disclosure on `request-code`**
  (#369, [Worker ADR-0007](worker/docs/adr/0007-email-suppression-per-hash-object.md)).
  - **Accepted:** `POST /api/auth/request-code` checks `EmailSuppression`
    before reserving the global daily send unit, creating a `Verification
    challenge`, or calling Resend, and answers `422` with `code: 'suppressed'`
    so a person whose address hard-bounced or complained is asked to try a
    different email address instead of waiting for a code that will never
    arrive (required by #369). A Turnstile-verified caller can therefore
    observe whether a `Sign-in email` is currently suppressed.
  - **Covers:** disclosure findings where `422 { code: 'suppressed' }` on
    `request-code` lets a Turnstile-verified caller tell whether an address
    previously bounced or generated a complaint.
  - **Does not cover:** probing suppression without a fresh `email-code`
    Turnstile token; bypassing per-network or per-address rate limits;
    distinguishing a hard bounce from a spam complaint; revealing whether an
    address has an existing `Resume timeline` or pending `Verification
    challenge`; storing or logging raw email addresses or suppression reasons;
    or exposing any separate suppression-lookup route.
  - **Bounds:**
    - every `request-code` requires a fresh Turnstile token scoped to action
      `email-code` and fails closed (`503`) on Turnstile outages;
    - per-network limits (10/min, 60/hour) and per-address limits (60 s
      default cooldown, 5/hour, 10/24-hour sliding window) run before the
      suppression check, and a suppressed refusal refunds only the address's
      cooldown and count (the network keeps its count);
    - `EmailSuppression` returns a boolean only, so responses and logs
      (`email_suppressed_refused`) never distinguish `hard_bounce` from
      `complaint` or reveal whether a `Resume timeline` exists;
    - no `Verification challenge` is created, no `EMAIL_DAILY_LIMIT` unit is
      reserved, and Resend is not called for a suppressed address; a missing
      `EMAIL_SUPPRESSION` binding or Durable Object error fails closed with
      `500` after refunding the address's cooldown.
