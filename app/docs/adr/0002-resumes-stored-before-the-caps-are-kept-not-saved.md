---
status: accepted
date: 2026-12-20
---

# A Resume stored before the caps is kept in the tab but not saved until it is corrected

Spec #361 (ticket #362) put one set of caps on every User: at most 15 jobs, three schools, six details and six skills, and a length limit on every answer. The Worker refuses a save over any of them. Before #362 a tab could hold 16 jobs, and every answer had no length limit, so a `sessionStorage` envelope written then can be over a cap. #362 does not say what happens to it. Reading it with the capped Section schemas would drop the whole Section and write the envelope back without it, so the owner would lose work they never chose to delete.

We decided that reading a stored envelope checks each Section only for shape (`uncappedSectionSchemas` in `shared/schemas/user.ts`), so content over a cap is kept. Everything that writes still uses the capped schemas, so the Builder never adds new content over a cap; an entry already stored can still be edited or deleted while its Section is over the entry cap, but no entry can be added. `resumeLimitErrors` (`app/builder/entry-cap.ts`) names each Section over a cap with its Form error ("You can add up to 15 jobs.", "You can add up to three schools.") or, for an answer that is too long or too many skills, a message that names the Section. While it reports anything:

- the sync runner sends nothing and reports `over-limit`; the Save dock shows the errors and says the changes are still on this device;
- "Save my progress" shows the errors instead of the email form, so no code is sent for a Resume that cannot be saved;
- the "You already have a saved resume" choices offer no "Save this resume as my latest version", only switching or keeping.

Once the owner deletes or shortens what is over, saving resumes on its own. The Worker's caps are unchanged.

## Considered options

- **Drop the over-cap Section on read (the behaviour #362 shipped with).** Rejected: it deletes work silently on the first read.
- **Trim to the cap on read.** Rejected: it still deletes work the owner did not choose, and picking which job or text to cut is the owner's decision.
- **Raise the Worker's caps for old Resumes.** Rejected: the caps bound the save request body ([Worker ADR-0004](../../../worker/docs/adr/0004-bounded-json-body-limits.md)), and a second, looser limit would apply to every owner.

## Consequences

- A tab can hold a User the Worker would refuse. Every path that uploads a Resume must check `resumeLimitErrors` first; today those are the sync runner and the sign-in conflict choice.
- A Resume version read back from the Worker is always within the caps, so replacing the tab's User with it (`userStorage.replace`) keeps using the capped schema.

Decided in https://github.com/rymanacevedo/SCC/issues/361 (council review of PR #371).
