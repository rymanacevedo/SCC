# Sandcastle sandbox invariants

Operational notes for the Docker-based Sandcastle runner in `.sandcastle/`.
These invariants have no automated test coverage, so preserve them when
editing `.sandcastle/config.ts`, `.sandcastle/setup-sandbox.sh`,
`.sandcastle/Dockerfile`, `.sandcastle/main.ts`, or `.sandcastle/output.ts`.

## Auth and environment isolation

- **Read-only host Codex auth, copied per sandbox.** `.sandcastle/config.ts`
  bind-mounts `~/.codex` read-only at `/mnt/host-codex` and copies `auth.json`
  (and optional `config.toml`) into the writable `/home/agent/.codex` on
  sandbox startup. Never mount `~/.codex` read-write: sandbox runs must not
  mutate host credentials or config.
- **GitHub token.** `GH_TOKEN` is loaded from `.sandcastle/.env` (git-ignored)
  only if not already set in the process environment, and `prepareEnvironment()`
  requires a clean tracked working tree on the intended PR base branch before
  starting.

## Dependency installation and cache locking

- **Wipe every `node_modules` directory before installing.**
  `.sandcastle/setup-sandbox.sh` removes all `node_modules` directories
  (`find . -name node_modules -type d -prune -exec rm -rf {} +`) before
  `bun install --frozen-lockfile --backend=copy`. A frozen install over an
  existing tree does not prune removed nested packages, which can shadow
  hoisted versions for TypeScript and Bun.
- **Serialize access to the shared host Bun cache.** Multiple concurrent issue
  sandboxes (`MAX_CONCURRENT_ISSUES = 3`) share `~/.bun/install/cache` mounted
  at `/home/agent/.bun-cache`. `setup-sandbox.sh` acquires an atomic
  directory lock (`install.lock`, reclaiming locks older than 20 minutes and
  timing out after 240 seconds) so concurrent installs do not corrupt the
  shared cache.
- **Verify native bindings after install.** `setup-sandbox.sh` smoke-tests
  `esbuild` and `rollup` inside the Linux container immediately after install
  so host-OS native binaries never leak into the sandbox.

## Container user alignment

- **Align `agent` UID/GID at Docker build time.** `.sandcastle/Dockerfile`
  accepts `AGENT_UID` and `AGENT_GID` build args (default `1000`) and remaps
  the base image's `node` user/group into `agent` (`USER ${AGENT_UID}:${AGENT_GID}`).
  Matching host bind-mount ownership at build time avoids slow recursive
  runtime `chown` and prevents root-owned files on host mounts.

## Batch workflow and review

- **One batch PR per run for human review.** `.sandcastle/main.ts` plans up to
  `MAX_CONCURRENT_ISSUES` unblocked issues (verifying the planner left the
  batch branch unchanged), implements and reviews each issue in its own
  isolated sandbox, verifies `bun run typecheck && bun run test` on every
  branch, merges only verified branches into `sandcastle/batch-<id>`, checks
  that the PR body contains `## Summary`, `## Evidence`, `## Merge Danger`,
  and `Closes #<id>` for every included issue, and opens a single PR for
  human review.
- **Last-tag parsing.** `.sandcastle/output.ts` reads the *last* `<plan>` or
  `<pull-request>` block from agent stdout and validates it with Zod, so
  earlier reasoning or examples mentioning those tags do not break parsing.
