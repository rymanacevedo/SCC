# Research: Deterministic Colorado Job-Listing APIs & Public Feeds

- **Ticket:** #326 (Wayfinder Map #325)
- **Date:** December 2026
- **Scope:** Deterministic job-listing APIs, job aggregators, and Colorado public/state feeds that can legally power a live Colorado job search from a **Cloudflare Worker** at **$0/month fixed cost** (or ultra-low marginal cost, **<$0.01/search**) for **broad everyday Colorado roles** (customer support, operations, warehouse/logistics, retail, healthcare support, admin, hospitality, trades, plus entry-to-mid-level office/tech).
- **Methodology:** Verified strictly against primary sources (official developer documentation, API references, pricing pages, Terms of Service, and government portals).

---

## Executive Summary

**Core Finding:** There is **no single $0/month self-serve API** that simultaneously provides (1) zero scraping risk, (2) broad private-sector everyday Colorado coverage, (3) direct employer application URLs, and (4) full job descriptions. Several commonly cited public sources—most notably **CareerOneStop**, **Connecting Colorado**, and **State of Colorado / NEOGOV**—are either **closed to new developer registrations** or **explicitly prohibit automated ingestion in their Terms of Use**.

However, a **multi-source adapter architecture** on Cloudflare Workers can legally cover broad everyday Colorado roles at **$0/month fixed cost** today, with a clear optional upgrade path if full descriptions and direct employer URLs become necessary:

### Ranked Shortlist

1. **USAJOBS API** *(Free Tier 1 Supplement — Ship Immediately)*
   - **$0/mo fixed, $0/search**, open registration, commercial web-app display permitted, **direct official URLs** (`PositionURI` / `ApplyURI`), rich structured fields including pay ranges and telework/remote flags.
   - Covers Colorado federal roles (VA healthcare support, admin, operations, trades, DoD/Space Force, USFS/NPS, IT), **but federal-only**—must be paired with a private-sector aggregator.
2. **Careerjet Partner API v4** *(Best $0/mo Broad Everyday Private-Sector Publisher API)*
   - **$0/mo fixed** under Careerjet's publisher/traffic-referral model (`locale_code=en_US`), broad Colorado coverage across retail, warehouse, trades, hospitality, healthcare, and office roles, structured `salary_min`/`salary_max`, plain HTTPS `GET` with Basic Auth.
   - Tradeoffs: returns Careerjet redirect URLs (`url`), snippet-only descriptions, requires forwarding end-user `user_ip`, `user_agent`, and `Referer` header, and requires publisher attribution.
3. **Adzuna API** *(Best Official Aggregator Schema — Requires Commercial/Publisher Approval After 14-Day Trial)*
   - Strong US/Colorado everyday-role coverage, clean JSON with `salary_min`/`salary_max`, `contract_time`, and `contract_type`.
   - **Critical ToS catch:** Commercial/organizational use is capped at a strict **14-day evaluation trial**; ongoing production use requires written commercial/publisher license approval (Adzuna supports high-volume traffic-referral partnerships at $0 fixed if approved, with mandatory `"Jobs by Adzuna"` attribution and Adzuna `redirect_url`s).
4. **Jooble API** *(Viable $0/mo Backup Aggregator — Tight Quota Ceiling)*
   - **$0/mo** publisher API with broad US/Colorado everyday coverage (`POST https://jooble.org/api/{key}`).
   - Tradeoffs: tight default free limits (**100 req/day** or an initial **500-request cap** until Jooble raises limits), unstructured free-text `salary` string, snippet descriptions, and Jooble redirect URLs.
5. **OpenWebNinja JSearch API (Direct, not RapidAPI)** *(Best Overall Coverage, Full Descriptions & Direct Employer URLs — Paid Floor Past 200 req/mo + Scraping Risk)*
   - Wraps Google for Jobs (Indeed, LinkedIn, ZipRecruiter, Glassdoor, direct employer ATSs) with full descriptions, `job_is_remote`, structured salary fields, and `apply_options[].is_direct` direct employer URLs.
   - **$0/mo for 200 req/mo** (MVP/beta with aggressive Cloudflare caching); **$25/mo fixed for 10,000 req/mo ($0.0025/search)** on Pro (avoids ~30% RapidAPI markup). Carries upstream Google Jobs scraping breakage and legal-dependency risk.

> **Colorado Domain Advantage (EPEWA):** Under Colorado's **Equal Pay for Equal Work Act** (enforced by [CDLE](https://cdle.colorado.gov)), employers must disclose good-faith hourly/annual compensation ranges and benefits in Colorado and Colorado-eligible remote job postings. As a result, structured salary fields (`salary_min`/`salary_max`, `PositionRemuneration`, `job_min_salary`/`job_max_salary`) are unusually well-populated for Colorado searches compared to most U.S. states.

### Disqualified / Unsuitable Candidates

