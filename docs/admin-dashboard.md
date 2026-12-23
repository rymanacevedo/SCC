# SCC admin dashboard

The `adminDashboard` Flagship key defaults to off. Off or unavailable means the page, new links, redemption and dashboard reads return 404 and new activity stops recording. Sign-out and scheduled cleanup remain available. Existing sessions and links retain their normal expiry. Disabling the flag does not clear data already displayed in an open tab. The next dashboard request clears it.

Use the default variation to roll out or pause the feature independently of Personal history.

```sh
bunx wrangler flagship flags set 60edd5e7-cc0b-4bb1-a9cd-db6decd34208 adminDashboard --variation on
bunx wrangler flagship flags set 60edd5e7-cc0b-4bb1-a9cd-db6decd34208 adminDashboard --variation off
```

Open `/admin` on the HTTPS origin in `ADMIN_ORIGIN`. The Worker uses the existing Turnstile, email budget, suppression and Resend settings, independently of the Personal history flag. Use the production origin for sign-in. Preview hosts cannot request links for production.

The seeded administrator is the SHA-256 digest of the trimmed lowercase address in `worker/admin.ts`, and additional production-only administrators are configured as comma-separated SHA-256 digests of trimmed lowercase addresses in `ADMIN_EMAIL_DIGESTS` (top-level `wrangler.jsonc` `vars`, omitted from `previews.vars`). This keeps literal addresses out of the source. Mailbox access is required. A link expires after 15 minutes. The page clears the URL fragment and exchanges it for a separate one-hour HttpOnly session. Signing out revokes that session. Changing the seed or `ADMIN_EMAIL_DIGESTS` does not revoke outstanding links or sessions.

## Reading the numbers

- A submission is the first click on Export PDF or Export DOCX for a distinct Preview Outline per user during retention. A click measures intent, even if rendering fails or the file is never saved. Opening `/resume`, online saves and autosaves contribute zero. Legacy save events are excluded.
- The browser derives a pseudonym and keyed fingerprints of the rendered blocks in each section. Repeating the same version, switching formats, or reverting to previously exported content contributes zero. Editing visible content and exporting again adds one. Local IDs and fields absent from the Outline do not affect the count.
- Select a user code to filter the activity log to their exported versions. The first row for a new user lists included sections. Further versions describe changes since the previous distinct export in recording order. Signed-in exports group by verified account across sessions. Guests use a random key in session storage. A new guest tab or switching between guest and signed-in use can count separately.
- Reports carry no files, resume text, email or sign-in credentials. The Worker stores only the pseudonym, keyed fingerprints and event metadata. Section fingerprints stay out of dashboard responses. Daily cleanup removes events and associated deduplication records older than 30 days. An expired version can count again.
- AI requests count Section generator calls and job searches (`JobSearch`) after validation and budget checks. A job search that finds no candidate calls no model, so its row has no token counts and is included in the incomplete total. Tokens per submission divides all reported tokens by distinct exported versions in the same UTC calendar period. The log filters do not change overall totals.
- Export reporting is best effort. A network or server error gets one retry. A blocked or offline request can leave a click uncounted. A separate request budget limits the public reporting endpoint. Report failures do not block exports.
- **Resume completion time** measures active time spent building a new Resume from the first answer (typing, selecting an answer, or accepting a Suggestion) to the first click on Export PDF or Export DOCX, even if rendering fails. Browsing before the first answer is excluded; Preview review, Revisits, and waits for Suggestions count under the same activity rules.
- The timer pauses immediately when the tab is hidden and counts at most 5 minutes of inactivity after the last interaction while visible, resuming on the next interaction in the visible builder or Preview. A 30-minute visible break contributes 5 minutes; a hidden break contributes zero. Accumulated time persists across same-tab navigation, refresh, and sign-in to save the same Resume while excluding time away, and clears on start over, sign-out, session wipe, or replacement with saved work.
- Reopened saved Resumes, incomplete measurements, builds already underway when the `adminDashboard` flag is enabled, later revisions, and builds exceeding 8 active hours (discarded before rounding) are excluded. Valid durations are rounded locally to the nearest whole minute with a minimum of 1 (`1`–`480`). Duplicate clicks, format switches, and retries cannot replace the original duration, and a failed report discards the measurement instead of carrying it to a revision.
- The browser sends only the integer `durationMinutes` with the existing Export report—no identifiers, precise timestamps, interaction histories, or extra requests. Events remain hour-rounded UTC and expire after 30 days. Existing SQLite rows stay readable with `duration_minutes` defaulting to `NULL` and display as `—` in the Activity log. The overview card reports the median and timed completion count for the selected 1, 7, or 30 UTC calendar days by Export date, unaffected by activity filters or pagination, showing `—` and `No timed completions` when none exist.

Deploy with the v5 SQLite Durable Object migration and the `ADMIN` binding in `wrangler.jsonc`. If reverting the UI, retain the migration and class until the data can be retired deliberately.
