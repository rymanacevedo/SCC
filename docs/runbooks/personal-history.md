# Personal history: provisioning

## Deployment checks

Before deployment, confirm the Durable Object bindings below, verify the Resend
domain and webhook, install the three secrets, and check both Turnstile keys on
the app hostname. Run `bun run preview:check` (see
[the Worker Previews runbook](./worker-previews.md)) or `bunx wrangler secret list`
to inspect secret names and pair completeness without exposing values.
Preserve the existing pepper so saved timelines remain accessible.

After deployment, verify that a signed-out visitor can start a resume without
email. Choose **Save my progress** with a test mailbox, save a resume, and sign
out. After the cooldown, use **Continue my resume** with a fresh code. Confirm
the saved version opens and delete the test data.

## Secrets

Add these keys to Bitwarden's `scc-production` project and sync them through the
reviewed CLI path (`BWS_ACCESS_TOKEN=<scc-production-token> bun run secrets:sync --target production --dry-run`,
then without `--dry-run`). Wait for `verified deployment` before revoking any
previous upstream key. See [the Secrets Manager runbook](./secrets-manager.md)
for setup, tokens, and recovery steps.

- `EMAIL_HASH_PEPPER`: 32 or more random characters, for example `openssl rand -base64 48`. Set it once and never rotate it: every Owner key is derived from it, so a new value orphans every Resume timeline. `secrets:sync` refuses to overwrite or prune it without `--allow-pepper-rotation`.
- `RESEND_API_KEY`: a Resend key with sending access only, scoped to `auth.avocadotechgroup.com`.
- `RESEND_WEBHOOK_SECRET`: the signing secret (`whsec_…`) Resend shows for the webhook below. Until it is set the webhook answers `500` and Resend keeps retrying; code sending is unaffected.

For local work, add them to `scc-local` and run `bun run secrets:pull`.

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

- Turnstile is skipped only when the model points at the loopback stub (`OPENAI_BASE_URL=http://127.0.0.1:8788/v1`, `OPENAI_API_KEY=flow-stub`); for Verification codes the email provider must point there too (`RESEND_BASE_URL=http://127.0.0.1:8788`, `RESEND_API_KEY=flow-stub`). An environment with a stubbed model and a real `RESEND_API_KEY` still needs a Turnstile token for every code.
- Each run gets its own Durable Object directory, so runs never share Resume timelines, Email suppressions or spent limits.
- The runner sets `RESEND_COOLDOWN_SECONDS=2` (see Optional vars), so `timeline.e2e.ts` waits about 2 seconds for a cooldown instead of 61.
- Local workerd can hold a Durable Object's answer for a moment after a cooldown ends, so after the wait the journey asks for a code again every 250 ms while the answer is still a cooldown `429`, instead of adding a fixed margin.
