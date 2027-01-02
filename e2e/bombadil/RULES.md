# Rules

How SCC should behave after every user action, in any order. A **Rule** states
intended behaviour: when the app breaks one, the app is wrong, not the Rule
(`GLOSSARY.md`). The **Exploration** (`bun run test:explore`) checks each Rule
through the export in `spec.ts` named after its number. A Rule the code does not
meet yet waits for its issue and is left out of runs until the issue closes.

## Built in

Bombadil's four default Rules: no page answers with an HTTP error, no uncaught
exception, no unhandled promise rejection, nothing logged as a console error.

## Batch one

### A. The User in the tab

- **A1.** The stored User always reads back: the current version, a timestamp,
  the User, and Drafts only for Experience and Education.
- **A2.** Opening Info clears every Draft. Opening a Hub page clears that
  Section's Draft.
- **A3.** No action adds a fourth school, a sixteenth job or a seventh Skill.

### B. Steps

- **B1.** A Builder page shows only when the Sections before it have answers;
  otherwise the user lands on another page.
- **B2.** The resume page with no answers sends the user home; with any answer
  it opens. Checked: the redirect. #468 makes the Step declare what the guard
  already does.
- **B3.** During a Revisit, the back link reads "Back without submitting" and
  returns where the user came from, and submit reads "Resubmit".
- **B4.** A return address that leads outside SCC is never followed or linked.

### C. Field errors and Form errors

- **C1.** A failed submit never changes that Section's answers in the User.
- **C2.** Every Field error is announced and tied to its answer.
- **C3.** After a failed submit, focus is on the first error, a Field error or a
  Form error. Checked: Field errors. The Form error part waits for #472.
- **C4.** While a Builder page saves, its submit reads "Saving…" and is
  disabled, and saving ends within 15 seconds.
- **C5.** The generic error page never appears.

### D. Suggestions

- **D1.** Picking a Suggestion never changes the User; on the experience entry
  page it changes only that Draft.
- **D2.** Retry appears with a Suggestion failure only when retrying can
  succeed. Checked, except Summary with no Experience, which waits for #470.
- **D3.** A Suggestion failure never shows the Worker's own error text. Checked:
  the stub's model error text never appears on the page.
- **D4.** After a failed Regenerate, the previous Suggestions stay visible.

## Batch two, not written yet

The Save dock, Verification codes and sign out (#471 first), Exports and the
Preview, accessibility (#469 first).
