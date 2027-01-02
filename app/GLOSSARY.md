# App — Context Glossary

The app is the section-by-section resume builder: the user answers simple questions on one builder page per section, the answers accumulate in a per-session User record, and the resume page renders and exports the result. Use these terms exactly; prefer them over generic synonyms.

## Builder

**Section**:
One step of the resume builder: Info, Experience, Education, Skills, Summary. Same meaning as the backend's Section.
_Avoid_: step, stage, part

**Builder page**:
The page where the user answers the questions for one Section. The builder pages are the only place the user edits resume content.
_Avoid_: form page, wizard step

**User**:
The per-session record of everything the user has answered so far, written by the builder pages and read by the Outline. Clearing it, as signing out does, also drops the tab's Suggestion verification, so the next person is asked to verify again before getting Suggestions, job searches or Role ideas.
_Avoid_: profile, session data, resume data

**Draft**:
An entry for a Section the user is still answering, not yet part of the User.
_Avoid_: queued entry, pending entry, work in progress

**Step**:
A Builder page's position in the fixed order the builder walks from Info to the Preview.
_Avoid_: stage, screen, wizard step

**Hub page**:
A page that lists a Section's entries and continues to the next Section: the experience summary, the education summary, and finish up.
_Avoid_: summary page, overview, list page

**Revisit**:
Returning from a Hub page or the Preview to a Builder page or Hub page to change an answer, then coming straight back to where the user left. A Revisit through a Hub page's entries keeps the outer destination, so finishing the entry returns to the Hub page and submitting the Hub page returns to the Preview or finish up.
_Avoid_: resubmit, return URL, edit flow

**Suggestion**:
An example the generator offers beside a Builder page for one Section; it becomes resume content only when the user picks it.
_Avoid_: example, recommendation, AI result

**Summary Suggestion**:
An editable introduction to the person drawn solely from their Experience as a whole, with a short heading that names a transferable strength. It shows that strength through actions without naming a job title or employer, using only the broad purpose of the work when details are missing.
_Avoid_: job description, role summary

**Regenerate**:
Ask for a replacement set of Suggestions after a successful generation. The current set remains available until its replacement arrives. The user's answer changes only when they select a Suggestion or edit it themselves.

**Suggestion failure**:
Why a Builder page could not offer Suggestions. The user can retry immediately after a connection or generator failure. A regional restriction, a request limit, or a Summary with no Experience to draw from hides Retry, because retrying cannot succeed. The user can always write their own answer.
_Avoid_: suggestion error, fallback, unavailable

**Field error**:
A validation message attached to one answer on a Builder page.
_Avoid_: input error, validation error

**Form error**:
A message about the submission as a whole, such as the answers not being saved, rather than any one answer.
_Avoid_: global error, page error

## Resume

**Resume**:
The document assembled from the User's Section answers.
_Avoid_: CV, output, document

**Outline**:
The ordered list of Blocks derived from the User. The single description of the Resume that every Renderer consumes.
_Avoid_: block list, document model, layout

**Block**:
One entry of the Outline: a semantic kind (person name, contact line, section title, job heading, date line, paragraph, bullet, spacer) and its text. Blocks carry meaning, never styling.
_Avoid_: node, element, line

**Renderer**:
Anything that turns the Outline into a surface: the Preview, the PDF Export, the DOCX Export.
_Avoid_: formatter, generator, exporter

**Preview**:
The read-only on-screen rendering of the Outline on the resume page and in the Split Workbench, with a link from each Section back to its Builder page. It opens once the User holds any answer, even while some Sections are unanswered.
_Avoid_: editor, resume editor, rich-text editor

**Export**:
A PDF or DOCX rendering of the Outline, produced on demand when the user asks for it.
_Avoid_: download, generate

**Resume completion time**:
The active time spent building a new Resume from the first answer to the first click on Export PDF or Export DOCX. Later Exports and edits to a previously saved Resume do not count as new completions.
_Avoid_: application time, session duration

## Personal history

**Sign-in email**:
The email address an owner verifies to access their single Resume timeline. It can differ from the contact email on the Resume.
_Avoid_: Resume email, contact email

