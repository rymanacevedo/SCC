# Job search: rollout and rollback

The SCC [Flagship](./feature-flags.md) flag `jobSearchDemo` defaults to **off**.
It controls the **Find matching jobs** link and callout on Preview, the `/jobs`
page, `POST /api/jobs/search` and `POST /api/jobs/role-ideas`. A person runs every
step here. Turn the flag on only after the open checks, the fix-before-flip rules and
gates 1 to 4 are done.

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
| JSearch | `job_apply_is_direct` and `is_direct` are true only for the employer's own site, not for Indeed or Dice links. See rule 1. |
| JSearch | Which status an exhausted quota returns, and whether it sends `Retry-After`. Take this from the vendor or its dashboard; do not use up the quota to find out. See rule 2. |
| JSearch | Whether a short-term rate limit also answers `429`, and whether that `429` carries `Retry-After`. Take this from the vendor, or from the headers of any `429` you see; do not send a burst to find out. See rule 2. |
| Jooble | Whether the free key allows 100 requests a day, every day, or 500 in its lifetime. Ask Jooble or read the key's terms. See rule 3. |
| Jooble | `Denver, Colorado` and a text `radius` are accepted. |
| Jooble | `location` reads as `City, ST` or `City, Colorado`. SCC drops any other form. |
| Jooble | Titles and company names contain no HTML. SCC cleans only `snippet`. |
| Jooble | Which status a used-up key returns. SCC cools down on `429` only, so a `403` would fail again on every failover. |
| USAJOBS | `RemoteIndicator` and `TeleworkEligible` are in `UserArea.Details`. |
| USAJOBS | Several cities joined with `;` work in `LocationName`: repeat the call with `Denver, Colorado;Aurora, Colorado`. |

### Fix-before-flip rules

These follow from the provider checks above. Each one is mandatory: when its condition
is true, or cannot be ruled out, the flag stays off until the fix is deployed.

1. **JSearch "Apply directly".** If a link to a job board or another aggregator carries
   `is_direct: true` or `job_apply_is_direct: true`, stop showing "Apply directly" for
   JSearch Openings. `linkOf` in [jsearch.ts](../../worker/services/jobs/jsearch.ts)
   sets the `urlType` that chooses the label.
2. **JSearch cooldown.** SCC skips JSearch after a `402` or `429`, for `Retry-After` or
   for 24 hours without it, and never after a `403`. Fix `cooldownUntil` in the same
   file if either is true:
   - An exhausted quota returns `403`. Every search would then spend a failed JSearch
     call before it asks Jooble.
   - A short-term `429` comes without `Retry-After`. One burst would then turn JSearch
     off for all visitors for a day.
3. **Launch limit.** The code default of 100 searches a day is too high for the free
   quotas. Before gate 1, add `JOB_SEARCH_DAILY_LIMIT` to the top-level `vars` in
   `wrangler.jsonc`:

   | Jooble's free cap | `JOB_SEARCH_DAILY_LIMIT` |
   |---|---|
   | 100 a day, recurring | `25` |
   | 500 in the key's lifetime | `10` |

   While the cap is unknown, use `10`. One search asks JSearch and Jooble at most once
   each. At 25 a day, JSearch's 200 monthly requests can be gone in 8 days, and Jooble
   then carries the private-sector results. At 10 a day they last 20 days, and a
   lifetime cap of 500 lasts at least 50.

### Evals

The pass bars of the Match analysis Eval and the Role idea Eval have not been
measured, and neither has a human verdict. See gate 3.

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

### JSearch bad key

SCC reads a JSearch `402` or `429` as a used-up quota and skips JSearch for
`Retry-After`, or 24 hours without it. A `403` means a wrong key. It sets no
cooldown: each search asks JSearch, fails over to Jooble and logs `httpStatus: 403`
until the key is corrected, and the next search then uses JSearch again. A revoked key
therefore costs every search one failed JSearch call before Jooble is asked, and that
time comes out of the 6 seconds both share. Confirm the
key with the call above before uploading it, and check `httpStatus` on the first live
search. If an exhausted quota also returns `403`, rule 2 applies.

## Gate 1: deploy with the flag off

