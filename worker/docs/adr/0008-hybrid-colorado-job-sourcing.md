# ADR-0008: Hybrid Colorado job sourcing behind a provider-agnostic adapter

- **Status:** Accepted — revised 2026-12-23
- **Date:** 2026-12-23
- **Context scope:** Worker (`worker`)

## Context

Colorado job matching (#273) must surface real, active Colorado **Openings** for everyday roles (warehouse/logistics, customer support, retail, healthcare support, admin, hospitality, trades, plus entry-to-mid-level office/tech) inside Variant A (`Split Workbench`), at **$0/month fixed cost**, **<$0.01/search marginal cost**, and **≤10–15s** synchronous Worker latency.

Primary-source research (#326, #327, #393) and live Colorado smoke testing (#394) established four hard constraints:

1. **No single `$0/mo` self-serve API provides broad private-sector Colorado coverage, direct employer URLs, and full descriptions.** CareerOneStop closed new registrations and NLx Research Hub paused requests; Connecting Colorado and State of Colorado/NEOGOV lack public live feeds or prohibit scraping; direct Indeed, ZipRecruiter, Glassdoor, SimplyHired, LinkedIn, and Monster APIs are retired, push-only, or ToS-blocked; and Honest Jobs (Orijin, holding Colorado's AG COFCH contract) requires direct nonprofit partnership outreach.
2. **LLM web-research agents and raw web-search APIs fail SCC's cost, ToS, or grounding bars.** OpenAI `web_search`, Gemini Search Grounding, and Perplexity either exceed `$0.01/search`, require unmodified search-suggestion UI or opaque redirect URIs, or cannot structurally guarantee verbatim listing URLs and facts. Organic web-search APIs return aggregator hub pages and stale postings without structured salary or work-mode fields.
3. **Careerjet Partner API v4 and Adzuna are disqualified for `$0/mo` stock Cloudflare Workers in v1.** Live testing (#394) revealed that Careerjet v4 enforces a mandatory server IP allowlist capped at 8 static IPs/ranges (`403 Unauthorized access from IP`), making direct calls from stock Cloudflare Workers (dynamic shared edge egress) infeasible without an external static-IP egress proxy. Adzuna does not offer a `$0/mo` nonprofit/publisher key for SCC and limits commercial/organizational use to a strict 14-day evaluation trial.
4. **USAJOBS is verified; combining OpenWebNinja JSearch (free) with Jooble exhaustion failover meets `$0/mo` on stock Workers.** Live testing verified USAJOBS (`119–276 ms`, direct official URLs, rich pay/telework fields, federal Colorado only). OpenWebNinja JSearch (direct, wrapping Google for Jobs) offers full descriptions, `direct_employer` URLs via `apply_options[].is_direct`, native `job_is_remote`, and structured salary at `$0/mo` up to **200 requests/month** (`$25/mo` Pro for 10,000 req/mo), carrying upstream Google-scraping breakage/ToS risk. Jooble offers a `$0/mo` publisher `POST` JSON API with no documented static IP allowlist, snippet descriptions, unstructured free-text salary, and `vendor_redirect` URLs (free quota documented at 100 req/day, with some accounts reporting a 500-request initial cap until raised—to be verified in a live Colorado smoke test).

## Decision

**1. Hybrid architecture with a deterministic opaque-ID join.** Every search runs two stages inside `POST /api/jobs/search`:
- **Deterministic retrieval:** Build upstream queries deterministically from structured `User` sections, Colorado area, and optional role focus (`$0`, `0 ms`, no second LLM query-building call in v1). Fetch active Colorado **Openings**, normalize verbatim factual fields (`title`, `employer`, `location`, `workMode`, `source`, `sourceUrl`, `compensation`, `postedAt`, optional `closesAt`), and index them by opaque candidate IDs (`"0".."N-1"`).
- **Single structured Match analysis call + Worker join:** Pass the compact Resume (excluding contact PII) and candidate Openings to one structured LLM call that may output *only* opaque candidate IDs plus subjective **Match analysis** fields (`fitLevel`, `whyItFits`, `matchedSkills`, `qualificationGaps`, optional `gapActionSection`). The Worker validates every ID against its candidate map and deterministically joins verbatim source facts onto the LLM output. Factual Opening fields and URLs never pass through LLM generation on the return path.

**2. Provider-agnostic `Job provider` interface with `$0/mo` quota-exhaustion failover.** Implement a uniform Workers `fetch` adapter interface (`'jsearch' | 'jooble' | 'usajobs'`) so upstream sources can be added, degraded, or swapped without changing the UI contract:
- **v1 active stack:** Run **USAJOBS API** (always-on direct-URL federal Colorado supplement) concurrently with an ordered private-sector waterfall: **OpenWebNinja JSearch (direct free tier, `num_pages=1` = up to 10 Openings = 1 credit) → Jooble (`$0/mo`, `ResultOnPage: 20`)**.
- **Quota-exhaustion failover & cooldown persistence:** Persist `provider-cooldown:<provider>` timestamps in the existing `RequestBudget` (`'openai'`) Durable Object, preserving `provider-cooldown:*` keys across `reserveBudget`'s UTC daily rollover and returning active cooldowns in the existing `reserve()` response (0 extra hot-path subrequests, 0 new DO migrations). When JSearch is not in cooldown, try it first (3.5s attempt budget within a 6s Stage 1 `Upstream deadline`, 0 retries); on any failure, immediately fall back to Jooble within the same request. Both attempts share the one 6s deadline, so Jooble has 2.5s left after a JSearch timeout and never more than 4s. A cooldown is triggered by status code only, because live testing found no `x-ratelimit-*` headers: JSearch `429`/`402`/`403` cools down for `Retry-After` when it is in the future and at most 31 days away, else for a 24h probe window; Jooble `429` cools down until the next UTC midnight. Jooble `403` means a rejected key, so it counts as a failure and not a cooldown. Timeouts and other upstream errors fail over without a cooldown. Cooldowns are written via `waitUntil`; a failed write is logged and never fails the search. When JSearch is already in cooldown, call Jooble directly (4s deadline) in parallel with USAJOBS (4s deadline). JSearch cannot identify hybrid work, so a hybrid search skips it and calls Jooble directly; a tier with no usable provider is left out and is not a failure. If both private-sector providers are exhausted/down while USAJOBS succeeds, respond `200` with `partialSources: true`. When no tier answers, the search is a `504` if every provider that was called timed out, else a `502`. A provider in cooldown was not called, so USAJOBS timing out while the private-sector tier cools down is a `504`; when every provider is cooling down and none was called, it is a `502`. Jooble's API key is in its URL path, so no provider URL or raw fetch error is logged, and Workers traces, which record outbound request URLs, stay off.
- **URL, normalization, attribution, and privacy terms:**
  - Call JSearch at its documented `/jsearch/search-v2` path. Prefer the first `https:` JSearch `apply_options[]` entry with `is_direct === true`, then a `job_apply_link` with `job_apply_is_direct === true` (both `urlType: "direct_employer"`), falling back to `job_apply_link` (`urlType: "vendor_redirect"`). JSearch needs no attribution. USAJOBS emits `direct_employer`; Jooble emits `vendor_redirect`.
  - Keep uniform **600-char** description truncation across all providers (USAJOBS: up to 350 chars of `MajorDuties` + remaining budget from `QualificationSummary`; JSearch: whitespace-collapsed `job_description`; Jooble: HTML-stripped `snippet`), and keep the 20-Opening LLM cap (reserving up to 5 USAJOBS + 15 private-sector slots, backfilling unused slots up to 20).
  - Apply deterministic USAJOBS hygiene from live smoke testing: omit synthetic placeholder pay ranges (`PA` min `< 1000`, `PH` min `<= 1`, or `min > max`); on specific Colorado area searches (not `'all-colorado'`), drop `Location Negotiable After Selection` unless `RemoteIndicator === true` and `workMode` is `'any' | 'remote'`; drop `< 120`-char placeholder standing-register descriptions. Trim Jooble free-text `salary` (`<= 80` chars; omit blank/non-numeric noise) and infer `workMode` deterministically (default `'unknown'`); map JSearch `job_is_remote === true` directly to `'remote'` and anything else to `'unknown'`; accept `CO` and `Colorado` in `job_state`; format JSearch pay from its min/max/period fields, falling back to `job_salary_string`.
  - Render mandatory publisher attribution in Variant A for **USAJOBS** and **Jooble**; no visitor IP/UA forwarding is required by any v1 provider.
  - Keep **no cross-user query caching in v1** (SCC currently runs on `workers.dev` without KV; revisit only on a custom domain if live logs show repeated identical queries).
- **Environment schema keys:** Store `USAJOBS_API_KEY`, `USAJOBS_USER_AGENT` (registered email), optional `JSEARCH_API_KEY`, and optional `JOOBLE_API_KEY` as `@sensitive` Cloudflare Worker secrets in `.env.schema` and `worker/lib/environment.ts` (requiring at least one configured `Job provider` when job search is enabled; unconfigured tiers are skipped cleanly).

**3. Fair-chance provenance and Phase 2 adapter path.** v1 ships on general Colorado APIs and never claims Openings are fair-chance verified unless backed by a verified source. Reserve optional `fairChance: "verified" | "unknown"` and `urlType: "direct_employer" | "vendor_redirect"` fields in the adapter/contract so **Honest Jobs / Orijin (COFCH)** (pursued in parallel via nonprofit outreach) or upgrading **OpenWebNinja JSearch** to Pro (`$25/mo`, 10,000 req/mo = `$0.0025/search`) can slot into Phase 2 without breaking the UI contract. Leave room in Variant A for lightweight outbound links to fair-chance boards (Honest Jobs CO, Connecting Colorado).

**4. Reuse the `Generation seam` and `Model adapter (resolveModel)` on `@ai-sdk/openai`, deferring final model selection to a `Bake-off`.**
- Inject a provider-agnostic `LanguageModel` into the job-match generator (matching [ADR-0001](0001-env-driven-model-selection.md)) so Tests run offline against `MockLanguageModelV3` and Evals/Bake-offs can compare any vendor.
- Stay on `@ai-sdk/openai` in production with an optional `JOBS_OPENAI_MODEL` environment override falling back to `OPENAI_MODEL` → `DEFAULT_MODEL`.
- Update `DEFAULT_MODEL` from the retired `gpt-5-nano` to `gpt-6-luna` during implementation, and use `gpt-6-luna` as the initial `Bake-off` baseline.
- Treat prior research cost and latency benchmarks as historical; revalidate cost per search, p50/p95 latency, grounding, and Match analysis quality against currently supported models before rollout.
- Introduce a second AI provider (evaluating **Gemini Helium** if testing Google) *only* if `Eval`s demonstrate a meaningful advantage or OpenAI fails SCC's requirements.

## Consequences

**Positive**
- Hard structural zero-hallucination guarantee on titles, employers, salaries, locations, and URLs.
- Keeps v1 strictly at `$0/mo` fixed cost on stock Cloudflare Workers with zero static-IP egress proxy infrastructure and zero visitor IP/UA forwarding.
- Delivers full descriptions and `direct_employer` URLs during JSearch's 200 req/mo free quota, then degrades seamlessly to Jooble + USAJOBS via DO-backed cooldowns with zero extra hot-path subrequests.
- Querying USAJOBS and the private-sector tier in parallel, with each tier's failures caught on their own, isolates single-provider outages and preserves federal direct-URL Colorado Openings even if both private-sector providers are exhausted or degraded.
- Provider-agnostic adapter and provenance fields allow Honest Jobs (COFCH) or JSearch Pro to drop in without rewriting the frontend.

**Negative / costs**
- Supporting two private-sector adapters (`jsearch` and `jooble`) introduces two distinct private-sector data shapes (full descriptions + direct URLs vs. snippets + free-text salary + redirect URLs) that must both be normalized, tested, and covered by the `Eval` corpus.
- OpenWebNinja JSearch carries upstream Google Jobs scraping breakage/legal risk (mitigated by automatic failover to licensed publisher Jooble and official USAJOBS).
- Real-world Colorado recall, snippet quality, latency, rate-limit headers, and Jooble's exact free-tier quota behavior (100/day recurring vs. 500 lifetime) must be verified via a pre-Eval live smoke test before locking the `Eval` corpus and `Bake-off`.

## Alternatives considered

- **Careerjet Partner API v4 (direct or behind a static-IP egress proxy):** Rejected after live smoke testing (#394) confirmed a mandatory max-8 static server IP allowlist incompatible with stock Cloudflare Workers egress; adding an external static-IP proxy introduces cost, latency, and operational fragility for thin ~244-char HTML snippets.
- **Adzuna API:** Rejected for v1 because Adzuna does not offer a `$0/mo` nonprofit/publisher key for SCC and limits commercial/organizational use to a strict 14-day evaluation trial.
- **LLM web-research agents (OpenAI `web_search`, Gemini `googleSearch`, Perplexity):** Rejected due to >`$0.01/search` costs, ToS/redirect restrictions, and inability to structurally prevent URL/fact mutation.
- **Web-search APIs (Brave/Exa/Tavily/Serper) + LLM:** Rejected because organic SERPs return aggregator hubs and stale postings without structured job fields.
- **Deterministic API only (no LLM Match analysis):** Rejected because it eliminates Variant A's fit rationale, matched skills, and qualification-gap coaching.
- **OpenWebNinja JSearch Pro (`$25/mo`) up front:** Deferred to Phase 2 to preserve the `$0/mo` fixed-cost target for v1 while still capturing JSearch's 200 req/mo free tier.
- **Adding `@ai-sdk/google` up front:** Rejected—adds a second SDK, secret, and billing account before `Eval`s show OpenAI cannot meet latency, cost, or quality goals.

## Do not re-suggest

- Using an LLM web-research agent or scraping Indeed, ZipRecruiter, Glassdoor, LinkedIn, Monster, NEOGOV, or Honest Jobs for live job discovery.
- Letting the LLM emit or copy `sourceUrl`, `employer`, `title`, or `compensation` in the response instead of joining by opaque candidate ID in Worker code.
- Calling Careerjet Partner API v4 directly from stock Cloudflare Workers (blocked by its mandatory 8-IP static allowlist) or deploying Adzuna on its 14-day evaluation trial.
- Rotating multiple free-tier accounts/keys on a single vendor to bypass quota caps; failover is strictly across distinct configured `Job provider`s.

Decided in https://github.com/rymanacevedo/SCC/issues/328; revised in https://github.com/rymanacevedo/SCC/issues/397.
