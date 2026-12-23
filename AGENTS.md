# AGENTS.md

## Project Snapshot

SCC is a resume building tool used for simple users who want structure and a way to write their resume easily and quickly. The app is broken down into sections and for each section the user will answer simple questions and the AI will generate a resume based on their answers. This ensures that the user can get their resume written in a short amount of time.

## Core Priorities

1. Performance first.
2. Reliability first.
3. Keep behavior predictable under load and during failures (session restarts, reconnects, partial streams).

If a tradeoff is required, choose correctness and robustness over short-term convenience.

## Maintainability

Long term maintainability is a core priority. If you add new functionality, first check if there is shared logic that can be extracted to a separate module. Duplicate logic across multiple files is a code smell and should be avoided. Don't be afraid to change existing code. Don't take shortcuts by just adding local logic to solve a problem.

## Commands and local verification

Pushes run no local hooks (#412) and CI skips draft PRs by design (#389); full validation runs in CI when a PR is ready for review. Do **not** compensate for missing pre-push hooks or skipped draft CI by running full validation before commits, merges, or pushes.

- **Do not run unless explicitly instructed**: `bun test` / `bun run test` (whole suite or directories), `bun run test:e2e` (Flow tests), `bun run typecheck` or any direct `bun check` (`tsconfig*.json`), `bun run types`, `bun run check`, `bun run lint` / `lint:boundaries` / `lint:fix`, `bun run format` / `format:check`, `bun run build`, `bun run env:check`, `bun run evals`, `bun run dev`, `bun run preview`, and `bun run deploy`.
- **Allowed without instruction**: only explicitly named Test file(s) you just created or modified (`bun test path/to/file.test.ts`) when actively writing or debugging them — never whole directories, never Flow tests, and never proactive `lint` or `fmt` runs (leave staged linting, formatting, and typecheck to `.husky/pre-commit`).
- **Reporting and scoping**: when finishing work or pushing, state plainly what ran and what was left to CI without inventing standing pre-push rituals. Treat an explicit instruction to run typecheck, lint/format checks, or Tests as one-off for that request only, not a standing rule for later commits or pushes.
- **Sandcastle override**: autonomous prompts under `.sandcastle/` explicitly override this interactive default and keep their `bun run typecheck && bun run test` requirement.

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues for `rymanacevedo/SCC` via the `gh` CLI. External PRs are **not** a triage surface. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles use their default label names, plus an extra `Sandcastle` label outside the core state machine. See `docs/agents/triage-labels.md`.

### Domain docs

Multi-context layout: `GLOSSARY-MAP.md` at the root points to a per-context `GLOSSARY.md` (`worker`, `app`). See `docs/agents/domain.md`.

### Packages

Packages are deep modules: see [packages/README.md](./packages/README.md) before adding or importing one.