1. Before deploying, check that Flagship has `jobSearchDemo` off (you can also
   run `bun run preview:check` to inspect both Flagship apps side-by-side; see
   [the Worker Previews runbook](./worker-previews.md)):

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
   is read and prove nothing. Repeat it for `/api/jobs/role-ideas`.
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
  neither secrets nor vars, that Workers traces are off for `scc`, and that
  `USAJOBS_API_KEY`/`USAJOBS_USER_AGENT` are not half-configured. You can audit
  Production, Previews Base, and any Named Preview with `bun run preview:check`
  ([runbook](./worker-previews.md)). The `*_BASE_URL` vars exist for Flow tests.
  The Worker accepts only `http://127.0.0.1:<port>`, so it can never send a key
  to another host; any other value makes every search answer `500`.
- Confirm that Workers traces are off for `scc` in the dashboard. Jooble's key is in
  its URL path, and a trace records outbound URLs. `wrangler.jsonc` turns traces
  off, but a dashboard setting could turn them on.
- Check again that `GET /api/flags` returns `jobSearchDemo: false`.

Optional vars:

- `JOB_SEARCH_DAILY_LIMIT`: searches per UTC day across all visitors. Defaults to `100`.
  Not optional for launch: set `25` or `10` as fix-before-flip rule 3 says.
  `previews.vars` in `wrangler.jsonc` sets `10`, counted separately for each Worker Preview.
- `JOBS_OPENAI_MODEL`: model for Match analysis and Role ideas. Falls back to `OPENAI_MODEL`.

## Gate 3: Evals and human verdicts

Both Evals must pass, each with its own human verdict. They call paid models, and a
person starts them.

### Match analysis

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

### Role ideas

Follow [evals/role-ideas.md](../../evals/role-ideas.md), with the same keys:

```sh
bun run evals role-ideas --judge <Gemini model id> --run preflip-1
```

- It makes 16 generations and up to 16 judgements: 8 fixtures, 2 runs each.
- The exit codes and the four bars work as above, with this Eval's own limits.
- A person then reads `.cache/evals/role-ideas/preflip-1/report.md`, fills in the
  verdict and attaches the report to #431. Read both license fixtures (`license-rn`
  and `license-cdl`) in full: the Worker does not check licenses, and a run can pass
  its bars with a license that only the judge noticed.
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
   saved opening. Then open **Brainstorm role ideas**, generate ideas and pick one:
   it fills Role focus and does not search.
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

### The 2-week soak

Keep the flag, and the rollback, for at least 2 weeks of live production traffic. It can
be retired only when all three hold for those 2 weeks:

1. **Clean logs.** The `job_search_usage` entries show no unexplained errors, timeouts
   or cooldowns. See [Monitoring](#monitoring).
2. **Sustainable quota burn.** The JSearch and Jooble dashboards show that the free
   quotas last at the current `JOB_SEARCH_DAILY_LIMIT`.
3. **Real openings.** A person, such as a coach working with visitors, confirms that
   visitors consistently leave with 1 to 3 real, active Colorado Openings, including
   credible ones outside their past field. The **Job search funnel** in AdminDashboard
   supports this but cannot prove it: it counts unverified actions, not visitors, and
   does not know whether an Opening is still active.

If one does not hold, fix the cause and keep the flag. Roll back if visitors are
affected. Record the evidence on #337.

[#337](https://github.com/rymanacevedo/SCC/issues/337) tracks removing the flag. Its
title mentions fictional listings; those belonged to the prototype and are not in
this code.

## Monitoring

Each search request logs one `job_search_usage` entry, also when its body, a
disallowed term, verification or a limit refuses it. It has no `area` or `workMode`
when the body was not valid. A request logs none when its method, origin, content type
or region is refused, or while the flag is off. The entry holds no Resume text, role
focus, IP address or link. AdminDashboard counts only the searches the limits let in.

Role ideas write no `job_search_usage` entry. AdminDashboard shows their tokens and
status as `RoleIdeas`, and the **Job search funnel** there counts visits, searches with
results, saves and outbound clicks. `jobSearchDemo` gates funnel counting: while it is
off, `POST /api/jobs/funnel` returns `404` and records nothing. While it is on, the
reports are unverified, so a caller could inflate the counts within the request budget.
See [Reading the numbers](../admin-dashboard.md#reading-the-numbers).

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

`bun run test:e2e` runs `e2e/job-search.e2e.ts` with every provider, Match analysis and
Role ideas answered by the loopback stub ([e2e/README.md](../../e2e/README.md)). The Worker
returns `jobSearchDemo: true` only when the model and all three Job providers use
`http://127.0.0.1:8788` with the key `flow-stub`. Flagship is not changed.
