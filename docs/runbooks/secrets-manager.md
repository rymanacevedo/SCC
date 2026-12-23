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

This updates production via `wrangler secret bulk`.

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
  bunx wrangler secret list
  bunx wrangler preview base-config secret list
  bunx wrangler preview secret list --name <branch>
  ```
