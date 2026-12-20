# ADR-0005: One Durable Object per owner holds the Verification challenge, Owner sessions and Resume timeline

- **Status:** Accepted
- **Date:** 2026-12-20
- **Context scope:** Worker (`worker`)

## Context

Saving progress is optional and keyed by a Sign-in email the Worker must verify before it stores any Resume content. The Worker has no database and no session store, and it must not keep a raw address anywhere an unverified request can create one.

## Decision

**1. Everything about one owner lives in one SQLite-backed `ResumeTimeline` Durable Object, named by the Owner key.** The name is `HMAC-SHA256(EMAIL_HASH_PEPPER, "timeline:<canonical email>")`. Later hashes of the same address use other prefixes (`suppression:`, `rate:`), so one pepper serves every index and none can be joined to another by name. The pepper is its own secret because rotating it orphans every Resume timeline.

**2. The object's rules are a plain module, `worker/lib/resume-timeline.ts`, behind a small host interface.** The Durable Object class supplies the real storage, clock and alarm; Contract tests supply a map and a controllable clock (`createMemoryResumeTimeline`). Every operation runs its reads and writes in one `transactionSync`, after the hashing it needs, and first applies expiry, so a dropped alarm never leaves expired data readable. The alarm is always the earliest of the challenge expiry, the earliest Owner session expiry and the timeline expiry.

**3. An unverified address leaves nothing behind.** Before verification the object holds only the Verification challenge. When that challenge is used up, cancelled, expired or its email cannot be sent, the object is emptied with `deleteAll()` unless an owner record exists. The Sign-in email itself is stored only once its code is verified.

**4. The code is hashed with the pepper and a per-challenge salt, and a verify request names its challenge id.** A storage leak alone cannot be searched for the six digits. A request that names a superseded challenge is answered as no longer valid without spending an attempt on the current one.

**5. The session cookie routes itself.** `__Host-scc-session` carries `<Owner key>.<session id>.<secret>` with `HttpOnly; Secure; SameSite=Lax` and no expiry, so an authenticated route reaches the owner's object in one hop with no global session index. The object stores `SHA-256(secret)` and compares in constant time.

**6. Retention only grows.** `timelineExpiresAt` becomes `max(existing, now + TIMELINE_RETENTION_DAYS)` on each sign-in and save, so lowering the setting never shortens a period already promised.

**7. Resend is a bounded upstream like the others ([ADR-0003](0003-upstream-bounds-and-cancellation.md)).** Each `POST /emails` attempt has an 8 second deadline. A timeout, network failure or `5xx` is retried once under the same `Idempotency-Key` (the challenge id), so a retry cannot send a second email. A `4xx` is never retried. A client disconnect aborts the call and leaves the challenge in place, because the email may already be on its way.

