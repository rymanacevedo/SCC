# LLM Web-Research Agents vs. Hybrid Search-and-Rerank for Colorado Job Search

- **Issue:** `rymanacevedo/SCC#327` (Wayfinder Map `#325`)
- **Date:** December 19, 2026
- **Target Architecture:** Synchronous `POST /api/jobs/search` on Cloudflare Workers (`wrangler.jsonc`, `compatibility_date: "2026-10-13"`, `enable_request_signal`), Vercel AI SDK v7 (`ai@^7`, `@ai-sdk/openai@^4`, `@ai-sdk/google@^4`), Zod 4
- **Hard Constraints:**
  - **Total latency:** $\le$ 10–15 seconds synchronous end-to-end
  - **Fixed monthly cost:** \$0/month
  - **Marginal cost:** $<\$0.01$ per search
  - **Grounding invariant:** Returned 5–10 Colorado job listings **must actually exist** with verbatim direct URLs, titles, and employers from real retrieved sources — zero LLM-hallucinated listings or fabricated URLs.

---

## Executive Summary & Recommendation

**Recommendation: Adopt Pattern 3 (Hybrid: deterministic job API retrieval + single cheap structured LLM rerank/explanation call).**

1. **Pattern 1 (Built-in LLM web-search tools / research agents)** fails SCC's cost, grounding, and/or ToS constraints across every major provider:
   - **OpenAI Responses API `web_search`** bills **$10.00 / 1,000 tool calls** ($0.010/call) *plus* search-context and model tokens — hitting the `$0.01` ceiling on the very first search call before any token billing or multi-query agent loops ($0.012–$0.050+/search realistic).
   - **Google Gemini Search Grounding (`googleSearch`)** returns opaque Google proxy redirect URLs (`vertexaisearch.cloud.google.com/grounding-api-redirect/...`) rather than verbatim direct job URLs, contractually requires rendering unmodified Google Search Suggestion HTML chips (`renderedContent`), breaks structured outputs on Gemini 2.5, and bills **$35/1k prompts** (Gemini 2.5) or **$14/1k queries** (Gemini 3+) once free quotas are exhausted.
   - **Perplexity** retired its legacy Sonar Chat Completions API in late 2026 in favor of its Agent API; its own structured-output documentation explicitly warns against generating URLs inside JSON schemas due to malformed/fabricated links, cold schemas incur 10–30s compilation latency, and adopting it adds a third vendor outside SCC's existing OpenAI/Google SDKs.
2. **Pattern 2 (General web-search APIs + single cheap structured LLM call)** can stay under `$0.01`/search on a single query (e.g., Brave Search at `$5/1k` with `$5/mo` free credits, Exa Lite at `$4/1k`, Tavily Basic at `$8/1k` with `1,000/mo` free credits, or Serper at `$1/1k` after a `$50` prepaid pack), but **fails on job-listing quality and grounding**: general web search returns aggregator hub pages ("Software Engineer Jobs in Denver, CO") and stale/closed listings, lacks structured compensation/work-mode/posted-date fields, and forces the LLM to parse messy snippets (re-introducing field hallucination).
3. **Pattern 3 (Hybrid deterministic job API + single cheap structured LLM call)** wins decisively on every constraint:
   - **Cost:** **$0/month fixed** and **$0.0006–$0.0010 per search** on `gpt-5-nano` (`reasoning_effort: "minimal"`), `gpt-4.1-nano`, or `gemini-2.5-flash-lite` (10x–16x below the `$0.01` ceiling), or **$0.0030–$0.0040/search** if stepping up to `gpt-4.1-mini`.
   - **Latency:** **~4–7s p50 / ~8–12s p95** total end-to-end (parallel deterministic job fetch capped at $\le 3\text{s}$ + single non-tool structured LLM call + $<5\text{ms}$ Worker join).
   - **Hard Zero-Hallucination Grounding:** The Worker assigns opaque IDs (`0..N-1`) to real fetched listings, constrains the LLM's Zod schema to pick from those exact IDs and generate *only* `fitLevel`, `whyItFits`, `matchedSkills`, and `qualificationGaps`, and deterministically joins verbatim `title`, `employer`, `location`, `workMode`, `source`, `sourceUrl`, `compensation`, and `postedAt` in Worker code. The model is structurally incapable of inventing a job or altering a URL.

---

## Side-by-Side Comparison Matrix