**Resume version**:
The full Resume as it stood at a particular point in the owner's saved history, even if some Sections were incomplete.
_Avoid_: Draft, Export, submission

**Resume timeline**:
The owner's chronological history of dated Resume versions, each with a short description of what changed.
_Avoid_: activity log, case history

**Latest**:
The newest Resume version on a Resume timeline, and the only one editing continues from. Earlier versions are read-only.
_Avoid_: current version, head, live copy

**Verification code**:
A single-use 6-digit code sent to a Sign-in email and entered in the requesting tab to verify ownership before saving or opening a Resume timeline.
_Avoid_: OTP, magic link, token, PIN

**Unsaved work**:
What a tab would lose if it were wiped now: an open Draft, an unsent form edit on the Builder form, or submitted Sections not yet saved to Latest.
_Avoid_: dirty state, pending changes

**Session generation**:
A random value taken each time a tab holds an Owner tag; a response ends a session only when the tab still holds the generation its request was sent under.
_Avoid_: session id, epoch

## API

**API client**:
The one browser module through which every page talks to the Worker's `/api/*` routes: three generators, job search, Role ideas, Error telemetry, User reports (sanitized before sending). It returns results, never throws, and can be aborted on navigation. Usage reports, which are Exports and job-search funnel counts, go through `app/report.ts` instead: they carry no credentials and outlive the page.
_Avoid_: fetcher, proxy, resource route, service

## Reporting

- **Error telemetry**: see [`worker/GLOSSARY.md`](../worker/GLOSSARY.md#error-telemetry).
- **User report**: see [`worker/GLOSSARY.md`](../worker/GLOSSARY.md#user-report). The Report an issue dialog sends only the page and the time.
- **Report sanitizing**: see [`worker/GLOSSARY.md`](../worker/GLOSSARY.md#report-sanitizing). The browser's callers run it once before sending, so no free text leaves the browser.

## Job matching

**Split Workbench**:
The `/jobs` page, reached from the Preview: the Preview and Export controls beside a rail where the user sets search preferences, picks the Sections to match using, and reads Matched openings. It never changes the Resume. A Revisit brings back the Shortlist, search preferences, Role focus and Role ideas, but never earlier results or a Job request failure; clearing or replacing the User wipes them all.
_Avoid_: job board, job research page, variant A

**Role focus**:
The one optional text a job search sends to Job providers. It starts blank and changes only when the user types, edits, clears, or picks a Role idea; blank searches all jobs.
_Avoid_: keyword, query, target job

**Role idea**:
A transferable career direction generated on request from the user's chosen Resume Sections and optional interests to help brainstorm beyond past job titles. Picking one fills Role focus for review and never claims a live Opening exists.
_Avoid_: role suggestion, recommended role, career path

**Shortlist**:
The Matched openings the user has saved on the Split Workbench, kept for the current browser tab across searches and Revisits. Ones missing from the latest results stay readable in their own list; the Shortlist clears with the User or tab and is never sent to the server.
_Avoid_: favorites, bookmarks, saved jobs

**Job request failure**:
Why a job search or a request for Role ideas on the Split Workbench returned nothing to read. It follows Suggestion failure: a connection, provider or verification failure offers Retry, while a regional restriction, a request limit or refused input does not. The Resume and Exports are never affected.
_Avoid_: request error, fallback

**Job search failure**:
A Job request failure of a search. Retry repeats the failed search's Colorado area, Work arrangement and Role focus, whatever the form now says, but matches with the Sections selected now: it never sends a deselected Section, and cannot be sent while the selection is empty or too long.
_Avoid_: search error, fallback

- **Opening**: see [`worker/GLOSSARY.md`](../worker/GLOSSARY.md#opening).
- **Fair-chance status**: see [`worker/GLOSSARY.md`](../worker/GLOSSARY.md#fair-chance-status).
- **Match analysis**: see [`worker/GLOSSARY.md`](../worker/GLOSSARY.md#match-analysis).
- **Matched opening**: see [`worker/GLOSSARY.md`](../worker/GLOSSARY.md#matched-opening). The Split Workbench shows them beside the Preview.