- **CareerOneStop (US DOL) & NLx Research Hub:** CareerOneStop closed new API registrations and transitioned Jobs APIs to the NLx Research Hub, which has temporarily paused new requests and historically restricted access to state LMI and discrete nonprofit research (excluding commercial web apps).
- **Connecting Colorado / CDLE / `data.colorado.gov` / NEOGOV (GovernmentJobs):** No public live-listing API or RSS feed exists; `data.colorado.gov` has only macro BLS/CDLE statistics; NEOGOV Terms of Use explicitly prohibit scraping or automated harvesting of `governmentjobs.com/careers/colorado` even without login.
- **Serper.dev:** Does **not** have a Google Jobs endpoint.
- **SerpApi Google Jobs:** Free tier is 250/mo, but paid plans cost **$0.010–$0.025/search** ($25/mo for 1,000 searches)—4×–10× pricier than OpenWebNinja JSearch with the same Google-scraping dependency.
- **DataForSEO Google Jobs:** Pay-as-you-go ($0.0006–$0.0012/req, $50 min top-up), but **no synchronous Live endpoint exists** (`task_post`/`task_get` async only, ~1–5 min latency)—unsuitable for live user search in a Worker.
- **The Muse, Arbeitnow, Remotive, Findwork:** Narrow niche/geography skew (corporate partner brands without keyword search or salary; Europe/Germany; remote-only tech with 24h delay & no-signup-gate rule; developer-only).
- **Public ATS JSON Boards (Greenhouse, Lever, Ashby):** Per-company slugs only (no statewide index), heavily VC/tech-skewed (misses everyday Colorado retail, warehouse, hospitality, trades, and local healthcare), and incompatible with synchronous Worker fan-out.

---

## Side-by-Side Comparison Matrix

| Provider | Fixed Cost / Mo | Marginal Cost / Search | Free Quota / Rate Limits | Commercial Web-App ToS | URL Type | Broad Everyday CO Roles | Descriptions & Salary | CF Worker Fit | Verdict |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **USAJOBS API** | $0 | $0 | Unmetered (respectful caching; max 500/page, 10k/query) | Permitted (public federal data; attribute USAJOBS) | **Direct** (`PositionURI` / `ApplyURI`) | Federal CO only (VA, trades, admin, ops, IT) | Summary + structured min/max & interval | Excellent (`GET` + headers) | **Use (Free Supplement)** |
| **Careerjet Partner v4** | $0 (publisher) | $0 (rev-share / referral) | Abuse limits (~1k req/hr unmanaged; max 10 pages/query) | Permitted for publishers forwarding `user_ip`/`Referer` | Redirect (`url` via Careerjet) | **Strong** (`en_US` everyday roles) | Snippet + structured `salary_min`/`salary_max` | Good (`GET` Basic Auth + IP/Referer) | **Shortlist #1 ($0 Broad)** |
| **Adzuna API** | $0 (14d trial) / License or Partner | Varies (or $0 traffic partner) | Dynamic per dashboard; paid plans from ~500/day | **14-day commercial trial only**; written license required after | Redirect (`redirect_url` via Adzuna) | **Strong** (`us` everyday roles) | Snippet + structured `salary_min`/`salary_max` | Excellent (`GET` query auth) | **Shortlist #2 (Needs Approval)** |
| **Jooble API** | $0 | $0 | **100 req/day** (or 500 initial cap); custom via email | Permitted for webmasters sending clicks to Jooble | Redirect (`link` via Jooble) | **Strong** (US everyday roles) | Snippet + free-text `salary` string | Excellent (`POST` JSON) | **Shortlist #3 (Backup)** |
| **OpenWebNinja JSearch** | $0 (≤200/mo) / **$25/mo** Pro | **$0.0025** (Pro) / $0.003 overage | 200/mo free (1k/hr); 10k/mo Pro (5 req/s) | Provider allows commercial app use; **upstream Google scraping risk** | **Direct** via `apply_options[].is_direct` | **Best** (Google Jobs: Indeed, LinkedIn, ATSs) | **Full description** + structured min/max/period | Excellent (`GET` `x-api-key`) | **Best UX / Paid Upgrade** |
| **SerpApi Google Jobs** | $0 (≤250/mo) / $25–$150/mo | $0.010–$0.025 | 250/mo free (50/hr); 1h cache free | Commercial allowed; Legal Shield only at $150/mo+; **Google scraping risk** | Direct/Board links via `apply_options[]` | **Best** (Google Jobs) | **Full description** + `detected_extensions` | Excellent (`GET` `api_key`) | **Skip (Too Expensive)** |
| **DataForSEO Google Jobs** | $0 recurring ($50 min deposit) | $0.0006–$0.0012 | Pay-as-you-go | Commercial allowed; **Google scraping risk** | Google Jobs / source `url` | **Best** (Google Jobs) | Async parsed SERP; `salary` nullable | **Poor for live** (async 1–5 min only) | **Skip (No Live Mode)** |
| **Serper.dev** | $0 trial / $50 pack | $0.001 (web search) | 2,500 one-time credits | N/A — **No Google Jobs endpoint** | N/A | None | N/A | N/A | **Disqualified** |
| **CareerOneStop / NLx** | $0 (if approved) | $0 | Closed / Paused | **Closed to new keys**; NLx excludes commercial web apps | Mixed | Strong (if accessible) | Snippet / NLx schema | Blocked | **Disqualified (Closed)** |
| **State of CO / NEOGOV** | N/A | N/A | No public API/RSS | **NEOGOV ToS prohibits scraping/harvesting** | N/A | State gov only | N/A | Blocked | **Disqualified (ToS)** |
| **The Muse v2** | $0 | $0 | 500/hr anon; 3,600/hr with key | Standard ToS | Direct Muse URL | **Weak** (corporate partner brands only) | Full HTML; **no keyword search, no salary** | Good | **Skip (Coverage/Schema)** |
| **Arbeitnow** | $0 | $0 | Keyless public | Backlink attribution | Arbeitnow URL | **None** (Germany/EU/UK tech) | Full HTML; no salary | Good | **Disqualified (Geo)** |
| **Remotive** | $0 | $0 | **>2 req/min blocked** (max 4/day rec.); 24h delay | **No signup-gating**; attribution required | Remotive URL | **Weak** (remote tech/SaaS only) | Full HTML + salary text | Poor (rate cap) | **Disqualified (Scope/ToS)** |
| **Findwork** | $0 | $0 | Free developer API | Standard dev API | Listing URL | **None** (software dev/design only) | Dev roles only | Good | **Disqualified (Scope)** |
| **Greenhouse / Lever / Ashby** | $0 | $0 | Public read-only (soft rate limits) | Public board endpoints | **Direct ATS** (`applyUrl` / `hostedUrl`) | **Very weak** (tech startups; per-company slugs) | Full HTML + Ashby comp tiers | **Poor live fan-out** | **Skip as Primary** |

