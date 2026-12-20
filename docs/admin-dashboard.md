# SCC admin dashboard

The `adminDashboard` Flagship key defaults to off. Off or unavailable means the page, new links, redemption and dashboard reads return 404 and new activity stops recording. Sign-out and scheduled cleanup remain available. Existing sessions and links retain their normal expiry. Disabling the flag does not clear data already displayed in an open tab. The next dashboard request clears it.

Use the default variation to roll out or pause the feature independently of Personal history.

```sh
bunx wrangler flagship flags set 60edd5e7-cc0b-4bb1-a9cd-db6decd34208 adminDashboard --variation on
bunx wrangler flagship flags set 60edd5e7-cc0b-4bb1-a9cd-db6decd34208 adminDashboard --variation off
```

Open `/admin` on the HTTPS origin in `ADMIN_ORIGIN`. The Worker uses the existing Turnstile, email budget, suppression and Resend settings, independently of the Personal history flag. Use the production origin for sign-in. Preview hosts cannot request links for production.

The seeded administrator is the SHA-256 digest of the trimmed lowercase address in `worker/admin.ts`. This keeps the literal address out of the source. Mailbox access is required. A link expires after 15 minutes. The page clears the URL fragment and exchanges it for a separate one-hour HttpOnly session. Signing out revokes that session. Changing the seed does not revoke outstanding links or sessions.

## Reading the numbers

- A submission means the Worker created a Resume version. Confirmed retries and unchanged saves count zero. Earlier versions have no global index, so collection starts when the deployed flag is on. The dashboard cannot open a person's resume.
- AI requests count Section generator calls after validation and budget checks. HTTP failures include cancellations. Input and output counts come from the provider. Missing counts remain unknown. Tokens per submission divides all reported usage, including anonymous generation, by the number of new versions for the period.
- The time picker uses UTC calendar days including today. Filters apply only to the log. Events use hourly timestamps, fixed section labels, HTTP status and token counts. They contain no owner, resume or request identifiers. The daily cleanup removes records older than 30 days.
- The Worker sends events in the background. If recording fails, the original save or generation still succeeds. Check Worker logs for `admin_event_unavailable` if counts look low.

Deploy with the v5 SQLite Durable Object migration and the `ADMIN` binding in `wrangler.jsonc`. If reverting the UI, retain the migration and class until the data can be retired deliberately.
