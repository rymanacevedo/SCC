# Worker Previews: provisioning

Ordered manual steps to move SCC's non-`main` Cloudflare Workers Builds from
`wrangler versions upload` to **Worker Previews** (`npx wrangler preview`).
See [ADR-0004](../adr/0004-worker-previews.md) for the decisions and isolation
boundaries.

> **Irreversible switch.** After clicking **Switch to Worker Previews** in the
> Cloudflare dashboard, you cannot return to the legacy preview model that
> inherits production settings. Complete Steps 1 and 2 before Step 3.

## 1. Deploy `wrangler.jsonc` to `main`

Merge the PR containing `preview_urls: true` and the `previews` block in
`wrangler.jsonc` to `main`. Wait for the production deploy on `scc` to succeed
so `workers.dev` preview URLs are active.

## 2. Configure Previews Base (before switching)

Previews do not inherit production variables or secrets. The `previews` block in
`wrangler.jsonc` already declares all non-secret bindings (the five isolated
Durable Objects, `vars`, the `scc-preview` Flagship app
`0b0122f0-aa2c-4794-ba3d-f63457b93915`, and `observability.enabled: false`).

Set only the preview-specific values below. Store preview secrets in Bitwarden's
`scc-preview` project and sync them through the reviewed CLI path (run `--dry-run`
first; see [the Secrets Manager runbook](./secrets-manager.md)):

```sh
BWS_ACCESS_TOKEN=<scc-preview-token> bun run secrets:sync --target preview --dry-run
BWS_ACCESS_TOKEN=<scc-preview-token> bun run secrets:sync --target preview
```

Preview sync reports `upload accepted`; deployment rollout verification is scoped
to `--target production` only.

1. **Dedicated OpenAI key (secret):** Create a separate API key with a tight
   spend cap, add it as `OPENAI_API_KEY` in `scc-preview`, and sync it with
   `bun run secrets:sync --target preview`.

2. **Turnstile widget (variable + secret):** Create or update a **Managed**
   Turnstile widget whose hostname list includes
   `ryan-avocado-6a07yrtc.workers.dev` (Cloudflare's dummy test keys always
   return `hostname: "example.com"` and fail `verifyVisitor`).
   - In the Cloudflare dashboard (`scc` → **Settings** → **Variables and
     Secrets** → **Previews Base**), add `TURNSTILE_SITE_KEY` as a **plain-text
     variable** (it is not marked secret in `.env.schema`).
   - Add `TURNSTILE_SECRET_KEY` to `scc-preview` and sync it with
     `bun run secrets:sync --target preview`.

3. **Intentionally leave unset:**
   - `GITHUB_TOKEN`: omitted so `/api/errors` (**Error telemetry**) and
     `/api/report-issue` (**User report**) fail closed instead of filing issues
     in `rymanacevedo/SCC`.
   - `ADMIN_ORIGIN`: omitted so `/api/admin/link` returns `403` cleanly on
     preview hosts.
   - `EMAIL_HASH_PEPPER`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`: omitted by
     default so previews cannot send **Verification code** emails.

Verify secret names on Previews Base (or run `bun run preview:check` to
audit Production, Previews Base, and any named preview side-by-side):

```sh
bunx wrangler preview base-config secret list
bun run preview:check --branch main
```

### Optional: enabling Personal history email testing

The sign-in controls appear on every preview. To test email delivery on a Worker Preview, configure the following settings.

- Add a separate `EMAIL_HASH_PEPPER` (`openssl rand -base64 48`) and a sending
  `RESEND_API_KEY` to `scc-preview` and sync them with
  `bun run secrets:sync --target preview` (`--dry-run` first).
- Keep `EMAIL_DAILY_LIMIT` at `10` in `previews.vars`. Each preview has its
  own request budget, so the limit applies per preview per UTC day.
- For existing previews, inspect `bunx wrangler preview secret list --name <branch>`
  and sync with `BWS_ACCESS_TOKEN=<scc-preview-token> bun run secrets:sync --target preview --preview-name <branch>`.
  Preserve any existing pepper so saved timelines remain accessible.
- Leave `RESEND_WEBHOOK_SECRET` unset. Any bounce or complaint sent from
  `auth.avocadotechgroup.com` still hits production's Resend webhook, so only
  send test codes to known-good mailboxes you control.

## 3. Switch Workers Builds to Worker Previews

1. Go to Cloudflare dashboard → **Workers & Pages** → `scc` → **Settings** →
   **Build**.
2. In the **Set up Worker Previews** banner, click **Set up**.
3. Check **I have configured my Preview settings**.
4. Set the preview command to:

   ```sh
   npx wrangler preview
   ```

5. Click **Switch to Worker Previews**.

## 4. Configure low-usage triggers

Under `scc` → **Settings** → **Build**:

- **Build variable:** Update `BUN_VERSION` from `1.4.3` to `1.5.0` on both the
  production and preview triggers to match `package.json`.
- **Preview branch includes:** Restrict automatic preview builds to opt-in
  branches: `preview/*`, `rollout/*`.
- **Build watch paths (excludes):** Add:
  `docs/*`, `*.md`, `test/*`, `e2e/*`, `evals/*`, `.github/*`, `.agents/*`,
  `.sandcastle/*`.

You can still deploy a Worker Preview manually from any branch with:

```sh
bun run build && npx wrangler preview
```

Verify active Workers Builds triggers, watch-path excludes, `BUN_VERSION`, and
whether your branch will trigger a build before pushing with the read-only audit:

```sh
CLOUDFLARE_API_TOKEN=<read-only-token> bun run preview:check --branch <branch>
```

Pass a shell-only `CLOUDFLARE_API_TOKEN` with `Workers CI: Read` (or
`Workers Metadata Read-Only`) and `Workers Scripts: Read` (never store it in
`.dev.vars` or Bitwarden); `CLOUDFLARE_ACCOUNT_ID` is optional and
auto-discovered when omitted. Without a token, `bun run preview:check` falls
back to read-only Wrangler list commands and reports trigger checks and the
pre-push prediction as `UNKNOWN` (`unavailable`, exit `2`). Useful flags:
`--local-only` (offline check of `wrangler.jsonc` and `package.json`),
`--paths <csv>`, `--ignore-paths`, `--base <ref>`, `--preview-name <name>`, and
`--json`.

## 5. Verify and clean up

1. Push a `preview/smoke-check` branch (or run
   `bun run build && npx wrangler preview --name smoke-check`) and note the
   printed URL (`https://<name>-scc.ryan-avocado-6a07yrtc.workers.dev`).
2. Confirm:
   - The app shell loads on `/` and a deep route like `/summary`.
   - `GET /api/flags` returns the flag state from `scc-preview`
     (`0b0122f0-aa2c-4794-ba3d-f63457b93915`).
   - A **Section generator** request completes Turnstile verification and
     returns suggestions.
   - `POST /api/admin/link` returns `403` with
     `{"error":"Use the configured admin origin"}`.
   - `POST /api/errors` does not create a GitHub issue in `rymanacevedo/SCC`.
   - Run `bun run preview:check --preview-name smoke-check` to confirm binding
     isolation, secret/var names, Named Preview vs. Previews Base differences,
     and Flagship flag state.
3. Clean up the smoke-check preview:

   ```sh
   npx wrangler preview delete --name smoke-check
   ```

   If you pushed a `preview/smoke-check` branch, delete the branch as well.