---

## Canonical Field Normalization Map (Shortlisted Providers)

Mapping each viable provider's payload to SCC's target job-card schema:

| Target Field | USAJOBS (`MatchedObjectDescriptor`) | Careerjet v4 (`jobs[]`) | Adzuna (`results[]`) | Jooble (`jobs[]`) | OpenWebNinja JSearch (`data[]`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`title`** | `PositionTitle` | `title` | `title` | `title` | `job_title` |
| **`employer`** | `OrganizationName` | `company` | `company.display_name` | `company` | `employer_name` |
| **`location`** | `PositionLocationDisplay` / `PositionLocation[]` | `locations` | `location.display_name` & `location.area[]` | `location` | `job_city`, `job_state`, `job_country` |
| **`workMode` / remote** | `UserArea.Details.TeleworkEligible` + `RemoteIndicator` filter | Inferred from title/description/query | Inferred from `what=remote` or text | Inferred from title/snippet/query | `job_is_remote` (boolean) + `job_employment_type` |
| **`sourceUrl`** | `PositionURI` / `ApplyURI[0]` *(Direct)* | `url` *(Careerjet redirect)* | `redirect_url` *(Adzuna redirect)* | `link` *(Jooble redirect)* | Prefer `apply_options.find(o => o.is_direct)?.apply_link ?? job_apply_link` *(Direct preferred)* |
| **`compensation`** | `PositionRemuneration[]` (`MinimumRange`, `MaximumRange`, `RateIntervalCode`) | `salary_min`, `salary_max`, `salary_currency_code` | `salary_min`, `salary_max`, `salary_is_predicted` | `salary` *(free-text string)* | `job_min_salary`, `job_max_salary`, `job_salary_period`, `job_salary_string` |
| **`postedAt`** | `PublicationStartDate` (+ `ApplicationCloseDate`) | `date` | `created` (ISO 8601) | `updated` (ISO timestamp) | `job_posted_at_datetime_utc` |
| **`description`** | `QualificationSummary` / `UserArea.Details.MajorDuties` | `description` *(snippet)* | `description` *(snippet)* | `snippet` *(truncated)* | `job_description` *(full text)* |

---

## Detailed Primary-Source Evaluations

### Section A: Public & Government Feeds / APIs

#### 1. CareerOneStop (US Department of Labor) & NLx Research Hub
- **Primary Sources:**
  - CareerOneStop API Updates: `https://www.careeronestop.org/Developers/WebAPI/api-updates.aspx`
  - CareerOneStop Web API Overview: `https://www.careeronestop.org/Developers/WebAPI/web-api.aspx`
  - NLx Research Hub Data Request: `https://nlxresearchhub.org/request-nlx-data`
- **Availability Status (BLOCKER):** CareerOneStop officially announced it is **no longer accepting new API registrations** directly through its portal. Its Job Search APIs (`GET /v2/jobsearch/{userId}/{keyword}/{location}/{radius}/{sortColumns}/{sortOrder}/{startRecord}/{pageSize}/{days}`) have transitioned to the **National Labor Exchange (NLx) Research Hub**, administered by NASWA (in partnership with DirectEmployers Association).
- **NLx Governance & Pause:** The NLx Research Hub has **temporarily paused processing new data requests** while transitioning to a new data-access model. Historically, the NLx Data Trust Governance Board authorized access exclusively for state workforce agency Labor Market Information (LMI) and discrete nonprofit research projects—explicitly **not** ongoing commercial web apps or job-matching products. Raw disaggregated NLx job postings cannot be redistributed to unauthorized third parties under standard Data Use Agreements (DUAs).
- **Legacy Terms (for existing holders only):** Free USDOL data via `Authorization: Bearer <token>`, requiring CareerOneStop attribution/icon linking back to `www.CareerOneStop.org` and hosting restricted to registered domains.
- **Verdict:** **Disqualified for SCC today.** Revisit only if NLx opens a commercial/web-app API 2.0 license tier with clear $0/low-cost terms.

#### 2. USAJOBS API (U.S. Office of Personnel Management)
- **Primary Sources:**
  - Developer Portal: `https://developer.usajobs.gov/`
  - Search Endpoint Reference: `https://developer.usajobs.gov/API-Reference/GET-api-search`
  - Terms of Service: `https://developer.usajobs.gov/Guides/Terms-Of-Service`
- **Pricing & Quotas:** **$0/month fixed, $0/search.** Free API key via developer registration. Pagination caps at **500 `ResultsPerPage`** and **10,000 total records per query**. No published hard per-second cap, but ToS requires responsible caching to avoid degrading OPM infrastructure.
- **ToS, Attribution & URLs:** Public federal job-announcement data; **commercial web-app display is explicitly permitted**. Must attribute USAJOBS, keep close dates accurate/fresh, and link directly to the official federal posting (`PositionURI` and/or `ApplyURI`) rather than duplicating the full application flow.
- **Colorado Coverage:** Strong coverage of Colorado federal employers (Denver Federal Center, VA Eastern Colorado Health Care System nursing/clinical support/admin, DoD/Space Force in Colorado Springs, USFS/NPS, FAA, IRS, federal trades and operations). **Major limitation:** federal jobs only—zero private-sector retail, hospitality, warehouse/logistics, or private SMB coverage.
- **Structured Fields:** `MatchedObjectDescriptor` returns `PositionTitle`, `OrganizationName`, `PositionLocationDisplay`, `PositionLocation[]`, `PositionRemuneration[]` (`MinimumRange`, `MaximumRange`, `RateIntervalCode`), `PublicationStartDate`, `ApplicationCloseDate`, `QualificationSummary`, `PositionURI`, `ApplyURI[]`, and `UserArea.Details.TeleworkEligible`. Supports `LocationName=Colorado` (or city + `Radius`) and `RemoteIndicator` query filters.
- **Cloudflare Workers Compatibility:** Plain HTTPS `GET https://data.usajobs.gov/api/search` with required headers `User-Agent: <registered-email>` and `Authorization-Key: <API_KEY>` (Workers sets `Host: data.usajobs.gov` automatically).
- **Verdict:** **Keep as an always-on $0/mo Tier 1 supplement** alongside a private-sector aggregator.

#### 3. State of Colorado / Connecting Colorado / CDLE / NEOGOV (GovernmentJobs)
- **Primary Sources:**
  - Connecting Colorado: `https://www.connectingcolorado.gov`
  - Colorado Dept. of Labor and Employment (CDLE): `https://cdle.colorado.gov`
  - Colorado Information Marketplace: `https://data.colorado.gov`
  - State of Colorado Job Portal: `https://www.governmentjobs.com/careers/colorado`
  - NEOGOV / GovernmentJobs Terms of Use: `https://www.governmentjobs.com/home/termsofuse`
- **Connecting Colorado (`connectingcolorado.gov`):** Official CDLE workforce exchange (modernized on Eightfold.ai) that interoperates with NLx. Does **not** expose a public developer REST API or open RSS/JSON job feed for third-party web apps.
- **Colorado Open Data Portal (`data.colorado.gov`):** Powered by Socrata (SODA JSON/CSV API), but contains only **macro labor statistics** (BLS/CDLE JOLTS, industry employment counts, wage/occupation projections)—**not individual live job openings**.
- **State of Colorado Jobs (`careers.colorado.gov` → `governmentjobs.com/careers/colorado`):** Hosted on proprietary NEOGOV SaaS without a public developer API or official open RSS feed. **Crucially, NEOGOV's Terms of Use explicitly prohibit** *"access, use, reproduction, scraping, or distribution of Customer content hosted by NEOGOV or its affiliates through public-facing websites, subdomains or portals (including... career pages hosted at governmentjobs.com/careers)"* regardless of whether login is required, and ban harvesting to build/enhance a product.
- **Verdict:** **Disqualified.** Do not scrape GovernmentJobs/NEOGOV or Connecting Colorado. (State of Colorado postings that syndicate into Google Jobs, Adzuna, Careerjet, or Jooble can be surfaced lawfully through those licensed/upstream aggregators where permitted.)

---

### Section B: Freemium & Publisher Job-Listing APIs

#### 4. Adzuna API
- **Primary Sources:**
  - Overview: `https://developer.adzuna.com/overview`
  - Search Docs: `https://developer.adzuna.com/docs/search`
  - Terms & Conditions: `https://developer.adzuna.com/terms-and-conditions`
- **Pricing & Quotas:** Instant free API key (`app_id` + `app_key`) with dashboard-managed rate limits. Entry-level paid tiers start around ~500 calls/day; Adzuna also grants high-volume custom quotas (up to millions of hits/day) under mutually beneficial **traffic-referral partnerships** that drive job-seeker clicks back to Adzuna.
- **ToS, Trial Limit, Attribution & URLs:**
  - **14-Day Commercial Trial Restriction:** Any commercial, government, or academic organization (including affiliates) is limited to a **strict 14-day trial period** for usability and data-quality evaluation. Ongoing production use in a product or service generating revenue or leads requires a **formal written commercial license or publisher agreement**.
  - **Mandatory Attribution:** Every displayed job must show the word **"Adzuna"** (minimum **116 × 23 px**) hyperlinked to the local Adzuna domain (`adzuna.com` for US). Jobsworth salary estimates require separate icon/link attribution.
  - **URLs & Descriptions:** Returns Adzuna click-tracking `redirect_url`s (`https://www.adzuna.com/land/ad/...`) and **description snippets** (not full job bodies). Prohibits data resale, commercial analysis, or bypassing Adzuna to contact source providers directly.
- **Colorado Coverage:** Broad everyday US/Colorado coverage (`GET https://api.adzuna.com/v1/api/jobs/us/search/{page}?where=Colorado&what=...`) across retail, warehouse/logistics, healthcare support, hospitality, admin, trades, and office/tech.
- **Structured Fields:** `id`, `title`, `company.display_name`, `location.display_name`, `location.area[]`, `salary_min`, `salary_max`, `salary_is_predicted`, `contract_time` (`full_time` / `part_time`), `contract_type` (`permanent` / `contract`), `created` (ISO 8601), `description` (snippet), `redirect_url`. No native `is_remote` boolean (use `what=remote` or text heuristics).
- **Cloudflare Workers Compatibility:** Plain HTTPS `GET` with query parameters; fast JSON responses.
- **Verdict:** **Strongest official aggregator schema**, ideal to test during its 14-day trial, **but NOT legally self-serve $0/mo in production** until SCC obtains a written publisher/commercial agreement with Adzuna.

#### 5. Careerjet Partner API v4 *(Primary-Source Bonus Candidate)*
- **Primary Sources:**
  - Partner API Documentation & Publisher Program: `https://www.careerjet.com/partners/api/`
- **Pricing & Quotas:** **$0/month fixed** for registered Careerjet Publishers under a traffic-referral / revenue-share model (clicks sent back to Careerjet). Rate limits prevent unmanaged scraping (historically ~1,000 req/hr; scalable with publisher coordination); search display capped at **10 pages (up to 1,000 results)** per query (`page_size` 1–100). *(A separate paid commercial product, "The Jobs API," starts ~$15/mo for standalone database storage without click redirection.)*
- **ToS, Attribution & URLs:** Governed by Careerjet Publisher Terms & Conditions. Requires keeping `url` redirect links intact, displaying Careerjet attribution, keeping any caching short-lived for freshness, and forwarding real end-user metadata (`user_ip`, `user_agent`, and exact page `Referer` header).
- **Colorado Coverage:** Broad US (`locale_code=en_US`) everyday-role coverage spanning warehouse, retail, healthcare, hospitality, trades, admin, and office roles.
- **Structured Fields:** `job_id`, `title`, `company`, `locations`, `description` (snippet), `salary_min`, `salary_max`, `salary_currency_code`, `date`, `url` (Careerjet redirect). Query supports `contract_type` (`p`/`c`/`t`/`i`/`v`), `work_hours` (`f`/`p`), and `sort` (`relevance`/`date`/`salary`). No native `is_remote` boolean.
- **Cloudflare Workers Compatibility:** Plain HTTPS `GET https://search.api.careerjet.net/v4/query` with `Authorization: Basic <base64(api_key:)>`, `Referer` header, and `user_ip` (from `request.headers.get("CF-Connecting-IP")`) + `user_agent`.
- **Verdict:** **Top $0/month fixed-cost private-sector candidate** for broad everyday Colorado roles if Careerjet redirect URLs and snippet descriptions are acceptable for SCC's UX.

#### 6. Jooble API
- **Primary Sources:**
  - API Portal & Registration: `https://jooble.org/api/about`
- **Pricing & Quotas:** **$0/month** free publisher API key (emailed upon form submission; keys on `jooble.org` are strictly bound to US listings). **Quota bottleneck:** default free keys are capped tightly—documented at **100 requests/day** (resetting midnight UTC), and some free evaluation accounts carry an initial **500-request cap** until you contact Jooble for a custom partner limit increase.
- **ToS & URLs:** Built for webmasters/portals embedding aggregated job search and redirecting traffic back to Jooble (`link` returns Jooble detail/redirect URLs such as `https://jooble.org/jdp/...`). Must comply with Jooble Terms of Service; cannot harvest raw database for resale.
- **Colorado Coverage:** Broad US/Colorado everyday coverage across non-tech and office sectors.
- **Structured Fields:** `POST https://jooble.org/api/{api_key}` (`Content-Type: application/json`, body `{ keywords, location, radius, salary, page, ResultOnPage }`). Returns `totalCount` and `jobs[]` with `id`, `title`, `company` (plain text), `location`, `snippet` (truncated), `salary` (**unstructured free-text string**, often empty), `type` (e.g., `"Full-time"`), `source`, `updated`, and `link`. No `is_remote` boolean.
- **Cloudflare Workers Compatibility:** Plain HTTPS `POST` JSON; simple and fast.
- **Verdict:** **Viable $0/mo backup**, but weaker than Careerjet and Adzuna due to its 100 req/day default cap and unstructured `salary` field.

#### 7. The Muse API v2
- **Primary Sources:**
  - Developer Docs: `https://www.themuse.com/developers/api/v2`
  - Terms of Use: `https://www.themuse.com/terms`
- **Pricing & Quotas:** Free (`GET https://www.themuse.com/api/public/v2/jobs`). Rate limits are ~500 req/hr unauthenticated or up to ~3,600 req/hr with a free `X-Muse-Api-Key`.
- **Coverage & Schema Failures:** The Muse primarily lists jobs from curated corporate/enterprise brand partners (tech, finance, corporate customer service, marketing)—**missing the vast majority of everyday Colorado retail, warehouse, trades, hospitality, and local healthcare/SMB jobs**. Furthermore, the `/v2/jobs` endpoint provides **no free-text keyword search parameter** (only predefined `category`, `level`, `location`, `company`, plus `descending` sort direction) and **no structured salary field**.
- **Verdict:** **Not viable** for broad everyday Colorado job search.

#### 8. Arbeitnow, Remotive, Findwork (Niche / Disqualified)
- **Arbeitnow** (`https://www.arbeitnow.com/api/job-board-api`): Free, keyless JSON (backlink requested), returns `title`, `company_name`, `location`, `remote`, `description`, `url`, `created_at` (no salary). **Disqualified on geography:** heavily Germany/DACH/Europe & UK tech/visa-sponsorship focused; negligible Colorado everyday coverage.
- **Remotive** (`https://remotive.com/api/remote-jobs`, `https://github.com/remotive-com/remote-jobs-api`): Free keyless JSON (commercial private API paid). **Disqualified on three counts:** (1) remote-only tech/SaaS/marketing skew (zero local Colorado in-person roles); (2) **hard-blocked above 2 req/min** (docs recommend max 4 calls/day) with a **24-hour listing delay**; (3) ToS **prohibits gating listings behind email collection or mandatory user sign-ups** (risks conflict with authenticated SCC flows) and bans reposting to aggregators.
- **Findwork** (`https://findwork.dev/developers/`): Free REST API (`Authorization: Bearer <key>`). **Disqualified on scope:** software engineering and design niche board—does not cover everyday Colorado non-tech roles.

---

### Section C: Google Jobs SERP / Scraping APIs

#### 9. JSearch / OpenWebNinja (Direct vs. RapidAPI)
- **Primary Sources:**
  - JSearch API Page & Pricing: `https://www.openwebninja.com/api/jsearch`
  - Terms of Service: `https://www.openwebninja.com/terms`
- **Pricing & Quotas (Direct via `app.openwebninja.com`):**
  - **Free:** **$0/mo** — **200 requests/month** hard cap (1,000 req/hr, no credit card).
  - **Pro:** **$25/mo** — **10,000 requests/month** (**$0.0025/search**; overages ~$0.003/req; 5 req/sec).
  - **Ultra:** **$75/mo** — **50,000 requests/month** ($0.0015/search; 10 req/sec).
  - **Mega:** **$150/mo** — **200,000 requests/month** ($0.00075/search; 20 req/sec).
  - *Billing note:* Each `/search-v2` page (up to 10 jobs, controlled by `num_pages`) = 1 request. Buying **directly from OpenWebNinja avoids RapidAPI's ~30% marketplace markup**.
- **Colorado Coverage & Structured Fields:** **Best-in-class.** Wraps Google for Jobs (aggregating Indeed, LinkedIn, ZipRecruiter, Glassdoor, state feeds, and direct employer ATSs across every Colorado everyday vertical). Returns **full `job_description`**, `job_title`, `employer_name`, `job_city`, `job_state`, `job_is_remote` (boolean), `job_employment_type`, `job_min_salary`, `job_max_salary`, `job_salary_period`, `job_salary_string`, `job_posted_at_datetime_utc`, `job_apply_link`, and **`apply_options[]`** (`{ apply_link, publisher, is_direct }`)—letting SCC surface **direct employer/ATS links** whenever available.
- **ToS & Upstream Risk:** OpenWebNinja Terms of Service grant commercial rights to display and use API data inside your own application (prohibiting resale as a standalone competing API/dataset). **Risk:** Upstream, JSearch scrapes Google for Jobs (not an official Google API), carrying anti-bot breakage risk and residual Google ToS / litigation exposure (see Legal Note below).
- **Cloudflare Workers Compatibility:** Plain HTTPS `GET` with `x-api-key` header; fast synchronous JSON.
- **Verdict:** **Highest data & UX quality.** Viable at **$0/mo during MVP (<200 searches/mo)** when paired with aggressive Worker caching, or **$25/mo fixed ($0.0025/search)** once live traffic grows—provided SCC accepts the $25/mo floor and upstream Google-scraping risk.

#### 10. SerpApi Google Jobs (`engine=google_jobs`)
- **Primary Sources:**
  - Google Jobs API Docs: `https://serpapi.com/google-jobs-api`
  - Pricing: `https://serpapi.com/pricing`
  - Legal / U.S. Legal Shield: `https://serpapi.com/legal`
- **Pricing & Quotas:**
  - **Free:** **$0/mo** — **250 searches/mo** (50 searches/hr).
  - **Starter:** **$25/mo** — **1,000 searches/mo** (**$0.025/search** — exceeds the <$0.01/search target).
  - **Developer:** **$75/mo** — **5,000 searches/mo** ($0.015/search).
  - **Production:** **$150/mo** — **15,000 searches/mo** ($0.010/search; first tier including U.S. Legal Shield).
  - Only successful calls consume credits; identical queries within 1 hour are cached free.
- **Fields & URLs:** Same Google Jobs coverage (`jobs_results[]`: `title`, `company_name`, `location`, `via`, `detected_extensions`, full `description`, `job_highlights`, `share_link`, and `apply_options[]` with `title` & `link`).
- **Verdict:** **Outperformed on cost by OpenWebNinja JSearch** (4×–10× higher $/search on entry paid tiers).

#### 11. Serper.dev
- **Primary Sources:**
  - Website & Pricing: `https://serper.dev`
  - Terms of Service: `https://serper.dev/terms`
- **Critical Finding:** Serper.dev **does not support a Google Jobs endpoint** (supported types are strictly Web Search, Images, News, Maps, Places, Videos, Shopping, Scholar, Patents, and Autocomplete). Free tier is 2,500 one-time trial credits; Starter pack is $50 prepaid for 50,000 credits expiring after 6 months.
- **Verdict:** **Disqualified.**

#### 12. DataForSEO Google Jobs *(Primary-Source Bonus Check)*
- **Primary Sources:**
  - Google Jobs SERP API Docs: `https://docs.dataforseo.com/v3/serp/google/jobs/overview/`
  - Pricing: `https://dataforseo.com/pricing`
- **Pricing:** True **$0/mo recurring subscription** (pay-as-you-go with **$50 minimum deposit**): **$0.0006/req** Standard Queue (~5 min turnaround) or **$0.0012/req** Priority Queue (~1 min turnaround).
- **Critical Finding:** Unlike Google Organic SERP, DataForSEO's Google Jobs endpoint **does NOT support Live synchronous mode**—it only supports asynchronous `POST /v3/serp/google/jobs/task_post` + `task_get` polling or postback webhooks.
- **Verdict:** **Disqualified for live synchronous Worker search** due to 1–5 minute async latency (only relevant if SCC later builds a background batch-ingestion pipeline).

#### Legal & Operational Risk Note on Google Jobs Scraping (December 2026)
All Google Jobs wrapper APIs (OpenWebNinja JSearch, SerpApi, DataForSEO) parse Google Search results rather than calling an official Google API. On December 19, 2025, Google sued SerpApi (*Google LLC v. SerpApi, LLC*, Case No. 4:25-cv-10826, N.D. Cal.) alleging DMCA § 1201 anti-circumvention violations around its "SearchGuard" anti-bot system. After two federal court dismissals of Google's DMCA theory (July 20 and November 9, 2026), Google filed a **voluntary dismissal *without prejudice* on December 17, 2026** ([SerpApi Case Update](https://serpapi.com/blog/)). While this is a favorable precedent for public SERP parsing, the dismissal *without prejudice* leaves future legal or technical (anti-bot/SearchGuard) disruption possible—making it risky to rely on a Google Jobs wrapper as SCC's **sole** upstream without a licensed fallback adapter.

---

### Section D: Public ATS JSON Boards (Greenhouse, Lever, Ashby)

- **Primary Sources:**
  - Greenhouse Job Board API: `https://developers.greenhouse.io/job-board.html` (`GET https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs?content=true`)
  - Lever Postings API: `https://github.com/lever/postings-api` (`GET https://api.lever.co/v0/postings/{site}?mode=json`)
  - Ashby Public Job Posting API: `https://developers.ashbyhq.com/docs/public-job-posting-api` (`GET https://api.ashbyhq.com/posting-api/job-board/{jobBoardName}?includeCompensation=true`)
- **Strengths:** Completely **$0/mo**, unauthenticated read-only JSON, **direct employer/ATS URLs** (`absolute_url`, `hostedUrl`/`applyUrl`, `jobUrl`/`applyUrl`), full HTML/plain descriptions, and rich metadata on Ashby (`workplaceType`, `isRemote`, `compensationTiers`).
- **Why They Fail Broad Everyday Colorado Coverage:**
  1. **No Statewide or Global Search Index:** Every endpoint requires a known company slug (`{board_token}` / `{site}` / `{jobBoardName}`). Building statewide search requires discovering, maintaining, and crawling hundreds/thousands of employer slugs into your own search index.
  2. **Severe Everyday-Role Blind Spot:** Greenhouse, Lever, and Ashby are overwhelmingly used by VC-backed tech/SaaS and white-collar startups. Everyday Colorado employers—grocery/retail chains, restaurants/hospitality, warehouses/3PLs, local clinics/hospitals, trades/construction, school districts, and municipalities—predominantly run on Workday, iCIMS, UKG/UltiPro, Taleo, Paycom, Paylocity, BambooHR, Indeed direct-post, or NEOGOV, none of which expose standardized unauthenticated public JSON feeds.
  3. **Cloudflare Worker Fan-Out Constraints:** Synchronously fanning out to dozens/hundreds of per-company endpoints during a live Worker request hits subrequest limits and unpredictable tail latency.
- **Verdict:** **Unsuitable as SCC's primary Colorado search backend.** Only consider as a tiny curated-employer add-on if SCC later runs an offline scheduled index.

---

## Cloudflare Workers Architecture & Implementation Recommendations

1. **Provider Adapter Pattern (Resilience First):**
   Define a single normalized `JobSearchProvider` interface in the Worker returning SCC's canonical job shape (`title`, `employer`, `location`, `workMode`, `sourceUrl`, `compensation`, `postedAt`, `description`, `attribution`, `isDirectUrl`). This isolates the UI from provider-specific schemas, ToS changes, or upstream scraping outages.
2. **Recommended Phased Rollout:**
   - **Phase 1 ($0/month fixed, zero scraping risk, shippable immediately):**
     - **USAJOBS API** (always-on federal Colorado jobs with direct official URLs).
     - **Careerjet Partner API v4** (primary $0/mo broad everyday private-sector Colorado feed; forward `CF-Connecting-IP`, `User-Agent`, and `Referer`).
     - **Adzuna API** (validate immediately on its 14-day trial and request written traffic-referral publisher approval; if approved at $0 fixed, promote alongside Careerjet for better US/Colorado recall and cleaner metadata; keep **Jooble** only as a low-volume fallback).
   - **Phase 2 (Optional UX Upgrade if Snippet-Only Descriptions / Redirect URLs Hurt Conversion):**
     - Enable **OpenWebNinja JSearch (direct)** on the **200 req/mo free tier** behind aggressive caching for MVP testing, upgrading to **$25/mo Pro ($0.0025/search)** if traction justifies the fixed floor. Keep Phase 1 providers wired as automatic fallback if Google Jobs scraping degrades.
3. **Caching & Quota Preservation on Cloudflare Workers:**
   - Normalize search keys `(provider, normalizedRole, normalizedCityOrState, radius, workMode, page)` and cache via **Cloudflare Cache API / KV** with short TTLs (15–30 minutes for publisher APIs like Careerjet/Adzuna/Jooble to comply with freshness rules; up to 60 minutes for USAJOBS and JSearch).
   - Because Colorado everyday searches cluster heavily around common queries (e.g., `"warehouse Denver CO"`, `"customer service Colorado Springs"`, `"medical assistant Aurora CO"`), a 30–60 minute edge cache cuts upstream API volume by 5×–20× while improving p95 latency and reliability.
4. **Compliance Checklist for UI Rendering:**
   - Display required provider attribution badges (`"Jobs by Adzuna"` ≥116×23px linked to `adzuna.com`, Careerjet publisher attribution, USAJOBS source label).
   - Never strip click-tracking redirect URLs on publisher APIs (Careerjet, Adzuna, Jooble); clearly label external redirect vs. direct employer links in the UI.
   - Surface USAJOBS `ApplicationCloseDate` so expired federal listings are never shown.

---

## Primary Sources Index

- **CareerOneStop API Updates:** https://www.careeronestop.org/Developers/WebAPI/api-updates.aspx
- **CareerOneStop Web API Overview:** https://www.careeronestop.org/Developers/WebAPI/web-api.aspx
- **NLx Research Hub (Data Requests & Governance):** https://nlxresearchhub.org/request-nlx-data
- **USAJOBS Developer Portal:** https://developer.usajobs.gov/
- **USAJOBS `GET /api/Search` Reference:** https://developer.usajobs.gov/API-Reference/GET-api-search
- **USAJOBS API Terms of Service:** https://developer.usajobs.gov/Guides/Terms-Of-Service
- **Connecting Colorado (CDLE):** https://www.connectingcolorado.gov
- **Colorado Dept. of Labor and Employment (CDLE / EPEWA):** https://cdle.colorado.gov
- **Colorado Open Data Portal:** https://data.colorado.gov
- **State of Colorado Job Portal (NEOGOV):** https://www.governmentjobs.com/careers/colorado
- **NEOGOV / GovernmentJobs Terms of Use:** https://www.governmentjobs.com/home/termsofuse
- **Adzuna Developer Portal Overview:** https://developer.adzuna.com/overview
- **Adzuna Search API Docs:** https://developer.adzuna.com/docs/search
- **Adzuna API Terms & Conditions:** https://developer.adzuna.com/terms-and-conditions
- **Careerjet Partner API v4:** https://www.careerjet.com/partners/api/
- **Jooble API Registration & Docs:** https://jooble.org/api/about
- **The Muse API v2:** https://www.themuse.com/developers/api/v2
- **The Muse Terms of Use:** https://www.themuse.com/terms
- **Arbeitnow Public Job Board API:** https://www.arbeitnow.com/api/job-board-api
- **Remotive Public API & Terms:** https://github.com/remotive-com/remote-jobs-api
- **Findwork Developer API:** https://findwork.dev/developers/
- **OpenWebNinja JSearch API & Pricing:** https://www.openwebninja.com/api/jsearch
- **OpenWebNinja Terms of Service:** https://www.openwebninja.com/terms
- **SerpApi Google Jobs API:** https://serpapi.com/google-jobs-api
- **SerpApi Pricing:** https://serpapi.com/pricing
- **SerpApi Legal:** https://serpapi.com/legal
- **Serper.dev & Terms:** https://serper.dev / https://serper.dev/terms
- **DataForSEO Google Jobs SERP API:** https://docs.dataforseo.com/v3/serp/google/jobs/overview/
- **DataForSEO Pricing:** https://dataforseo.com/pricing
- **Greenhouse Job Board API:** https://developers.greenhouse.io/job-board.html
- **Lever Postings API:** https://github.com/lever/postings-api
- **Ashby Public Job Posting API:** https://developers.ashbyhq.com/docs/public-job-posting-api