**8. A save id is remembered for 24 hours, so a lost reply never costs a duplicate or a false conflict.** Each save writes `save:<saveId>` with the Resume version it committed; sending that id again confirms the same version. A save that names `previousSaveId` (as #365 specifies) is the sender saying "that save went out, I never heard back, and I have newer edits". If it committed and is still Latest, the new save lands on top of it whatever base it names; if it never arrived, it is recorded as superseded, so a late copy of it is answered `412` instead of committing edits the newer save already carries. **Deviation from #365:** a save may also name `supersededSaveIds`, an optional extension of at most 8 older unconfirmed saves, newest first, which the Worker reconciles together with `previousSaveId` exactly as if each were named there. With only one previous id, a committed save followed by a second lost save would meet the owner's own version as a `412`; the client therefore sends the newest unconfirmed save as `previousSaveId` and the rest as the extension. More than 9 lost saves in a row can still meet the oldest as a `412`; the owner then reviews it like any conflict, and nothing is lost. Records are dropped after 24 hours and beyond the 500 most recent, on every request and on the alarm, which also wakes for the oldest record. At 200 Resume versions a save is refused with `409`; nothing is pruned to make room.

**9. Listing a Resume timeline never reads a Resume.** Each Resume version is stored twice: its full snapshot under `version:<sequence>` and its id, date and description alone under `meta:<sequence>`. `GET /api/timeline` lists only the `meta:` keys, so its cost is bounded by the 200-version cap rather than by 200 snapshots of up to ~300 KiB. Anything that writes or deletes a snapshot must write or delete its `meta:` key in the same transaction.

**10. Timeline reads are bodiless `GET`s behind the cross-site half of the Same-origin guard.** They carry no `Content-Type` to check, so `crossSiteGuard` refuses only `Sec-Fetch-Site: cross-site`; geo-restriction and the `Error envelope` apply as on every other route. An unknown or malformed version id and another owner's version id are both a `404`.

**11. Deletion keeps the timeline non-empty or removes the owner entirely.** `DELETE /api/timeline/versions/:versionId` removes the snapshot and its `meta:` key in one transaction. Deleting Latest needs `?baseVersionId=<Latest id>` (`412` with the current Latest otherwise) and promotes the version before it. The only remaining version is refused with `409`: the owner uses `DELETE /api/timeline`, which empties the object with `deleteAll()` and clears the cookie, so every other device gets `401` on its next request. A `save:` record of a deleted version is kept as superseded, so a late copy of that save is answered `412` instead of bringing the version back. Both deletions are bodiless and sit behind the same guards as the reads (item 10).

**12. Only the owner doing something slides the 80-minute idle expiry.** A request with `?background=1` (a clean tab checking for a newer Latest, a save retried on a timer or after a reconnect or reload) authenticates without sliding it. A background save still extends `timelineExpiresAt`, because the Resume timeline did change. `POST /api/auth/sign-out` deletes the caller's session only, answers `200` and clears the cookie whether or not a session matched.

**13. Every owner request is bound to the owner its tab verified (Owner tag).** The cookie is browser-wide, so verifying a second Sign-in email in another tab replaces it under tabs still holding the first owner's sync state. Verify therefore also returns an Owner tag, `HMAC-SHA256(EMAIL_HASH_PEPPER, "owner-tag:<Owner key>")`; the tab keeps it in `sessionStorage` and sends it as `X-SCC-Owner` on every owner request, sign-out included. The Worker recomputes it from the cookie's Owner key and compares in constant time: a missing or different tag is answered `401` with code `owner-changed`, before any Durable Object call, so a stale tab can neither read the new owner's Resume nor upload its own over it. Sign-out with a different tag answers `200` and leaves the cookie and the new owner's session alone. The tag is per owner, not per session, so two tabs of the same owner keep working after either signs in again. It is a new hash of the Owner key under its own prefix: it cannot be reversed to the Owner key or the Sign-in email, and neither appears anywhere new. In the app, every cross-tab message carries the sender's Owner tag and tabs of another owner ignore it; a tab that verifies announces `signed-in`, and every signed-in tab of a different owner is wiped with "You signed in with another email in this browser" (an `owner-changed` `401` gives the same notice when the announcement was missed).

## Consequences

- The four personal-history routes fail closed with a `500` when `EMAIL_HASH_PEPPER`, `RESEND_API_KEY` or the `RESUME_TIMELINE` binding is missing; the rest of the Worker does not need them.
- A verified owner with no Resume version still holds a record until its retention period ends.
- A code typed into a tab other than the one that asked for it cannot verify, because that tab has no challenge id.
- A canonical email is trimmed and lower-cased only; `+` subaddresses and dots still name different owners.
- The app enforces the idle deadline too, so a shared computer is wiped even offline; a deadline already past at load or after the computer slept signs out at once.
- Every Owner session ending (Sign out, Delete all saved data, idle, `401`) clears the local User, Drafts, backup and sync metadata, and only `app/timeline/owner-session.ts` clears them. Sign out clears local data before telling the Worker; Delete all saved data changes nothing locally until the Worker confirms.
- A tab keeps at most one save in flight (`app/timeline/sync-runner.ts`). Unchanged content keeps its save id; changed content takes a new one and names the newest unconfirmed save as `previousSaveId` and older ones as `supersededSaveIds`.
- After a `412` neither copy changes until the owner chooses, and copies are never merged. Keeping the local copy saves against the Latest they reviewed, so a newer Latest is another conflict.
- A clean tab takes a newer Latest on navigation or focus through background reads, and checks it is still clean when the answer arrives, so nothing typed, drafted or submitted meanwhile is replaced.
- A tab that keeps its own copy after verifying stays anonymous and ends the session its code opened.
- A resend that cannot be delivered deletes its new challenge, and since that challenge already replaced the previous one, a code delivered earlier stops working too; the owner sends a new code. Keeping the previous challenge would mean storing a second one and restoring it on failure, for a rare failure that one more code already covers.

Decided in https://github.com/rymanacevedo/SCC/issues/361.
