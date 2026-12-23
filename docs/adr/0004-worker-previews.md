---
status: accepted
date: 2026-12-23
---

# ADR-0004: Use Cloudflare Worker Previews with isolated bindings and low-usage triggers

SCC previously ran `bunx wrangler versions upload` on non-`main` branches in Cloudflare Workers Builds. Once SCC added SQLite-backed Durable Objects (`v1`–`v5`), Cloudflare stopped generating Version URLs for the Worker (see [the cutover runbook](../runbooks/remix-v3-cutover.md)). Migrating Workers Builds to **Worker Previews** (`npx wrangler preview`) is irreversible: after switching, Cloudflare does not allow reverting to the legacy preview model that inherits production settings.

We decided to adopt **Worker Previews** with explicit isolation and minimal idle usage before large rollouts:

- **Host and access.** Enable `preview_urls: true` on `workers.dev` without Cloudflare Access in front of previews. Exposure stays bounded by `ALLOWED_COUNTRIES`, Turnstile, and each Worker Preview's isolated `REQUEST_BUDGET` Durable Object.
- **Configuration source of truth.** Commit non-secret preview settings in `wrangler.jsonc`'s `previews` block—all five Durable Object bindings (no `script_name`, so each Worker Preview gets isolated storage with top-level `migrations` auto-applied), `vars`, a dedicated `scc-preview` Flagship app (`0b0122f0-aa2c-4794-ba3d-f63457b93915`), and `observability: { enabled: false }` to avoid consuming observability quota on preview traffic. `build/environment-schema.test.ts` holds `previews.vars` to the **Environment schema** just like top-level `vars`. Secrets live only in Previews Base.
- **External side-effect boundaries.** Previews Base holds a dedicated `OPENAI_API_KEY` (with a tight spend cap, matching `README.md`'s rule against sharing provider keys across deployments) and a Managed Turnstile widget whose hostname list covers `ryan-avocado-6a07yrtc.workers.dev` (Cloudflare's dummy test keys return `hostname: "example.com"` and fail `verifyVisitor`). `GITHUB_TOKEN`, `ADMIN_ORIGIN`, and Personal history Resend secrets (`EMAIL_HASH_PEPPER`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`) are intentionally omitted by default so previews cannot file GitHub issues in `rymanacevedo/SCC`, mint admin magic links, or send Verification codes. When `ADMIN_ORIGIN` is unset, `POST /api/admin/link` returns `403` cleanly before checking Turnstile or Resend config.
- **Low-usage Workers Builds triggers.** Use `npx wrangler preview` (required by Cloudflare Workers Builds) and bump `BUN_VERSION` to `1.5.0` to match `package.json`. Restrict automatic preview builds to opt-in `preview/*` and `rollout/*` branches, and exclude non-runtime paths (`docs/*`, `*.md`, `test/*`, `e2e/*`, `evals/*`, `.github/*`, `.agents/*`, `.sandcastle/*`) in Build watch paths.

## Considered Options

- **Omitting `FLAGS` in previews.** Rejected because every **Feature flag** in `shared/flags.ts` defaults to `false`; omitting `FLAGS` would make dark-launched features unreachable on a Worker Preview without editing code on the branch. Flagship evaluates locally inside the isolate, so the separate `scc-preview` app adds no per-request network usage.
- **Sharing production's Flagship app.** Rejected because flipping a **Feature flag** on for preview testing would turn it on in production.
- **Building every non-`main` branch.** Rejected to avoid spending build minutes on routine feature, fix, research, and doc branches.
- **Enabling `observability` and Resend secrets by default.** Rejected to minimize log ingestion and prevent accidental email sends until a rollout explicitly needs them.

## Consequences

- Switching Workers Builds to Worker Previews is one-way; complete `wrangler.jsonc` deployment to `main` and Previews Base setup before switching (see [`docs/runbooks/worker-previews.md`](../runbooks/worker-previews.md)).
- New top-level Durable Object bindings or non-secret `vars` added for production must also be added to `previews` in `wrangler.jsonc` if previews should receive them.
- Testing a dark-launched **Feature flag** on a Worker Preview requires creating and setting that flag on the `scc-preview` Flagship app (`0b0122f0-aa2c-4794-ba3d-f63457b93915`) separately from production.
