# Coding Standards

- The rules a reviewer applies by judgement. A rule a tool enforces is not
  repeated here.
- `bun run check` (`bun fmt --no-script --check`, `bun lint --no-script --type-aware`,
  `lint:boundaries`), `bun run typecheck` (`bun check --no-script`),
  `bun run env:check`, `bun test --parallel` and `bun run build` run in the `ci`
  workflow. Pre-commit runs `bun lint --no-script --staged --fix`,
  `bun fmt --no-script --staged` and `lint:boundaries`; pre-push runs
  typecheck and the tests.
- `build/doc-only.sh` is the one doc-only classifier. When every changed
  path is on its allowlist, pre-commit keeps only the secret-filename guard,
  pre-push skips typecheck and tests, and `ci` skips everything after the
  classify step but still passes. Anything off the allowlist, `docs/perf/`
  included, runs the full checks.
- The classifier reads git's raw diff records, not names, because a
  symlink or gitlink at a doc path is not a doc. Only regular files
  (`100644`, `100755`) added, deleted or modified count; a type change, any
  other mode or an unparseable record runs the full checks. It passes
  `--ignore-submodules=none` so `diff.ignoreSubmodules` cannot hide a
  gitlink. `--paths` has no modes, so it rejects a leading `/`, `//` and
  `.` or `..` segments instead.
- Pre-push judges every pushed commit, each side of a merge included, plus
  the net diff, so a code change that a later commit in the same push
  reverts still forces the full checks. `ci` judges only the net diff of
  `BASE...HEAD`, because it checks the PR head.
- The classifier never judges its own edit. Pre-commit runs the copy
  committed at `HEAD` and `ci` the copy at the PR base SHA. Pre-push runs
  the copy committed at `HEAD` only when its blob matches
  `<remote>/HEAD:build/doc-only.sh`, and never runs code from a remote
  ref. Each copy must be a non-empty regular file. Where that copy is
  missing, mismatched, empty or a symlink, as on a first commit, the full
  checks run.
- A new-branch push is judged from its merge-base with `origin/HEAD`, so
  run `git remote set-head origin -a` once if it is unset. Without it the
  push runs the full checks.
- `.oxlintrc.json`, `.oxfmtrc.json` and `tsconfig*.json` are the source of
  truth for formatting, lint and type rules.
- The Review section is the Standard's fixed text. The ruleset it describes
  lives in repository settings (`gh api repos/rymanacevedo/SCC/rulesets`),
  not in this repo.

## Tests

Source: the repo layout (`app/`, `shared/`, `worker/`, `packages/`).

- Tests sit beside the module they cover, as `<module>.test.ts` or
  `.test.tsx`, not in a separate tree.
  - Exception: `bun test` skips dot-directories, so tests for code under
    a dot-directory sit in `test/` named after it: `test/hooks/` for
    `.claude/hooks/`, `test/husky/` for `.husky/` and `test/workflows/`
    for `.github/workflows/`.
  - Exception: a package under `packages/` keeps its tests in its `tests/`
    folder (`packages/README.md`).
- A behaviour change comes with a test in that file.

## Domain vocabulary

Source: `docs/agents/domain.md`.

- Names in code, tests and issues use the terms in the context's
  `GLOSSARY.md` (`worker/`, `app/`, via `GLOSSARY-MAP.md`), not synonyms the
  glossary avoids. A new concept gets a glossary entry in the same PR.
- ADRs live in `docs/adr/` (system-wide) and `<context>/docs/adr/`; the
  directories are created with the first ADR. A change that contradicts an
  ADR says so and records the new decision; it does not override silently.

## Test quality

Tests verify observable external behavior through public interfaces using independent oracles (known-good literals, worked examples, or documented specs). Tautological tests—whose expected value is derived from the implementation, mock, or constant under test so they pass by construction—are blocking in review. Avoid implementation-coupled tests (mocking internal collaborators, reaching into private internals, or breaking on behavior-preserving refactors), and delete redundant or trivial tests instead of padding coverage. Deliberate contract, schema, or security-boundary pin assertions (where pinning an exact constant or configuration invariant is the documented safety contract) are exempt.

## Comments

Source: issues #275 and #276, and the ADRs in `docs/adr/` and `<context>/docs/adr/`.

Code carries no comments except license headers, `// prettier-ignore`, tool directives and pragmas, doc comments that define a public API contract, and style-only lint suppressions. Architectural decisions—choices that are hard to reverse, surprising without context, and the result of a real trade-off—belong in an ADR (extending an existing ADR when it governs the same concern, or adding a concise one per architectural boundary). Platform or library workarounds are pinned by Tests, and operational or dev-tooling invariants that Tests cannot express belong in a runbook under `docs/runbooks/` or `SECURITY-REVIEW.md`.

## Review

Every PR goes through Jev classification and its assigned review tier before it merges, whoever opened it:

- Run `/council <PR>` from this repo's attached everyday sandbox before merge. Jev classifies the diff from git into a review tier (`T0` human review only, `T1` one-judge council round, `T2` three-judge council round and security review, `T3` advisory high risk: full council and security review plus a split-PR nudge and a suggestion to consider a case-by-case host-started CVP run). Use `/council <PR> --full` to raise a PR to at least `T2`.
- The `standard` ruleset on the default branch requires `council/review` and `security/daybreak` beside `ci`, and auto-merge lands a PR only when all three are green. The repo owner is the ruleset's one bypass actor and can merge a PR past them by hand, but cannot push to the default branch without a PR; an agent never merges a PR with a red or missing required check, and never uses the bypass. Claude Mythos CVP runs (`sbxc cvp blue` / `red`) are optional, host-started, and strictly advisory on a case-by-case basis, and never gate a merge.
- A PR opened outside an everyday sandbox (by hand from the host, or by another runner) waits, red, until someone runs `/council <PR>` in the attached everyday sandbox.
- A push that changes the diff is classified again and needs the review its new tier demands. Merging the base into the branch without changing the diff only re-posts the statuses.
