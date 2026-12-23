# ADR-0008: Hybrid Colorado job sourcing behind a licensed provider adapter

- **Status:** Accepted — implementation pending
- **Date:** 2026-12-23
- **Context scope:** Worker (`worker`)

## Context

Colorado job matching (#273) must surface real, active Colorado **Openings** for everyday roles (warehouse/logistics, customer support, retail, healthcare support, admin, hospitality, trades, plus entry-to-mid-level office/tech) inside Variant A (`Split Workbench`), at **$0/month fixed cost**, **<$0.01/search marginal cost**, and **≤10–15s** synchronous Worker latency.

Primary-source research established three hard constraints:

1. **No single `$0/mo` self-serve API provides broad private-sector Colorado coverage, direct employer URLs, and full descriptions.** CareerOneStop closed new registrations and NLx Research Hub paused requests; Connecting Colorado and State of Colorado/NEOGOV lack public live feeds or prohibit scraping; direct Indeed, ZipRecruiter, Glassdoor, SimplyHired, LinkedIn, and Monster APIs are retired, push-only, or ToS-blocked; and Honest Jobs (Orijin, holding Colorado's AG COFCH contract) requires direct nonprofit partnership outreach.
2. **LLM web-research agents and raw web-search APIs fail SCC's cost, ToS, or grounding bars.** OpenAI `web_search`, Gemini Search Grounding, and Perplexity either exceed `$0.01/search`, require unmodified search-suggestion UI or opaque redirect URIs, or cannot structurally guarantee verbatim listing URLs and facts. Organic web-search APIs return aggregator hub pages and stale postings without structured salary or work-mode fields.
3. **Licensed `$0/mo` publisher feeds trade direct employer URLs and full job bodies for zero scraping risk and `$0/mo` fixed cost.** Careerjet Partner API v4 covers broad everyday Colorado private-sector roles at `$0/mo`, but returns vendor redirect URLs, snippet descriptions, requires publisher attribution, and requires forwarding `CF-Connecting-IP`, `User-Agent`, and `Referer` for click-fraud prevention. USAJOBS provides direct official URLs and rich fields at `$0/mo`, but covers federal Colorado roles only. Adzuna's commercial/organizational evaluation is strictly a 14-day trial without written publisher approval. OpenWebNinja JSearch (wrapping Google for Jobs) offers full descriptions and direct employer URLs, but caps free usage at 200 req/mo before a `$25/mo` floor and carries upstream Google scraping breakage/legal risk.

## Decision

**1. Hybrid architecture with a deterministic opaque-ID join.** Every search runs two stages inside `POST /api/jobs/search`:
- **Deterministic retrieval:** Build upstream queries deterministically from structured `User` sections, Colorado area, and optional role focus (`$0`, `0 ms`, no second LLM query-building call in v1). Fetch 15–25 active Colorado **Openings**, normalize verbatim factual fields (`title`, `employer`, `location`, `workMode`, `source`, `sourceUrl`, `compensation`, `postedAt`), and index them by opaque candidate IDs (`"0".."N-1"`).
- **Single structured Match analysis call + Worker join:** Pass the compact Resume (excluding contact PII) and candidate Openings to one structured LLM call that may output *only* opaque candidate IDs plus subjective **Match analysis** fields (`fitLevel`, `whyItFits`, `matchedSkills`, `qualificationGaps`, optional `gapActionSection`). The Worker validates every ID against its candidate map and deterministically joins verbatim source facts onto the LLM output. Factual Opening fields and URLs never pass through LLM generation on the return path.

**2. Provider-agnostic `Job provider` interface on a `$0/mo` licensed v1 stack.** Implement a uniform Workers `fetch` adapter interface so upstream sources can be added, degraded, or swapped without changing the UI contract:
- **v1 active providers:** **Careerjet Partner API v4** (primary everyday private-sector Colorado feed) + **USAJOBS API** (always-on direct-URL federal Colorado supplement), queried concurrently via `Promise.allSettled` so a single-provider outage degrades gracefully instead of failing the search.
- **URL, snippet, attribution, and privacy terms:** v1 accepts verbatim retrieved URLs (`urlType: "direct_employer" | "vendor_redirect"`), snippet descriptions on private-sector Openings, and required publisher attribution in Variant A (Careerjet / USAJOBS, plus `"Jobs by Adzuna"` ≥116×23px if Adzuna is later enabled). Forwarding `CF-Connecting-IP`, `User-Agent`, and `Referer` to Careerjet v4—with zero Resume content or contact `info`—is accepted.
- **Conditional / deferred providers:** Apply for **Adzuna** written nonprofit/publisher approval out of band and gate production integration strictly behind written approval (never deploy on its 14-day trial). Defer **Jooble** unless live Colorado validation reveals weak Careerjet recall.

**3. Fair-chance provenance and Phase 2 adapter path.** v1 ships on general Colorado APIs and never claims Openings are fair-chance verified unless backed by a verified source. Reserve optional `fairChance: "verified" | "unknown"` and `urlType: "direct_employer" | "vendor_redirect"` fields in the adapter/contract so **Honest Jobs / Orijin (COFCH)** (pursued in parallel via nonprofit outreach) or **OpenWebNinja JSearch** (if snippet-only descriptions or redirect URLs hurt outcomes) can slot into Phase 2 without breaking the UI contract. Leave room in Variant A for lightweight outbound links to fair-chance boards (Honest Jobs CO, Connecting Colorado).

**4. Reuse the `Generation seam` and `Model adapter (resolveModel)` on `@ai-sdk/openai`, deferring final model selection to a `Bake-off`.**
- Inject a provider-agnostic `LanguageModel` into the job-match generator (matching [ADR-0001](0001-env-driven-model-selection.md)) so Tests run offline against `MockLanguageModelV3` and Evals/Bake-offs can compare any vendor.
- Stay on `@ai-sdk/openai` in production with an optional `JOBS_OPENAI_MODEL` environment override falling back to `OPENAI_MODEL` → `DEFAULT_MODEL`.
- Update `DEFAULT_MODEL` from the retired `gpt-5-nano` to `gpt-6-luna` during implementation, and use `gpt-6-luna` as the initial `Bake-off` baseline.
- Treat prior research cost and latency benchmarks as historical; revalidate cost per search, p50/p95 latency, grounding, and Match analysis quality against currently supported models before rollout.
- Introduce a second AI provider (evaluating **Gemini Helium** if testing Google) *only* if `Eval`s demonstrate a meaningful advantage or OpenAI fails SCC's requirements.

## Consequences

**Positive**
- Hard structural zero-hallucination guarantee on titles, employers, salaries, locations, and URLs.
- Keeps v1 strictly at `$0/mo` fixed cost with zero scraping ToS exposure and zero new AI vendor SDKs or secrets.
- Parallel `Promise.allSettled` retrieval isolates single-provider outages and preserves federal direct-URL Colorado Openings even if Careerjet degrades.
- Provider-agnostic adapter and provenance fields allow Honest Jobs (COFCH), Adzuna (post-approval), or OpenWebNinja JSearch to drop in without rewriting the frontend.

**Negative / costs**
- Private-sector v1 Openings use vendor redirect URLs and snippet descriptions (lighter input for `qualificationGaps` than full job bodies) and require publisher attribution in Variant A.
- Careerjet v4 requires forwarding visitor IP, User-Agent, and Referer on live upstream searches (isolated from Resume and contact data).
- Real-world Colorado recall, snippet quality, and latency on Careerjet v4 + USAJOBS must be validated via a pre-build live smoke test, and production model cost/latency/quality must be revalidated via a `Bake-off` before rollout.

## Alternatives considered

- **LLM web-research agents (OpenAI `web_search`, Gemini `googleSearch`, Perplexity):** Rejected due to >`$0.01/search` costs, ToS/redirect restrictions, and inability to structurally prevent URL/fact mutation.
- **Web-search APIs (Brave/Exa/Tavily/Serper) + LLM:** Rejected because organic SERPs return aggregator hubs and stale postings without structured job fields.
- **Deterministic API only (no LLM Match analysis):** Rejected because it eliminates Variant A's fit rationale, matched skills, and qualification-gap coaching.
- **OpenWebNinja JSearch as sole v1 primary:** Rejected for v1 due to its 200 req/mo free cap (`$25/mo` floor thereafter) and upstream Google scraping breakage/legal risk; retained as an optional Phase 2 adapter.
- **Shipping Adzuna immediately or adding Jooble in v1:** Rejected—Adzuna prohibits production use past 14 days without written approval, and Jooble's 100/day (or 500-req initial) cap and unstructured free-text salary add complexity without solving primary scale.
- **Adding `@ai-sdk/google` up front:** Rejected—adds a second SDK, secret, and billing account before `Eval`s show OpenAI cannot meet latency, cost, or quality goals.

## Do not re-suggest

- Using an LLM web-research agent or scraping Indeed, ZipRecruiter, Glassdoor, LinkedIn, Monster, NEOGOV, or Honest Jobs for live job discovery.
- Letting the LLM emit or copy `sourceUrl`, `employer`, `title`, or `compensation` in the response instead of joining by opaque candidate ID in Worker code.
- Deploying Adzuna in production on its 14-day evaluation trial without written nonprofit/publisher approval.

Decided in https://github.com/rymanacevedo/SCC/issues/328.
