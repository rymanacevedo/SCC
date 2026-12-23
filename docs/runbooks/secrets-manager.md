# Bitwarden Secrets Manager: setup and sync

Operational runbook for managing SCC's `@sensitive` keys in Bitwarden Secrets Manager and syncing them to local ignored env files and native Cloudflare Worker secrets. See [ADR-0005](../adr/0005-bitwarden-secrets-manager-sync.md) for the rationale and isolation rules.

## Prerequisites

1. **Bitwarden Secrets Manager access** in organization `106d0faa-2725-44ba-9c50-b4fa0140325e`.
2. **Wrangler CLI authentication** for Cloudflare syncs (`bunx wrangler whoami`).
3. **Install the `bws` CLI** into `~/.local/bin/bws` (ensure `~/.local/bin` is on your `PATH`):

   ```sh
   mkdir -p ~/.local/bin
   # Download the matching release archive from https://github.com/bitwarden/sdk-sm/releases
   # and extract the `bws` binary into ~/.local/bin/bws, then:
   chmod +x ~/.local/bin/bws
   bws --version
   ```

## One-time Bitwarden setup

Complete these steps once in Bitwarden Secrets Manager under organization `106d0faa-2725-44ba-9c50-b4fa0140325e`:

1. **Create three isolated Projects:**
   - `scc-local`
   - `scc-preview`
   - `scc-production`
2. **Create three read-only Machine Accounts**, one scoped strictly to each project:
   - Grant each Machine Account **Can read** access to its single project only.
   - Generate one access token per Machine Account and store it in your personal password manager (never in this repo).
3. **Record only the non-secret Project UUIDs** (and the organization ID `106d0faa-2725-44ba-9c50-b4fa0140325e`) in `build/secrets-config.json`.
   - Never commit `BWS_ACCESS_TOKEN` or any secret value.
4. **Populate each project** using the inventory matrix below.

## Secret inventory matrix

Only `@sensitive` keys from the **Environment schema** (`.env.schema`) belong in Bitwarden. Public per-environment config such as `TURNSTILE_SITE_KEY` (and local overrides such as `OPENAI_BASE_URL` or `OPENAI_MODEL`) stays outside Bitwarden in Cloudflare plain-text vars or local `.dev.vars`.

| Key | `scc-local` | `scc-preview` | `scc-production` | Notes |
| --- | --- | --- | --- | --- |
| `OPENAI_API_KEY` | Required (Worker & **Eval**s) | Required (dedicated, spend-capped) | Required (dedicated) | Separate key per environment ([ADR-0004](../adr/0004-worker-previews.md)). |
| `TURNSTILE_SECRET_KEY` | Optional (live local gen) | Required (`workers.dev` widget) | Required (prod widget) | Paired with plain-text `TURNSTILE_SITE_KEY` outside Bitwarden. |
| `GITHUB_TOKEN` | Required | **Blocked** | Required | Fine-grained PAT (`Issues: Read and write` on `GITHUB_REPO`). Omitted on preview so **Error telemetry** and **User report** fail closed. |
| `EMAIL_HASH_PEPPER` | Optional | Optional (Personal history testing) | Required (Personal history) | Rotating or deleting orphans every **Resume timeline**. |
| `RESEND_API_KEY` | Optional | Optional (Personal history testing) | Required (Personal history) | Sends **Verification codes**. |
| `RESEND_WEBHOOK_SECRET` | Optional | **Blocked** | Required (Personal history) | Svix `whsec_...` secret; production webhook only ([ADR-0004](../adr/0004-worker-previews.md)). |
| `USAJOBS_API_KEY` | Optional (live local job search) | Optional (job search testing) | Required (job search) | USAJOBS is skipped unless `USAJOBS_USER_AGENT` is set too. |
| `USAJOBS_USER_AGENT` | Optional | Optional (job search testing) | Required (job search) | Email address registered with the USAJOBS key. |
| `JSEARCH_API_KEY` | Optional | Optional (job search testing) | Optional (job search) | 200 requests a month per key, shared by every environment that uses the same key. |
| `JOOBLE_API_KEY` | Optional | Optional (job search testing) | Optional (job search) | Reported lifetime cap of 500 requests per key. |
| `GEMINI_API_KEY` | Optional (**Eval**s only) | **Blocked** | **Blocked** | Local-only; never upload to Cloudflare. |
| `GH_TOKEN` | Optional (Sandcastle) | **Blocked** | **Blocked** | Routed exclusively to `.sandcastle/.env` (`0600`), never `.dev.vars`. |
| `SCC_E2E_WEBHOOK_SECRET` | Not stored | **Blocked** | **Blocked** | Generated dynamically by the **Flow test** runner. |
| `BWS_ACCESS_TOKEN` | Not stored | Not stored | Not stored | Shell environment only; never write to `.dev.vars` or git. |
| `CLOUDFLARE_API_TOKEN` | Not stored | Not stored | Not stored | Optional shell-only read-only token for `bun run preview:check`; never store in `.dev.vars`, Bitwarden, or git. |

