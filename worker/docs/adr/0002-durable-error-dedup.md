# ADR-0002: Bounded durable fingerprint index for auto-reported error deduplication

- **Status:** Accepted
- **Date:** 2026-12-19
- **Context scope:** Worker (`worker`)

## Context

`createAutoReportedIssue` in `worker/services/github.ts` deduplicated Error telemetry by paging through every open `auto-reported` GitHub issue until it found a matching fingerprint or reached a short page. That had two structural defects:

1. **Unbounded work.** Every new fingerprint scaled linearly with the number of open `auto-reported` issues (one GitHub request per 100 issues). Even with `GITHUB_REQUEST_DEADLINE_MS` on each call, an attacker or outage that produced many issues could exhaust Worker subrequest limits and halt error reporting.
2. **Check-then-create race.** Two concurrent reports with the same normalized fingerprint could both finish scanning before either created an issue, filing duplicates.

## Decision

**1. Dedicated SQLite-backed Durable Object (`ErrorDedup`, binding `ERROR_DEDUP`).** Each `${repo}:${fingerprint}` maps to its own `ErrorDedup` Durable Object instance (added in migration `v2` in `wrangler.jsonc`). The Durable Object runs only synchronous `transactionSync` state transitions (`claim`, `confirmOpen`, `release`, implemented in `worker/lib/error-dedup.ts`); all GitHub HTTP calls run in the Worker under `GITHUB_REQUEST_DEADLINE_MS` (10s) so the Durable Object never holds wall-clock duration during upstream calls.

**2. Atomic claim with immediate deduplication and fenced lease recovery.** A cold miss atomically records a `pending` claim with a unique `claimToken` and a 30-second lease (`DEDUP_CLAIM_TTL_MS = 30_000`, safely above two 10-second GitHub calls). Concurrent reports for the same fingerprint see the active lease and dedupe immediately (`200 { ok: true }`) without calling GitHub. If GitHub fails, the Worker releases the claim so the next report retries; if the Worker crashes before releasing, the lease expires after 30 seconds. `confirmOpen` and `release` verify `claimToken` so a late completion never overwrites a newer claim.

**3. Lazy 1-page bounded fallback on index miss.** When a caller holds a cold-miss claim, it checks at most one page (`GITHUB_FALLBACK_MAX_PAGES = 1`, 100 newest open `auto-reported` issues sorted by `created` descending, ignoring pull requests). A match seeds the index without creating an issue. This covers pre-existing open issues without a manual backfill script and prevents duplicates when a previous `POST /issues` timed out after GitHub actually created the issue.

**4. Closed-issue re-report policy: recheck after 1 hour, create a new issue if closed.** A confirmed open issue deduplicates subsequent reports in zero GitHub calls for 1 hour (`DEDUP_RECHECK_TTL_MS = 3_600_000`). Once 1 hour has elapsed, one caller atomically claims a `recheck` and fetches `GET /repos/{repo}/issues/{number}` (1 bounded call). If `state === 'open'`, the 1-hour window refreshes. If `state === 'closed'` (or `404`/`410`), the Worker creates a new GitHub issue and tracks the new issue number, preserving closed triage history. If the status check fails upstream, the previous open entry is restored; if `POST /issues` fails after observing `closed`, the closed issue number is discarded so the next report recovers via the cold-miss path.

**5. Fail closed on index outages.** A missing `ERROR_DEDUP` binding or Durable Object error returns `502` on `/api/errors` without calling GitHub, matching `RequestBudget`.

## Consequences

**Positive**
- Every `/api/errors` request performs O(1) GitHub work regardless of total open issues: 0 calls on a fresh hit or active claim, at most 1 call on a fallback hit or open recheck, and at most 2 calls (`GET` + `POST`) on a cold create or closed-issue replacement.
- Concurrent identical reports create at most one GitHub issue.
- Closed issues cleanly re-report as new issues once observed closed after the 1-hour recheck window.

**Negative / costs**
- Adds a second Durable Object binding (`ERROR_DEDUP`) and migration `v2` in `wrangler.jsonc`, which requires `wrangler deploy` on first rollout (not `wrangler versions upload`).
- A pre-existing open issue older than the newest 100 open `auto-reported` issues is missed by the 1-page cold fallback and can produce at most one replacement issue before being indexed.
- Closing an issue takes up to 1 hour to be observed if errors continue arriving, trading immediate re-reporting for zero GitHub calls during error bursts.

## Alternatives considered

- **Workers KV.** Eventually consistent; cannot provide an atomic claim against concurrent reports.
- **Reuse `RequestBudget`.** Avoids a `v2` migration, but couples persistent fingerprint records to daily-resetting rate-limit pools.
- **Reopen closed issues.** Mutates closed triage history and requires `PATCH` handling; filing a fresh issue matches the repo's triage workflow.
- **Fixed TTL expiry without GitHub status checks.** Either files duplicates for still-open long-lived issues or suppresses recurrences of fixed bugs until expiry.
- **Coalesce concurrent requests on the in-flight GitHub call.** Holds concurrent Worker invocations open and couples their latency to upstream calls; immediate deduplication keeps latency bounded and relies on claim release for retries.
