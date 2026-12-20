# Personal history: provisioning

What a person sets up before Save my progress works on a deployed Worker. Nothing here runs from the repo.

## Secrets

- `EMAIL_HASH_PEPPER`: 32 or more random characters, for example `openssl rand -base64 48`. Set it once with `wrangler secret put EMAIL_HASH_PEPPER` and never rotate it: every Owner key is derived from it, so a new value orphans every Resume timeline.
- `RESEND_API_KEY`: a Resend key with sending access only, scoped to `auth.avocadotechgroup.com`. Set it with `wrangler secret put RESEND_API_KEY`.

For local work put both in `.dev.vars`.

## Optional vars

- `EMAIL_FROM`: the sender. Defaults to `SCC Resume Builder <login@auth.avocadotechgroup.com>`.
- `TIMELINE_RETENTION_DAYS`: whole days of inactivity before a Resume timeline is deleted. Defaults to `180`. Lowering it never shortens a period an owner already has.

- `EMAIL_DAILY_LIMIT`: Verification code emails sent per UTC day across every Sign-in email. Defaults to `100`. Raise it one warm-up wave at a time.

## Turnstile

Every Verification code request needs a Turnstile token, so Save my progress and Continue my resume fail closed (`Verification check couldn't load. Please try again.`) until both keys are set.

- Use a **Managed** widget that lists the app hostname. The Suggestion widget's `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are reused; the Worker tells the two uses apart by action (`email-code`).
- For local work the widget must also allow `localhost`.

## Limits

Verification code limits are counted in the `REQUEST_BUDGET` pool `email-code` (Worker ADR-0006) and need no setup. In Workers Logs, group `budget_rejected` by `route` and `scope` (`cooldown`, `address`, `network`, `global`) to see which limit is firing; `turnstile_unavailable` marks a failed check.

## Resend domain

- Verify `auth.avocadotechgroup.com` (DKIM, SPF, DMARC) and keep it for Verification codes only.
- Turn open tracking and click tracking off on the domain. The API has no per-email switch, so the email contract depends on this setting.

## Durable Object

`wrangler.jsonc` binds `RESUME_TIMELINE` and adds migration `v3`. The next deploy creates the class; there is nothing to create by hand.