## Daily commands

Pass the matching project's read-only token via the shell environment. Do not export it permanently into `.dev.vars`, `.env`, or `.env.local`.

### Pull local secrets (`scc-local`)

Preview which key names would change without writing files:

```sh
BWS_ACCESS_TOKEN=<scc-local-token> bun run secrets:pull --dry-run
```

Materialize `.dev.vars` (`0600`), route `GH_TOKEN` exclusively to `.sandcastle/.env` (`0600`), preserve existing non-`@sensitive` lines (`TURNSTILE_SITE_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL`, etc.), and run `bun run env:check`:

```sh
BWS_ACCESS_TOKEN=<scc-local-token> bun run secrets:pull
```

### Sync **Worker Previews** (`scc-preview`)

Always run `--dry-run` first to review the names-only diff:

```sh
BWS_ACCESS_TOKEN=<scc-preview-token> bun run secrets:sync --target preview --dry-run
BWS_ACCESS_TOKEN=<scc-preview-token> bun run secrets:sync --target preview
```

This updates **Previews Base** via `wrangler preview base-config secret bulk`. To update an already-live **Worker Preview** directly instead of Previews Base, pass `--preview-name <branch>`:

```sh
BWS_ACCESS_TOKEN=<scc-preview-token> bun run secrets:sync --target preview --preview-name <branch> --dry-run
BWS_ACCESS_TOKEN=<scc-preview-token> bun run secrets:sync --target preview --preview-name <branch>
```

### Sync production (`scc-production`)

```sh
BWS_ACCESS_TOKEN=<scc-production-token> bun run secrets:sync --target production --dry-run
BWS_ACCESS_TOKEN=<scc-production-token> bun run secrets:sync --target production
```

This updates production via `wrangler secret bulk` and runs bounded post-upload verification against `wrangler deployments status --json` and `wrangler secret list --format json` (see **Post-upload verification outcomes** below). `secrets:sync` has no interactive confirmation prompts; always review the `--dry-run` plan first.

### Separating administrative credentials and migrating without deletion

Per [ADR-0005](../adr/0005-bitwarden-secrets-manager-sync.md), keep administrative credentials (for example Cloudflare or GitHub admin tokens, DNS/billing keys, or personal/CI tokens) strictly separate from SCC's application secret projects (`scc-local`, `scc-preview`, and `scc-production`).

**Primary path — migrate unrelated entries without deleting them:**

1. Create or choose a separate administrative Bitwarden project (for example `admin-credentials`) with its own Machine Account, never shared with SCC's Machine Accounts.
2. In Bitwarden Secrets Manager, move the unrelated entry to the administrative project — or copy it into the administrative project, verify every consumer works against the copy, and only then remove its association with the SCC project. Do **not** delete the underlying credential before confirming the destination works.
3. Re-run `BWS_ACCESS_TOKEN=<token> bun run secrets:sync --target <target> --dry-run` (or `secrets:pull --dry-run`) and confirm only allowlisted SCC keys remain.

**Temporary fallback — reviewed exclusions in `build/secrets-config.json`:**

When an unrelated entry cannot be moved immediately, list its **exact** key name (case-sensitive) under `excludedKeys.<target>` in `build/secrets-config.json`:

```json
{
  "organizationId": "106d0faa-2725-44ba-9c50-b4fa0140325e",
  "projects": {
    "local": "...",
    "preview": "...",
    "production": "..."
  },
  "excludedKeys": {
    "production": ["EXACT_ADMIN_ENTRY_NAME"]
  }
}
```

- Exclusions must be committed and reviewed in a PR.
- Matching happens by exact key name **before** env-var key-format and value validation, so unrelated non-env entries do not break parsing.
- Both `secrets:pull` and `secrets:sync` honor reviewed exclusions and report matched entries by **key name only** (never values).
- Config and validation fail closed if an exclusion list attempts to exclude any key in the target's allowlist or `EMAIL_HASH_PEPPER`.
- Any unexcluded unexpected key continues to fail closed.
- Remove each exclusion from `build/secrets-config.json` once the entry is migrated out of the SCC project.

### Post-upload verification outcomes (`--target production` only)

When `--target production` executes a change, `bun run secrets:sync` captures the active deployment baseline via `wrangler deployments status --json` before upload, runs `wrangler secret bulk`, and then polls `wrangler deployments status --json` and `wrangler secret list --format json` within bounded retry/timeout limits. The output distinguishes four states:

| Outcome state | Meaning | CLI exit |
| --- | --- | --- |
| `unchanged state` | No upload/delete was planned (or `--dry-run`), or bulk upload reported `No secrets were created or deleted` and the active deployment remained unchanged with expected secret names confirmed. | `0` |
| `upload accepted` | Cloudflare accepted the bulk upload (reported distinctly before production verification runs, and the terminal state for `--target preview`). | `0` |
| `verified deployment` | Active production deployment changed relative to the pre-upload baseline **and** the post-upload secret name list confirms every uploaded key is present and every pruned key is absent. | `0` |
| `inconclusive verification` | Post-upload checks failed, returned invalid/unexpected JSON, timed out, exhausted bounded retries, or could not confirm both the active deployment and expected secret names. | Non-zero (`1`) |

