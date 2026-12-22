# Personal history: provisioning

## Rollout and rollback

The SCC [Flagship](./feature-flags.md) flag `personalHistory` defaults to **off**.
It controls new sign-ins through **Save my progress** and **Continue my resume**.
Keep it off during provisioning. Track removal in [#374](https://github.com/rymanacevedo/SCC/issues/374).

1. Deploy the app and Worker with the flag checks. From an allowed country, check
   `GET /api/flags` for `flags.personalHistory: false`. A missing key means the
   deployed code needs checking before rollout. Reload the app and confirm that
   a signed-out visitor can create a resume without either sign-in option.
2. Confirm the Durable Object bindings below. Verify the Resend domain and webhook,
   install the three secrets, and check both Turnstile keys on the app hostname.
   Use `bunx wrangler secret list` to inspect secret names. Never replace an existing pepper.
3. When ready for all visitors, run the following from the repo root.

```sh
bunx wrangler flagship flags set 60edd5e7-cc0b-4bb1-a9cd-db6decd34208 personalHistory --variation on
```

Check that `flags.personalHistory` is now `true` and reload the app. With a test
mailbox, save a resume, sign out, then continue using a fresh code after the
cooldown. Confirm the saved version opens and delete the test data.

To stop new sign-ins, run

```sh
bunx wrangler flagship flags set 60edd5e7-cc0b-4bb1-a9cd-db6decd34208 personalHistory --variation off
```

Verify `false` again. Open tabs refresh their controls on reload. The Worker checks
each code request and verification, so even a previously issued code cannot start
a session while off. Valid requests to those endpoints return `404`. Cancellation,
existing sessions (including saves, reads, deletion and sign-out), and the Resend
webhook stay available. Keep their secrets in place.

## Secrets

- `EMAIL_HASH_PEPPER`: 32 or more random characters, for example `openssl rand -base64 48`. Set it once with `wrangler secret put EMAIL_HASH_PEPPER` and never rotate it: every Owner key is derived from it, so a new value orphans every Resume timeline.
- `RESEND_API_KEY`: a Resend key with sending access only, scoped to `auth.avocadotechgroup.com`. Set it with `wrangler secret put RESEND_API_KEY`.

- `RESEND_WEBHOOK_SECRET`: the signing secret (`whsec_…`) Resend shows for the webhook below. Set it with `wrangler secret put RESEND_WEBHOOK_SECRET`. Until it is set the webhook answers `500` and Resend keeps retrying; code sending is unaffected.

For local work put them in `.dev.vars`.

## Optional vars

- `EMAIL_FROM`: the sender. Defaults to `SCC Resume Builder <login@auth.avocadotechgroup.com>`.
- `TIMELINE_RETENTION_DAYS`: whole days of inactivity before a Resume timeline is deleted, counted from its first saved Resume version. Defaults to `180`. Lowering it never shortens a period an owner already has. A sign-in that saves nothing keeps its Sign-in email only until its last session ends.

- `EMAIL_DAILY_LIMIT`: Verification code emails sent per UTC day across every Sign-in email. Defaults to `100`. Raise it one warm-up wave at a time.
- `RESEND_BASE_URL`: where Verification code emails are posted (`<base>/emails`), with `RESEND_API_KEY` as the bearer. Defaults to `https://api.resend.com`. Leave it unset in production: only the Flow test runner sets it, to its loopback stub.
- `RESEND_COOLDOWN_SECONDS`: whole seconds one Sign-in email waits between Verification codes. Defaults to `60`. Leave it unset in production: only the Flow test runner sets it, to `2`, so a journey can meet the cooldown and send again without waiting a minute. The app's own countdown after a send stays at 60 seconds.

## Turnstile

Every Verification code request needs a Turnstile token, so Save my progress and Continue my resume fail closed (`Verification check couldn't load. Please try again.`) until both keys are set.

- Use a **Managed** widget that lists the app hostname. The Suggestion widget's `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are reused; the Worker tells the two uses apart by action (`email-code`).
- For local work the widget must also allow `localhost`.

## Limits

Verification code limits are counted in the `REQUEST_BUDGET` pool `email-code` (Worker ADR-0006) and need no setup. In Workers Logs, group `budget_rejected` by `route` (`/api/auth/request-code`, `/api/auth/verify-code`, `/api/auth/cancel-code`) and `scope` (`cooldown`, `address`, `network`, `global`) to see which limit is firing; `turnstile_unavailable` marks a failed check.

## Resend domain

- Verify `auth.avocadotechgroup.com` (DKIM, SPF, DMARC) and keep it for Verification codes only.
- Turn open tracking and click tracking off on the domain. The API has no per-email switch, so the email contract depends on this setting.

## Resend webhook

Bounces and spam complaints reach SCC through one Resend webhook (Worker ADR-0007).

- In Resend, add a webhook for `https://<app host>/api/webhooks/resend` subscribed to `email.bounced` and `email.complained` only, then copy its signing secret into `RESEND_WEBHOOK_SECRET`.
- The route skips the geo-restriction in the Worker. If a Cloudflare WAF or zone rule blocks by country or bot score, exempt this path, or Resend's deliveries never arrive.
- Rotating the signing secret in Resend means setting the new value at once; deliveries signed with the old one are refused `401` and Resend retries them.
- In Workers Logs: `email_suppressed` (with `reason`, a recipient count and, when some recipient could not be read as an address, an `unparsable` count) marks a recorded event, `webhook_unsigned` a refused delivery, `email_suppressed_refused` a code request for a suppressed address. None carries an address.
- A suppression is permanent and keyed by a hash, so it cannot be looked up or lifted by address from the dashboard. Lifting one means computing `HMAC-SHA256(EMAIL_HASH_PEPPER, "suppression:<canonical email>")` and deleting that `EmailSuppression` object's storage by hand.

## Deviations from the spec

- **Owner tag (`X-SCC-Owner`).** Spec #361 authenticates owner routes by the session cookie alone. The Worker also returns an Owner tag from verify and requires it as the `X-SCC-Owner` header on every owner request and on sign-out; a missing or different tag is answered `401` with code `owner-changed` (Worker ADR-0005 item 13). A client that omits the header gets `401` on every owner route even with a valid cookie.
- **Retention clock.** A sign-in that saves nothing does not start the 180-day clock (Worker ADR-0005 item 6).
- **Superseded save ids.** Saves may name up to 8 older unconfirmed saves in `supersededSaveIds` besides `previousSaveId` (Worker ADR-0005 item 8).

## Durable Objects

`wrangler.jsonc` binds `RESUME_TIMELINE` (migration `v3`) and `EMAIL_SUPPRESSION` (migration `v4`). Wrangler applies these migrations on deploy. Both bindings already exist on `scc`.

## Flow tests

The Worker returns `personalHistory: true` for Flow tests when both the model and
email provider use the loopback stubs below. This leaves the Cloudflare flag unchanged.

- Turnstile is skipped only when the model points at the loopback stub (`OPENAI_BASE_URL=http://127.0.0.1:8788/v1`, `OPENAI_API_KEY=flow-stub`); for Verification codes the email provider must point there too (`RESEND_BASE_URL=http://127.0.0.1:8788`, `RESEND_API_KEY=flow-stub`). An environment with a stubbed model and a real `RESEND_API_KEY` still needs a Turnstile token for every code.
- Each run gets its own Durable Object directory, so runs never share Resume timelines, Email suppressions or spent limits.
- The runner sets `RESEND_COOLDOWN_SECONDS=2` (see Optional vars), so `timeline.e2e.ts` waits about 2 seconds for a cooldown instead of 61.
- Local workerd can hold a Durable Object's answer for a moment after a cooldown ends, so after the wait the journey asks for a code again every 250 ms while the answer is still a cooldown `429`, instead of adding a fixed margin.
