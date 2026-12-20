# ADR-0007: Email suppression is one Durable Object per address hash, fed by a signed Resend webhook

- **Status:** Accepted
- **Date:** 2026-12-20
- **Context scope:** Worker (`worker`)

## Context

A Verification code sent to an address that permanently bounces, or whose owner marked it as spam, costs `auth.avocadotechgroup.com` its sending reputation every time it is repeated. Resend reports both through a webhook. SCC has to remember those addresses indefinitely, without keeping an address anywhere, and a person typing one has to be told to use another instead of waiting for an email that never comes.

## Decision

**1. One `EmailSuppression` Durable Object per address.** Its name is `HMAC-SHA256(EMAIL_HASH_PEPPER, "suppression:<canonical email>")` and its whole content is `{ reason: 'hard_bounce' | 'complaint', suppressedAt }` (`worker/lib/email-suppression.ts`). It is a class of its own, so **Delete all saved data** and the 180-day expiry, which wipe a `ResumeTimeline`, cannot lift a suppression, and the `suppression` prefix keeps its name from being joined to an Owner key or a rate key. The first report stands; nothing in the Worker removes one. Asking whether an address is suppressed writes nothing.

**2. `POST /api/webhooks/resend` is admitted by its signature alone.** Resend calls from its own servers, so the route has no Same-origin guard and no geo-restriction. It reads the raw body under a 64 KiB Body limit, then verifies the Svix signature (`worker/lib/svix.ts`): `HMAC-SHA256` of `<svix-id>.<svix-timestamp>.<body>` under the base64 key in `RESEND_WEBHOOK_SECRET`, matched against any `v1` entry of `svix-signature`, with the timestamp within five minutes of now. Anything else is `401` before the body is parsed. Message ids are not remembered: a replay inside the window can only repeat a write that changes nothing.

**3. Only permanent bounces and complaints suppress.** `email.bounced` with `data.bounce.type` of `Permanent`, and `email.complained`, suppress every address in `data.to` (at most 50, canonicalized like a Sign-in email; a `Name <address>` entry is read as its bare address). A transient or undetermined bounce, any other event and any shape the Worker does not read are answered `200` so Resend stops redelivering them. A failed write, a missing binding or missing configuration is `500`, so Resend redelivers until it is recorded.

**4. The webhook knows nothing of Resume timelines.** It reads and deletes none. A suppressed owner's saved history stays until it expires on its own; they can no longer sign in with that address.

**5. `request-code` checks suppression between the rate limits and the daily cap.** The order is body validation, Turnstile, `admitSend`, suppression, `reserveDailySend`, challenge, Resend (extending ADR-0006 item 4). A suppressed address is answered `422 { code: "suppressed" }` and `refundSend(address)` gives back its cooldown and count: no challenge, no daily unit, no call to Resend, and the network keeps its count. The check returns a boolean only, so no response or log can tell a bounce from a complaint, and the answer is the same whether or not the address owns a Resume timeline.

**6. Fail closed.** A missing `EMAIL_SUPPRESSION` binding or a Durable Object error on `request-code` is a `500` before any email is sent; the address gets its cooldown back.

## Consequences

- No raw address is stored or logged by the webhook; logs carry a reason, a recipient count and, when some entry in `data.to` is still not an email address, an `unparsable` count.
- A suppression cannot be listed or lifted by address without the pepper (see `docs/runbooks/personal-history.md`).
- Every code request touches one more Durable Object. An address that was never suppressed has an object with no storage.
- A `suppression`-key probe through `request-code` reveals that an address bounced or complained to anyone who passes Turnstile; it is rate limited per network and reveals nothing about saved history.