Deployment verification is scoped to `--target production` only. `--target preview` reports `upload accepted` without waiting for a production deployment rollout.

### Recovery before key rotation or revocation

If `bun run secrets:sync --target production` prints `inconclusive verification` or exits non-zero:

1. **Do not revoke or delete the old upstream key/token.**
2. Inspect the live deployment and secret names (neither command reveals values):

   ```sh
   bunx wrangler deployments status --json
   bunx wrangler secret list --format json
   ```

3. Compare the deployment ID, timestamp, and present/absent secret names against the printed sync plan (names only).
4. If Cloudflare propagation was delayed or transiently degraded, wait and re-check the two read-only commands above before uploading again.
5. If a key is missing, malformed, or unexpectedly present, fix the source entry in Bitwarden `scc-production` and re-run `BWS_ACCESS_TOKEN=<scc-production-token> bun run secrets:sync --target production --dry-run` followed by `bun run secrets:sync --target production`. Do not use ad-hoc `wrangler secret put` commands for production secrets.
6. Only rotate or revoke the previous upstream credential after a sync reports `verified deployment` and a smoke check of the affected flow succeeds.

### Deletions (`--prune`)

Sync is add/update only by default. To delete secrets on the target that are no longer present in the Bitwarden project, pass `--prune` (inspect with `--dry-run` first):

```sh
BWS_ACCESS_TOKEN=<token> bun run secrets:sync --target preview --prune --dry-run
BWS_ACCESS_TOKEN=<token> bun run secrets:sync --target preview --prune
```

### Rotating `EMAIL_HASH_PEPPER` (`--allow-pepper-rotation`)

> **Warning:** Changing or deleting `EMAIL_HASH_PEPPER` changes every derived owner key and **permanently orphans every existing Resume timeline** on that environment.

When `EMAIL_HASH_PEPPER` is already set on the target, `bun run secrets:sync` refuses to overwrite or prune it unless you explicitly pass `--allow-pepper-rotation`:

```sh
BWS_ACCESS_TOKEN=<token> bun run secrets:sync --target <target> --allow-pepper-rotation
```

Only use this flag for an intentional, approved rotation or fresh environment reset.

## Production write enforcement boundary and operator-only steps

- **Reviewed sync path:** Local `bun run secrets:sync --target production` is the single reviewed path for production secret writes. It has no interactive confirmation prompts; inspect `--dry-run` before applying.
- **GitHub Actions and Sandcastle:** `.github/workflows/ci.yml` and Sandcastle hold zero production Bitwarden or Cloudflare secrets and contain no `wrangler secret` or `secrets:sync` commands. `test/workflows/ci.test.ts` guards `.github/workflows/` against secret-write regressions.
- **Cloudflare Workers Builds:** Builds and deploys code only (`bunx wrangler deploy` / `npx wrangler preview`); it does not sync secrets from Bitwarden.
- **Cloudflare MCP scope:** The configured Cloudflare MCP server (`https://mcp.cloudflare.com/mcp`) is for read-only inspection and diagnostics only. Do **not** use Cloudflare MCP to create, update, rotate, or delete production Worker secrets.
- **Operator-only steps (outside git):**
  - Creating, reorganizing, and migrating Bitwarden projects and entries.
  - Creating read-only Machine Accounts scoped to a single Bitwarden project and rotating their access tokens.
  - Managing Cloudflare API token permissions, Wrangler CLI authentication, and dashboard settings.
  - Revoking old upstream provider keys after `verified deployment` and a smoke check succeed.

## Security notes

- **Never paste tokens or secret values** into chat, GitHub issues, PR descriptions, or tickets.
- **Never store `BWS_ACCESS_TOKEN` in `.dev.vars`** (or `.env` / `.env.local`). Pass it per command via the shell environment.
- **Rotating a Machine Account token:**
  1. In Bitwarden Secrets Manager, open the affected Machine Account (`scc-local`, `scc-preview`, or `scc-production`).
  2. Create a new access token and save it to your password manager.
  3. Verify the new token works with `--dry-run` (`bun run secrets:pull --dry-run` or `bun run secrets:sync --target <target> --dry-run`).
  4. Revoke the old access token in Bitwarden. No repository change is needed.
- **Checking secret names on Cloudflare** (never reveals values):

  ```sh
  bun run preview:check
  bunx wrangler deployments status --json
  bunx wrangler secret list --format json
  bunx wrangler preview base-config secret list
  bunx wrangler preview secret list --name <branch>
  ```

  See [the Worker Previews runbook](./worker-previews.md) for `bun run preview:check` flags and optional read-only `CLOUDFLARE_API_TOKEN` permissions.
