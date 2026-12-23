# Job search: rollout and rollback

The SCC [Flagship](./feature-flags.md) flag `jobSearchDemo` defaults to **off**.
It controls the **Find matching jobs** link and callout on Preview, the `/jobs`
page and `POST /api/jobs/search`. A person runs every step here. Turn the flag on only
after the open checks and gates 1 to 4 are done.

`APP_ID` is `60edd5e7-cc0b-4bb1-a9cd-db6decd34208`. Run commands from the repo root.

## Open checks before the flag is turned on

None of these has been done. No live Job provider or model was called while the
feature was built, so provider behavior below comes from documentation and stubs.

### Live Job providers

Call each provider once with its real key, from your own machine. Keys come from
shell variables, so they stay out of this file. JSearch allows 200 requests a month
and Jooble's key has a reported lifetime cap of 500, so do not repeat these.

```sh
curl -sS -i -H "x-api-key: $JSEARCH_API_KEY" \
  'https://api.openwebninja.com/jsearch/search-v2?query=warehouse%20in%20Denver%2C%20Colorado&num_pages=1&country=us&date_posted=month&radius=40'

curl -sS -i -H 'Content-Type: application/json' \
  -d '{"keywords":"warehouse","location":"Denver, Colorado","radius":"40","ResultOnPage":20}' \
  "https://jooble.org/api/$JOOBLE_API_KEY"

curl -sS -i -H "Authorization-Key: $USAJOBS_API_KEY" -H "User-Agent: $USAJOBS_USER_AGENT" \
  'https://data.usajobs.gov/api/search?Keyword=clerk&LocationName=Denver%2C%20Colorado&ResultsPerPage=10&Fields=Full'
```

| Provider | Check |
|---|---|
| JSearch | `/search-v2` answers with `data.jobs[]` or `data[]`. |
| JSearch | `job_state`, `job_location` and `job_country` place the jobs in Colorado. |
| JSearch | `job_apply_is_direct` and `is_direct` are true only for the employer's own site. If Indeed or Dice links are marked direct, the page wrongly says "Apply directly". |
| JSearch | Which status an exhausted quota returns, and whether it sends `Retry-After`. Take this from the vendor or its dashboard; do not use up the quota to find out. |
| JSearch | Whether a short-term rate limit also answers `429`, and whether that `429` carries `Retry-After`. Without the header SCC skips JSearch for 24 hours for all visitors, so one burst would cost a day. Take this from the vendor, or from the headers of any `429` you see; do not send a burst to find out. If it comes without the header, tell the maintainer before the flag is turned on. |
| Jooble | `Denver, Colorado` and a text `radius` are accepted. |
| Jooble | `location` reads as `City, ST` or `City, Colorado`. SCC drops any other form. |
| Jooble | Titles and company names contain no HTML. SCC cleans only `snippet`. |
| Jooble | Which status a used-up key returns. SCC cools down on `429` only, so a `403` would fail again on every failover. |
| USAJOBS | `RemoteIndicator` and `TeleworkEligible` are in `UserArea.Details`. |
| USAJOBS | Several cities joined with `;` work in `LocationName`: repeat the call with `Denver, Colorado;Aurora, Colorado`. |

### Match analysis Eval

The pass bars have not been measured. See gate 3.

### Product and content review

- **Privacy wording.** The [privacy page](../../app/pages/privacy.tsx) covers
  what job search sends to the Job providers and the AI provider, external links, and
  the anonymous job-search totals. Job search sends a search term to the Job providers:
  the role focus. That field starts blank. The User types in it or picks a Role idea,
  and can edit or clear it before searching. A blank field searches all jobs, and
  nothing from the Resume goes to a Job provider on its own. Role ideas send the chosen
  Sections and any typed interests to the AI provider only.
  The chosen area and work arrangement are sent too. The role field on `/jobs` says
  that its text goes to job boards. The maintainer approves the privacy page's final wording.
- **Area table.** Someone who knows Colorado reviews the cities, hubs and radius
  values in [areas.ts](../../worker/services/jobs/areas.ts). A city missing from its
  area is dropped from that area's results.
- **Fair-chance links.** Open `https://www.honestjobs.com` and
  `https://www.connectingcolorado.gov` from `/jobs`. The addresses have not been
  checked.
