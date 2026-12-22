# ADR-0006: Email limits live in one `RequestBudget` pool behind a Turnstile check

- **Status:** Accepted
- **Date:** 2026-12-20
- **Context scope:** Worker (`worker`)

## Context

`POST /api/auth/request-code` sends email from `auth.avocadotechgroup.com`. Without limits, anyone could mail arbitrary addresses through it and burn the domain's reputation, `POST /api/auth/verify-code` could be used to guess codes across many challenges, and `POST /api/auth/cancel-code`, which needs no Turnstile token, could be scripted to wake a `ResumeTimeline` Durable Object for any email. The limits have to survive what an abuser controls: cancelling a challenge deletes an unverified owner's whole `ResumeTimeline` Durable Object, so nothing kept there can hold a cooldown.

## Decision

**1. A fresh Turnstile token per code.** Every `request-code` call carries a Managed Turnstile token in `X-SCC-Turnstile`, verified with action `email-code` (`EMAIL_CODE_ACTION`), so a token earned for Suggestions cannot be spent on email. A missing or refused token is answered `401` with the site key in the same header, which is how the app learns to render the widget; no site key ships in the app bundle and no Turnstile script loads before that answer. A Turnstile outage, timeout or missing configuration is `503 { code: "check-unavailable" }`: unchecked email is never sent.

**2. One pool, one transaction per step.** Every email counter lives in the single `RequestBudget` instance named `email-code` (`worker/lib/email-budget.ts`). Per-address and per-IP counters in separate instances would need a multi-object commit and a compensating refund for every partial refusal; one instance admits or refuses a send atomically. Load is bounded by the Turnstile check in front of it and by the global cap behind it.

**3. Sliding windows keyed by hashes.** A Sign-in email is keyed by its `rate` HMAC (`emailHash`), a network by the SHA-256 of `CF-Connecting-IP` (`networkHash`). Each key holds the timestamps of its last 24 hours, so windows slide instead of resetting at midnight:

- per Sign-in email: 60-second resend cooldown, 5 sends an hour, 10 sends in 24 hours;
- per network: 10 sends a minute, 60 sends an hour, 30 `verify-code` submissions in 15 minutes, 30 `cancel-code` calls in 15 minutes;
- globally: `EMAIL_DAILY_LIMIT` sends per UTC day (default `100`).

A daily sweep deletes keys with nothing in the last 24 hours.

**4. Order and refunds.** `request-code` runs: body validation, Turnstile, `admitSend` (network, then address), `reserveDailySend`, challenge, Resend. `admitSend` counts both the network and the address. A send that never happened gives the address back its cooldown and count and, if one was reserved, the day's global unit: `reserveDailySend` does this itself when the cap refuses, and `refundSend` does it after a final Resend failure. The network's count is never refunded. A client that disconnects mid-send refunds nothing, because the email may have gone out.

**5. Refusals name themselves.** A limit is `429` with `Retry-After` and a `code` in the body (`cooldown`, `address-limit`, `busy`). The network, verify-attempt, cancel and global limits all read `busy`, with the same text, so a response never shows which one fired or how large the global quota is.

**6. Fail closed.** A missing `REQUEST_BUDGET` binding or a Durable Object error is a `500` on all three routes, before any email is sent, code is checked or challenge is cancelled.

## Consequences

- Cancelling a challenge, or deleting an owner, never resets a limit.
- `cancel-code` is counted per network before the email is hashed or a `ResumeTimeline` is called, and has its own window so cancelling never spends `verify-code` attempts. A cancel whose challenge id is not the owner's pending challenge, including one for an email with no `ResumeTimeline` record, reads and writes nothing more: no transaction, alarm or `deleteAll()`.
- Every code request from a cold tab costs one refused round trip before the widget renders. That is the price of zero `Third-party script bytes` on first load and of keeping the site key out of the bundle.
- The `email-code` instance is a single point of contention. At the volumes the global cap allows this is negligible; a much larger cap would be the time to shard the per-network counters.
- The global cap resets at midnight UTC while the other windows slide.
- The per-network windows are sized for a library or workshop behind one public address.
- An address over its hourly or 24-hour limit is refused `address-limit` ahead of `cooldown`, so it never counts down to another refusal.