| Dimension | 1A. OpenAI `web_search` | 1B. Gemini `googleSearch` | 1C. Perplexity Sonar / Agent API | 2. Web-Search API + Cheap LLM | 3. Hybrid: Job API + Cheap LLM |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Fixed Monthly Cost** | `$0` (pay-as-you-go) | `$0` (requires paid billing account; grounding unavailable on unpaid free API tier) | `$0` PAYG (Tier 1 limits start at `$50` credit deposit) | `$0` (Brave/Tavily/Exa free monthly tiers; Serper requires `$50`/6-mo pack after 2.5k trial) | **`$0`** (free-tier job APIs + PAYG LLM tokens) |
| **Marginal Cost / Search** | **`$0.012–$0.050+`** (`$0.010`/call fee alone hits cap; 2–4 calls typical) | `$0` within quota (1.5k RPD on 2.5; 5k/mo on 3+), then **`$0.035`** (2.5) or **`$0.014–$0.042`** (3+, per query) | Legacy Sonar: `$0.007–$0.040+`; Agent API: **`$0.008–$0.020+`** | `$0.002–$0.009` (1 query, no page fetch); `$0.015–$0.030` if multi-query or content fetch | **`$0.0006–$0.0010`** (Flash-Lite / 4.1-nano / 5-nano); `$0.0030–$0.0040` (4.1-mini) |
| **Expected Latency (p50 / p95)** | 5–10s / **12–25s+** (multi-step search + JSON) | 3–6s / 8–14s+ (plus redirect resolution latency if unwrapping URLs) | 3–6s / **10–30s+** (10–30s cold JSON schema compile) | 4–8s / 9–14s (1 search + 1 LLM call; slower if scraping) | **4–7s / 8–12s** (0.3–1.2s API fetch + 3.5–6s LLM + `<5ms` join) |
| **Zero-Hallucination Guarantee** | **Weak:** `url_citation` is side-channel; LLM can still fabricate/alter JSON `sourceUrl`, employer, or salary | **Broken for direct URLs:** `groundingChunks` returns opaque Google redirect URIs; model-emitted URLs in JSON risk hallucination | **Weak:** Perplexity docs explicitly warn against URLs inside JSON schemas due to fabricated/malformed links | **Partial:** URLs can be pinned by opaque ID, but LLM must *extract* title/employer/pay/workMode from noisy snippets | **Hard structural guarantee:** LLM never emits factual listing fields; Worker joins verbatim API records by opaque ID |
| **Direct Job URLs** | Inconsistent (often cites search-hub pages or truncated links) | **No** (`vertexaisearch.cloud.google.com/grounding-api-redirect/...` + mandatory Search Suggestion chips) | Mixed (direct URLs in top-level `citations`, but often aggregator hub pages) | Poor (organic SERPs heavily favor Indeed/LinkedIn hub pages & stale URLs) | **Yes** (canonical job-detail URLs straight from live job feeds) |
| **AI SDK v7 + Workers Fit** | Multi-step `stopWhen` + `Output.object`; high tail latency under 10–15s budget | Gemini 2.5 rejects `responseSchema` + `googleSearch`; Gemini 3+ works but violates ToS/URL rules | Extra vendor outside `@ai-sdk/openai` and `@ai-sdk/google` | Clean single-turn `Output.object` + `fetch`, but brittle parsing | **Ideal:** 2–4 subrequests, `<5ms` CPU, single-turn `Output.object` + `abortSignal` |
| **Verdict for SCC** | **Reject** (fails `<$0.01`, latency & grounding) | **Reject** (fails direct URL, ToS & paid cost) | **Reject** (legacy retired, schema/URL risks, 3rd vendor) | **Reject** (hub pages, stale jobs, snippet hallucination) | **Recommended** |

---

## Pattern 1: Built-In LLM Web-Search Tools / Research Agents

### 1.1 OpenAI Responses API (`web_search` / `web_search_preview` via `@ai-sdk/openai`)