- **Hybrid behavior.** Decide whether these are acceptable:
  - JSearch reports remote work only, so a **Hybrid** search skips it and calls
    Jooble directly. Without a Jooble key, it shows USAJOBS Openings only and
    reports `partialSources: true`.
  - An Opening with no stated work arrangement appears under **Any** and **On-site**.
- **Telework (decided).** A telework-eligible USAJOBS Opening is shown as "Telework
  eligible", not "Hybrid". It appears in **Any**, **On-site** and **Hybrid** searches
  and not in **Remote**. A USAJOBS Opening marked remote stays remote.
- **JSearch quota.** The default 100 searches a day can use 200 monthly requests in
  two days. After that Jooble carries private-sector results. Lower
  `JOB_SEARCH_DAILY_LIMIT` or accept this.

### JSearch bad key

SCC reads a JSearch `402` or `429` as a used-up quota and skips JSearch for
`Retry-After`, or 24 hours without it. A `403` means a wrong key. It sets no
cooldown: each search asks JSearch, fails over to Jooble and logs `httpStatus: 403`
until the key is corrected, and the next search then uses JSearch again. A revoked key
therefore costs every search one failed JSearch call before Jooble is asked, and that
time comes out of the 6 seconds both share. Confirm the
key with the call above before uploading it, and check `httpStatus` on the first live
search. If an exhausted quota turns out to return `403`, tell the maintainer: SCC
would then ask JSearch on every search.

## Gate 1: deploy with the flag off

1. Before deploying, check that Flagship has `jobSearchDemo` off:

   ```sh
   bunx wrangler flagship flags list 60edd5e7-cc0b-4bb1-a9cd-db6decd34208
   ```

2. Deploy. From an allowed country, check `GET /api/flags` for
   `flags.jobSearchDemo: false`. A missing key means the deployed code is too old.
3. Check that the API answers `404`:

   ```sh
   curl -sS -i -X POST -H 'Content-Type: application/json' -d '{}' \
     https://<app host>/api/jobs/search
   ```

   A `400` means the flag is on. `403`, `405` and `415` are answered before the flag
   is read and prove nothing.
4. Open `/jobs` in a browser and check for the not-found page. Do not use `curl`:
   the Worker serves the app document with `200` for every page, and the app then
   shows the `404`.
5. Check that Preview has no **Find matching jobs** link.

## Gate 2: secrets

Add `USAJOBS_API_KEY`, `USAJOBS_USER_AGENT`, `JSEARCH_API_KEY` and
`JOOBLE_API_KEY` to the `scc-production` project in Bitwarden, then sync them. See
[the Secrets Manager runbook](./secrets-manager.md) for setup and tokens. The sync
uploads every secret in the project, so read the names in the dry run first.

```sh
BWS_ACCESS_TOKEN=<scc-production-token> bun run secrets:sync --target production --dry-run
BWS_ACCESS_TOKEN=<scc-production-token> bun run secrets:sync --target production
bunx wrangler secret list
```

To test on one live Worker Preview, add the keys to `scc-preview` and pass the
branch. The next sync without `--preview-name` also puts them on Previews Base, so
every new preview could then spend the same provider quotas.

```sh
BWS_ACCESS_TOKEN=<scc-preview-token> bun run secrets:sync --target preview --preview-name <branch> --dry-run
BWS_ACCESS_TOKEN=<scc-preview-token> bun run secrets:sync --target preview --preview-name <branch>
```

- `USAJOBS_USER_AGENT` is the email address registered with the USAJOBS key.
  USAJOBS is skipped unless both values are set.
- With no provider configured, every search answers `500`.
- Confirm that `USAJOBS_BASE_URL`, `JSEARCH_BASE_URL` and `JOOBLE_BASE_URL` are
  neither secrets nor vars. They exist for Flow tests. The Worker accepts only
  `http://127.0.0.1:<port>`, so it can never send a key to another host; any other
  value makes every search answer `500`.
- Confirm that Workers traces are off for `scc` in the dashboard. Jooble's key is in
  its URL path, and a trace records outbound URLs. `wrangler.jsonc` turns traces
  off, but a dashboard setting could turn them on.
- Check again that `GET /api/flags` returns `jobSearchDemo: false`.

Optional vars:

- `JOB_SEARCH_DAILY_LIMIT`: searches per UTC day across all visitors. Defaults to `100`.
  `previews.vars` in `wrangler.jsonc` sets `10`, counted separately for each Worker Preview.
- `JOBS_OPENAI_MODEL`: model for Match analysis. Falls back to `OPENAI_MODEL`.

