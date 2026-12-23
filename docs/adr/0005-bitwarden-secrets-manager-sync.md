---
status: accepted
date: 2026-12-23
---

# ADR-0005: Manage secrets in Bitwarden Secrets Manager and sync via local CLI to native Cloudflare Worker secrets

SCC previously had no central encrypted store for secrets across local development, **Worker Previews**, and production. Local credentials in `.dev.vars` and `.sandcastle/.env` were populated by hand, and Cloudflare Worker secrets were entered individually via `wrangler secret put` or `wrangler preview base-config secret put` with no schema validation or names-only diff before upload.

We decided that **Bitwarden Secrets Manager is the encrypted source of truth for SCC's `@sensitive` keys**, synchronized exclusively from a maintainer's machine via the local `bws` CLI and stock `wrangler` to local ignored env files and native Cloudflare Worker secrets.

## Decisions

- **Bitwarden organization as source of truth.** Organization `106d0faa-2725-44ba-9c50-b4fa0140325e` holds SCC's encrypted secret values.
- **Three isolated Projects with least-privilege Machine Accounts.** Secrets are split across three Bitwarden Projects: `scc-local`, `scc-preview`, and `scc-production`. Each project has its own separate, read-only Machine Account scoped strictly to that single project so a compromised or misused token cannot read secrets from another environment.
- **Only `@sensitive` keys from the Environment schema live in Bitwarden.** Every secret stored in Bitwarden corresponds to a `@sensitive` key declared in `.env.schema` (the **Environment schema**). Public per-environment configuration such as `TURNSTILE_SITE_KEY` stays outside Bitwarden as plain-text Cloudflare vars (`wrangler.jsonc` / Previews Base) or non-secret lines in local `.dev.vars`.
- **Non-secret identifiers in the repo; access token in the shell only.** The Bitwarden organization ID and the three project UUIDs are non-secret identifiers committed in `build/secrets-config.json` (following the same pattern as Flagship `app_id` values in `wrangler.jsonc`). `BWS_ACCESS_TOKEN` is supplied strictly through the shell environment for each invocation, is declared optional `@sensitive` in `.env.schema`, and is never committed or stored in `.dev.vars`.
- **Local materialization (`bun run secrets:pull`).** Pulling from `scc-local` via `bws` writes the gitignored `.dev.vars` (`0600`) by merging `@sensitive` Worker and **Eval** keys while preserving existing non-`@sensitive` lines (such as `TURNSTILE_SITE_KEY`, `OPENAI_BASE_URL`, and `OPENAI_MODEL`). It routes `GH_TOKEN` exclusively to `.sandcastle/.env` (`0600`) so Sandcastle's sandbox token never enters `.dev.vars`, and finishes by running `bun run env:check`.
- **Local-CLI-only Cloudflare sync (`bun run secrets:sync --target production|preview`).** Maintainers push secrets from their machine using `bws` and stock `wrangler`:
  - `production` uses `wrangler secret bulk`.
  - `preview` uses `wrangler preview base-config secret bulk` for Previews Base, with `--preview-name <branch>` as an escape hatch to update an already-live **Worker Preview**.
  - The Worker has zero runtime dependency on Bitwarden, and GitHub Actions continues to hold zero production secrets.
- **Fail-closed safety checks.** Both sync paths enforce:
  - **Per-target allowlists:** `GITHUB_TOKEN` and `RESEND_WEBHOOK_SECRET` are blocked on `preview` per [ADR-0004](0004-worker-previews.md) so previews cannot file issues for **Error telemetry** / **User report** traffic or accept production Resend webhooks. Local-only keys (`GEMINI_API_KEY`, `GH_TOKEN`, `SCC_E2E_WEBHOOK_SECRET`) are blocked on both Cloudflare targets.
  - **Environment schema validation before Wrangler runs:** Values are validated against `.env.schema` before invoking `wrangler`.
  - **Names-only diff (`--dry-run`):** Previewing changes prints only secret key names and planned actions—never values.
  - **Add/update only by default:** Deletions on the target require explicit `--prune`.
  - **`EMAIL_HASH_PEPPER` rotation/deletion guard:** Overwriting or deleting `EMAIL_HASH_PEPPER` when it is already set on the target fails closed unless `--allow-pepper-rotation` is explicitly passed, protecting every existing **Resume timeline** from being orphaned.
- **Administrative credential separation and optional reviewed exclusions.** Administrative credentials stay outside SCC's application secret projects; migrating unrelated entries without deleting them is the primary path. When a temporary exception is needed, `build/secrets-config.json` accepts optional per-target `excludedKeys` matched by exact key name before key-format and value validation in both `pull` and `sync`, reported by name only, and rejected if they list any allowlisted key or `EMAIL_HASH_PEPPER`.
- **Bounded post-upload verification (`--target production` only).** Production sync captures the active deployment baseline via `wrangler deployments status --json`, runs `wrangler secret bulk`, and performs bounded polling of `deployments status --json` and `secret list --format json` (redacting values). It distinguishes four outcome states—`unchanged state`, `upload accepted`, `verified deployment`, and `inconclusive verification`—and exits non-zero on `inconclusive verification` so operators do not revoke upstream keys prematurely. `--target preview` stops at `upload accepted`.
- **Production write enforcement boundary.** Local `bun run secrets:sync --target production` is the single reviewed production secret-write path (no interactive prompts). GitHub Actions, Sandcastle, Workers Builds, and the Cloudflare MCP server do not write production secrets; `test/workflows/ci.test.ts` guards `.github/workflows/` against secret-write commands.

## Considered Options

- **Cloudflare Secrets Store.** Currently open beta and modeled as account-level bindings with async `.get()` calls. Overkill for a single Worker and would require rewriting `worker/lib/environment.ts` and every secret consumer instead of using native Worker secrets.
- **Runtime just-in-time fetch from the Bitwarden API inside the Worker.** Adds cold-start latency, edge decryption complexity, and an external availability dependency on every isolate startup—weakening reliability under load and during partial failures.
- **`@varlock/bitwarden-plugin` inside `.env.schema`.** Embeds Bitwarden UUIDs directly in the **Environment schema**, introduces CI and offline friction whenever `bun run env:check` runs without Bitwarden access, and diverges from the standard `bws` CLI workflow.
- **GitHub Actions sync workflow via `bitwarden/sm-action`.** Would require storing long-lived production Bitwarden and Cloudflare credentials as GitHub Actions secrets in a repository that currently holds zero CI secrets.

## Consequences

- Extends [ADR-0002](0002-varlock-environment-schema.md) (keeps stock Wrangler and keeps `.env.schema` as the single declared list of keys) and [ADR-0004](0004-worker-previews.md) (enforces **Worker Preview** secret isolation in tooling, not only in documentation).
- Maintainers need the `bws` CLI installed locally and the appropriate project-scoped `BWS_ACCESS_TOKEN` in their shell environment to pull or sync secrets.
- Production and preview secret updates remain explicit, audited, dev-run operations with zero secret material in GitHub Actions or the Worker bundle.
- `build/secrets-config.json` must be kept accurate if a Bitwarden project is ever recreated; rotating a Machine Account token requires no repo change.
- `GLOSSARY.md` remains free of implementation-specific tooling terms.
- See [`docs/runbooks/secrets-manager.md`](../runbooks/secrets-manager.md) for setup, secret inventory, and daily commands.