#### Pricing Breakdown
Per OpenAI's official API pricing documentation ([OpenAI Pricing](https://platform.openai.com/docs/pricing)):
- **Standard `web_search` tool call fee:** **$10.00 per 1,000 tool calls** (`$0.010` per search call) across GPT-5, GPT-4.1, GPT-4o, and reasoning models.
- **Search content tokens:** Billed **in addition** to the `$10.00/1k` tool fee at the chosen model's standard input token rate.
  - **Special fixed-block rule for `gpt-4o-mini` and `gpt-4.1-mini`:** Search content tokens on standard `web_search` are billed as a **fixed 8,000-token input block per call** (`+$0.0012`/call on `gpt-4o-mini`; `+$0.0032`/call on `gpt-4.1-mini`), regardless of actual snippet length ([OpenAI Pricing](https://platform.openai.com/docs/pricing)).
- **Legacy `web_search_preview` (non-reasoning models):** **$25.00 per 1,000 calls** (`$0.025`/call) with search content tokens included free — 2.5x above SCC's entire per-search budget.
- **Base model token rates (per 1M tokens):**
  - `gpt-5-nano`: `$0.05` input / `$0.40` output
  - `gpt-4.1-nano`: `$0.10` input / `$0.40` output
  - `gpt-4o-mini`: `$0.15` input / `$0.60` output
  - `gpt-5-mini`: `$0.25` input / `$2.00` output
  - `gpt-4.1-mini`: `$0.40` input / `$1.60` output

#### Realistic Unit Cost Math
Even in the absolute best case (**1 single `web_search` call**), the `$0.010` tool fee already consumes 100% of SCC's `<$0.01` ceiling:
- **1 search call (`gpt-4.1-mini`):** `$0.010` tool fee + `$0.0032` (8k fixed search block) + `$0.0004` (1k prompt) + `$0.0018` (1.1k JSON output) = **`$0.0154`/search**.
- **1 search call (`gpt-5-nano`, `reasoning_effort: "minimal"`):** `$0.010` tool fee + `~$0.0005` (~10k search+prompt input) + `$0.00044` (1.1k output) = **`$0.0109`/search**.
- **Realistic multi-query job search (2–4 tool calls to gather 5–10 real Colorado postings with pay/requirements):** `$0.020–$0.040` in tool fees alone + token costs = **`$0.024–$0.055+`/search** (2.4x–5.5x over budget).

#### Latency, Structured Outputs & Grounding
- **Latency:** Simple single-search Q&A runs ~1.5–3.0s p50 and 5–9s p95. Returning 5–10 detailed Colorado job listings as 1,000–1,500 tokens of structured JSON across 2–4 sequential `web_search` invocations pushes typical latency to **5–10s p50** and **12–25s+ p95** — routinely breaching SCC's 10–15s synchronous Worker window. Using `search_context_size: "low"` trims latency slightly at the cost of thinner job snippets ([OpenAI Web Search Guide](https://platform.openai.com/docs/guides/tools-web-search)).
- **AI SDK v7 + `Output.object`:** `@ai-sdk/openai` exposes `openai.tools.webSearch({})` and supports multi-step execution with `generateText({ output: Output.object({ schema }), stopWhen: isStepCount(5) })` ([AI SDK Structured Data](https://ai-sdk.dev/docs/ai-sdk-core/generating-structured-data), [AI SDK OpenAI Provider](https://ai-sdk.dev/providers/ai-sdk-providers/openai)). OpenAI's Structured Outputs use constrained decoding (`additionalProperties: false`, no schema `default` values) ([OpenAI Structured Outputs](https://platform.openai.com/docs/guides/structured-outputs)).
- **Why grounding still fails:** OpenAI's `web_search` returns consulted URLs in `web_search_call.action.sources` and inline `url_citation` annotations as side-channel metadata — it is *not* a raw search index that binds a dynamic enum into the JSON schema ([OpenAI Web Search Guide](https://platform.openai.com/docs/guides/tools-web-search)). Constrained decoding only guarantees valid JSON *syntax*, not that a string placed in `job.sourceUrl` matches a real retrieved posting verbatim or wasn't cross-wired with another employer's title/compensation. Post-filtering emitted URLs against `action.sources` mitigates invention but drops valid listings whenever the model normalizes query parameters or cites an aggregator search page.

---

### 1.2 Google Gemini Search Grounding (`googleSearch` via `@ai-sdk/google`)

#### Pricing & Free Tier Breakdown
Per Google's official Gemini API pricing documentation ([Gemini API Pricing](https://ai.google.dev/gemini-api/docs/pricing)):
- **Billing tier prerequisite:** Grounding with Google Search is **not available on the unpaid Free API tier** (only testable interactively in Google AI Studio); production API use requires a paid billing project.
- **Gemini 2.5 series (`gemini-2.5-flash-lite` `$0.10/$0.40` per 1M; `gemini-2.5-flash` `$0.30/$2.50` per 1M):**
  - Free allowance on paid tier: **1,500 requests per day (RPD)** shared across Flash/Flash-Lite.
  - Overage rate: **$35.00 per 1,000 grounded prompts** (**`$0.035`/search** — 3.5x SCC's ceiling).
- **Gemini 3+ series (`gemini-3-flash` `$0.50/$3.00` per 1M; `gemini-3.7/3.8-flash` `$0.75/$3.75` intro through Dec 31, 2026 $\rightarrow$ `$1.50/$7.50` standard Jan 1, 2027):**
  - Free allowance on paid tier: **5,000 free search requests/month** (shared across Gemini 3+ models, default cap 1,500 RPD).
  - Overage rate: **$14.00 per 1,000 search queries** (**`$0.014` per individual search query** executed by the model — a single prompt spawning 2–3 Google searches costs **`$0.028–$0.042`**).

#### Two Hard Architectural & Legal Disqualifiers
Even ignoring overage pricing, Google Search Grounding violates SCC's product requirements in two ways documented directly in Google's official grounding docs ([Grounding with Google Search](https://ai.google.dev/gemini-api/docs/google-search)):
1. **Opaque Redirect URLs (No Direct Employer/ATS Links):** Every source URI in `groundingMetadata.groundingChunks[].web.uri` is a Google proxy redirect URL (`https://vertexaisearch.cloud.google.com/grounding-api-redirect/...`), **not** the canonical direct job URL. Unwrapping 5–10 redirects from a Cloudflare Worker burns extra subrequests, adds network tail latency, and is brittle against redirect-token expiry. Asking the model to write direct URLs into JSON fields instead of relying on `groundingChunks` breaks grounding guarantees and invites URL hallucination.
2. **Mandatory Google Search Suggestions UI (`renderedContent`):** Google's Grounding with Google Search Terms of Service contractually require applications to display the provided `searchEntryPoint.renderedContent` HTML/CSS Search Suggestion chips visibly alongside every grounded response, unmodified in styling, linking directly to Google Search Results Pages, and without competing third-party search results displayed adjacent to them. This requirement **still applies when using Structured Outputs** ([Grounding with Google Search](https://ai.google.dev/gemini-api/docs/google-search)).

#### Structured Output Compatibility & Latency
- **Structured outputs (`responseSchema` + `googleSearch`):** Combining strict JSON schemas with `googleSearch` is **not reliably supported on Gemini 2.5** models (historically rejecting `responseMimeType: "application/json"` alongside built-in search tools). Native support begins with **Gemini 3+** models, where higher token rates and `$14/1k` per-query grounding apply — and Google developer docs still note edge cases where `groundingChunks` can be omitted under strict schemas ([Gemini Structured Outputs](https://ai.google.dev/gemini-api/docs/structured-output)).
- **Latency:** Simple grounded Flash queries run ~1.0–2.2s p50 and ~4.0–6.5s p95, rising to **3–6s p50 / 8–14s+ p95** for 5–10 structured job listings (and higher if unwrapping proxy redirect URIs).

---

### 1.3 Perplexity Sonar API (`sonar`, `sonar-pro`) & Agent API

#### Lifecycle & Pricing Breakdown
Per Perplexity's official documentation ([Perplexity Docs](https://docs.perplexity.ai/)):
- **API Lifecycle (Late 2026):** Perplexity retired its legacy **Sonar Chat Completions API** in late 2026, migrating developers to the unified **Agent API** (`POST https://api.perplexity.ai/v1/agent`) and standalone **Search API** (`$5.00/1k` standard, `$1.00/1k` Fast Search).
- **Legacy Sonar / Sonar Pro reference rates (pre-retirement):**
  - `sonar`: `$1.00/1M` input, `$1.00/1M` output + search-context request fee of **`$5 / $8 / $12` per 1,000 requests** (`low` / `medium` / `high`) $\rightarrow$ **`$0.007–$0.015+`/search**.
  - `sonar-pro`: `$3.00/1M` input, `$15.00/1M` output + **`$6 / $10 / $14` per 1,000 requests** $\rightarrow$ **`$0.025–$0.045+`/search** (1.5k output tokens alone cost `$0.0225`).
- **Current Agent API pricing:** Underlying model tokens (e.g., `perplexity/sonar` or third-party models) + per-tool invocation fees:
  - `web_search` (Standard): **`$2.50 / 1,000`** (`$0.0025`/invocation)
  - `web_search` (Fast Search): **`$1.00 / 1,000`** (`$0.001`/invocation)
  - `fetch_url`: **`$0.50 / 1,000`** (`$0.0005`/invocation)
  - Note: Rate-limit usage tiers start at Tier 1 (`$50` cumulative credit purchase). A realistic job-search agent performing 2–3 web searches + URL fetches + structured generation lands around **`$0.008–$0.020+`/search**.

#### Citations, Structured Outputs & Latency
- **Citations:** Unlike Gemini, Perplexity returns direct source URLs in top-level response metadata (`citations` / `search_results`) and no longer bills citation tokens separately.
- **Explicit Grounding Warning in Primary Docs:** Perplexity's own structured-outputs guide (`response_format: { type: "json_schema" }`) **explicitly advises developers NOT to request URLs/links inside the JSON schema**, warning that forcing links into structured JSON frequently yields malformed or fabricated URLs and instructing apps to read URLs only from top-level `citations`/`search_results` ([Perplexity Docs](https://docs.perplexity.ai/)). For a list of 5–10 independent job cards, top-level citation arrays break deterministic 1:1 URL-to-job binding.
- **Latency Hazard:** Steady-state Sonar/Agent queries run ~1.5–2.5s p50 and 4.5–8.0s+ p95, **but the first request using a new or modified JSON schema incurs 10–30 seconds of schema-compilation overhead** — directly tripping SCC's 10–15s synchronous Worker timeout on cold deploys or schema tweaks.
- **Vendor Overhead:** Introduces a third paid AI vendor and extra SDK/client code when SCC already runs `@ai-sdk/openai` and `@ai-sdk/google`.

---

## Pattern 2: Low-Cost Web-Search APIs + Single Cheap Structured LLM Call

In this pattern, the Worker calls a standalone search API to retrieve web snippets, then passes those snippets into one cheap structured LLM call (`gemini-2.5-flash-lite` or `gpt-4.1-nano`) to rank and explain matches.

### Provider Pricing, Free Tiers & Capabilities

| Provider | Free Tier | Paid $/1k Queries | Rate Limit / Latency | Content / Snippet Notes | Source |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Brave Search API** (Web / Data for AI) | `$5/mo` free credits (= **1,000 req/mo**); **credit card required** on file | **`$5.00 / 1k`** (`$0.005`/req) | 50 QPS; ~0.4–1.0s | `extra_snippets` adds up to 5 extra excerpts per result; no monthly sub | [Brave Search API](https://brave.com/search/api/) |
| **Tavily** | **1,000 credits/mo** free (no card; hard stop on exhaustion) | **`$8.00 / 1k`** PAYG (`$0.008`/basic, **`$0.016`/advanced**); `$5.00–$7.50/1k` on `$30–$500/mo` subs | ~0.8–2.0s (basic), slower on advanced | `basic` = 1 credit, `advanced` = 2 credits; `include_raw_content=true` adds no credit fee but inflates LLM input tokens | [Tavily Docs](https://docs.tavily.com/) |
| **Exa** | **~$10/mo** free credits (no card required; ~2.5k Lite searches) | **`$4.00 / 1k`** (`lite`), **`$7.00 / 1k`** (`auto`), `$12–$15 / 1k` (`deep`) | ~0.45s (`lite`), ~1.0s (`auto`), 4–40s (`deep`) | Base covers $\le 10$ results (`+$1/1k` extra results); `/contents` (`text` or `highlights`) adds **`$1.00 / 1k` pages** per type (15 pages = `+$0.015`/search) | [Exa Pricing](https://exa.ai/pricing) |
| **Serper.dev** | **2,500 one-time** trial queries (no recurring free tier) | **`$1.00 / 1k`** (`$50` for 50k credits, **expire after 6 months**); down to `$0.30/1k` at `$3,750` | 50–300 QPS; **1–2s** | **No dedicated Google Jobs endpoint** (`/search` organic SERP only; `/scrape` separate) | [Serper.dev](https://serper.dev/) |

### Combined Unit Cost & Latency Math
- **1 search query + 1 cheap LLM call (`gemini-2.5-flash-lite` or `gpt-4.1-nano`, ~`$0.00074`):**
  - Serper.dev: `$0.0010 + $0.00074 = $0.00174`/search *(requires `$50`/6-mo prepaid pack after trial — violates `$0` upfront/fixed preference)*
  - Exa `lite` (snippets only, $\le 10$ results): `$0.0040 + $0.00074 = $0.00474`/search
  - Brave Search: `$0.0050 + $0.00074 = $0.00574`/search
  - Tavily `basic`: `$0.0080 + $0.00074 = $0.00874`/search
- **If you fetch full job-page content or run 2–3 queries (realistic for 15–20 Colorado candidates):**
  - Exa `auto` + 15 `/contents` pages: `$0.007 + $0.015 + $0.001 = $0.023`/search (**>2x over budget**)
  - Tavily `advanced` (1 query): `$0.016 + $0.001 = $0.017`/search (**over budget**)
  - Brave (2 queries): `$0.010 + $0.0008 = $0.0108`/search (**over budget**)
- **Latency:** 1 search call (0.5–2.0s) + 1 cheap LLM call (3.5–6.5s) = **~4–8s p50 / ~9–14s p95** (acceptable *only* if no secondary page scraping is attempted).

### Why Pattern 2 Fails for Real Colorado Job Listings
Even when a single-query web search sits under `$0.01`, general web indices are a poor fit for SCC's job-search grounding invariant:
1. **Aggregator Hub Pages Dominate Organic SERPs:** Queries such as `"registered nurse jobs Denver Colorado"` return search-listing hub pages (`indeed.com/q-registered-nurse-l-denver,-co-jobs.html`, `linkedin.com/jobs/...`, `ziprecruiter.com/Jobs/...`) rather than individual canonical job-posting URLs.
2. **Stale / Expired Listings:** General web indices lag ATS close/fill events by days to weeks, sending SCC users to dead "This job is no longer accepting applications" pages.
3. **Missing Structured Colorado Job Metadata:** Under Colorado's Equal Pay for Equal Work Act, real Colorado job postings carry explicit salary ranges — structured job APIs preserve `compensation`, `workMode` (remote/hybrid/onsite), `employer`, `location`, and `postedAt` as typed fields, whereas 150–400 character web-search snippets routinely truncate or omit them.
4. **Extraction Hallucination Risk:** Even if the Worker pins `sourceUrl` via opaque IDs, the LLM must *infer* `title`, `employer`, `location`, `workMode`, `compensation`, and `postedAt` from noisy HTML/snippets — re-introducing factual hallucination. Attempting to scrape full job pages from a Worker hits anti-bot WAFs (Indeed, LinkedIn, Workday), blows the 10–15s latency budget, and adds token/subrequest overhead.

---

## Pattern 3: Hybrid (Deterministic Job API Retrieval + Single Cheap Structured LLM Call)

### Architecture & Hard Zero-Hallucination Grounding

```text
User Resume + Colorado Preferences
        │
        ▼ (0) Optional query build — deterministic from SCC resume sections ($0, 0ms)
        │     [or optional nano LLM extraction: ~$0.00007–$0.00010, ~0.5–1.0s]
        ▼
(1) Deterministic Job API Fetch (parallel if multi-source, AbortSignal.timeout 2.5–3.0s)
    • Fetches 15–25 active Colorado candidate postings
    • Normalizes verified fields: title, employer, location, workMode,
      source, sourceUrl, compensation, postedAt
    • Assigns opaque IDs: "0" .. "N-1" in Map<string, CandidateJob>
        │
        ▼
(2) Single Structured LLM Call (AI SDK v7 generateText + Output.object, Zod 4)
    • Input: compact resume (~800 tok) + 15–20 compact job summaries (~2,000 tok) + prompt (~200 tok)
    • Zod schema dynamically restricts `id` to z.enum(["0", ..., "N-1"])
    • LLM outputs ONLY subjective fields per match:
        { id, fitLevel, whyItFits, matchedSkills, qualificationGaps }
    • LLM NEVER outputs title, employer, location, workMode, source, sourceUrl, compensation, postedAt
        │
        ▼
(3) Deterministic Worker Join & Validation (<5ms CPU)
    • Validates every returned `id` exists in candidateMap (drops unknown/duplicate IDs)
    • Joins verbatim source fields from candidateMap onto LLM judgment fields
    • Returns 5–10 guaranteed-real Colorado job listings with zero fabricated URLs/employers
```

**Why grounding is structurally guaranteed:** Because factual fields (`title`, `employer`, `location`, `workMode`, `source`, `sourceUrl`, `compensation`, `postedAt`) never pass through LLM generation on the return path, the model **cannot** invent a listing, hallucinate a salary range, alter a query parameter, or swap an employer's URL. Even if an upstream model ignored schema constraints and emitted an invalid ID, the Worker's `Map.get(id)` lookup deterministically rejects it.

### Exact Unit Cost Math (Primary-Source Token Pricing)

All token rates below are taken directly from [OpenAI API Pricing](https://platform.openai.com/docs/pricing) and [Google Gemini API Pricing](https://ai.google.dev/gemini-api/docs/pricing).

Assumptions:
- **Typical search:** **3,000 input tokens** (resume summary ~800 + 18 compact job summaries @ ~105 tok + system prompt ~300) and **1,100 output tokens** (8 matched jobs @ ~135 tok structured JSON each).
- **Upper-bound search:** **4,000 input tokens** (detailed resume + 25 compact job summaries) and **1,500 output tokens** (10 matched jobs @ ~150 tok each).
- **Optional query-extraction call** *(only if raw unstructured input is passed; usually `$0` because SCC resumes are already structured)*: **600 input tokens / 100 output tokens**.

| Model | Input / Output ($ per 1M tok) | Reasoning Mode Requirement | Typical (3k in / 1.1k out) | Upper Bound (4k in / 1.5k out) | + Optional Query Call (600/100) | Headroom vs. `$0.01` Cap (Typical) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`gpt-5-nano`** | `$0.05` / `$0.40` | **Must set** `reasoning_effort: "minimal"` | **`$0.00059`** | `$0.00080` | `+$0.00007` | **16.9x under** |
| **`gemini-2.5-flash-lite`** | `$0.10` / `$0.40` | Thinking **off by default** (`thinkingBudget: 0`) | **`$0.00074`** | `$0.00100` | `+$0.00010` | **13.5x under** |
| **`gpt-4.1-nano`** | `$0.10` / `$0.40` | Non-reasoning | **`$0.00074`** | `$0.00100` | `+$0.00010` | **13.5x under** |
| **`gpt-4o-mini`** | `$0.15` / `$0.60` | Non-reasoning | **`$0.00111`** | `$0.00150` | `+$0.00015` | **9.0x under** |
| **`gpt-5-mini`** | `$0.25` / `$2.00` | **Must set** `reasoning_effort: "minimal"` | **`$0.00295`** | `$0.00400` | `+$0.00035` | **3.4x under** |
| **`gpt-4.1-mini`** | `$0.40` / `$1.60` | Non-reasoning | **`$0.00296`** | `$0.00400` | `+$0.00040` | **3.4x under** |
| **`gemini-2.5-flash`** | `$0.30` / `$2.50` | **Must set** `thinkingBudget: 0` | **`$0.00365`** | `$0.00495` | `+$0.00043` | **2.7x under** |

> **Cost & Latency Guardrail on Reasoning Models:** Both OpenAI (`gpt-5-nano`, `gpt-5-mini`) and Google (`gemini-2.5-flash`) bill internal reasoning/thinking tokens at the **output token rate** ([OpenAI Reasoning](https://platform.openai.com/docs/guides/reasoning), [Gemini Thinking](https://ai.google.dev/gemini-api/docs/thinking)). Leaving reasoning at default can silently add 1,000–4,000 hidden output tokens — multiplying cost 2–4x and spiking TTFT to 5–29s. For synchronous ranking, prefer models with thinking off natively (`gemini-2.5-flash-lite`, `gpt-4.1-nano`, `gpt-4.1-mini`) or explicitly enforce `reasoning_effort: "minimal"` / `thinkingBudget: 0`.

> **Caching Bonus:** If SCC sends a static system prompt ($\ge 1,024$ tokens on OpenAI), cached input tokens drop by 75–80% (`$0.01/1M` on `gpt-5-nano`, `$0.025/1M` on `gpt-4.1-nano`, `$0.10/1M` on `gpt-4.1-mini`), further trimming marginal cost at scale ([OpenAI Pricing](https://platform.openai.com/docs/pricing)).

### End-to-End Latency Breakdown (vs. 10–15s Synchronous Budget)

Using Artificial Analysis throughput/TTFT measurements for lightweight models ([Artificial Analysis](https://artificialanalysis.ai/)):

| Model | Typical TTFT | Typical Output Speed | LLM Time for 900–1,100 Out Tokens | + Job API Fetch (0.3–1.2s p50 / $\le$3s cap) | Estimated Total (p50 / p95) | Fits 10–15s Budget? |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`gemini-2.5-flash-lite`** (thinking off) | ~0.21–0.30s | ~200–300+ tok/s | **~3.3–5.5s** | +0.5–1.2s / $\le$3.0s | **~4.0–6.5s / ~8–11s** | **Yes (best margin)** |
| **`gpt-4.1-nano`** | ~0.91–0.94s | ~175–210 tok/s | **~5.2–7.2s** | +0.5–1.2s / $\le$3.0s | **~5.7–8.2s / ~9–12.5s** | **Yes** |
| **`gpt-5-nano`** (`reasoning_effort: "minimal"`) | ~0.8–1.5s *(spikes to ~29s if reasoning left high!)* | ~110–144 tok/s | **~7.0–11.0s** | +0.5–1.2s / $\le$3.0s | **~7.5–12s / ~12–16s** | **Tight** (cap output $\le 800$ tok) |
| **`gpt-4.1-mini`** | ~1.5–2.0s | ~60–160 tok/s | **~7.5–15.0s** | +0.5–1.2s / $\le$3.0s | **~8.5–14s / ~14–20s** | **Risky at p95** unless capped to 5–7 jobs / $\le 800$ tok |

**Practical latency lever:** Bounding output verbosity in the prompt and Zod schema (e.g., 5–8 top matches, `whyItFits` max 1–2 crisp sentences, `matchedSkills` and `qualificationGaps` max 3–4 short phrases each) keeps structured output around **700–1,000 tokens**, keeping `gemini-2.5-flash-lite` at **~3.5–5.5s p50** and `gpt-4.1-nano` at **~5.0–7.0s p50** — leaving generous headroom under 10–15s even on p95 spikes.

---

## AI SDK v7 + Cloudflare Workers Compatibility

Pattern 3 aligns cleanly with SCC's existing Cloudflare Workers and AI SDK v7 stack:

1. **Abort Signals (`enable_request_signal`):**
   - On Cloudflare Workers with `compatibility_date: "2026-10-13"` (prior to the November 17, 2026 date when `request.signal` became default), SCC's `enable_request_signal` flag exposes `request.signal` for client disconnect cancellation ([Cloudflare Workers Compatibility Flags](https://developers.cloudflare.com/workers/configuration/compatibility-flags/)).
   - Note that `enable_request_signal` does **not** automatically pass signals into outgoing `fetch()` calls (that is `request_signal_passthrough`). SCC should explicitly compose staged deadlines via `AbortSignal.any([request.signal, AbortSignal.timeout(3_000)])` for deterministic job API fetches and `AbortSignal.any([request.signal, AbortSignal.timeout(10_000)])` passed into AI SDK's `generateText({ abortSignal })` ([AI SDK `generateText`](https://ai-sdk.dev/docs/reference/ai-sdk-core/generate-text)). If the browser disconnects or the Worker budget expires, upstream LLM generation cancels immediately instead of continuing to burn tokens.
2. **Single-Turn `Output.object` + Zod 4:**
   - Using `generateText({ model, output: Output.object({ schema }), abortSignal })` in a single non-tool turn completely avoids multi-step `stopWhen` tool loops, provider-specific tool+schema incompatibilities (such as Gemini 2.5 rejecting `googleSearch` + `responseSchema`), and schema-compilation stalls ([AI SDK Structured Data](https://ai-sdk.dev/docs/ai-sdk-core/generating-structured-data)).
   - Both `@ai-sdk/google` (`google('gemini-2.5-flash-lite')`) and `@ai-sdk/openai` (`openai('gpt-4.1-nano')` / `openai('gpt-4.1-mini')`) are already in SCC's dependencies, making provider failover or A/B quality benchmarking a one-line swap.
3. **Cloudflare Workers CPU & Subrequest Limits:**
   - **CPU time:** Workers bill active JS execution, *not* network I/O wait ([Cloudflare Workers Limits](https://developers.cloudflare.com/workers/platform/limits/)). Normalizing 25 job JSON records, running Zod 4 validation, and performing a `Map` join consumes **`<5 ms` CPU** (safe even on the Workers Free 10 ms CPU tier, with massive margin on Paid up to 300s `cpu_ms`).
   - **Subrequests:** 1–3 parallel job API fetches + 1 LLM API call = **2–4 subrequests** per `POST /api/jobs/search` (well below Cloudflare's 50 subrequest Free limit and 10,000 Paid limit, unlike multi-step scraping or redirect-unwrapping agents).

### Recommended Starting Configuration for SCC
- **Primary reranker/explainer:** `gemini-2.5-flash-lite` (`thinkingBudget: 0` / default off) — lowest p50/p95 latency (~4–6.5s end-to-end) and `$0.00074`/search typical.
- **Drop-in OpenAI fallback / quality benchmark:** `gpt-4.1-nano` (`$0.00074`/search, ~5.7–8.2s p50) — or `gpt-4.1-mini` (`$0.00296`/search) only if offline evals show meaningfully better `qualificationGaps` quality *and* output is capped to $\le 800$ tokens to protect p95 latency.
- **Deterministic query construction first:** Derive role/skill keywords and Colorado location filters directly from SCC's structured resume sections (0 extra LLM calls, `$0`, `0 ms`). Only add a 600/100-token extraction fallback (`+$0.00010`) if a user enters freeform unparsed text.

---

## Primary Sources

1. **OpenAI API Pricing** (`web_search` `$10/1k` + search content tokens, `gpt-4o-mini`/`gpt-4.1-mini` 8,000-token fixed search block, legacy `web_search_preview` `$25/1k`, GPT-5 & GPT-4.1 token rates): https://platform.openai.com/docs/pricing and https://openai.com/api/pricing/
2. **OpenAI Web Search Tool Guide** (`web_search`, `search_context_size`, `action.sources`, `url_citation` annotations): https://platform.openai.com/docs/guides/tools-web-search
3. **OpenAI Structured Outputs Guide** (constrained decoding, strict JSON Schema rules): https://platform.openai.com/docs/guides/structured-outputs
4. **OpenAI Reasoning Guide** (`reasoning_effort: "minimal"` for GPT-5 family): https://platform.openai.com/docs/guides/reasoning
5. **Google Gemini API Pricing** (`gemini-2.5-flash-lite` `$0.10/$0.40`, `gemini-2.5-flash` `$0.30/$2.50`, Gemini 3 Flash rates, Search Grounding 1,500 RPD / `$35/1k` prompts on 2.5 and 5,000/mo / `$14/1k` queries on 3+): https://ai.google.dev/gemini-api/docs/pricing
6. **Google Gemini Grounding with Google Search** (`groundingChunks` redirect URIs `vertexaisearch.cloud.google.com/grounding-api-redirect/...`, mandatory `searchEntryPoint.renderedContent` Search Suggestions display requirements): https://ai.google.dev/gemini-api/docs/google-search
7. **Google Gemini Structured Outputs** (`responseSchema` + `googleSearch` model generation compatibility): https://ai.google.dev/gemini-api/docs/structured-output
8. **Google Gemini Thinking** (`gemini-2.5-flash-lite` thinking disabled by default, `thinkingBudget: 0`): https://ai.google.dev/gemini-api/docs/thinking
9. **Perplexity API Documentation** (Agent API `web_search` `$2.50/1k` / Fast Search `$1.00/1k` / `fetch_url` `$0.50/1k`, Search API `$5/1k`, legacy Sonar retirement, structured output `json_schema` constraints and URL hallucination warning): https://docs.perplexity.ai/
10. **Brave Search API** (`$5/1k` requests, `$5/mo` free credits, 50 QPS, `extra_snippets`): https://brave.com/search/api/
11. **Tavily API Documentation** (`1,000` free credits/mo, `$8/1k` PAYG, basic=1 / advanced=2 credits, `include_raw_content`): https://docs.tavily.com/
12. **Exa API Pricing & Documentation** (`lite` `$4/1k`, `auto` `$7/1k`, `deep` `$12–$15/1k`, `/contents` `$1/1k` pages, `~$10/mo` free credits): https://exa.ai/pricing and https://docs.exa.ai/
13. **Serper.dev** (2,500 one-time free queries, `$50`/50k credit packs with 6-month expiry, supported Google endpoints excluding Google Jobs): https://serper.dev/
14. **Vercel AI SDK Documentation** (`generateText`, `Output.object`, `abortSignal`, `@ai-sdk/openai`, `@ai-sdk/google`): https://ai-sdk.dev/docs/ai-sdk-core/generating-structured-data, https://ai-sdk.dev/providers/ai-sdk-providers/openai, https://ai-sdk.dev/providers/ai-sdk-providers/google-generative-ai
15. **Cloudflare Workers Documentation** (`enable_request_signal` compatibility flag behavior before/after Nov 17, 2026; CPU vs. wall-clock time; Free 50 / Paid 10,000 subrequest limits): https://developers.cloudflare.com/workers/configuration/compatibility-flags/ and https://developers.cloudflare.com/workers/platform/limits/
16. **Artificial Analysis Model Latency & Throughput Benchmarks** (`gemini-2.5-flash-lite`, `gpt-4.1-nano`, `gpt-4.1-mini`, `gpt-5-nano` TTFT and output tokens/sec): https://artificialanalysis.ai/