## Gate 3: Match analysis Eval and human verdict

Follow [evals/job-match.md](../../evals/job-match.md). With `OPENAI_API_KEY` and
`GEMINI_API_KEY` in `.dev.vars`, run:

```sh
bun run evals job-match --judge <Gemini model id> --run preflip-1
```

- It makes 30 paid generations and 30 paid judgements: 15 fixtures, 2 runs each.
- The maintainer chooses the judge id. None has been confirmed.
- Exit `0` is a pass and `1` a fail. On `2`, run the same command again to finish it.
- All four bars must pass: deterministic checks, judge score, cost and latency.
- A person then reads `.cache/evals/job-match/preflip-1/report.md`, fills in the
  verdict and attaches the report to #408.
- Run it again after any change to the prompt, schema or fixtures.

## Gate 4: automated checks

All must pass on the commit that is deployed:

```sh
bun run test
bun run test:e2e
bun run env:check
bun run typecheck
bun run check
```

CI does not run `bun run test:e2e`, so run it by hand.

## Gate 5: turn it on

```sh
bunx wrangler flagship flags set 60edd5e7-cc0b-4bb1-a9cd-db6decd34208 jobSearchDemo --variation on
```

1. Check that `GET /api/flags` returns `jobSearchDemo: true` and reload the app.
2. With a test Resume, open Preview, choose **Find matching jobs** and search one
   area. Check the Turnstile dialog, the results, one outbound link, a gap link and a
   saved opening.
3. In Workers Logs, find that search's `job_search_usage` entry. `usajobs` and
   `jsearch` should both be `ok`. If `jsearch` has `httpStatus: 403`, check its key.
4. Search a role that finds nothing and check the empty state.
5. Turn the flag off with the rollback command, confirm the `404` from gate 1, then
   turn it on again. This proves the rollback before you need it.

### Rollback

```sh
bunx wrangler flagship flags set 60edd5e7-cc0b-4bb1-a9cd-db6decd34208 jobSearchDemo --variation off
```

It applies to the next request and needs no deploy. Open tabs keep showing the page
until reload, but their searches answer `404`. Resumes, Suggestions and Exports are
not affected. Keep the secrets in place.

### After the soak

[#337](https://github.com/rymanacevedo/SCC/issues/337) tracks removing the flag. Its
title mentions fictional listings; those belonged to the prototype and are not in
this code.

## Monitoring

Each search request logs one `job_search_usage` entry, also when its body, a
disallowed term, verification or a limit refuses it. It has no `area` or `workMode`
when the body was not valid. A request logs none when its method, origin, content type
or region is refused, or while the flag is off. The entry holds no Resume text, role
focus, IP address or link. AdminDashboard counts only the searches the limits let in.

| Field or category | Meaning |
|---|---|
| `providers.<name>.status` | `ok`, `error`, `timeout`, `aborted`, or `cooldown` (skipped) |
| `providers.<name>.httpStatus` | The provider's status when it failed |
| `partialSources: true` | USAJOBS, or all private-sector providers, failed, or no configured private-sector provider supports the work arrangement (Hybrid without Jooble) |
| JSearch not `ok`, Jooble `ok` | Normal failover; `partialSources` stays `false` |
| `droppedCandidateIds` | Matches the model returned for Openings it was not given |
| `status` | The HTTP status; `499` when the visitor left |
| `llmLatencyMs`, `totalLatencyMs` | Compare with the Eval's latency bar; the total includes verification and the limits |
| `budget_rejected` with route `/api/jobs/search` | A search limit was reached |
| `provider_cooldown_unavailable` | A cooldown was not stored; the search still answered |

A `403` from JSearch or Jooble means a bad key. It sets no cooldown, so it repeats each
time that provider is asked.

Limits: 10 searches per Resume per UTC day, 20 per network per minute, and
`JOB_SEARCH_DAILY_LIMIT` across all visitors. A failed search still counts.
Role ideas have their own limits: 10 per Resume per UTC day, 20 per network per minute,
and 200 a day across all visitors.

## Flow tests

`bun run test:e2e` runs `e2e/job-search.e2e.ts` with every provider and the model
answered by the loopback stub ([e2e/README.md](../../e2e/README.md)). The Worker
returns `jobSearchDemo: true` only when the model and all three Job providers use
`http://127.0.0.1:8788` with the key `flow-stub`. Flagship is not changed.
