---
status: accepted
date: 2026-12-20
---

# Session ends are tied to the session they came from, and browser-wide wipes ask every tab first

Spec #361 wipes a tab on Sign out, Delete all saved data, idle expiry and any `401` (#367), and Sign out "clears signed-in state and all local data across tabs in the current browser". It does not say which session a late `401` belongs to, how a tab learns what other tabs have not saved, or what counts as unsaved besides the stored User and Drafts. Council review of PR #371 found three ways these gaps destroy work without asking: a `401` to a request sent before the tab signed out and in again wiped the new session; Sign out from a clean tab wiped another tab's failed save or Draft without a warning; and a field typed but not submitted was not unsaved work. A fourth gap let **Continue my resume** tie existing local work to a Sign-in email with no history without asking.

We decided:

1. **Session generation.** Holding an Owner tag (`scc:owner`, [Worker ADR-0005](../../../worker/docs/adr/0005-per-owner-resume-timeline.md) item 13) also stores a random generation and the time it was taken. Every owner request records the generation it was sent under (`asOwner` in `app/api.ts`); a `401` reaches the session-ended listeners only when the tab still holds that generation. A `401` from before a sign-out, a re-verify of the same owner or a change of owner is returned to its caller but ends nothing. The cross-tab `ended` message carries when the refused request was sent, and a tab that took its Owner tag after that ignores it. Writes that follow an awaited owner request go through `adoptVersion` with the generation captured before the request, and Delete all saved data wipes only when the generation is unchanged, so a late answer cannot write into or wipe a session it was not sent under.
2. **Unsaved work** (`hasUnsavedWork` in `app/timeline/local-work.ts`) is: an open Draft, an unsent form edit on the Builder form (`form[data-builder-form]`: its fields differ from when the owner first touched them since the last navigation, or it shows a Field error), or submitted Sections not yet saved. Forms outside the Builder (Sign-in email, report an issue) never count. One `formEdits` tracker, started in `app/main.tsx`, serves every caller: Sign out, the idle warning, the sign-in choices, Continue editing latest and the clean-tab refresh.
3. **Cross-tab unsaved check.** Tabs holding the same Owner tag keep a peer list over the `scc:session` channel (`hello`/`here` when a tab starts, verifies or is shown; `bye` when the page is unloaded or put in the back-forward cache, wiped or stopped). Before Sign out or Delete all saved data asks, the tab sends `ask` and waits up to `UNSAVED_QUERY_MS` (500 ms) for every peer's `answer`. A peer with unsaved work is named in the warning; a peer that does not answer in time is named as possibly having unsaved work. Only after the owner confirms does the tab broadcast `signed-out`, which other tabs still apply at once. Idle expiry and `401` wipes are unchanged: they are not the owner's choice and are not asked about.
4. **Keeping local work after verifying** ("Keep working here", Escape) revokes the session on the Worker only when no other tab of the same owner is present. Otherwise the tab just drops its Owner tag, because the cookie it would revoke is the one the other tabs use.
5. **Continue my resume over unsaved local work with a Sign-in email that has no Resume timeline** asks "Save this resume under this email" or "Keep working here without saving" before the tab is signed in, as story 18 asks for an email with history. **Save my progress** does not ask: choosing it is the decision to save.
6. **A held Owner tag is a session, choice made or not.** After verify the Worker has set the cookie and the tab holds the Owner tag, but it enrols in saving (`sync.signIn()`) only once the owner picks a resume in the conflict or new-owner prompt. Every wipe rule (idle warning and wipe, the expiry check on start, a `401`, and the cross-tab `signed-out`, `ended` and other-owner `signed-in`) applies whenever an Owner tag is held, not only once enrolled. The idle deadline lives with the Owner tag, starts at verification and carries into the enrolled session. A prompt that is abandoned (the page unmounts) or lost to a reload is released like "Keep working here" (item 4): on start, a tab holding an Owner tag without enrolment waits `UNSAVED_QUERY_MS` for peers, then drops the tag and revokes the session unless a peer of the same owner answered. A wipe while the prompt is open closes it.
7. **The screen clears before the network.** Sign out wipes the tab and returns home at once, then revokes the session in the background. Sign out, the release in item 4 and Delete all saved data give up on the Worker after `WORKER_REQUEST_TIMEOUT_MS` (10 s). Delete all still waits for the Worker's answer before it wipes, so a failed delete keeps the owner's data on screen with an error instead of leaving them signed out of data that still exists; the timeout bounds that wait. The Resume timeline page drops its cached Resume versions as soon as the tab is wiped.

## Considered options

- **Ignore every `401` that arrives after a wipe.** Rejected: it misses a `401` that arrives after the tab signed in again, which is the case that destroyed work.
- **Count replies without a peer list.** Rejected: a tab that cannot answer would be indistinguishable from no tab, so it would be wiped without a warning.
- **Wipe before the Delete all saved data request answers.** Rejected: a failed delete would leave the owner signed out with their data still on the Worker and no error to act on.
- **Keep unsaved state in `localStorage` for other tabs to read.** Rejected: a crashed tab leaves a stale entry, and it puts a second copy of the owner's state outside `sessionStorage`.

## Consequences

- A tab frozen by the browser counts as possibly unsaved until it sends `bye`, so the warning can name a tab that had nothing to lose.
- The check adds up to 500 ms before Sign out or the Delete all confirmation when a peer does not answer; with no peers it adds nothing.
- Between the check and the owner's confirmation another tab can gain unsaved work; the owner has already agreed to discard work in every tab.
- A verified tab left in the conflict or new-owner prompt for 80 idle minutes loses its local work like any signed-in tab, though it never chose to save it.
- A Sign out whose background request fails or times out leaves the cookie valid until the Worker's own idle expiry; the app no longer sends the Owner tag the Worker requires with it.

Decided in https://github.com/rymanacevedo/SCC/issues/361 (council review of PR #371).
