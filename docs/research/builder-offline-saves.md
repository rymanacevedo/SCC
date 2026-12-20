# Builder offline saves

Keep editing and navigation independent of server acknowledgements. Write submitted answers to `sessionStorage` and sync them in the background for verified owners. Unfinished Drafts stay local. Distinguish “saved in this tab” from “saved to your account.”

## What the browser can promise

- **Same-tab recovery.** Storage is scoped to an origin and tab. It survives reloads within the page session. Closing the tab can lose pending edits. A new tab with an opener can start with a copy and then diverge. [MDN on sessionStorage](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage)
- **Offline reload.** Recovering local work requires the Builder to load first. Test editing an already open page separately from reloading without a network connection. The latter needs the document, scripts and required startup data available offline, for example through a service worker cache. [Offline navigation example](https://web.dev/articles/offline-fallback-page)
- **Responsiveness and limits.** Web Storage blocks JavaScript during reads and writes. MDN documents up to 5 MiB of session storage per origin. Keep the checkpoint compact and avoid serializing an ever-growing history. Access can throw `SecurityError` and writes can throw `QuotaExceededError`. Preserve the current form on failure and tell the user when reloading risks losing edits. [MDN on synchronous storage](https://developer.mozilla.org/en-US/docs/Web/API/Web_Storage_API), [storage quotas](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria), [HTML storage specification](https://html.spec.whatwg.org/multipage/webstorage.html)
- **Leaving the page.** Checkpoint during editing. Use `visibilitychange` as an extra opportunity. Reserve `beforeunload` for warning about edits at risk. It can be skipped on mobile and browsers control the prompt text and require prior interaction. [MDN on beforeunload](https://developer.mozilla.org/en-US/docs/Web/API/Window/beforeunload_event)

## Sync and recovery

- **Reconnect.** Treat `online` as a reason to check for pending saves. Browser connectivity cannot establish that the API is reachable. Also check on startup and offer manual retry. [MDN on navigator.onLine](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/onLine)
- **Lost replies.** A timeout can follow a successful commit. Before sending, persist the logical save ID with its exact payload and base revision. Reuse that ID only for identical retries. Have the server atomically record the outcome with the write, scoped to the owner and Resume. Reject reuse with different input. If the outcome is unavailable, reconcile before replaying an unsafe operation. [RFC 9110 §9.2.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2), [AWS on idempotent APIs](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/)
- **Concurrent changes.** A distinct save can still overwrite another tab's edits. Use a strong ETag with `If-Match` or an equivalent atomic revision check. On a failed precondition (HTTP 412), retain local edits and compare with the current server version before attempting another write. [RFC 9110 §13.1.1](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.1)
- **Transient failures.** For replay-safe saves, retry network failures, throttling (429) and temporary unavailability (503) with capped exponential backoff and jitter. Honor `Retry-After` in seconds or as an HTTP date. Limit automatic attempts, keep pending work visible and let editing continue. [AWS on retry limits and jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/), [RFC 6585 §4](https://www.rfc-editor.org/rfc/rfc6585.html#section-4), [RFC 9110 §10.2.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3)

## Applying this to SCC

**A valid Step advances as soon as the local write succeeds. Only the next server write waits for reconciliation.** This is a proposed design for verified owners. Keep anonymous building local and upload no Resume content before verification, per [#349](https://github.com/rymanacevedo/SCC/issues/349#issuecomment-7879863258).

The [Builder controller](../../app/builder/controller.tsx) already validates, writes and redirects. [User storage](../../app/user.ts) holds User and Drafts together in sessionStorage. Keep the [form pending flag](../../app/builder/form.ts) scoped to local submission. Awaiting a server request before redirect would keep the [submit button](../../app/builder/layout.tsx) busy. Put sync status and Retry in the dock separately. [Suggestions](../../app/builder/suggestions.ts) already allow manual answers after network failure.

Use one app-level sync process that survives Step navigation. Persist the current User and its sync metadata together in the existing storage envelope. Keep a local revision that advances only on changed submitted content, the last confirmed baseVersionId, and at most one unresolved request with its own save ID, base and revision. Keep Drafts local. A failed local write still needs an actionable error with inputs preserved. The app cannot promise recovery for data it failed to store.

### Recommended decisions

**Q6 — Yes, with an explicit exception to [#347](https://github.com/rymanacevedo/SCC/issues/347#issuecomment-7877035597).** Keep separate versions for separately confirmed submissions. Combine changes accumulated while a save is pending into the next snapshot. This also covers a slow online save. Derive the description from the actual difference against the confirmed base. If Alex undoes every change before sync, skip the empty version.

- If Version 4 is confirmed and neither edit reached the server, send the current User once. Version 5 says “Updated Experience and Skills.”
- If Experience already committed as Version 5 but the response was lost, recognize that save ID first. Preserve the newer local Skills edit and save it against Version 5, producing Version 6 if Latest is still 5. Never mark later edits saved on an earlier acknowledgement.
- Check session validity first. Resolve duplicate IDs before comparing Latest. Never reuse an ID for changed content. For strict coalescing after a timeout, the server needs to atomically resolve or supersede the earlier attempt so a delayed original cannot commit afterward. A lookup returning “unknown” alone is insufficient. If the only recovery mechanism is replaying the original immutable request, it may create an intermediate version. Agree on this API behavior before promising a single version.

**Q7 — Yes.** Route short, bounded retries with jitter, online events, subsequent submissions and manual Retry through the same process. Merge simultaneous triggers. Show “Unsaved changes · Retry” during backoff, prevent duplicate requests during Saving, and offer conflict resolution on mismatch. Stop automatic writes on conflict or permanent failure. Give each request a timeout so a hung connection cannot stall sync indefinitely.

**Q8 — Yes, with browser limits.** Register the leave warning only while saving, unsaved or conflicted. On [startup](../../app/main.tsx), check expiry before showing stored data, then recover pending changes and Retry. Offline reload also requires the app files to load. On Sign out offer Retry save, Sign out and discard unsaved changes, or Cancel. A request already committed may remain in history. Warn about unsaved work at 78 minutes. Enforce the 80-minute idle deadline locally even offline and check again on wake before rendering or retrying. Background retries must never count as owner activity.

**Q9 — Yes.** On a current-session 401 from save or refresh, cancel retries, invalidate outstanding callbacks, clear signed-in state, User, Drafts, the [backup key](../../app/user.ts) and sync metadata, then return home with “Your session ended. Sign in again to continue.” Apply the same cleanup on idle expiry. An offline device cannot learn of remote deletion until it contacts the server. No deletion tombstones are required by [#349](https://github.com/rymanacevedo/SCC/issues/349#issuecomment-7879863258).

**Q10 — Yes.** Defer applying refreshes during an open Draft or unsent form edits. Recheck this when the response arrives. After submission use the original base for conflict detection. After leaving the Draft, recheck Latest. Switching to the server copy replaces User and clears stale Drafts and pending work together. Session expiry still takes priority.

**Q11 — Yes.** Compare IDs for inequality in either direction. If Latest moves from 4 to 3, a clean tab refreshes, a protected Draft waits, and changed submitted content requires a conflict decision. Enforce the base check atomically with every new version write, including a decision to save the local copy against the Latest the owner reviewed.

**Q12 — Yes.** Edit only Latest. Earlier versions stay read-only. Keep confirmed deletion and promotion as defined in [#349](https://github.com/rymanacevedo/SCC/issues/349#issuecomment-7879863258). Deleting Version 5 sacrifices that copy. A separate non-destructive Restore action is outside these decisions.

### Acceptance checks for implementation

1. Hold the first save response indefinitely. Submit Experience, Skills and another valid Step. Each advances immediately after local success. There is only one active save attempt and no accumulating Step queue.
2. Lose a successful response, reload, and trigger Retry and online together. Confirm no duplicate version, false conflict or overwritten later edit. Repeat with a delayed original request and a real concurrent edit.
3. Go offline after loading the Builder. Complete manual entries without Suggestions. Separately test a hard reload offline to establish whether app assets are available.
4. Return a refresh after typing begins, delete Latest elsewhere, then test both conflict choices. Suspend past idle expiry and deliver a late save response after cleanup. No private data should reappear.
