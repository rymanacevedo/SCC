# Free API judges for Job Match and Skills

Checked December 23, 2026 against provider documentation. These are options for synchronous evaluation calls. No live requests or judge quality comparisons were run.

## Gemini Developer API

**Evaluate Helium first if free quota permits.** For 30 calls at 3,500 uncached input and 500 billed output tokens each, [Gemini Helium](https://ai.google.dev/gemini-api/docs/pricing#gemini-helium) costs $0.270 at standard paid rates ($1.50 input and $7.50 output per million tokens), compared with $0.069 for [3.5 Flash-Lite](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.5-flash-lite). Both include thinking in billed output.

- **Use `gemini-3.5-flash-lite` as the lower-cost comparison.** Google lists it as [stable with structured outputs](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite). Standard text input and output are free on that tier. Paid pricing is $0.30 per million input tokens and $2.50 per million output tokens, including thinking. Google lists free-tier content as eligible for product improvement, so use synthetic fixtures. [Google pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.5-flash-lite)
- **Remove the duplicate route.** Since December 1, 2026, deprecated `gemini-2.5-flash` routes to `gemini-3.5-flash-lite` at the latter's rates. The [runner's ID comparison](../../evals/job-match-run.ts) could allow self-judging under different names. Retire the alias from the [roster](../../evals/roster.ts) and resolve aliases before checking model identity. [Google change log](https://ai.google.dev/gemini-api/docs/changelog) The separate `gemini-2.5-flash-lite` remains active with no announced shutdown, but access requires prior Gemini 2.5 usage. [Google lifecycle schedule](https://ai.google.dev/gemini-api/docs/deprecations#gemini-2.5-flash-models)
- **Also test [stable `gemini-3.8-flash`](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash) on the same rubric.** It supports structured output and [free standard input and output](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.8-flash). Prefer it if the available quota covers a run and it agrees more closely with human reviewers.
- **Shorter-lived alternative.** `gemini-3.1-flash-lite` also has free standard text input and output. Paid rates are $0.25 and $1.50 per million tokens respectively. Google lists May 7, 2027 as its earliest shutdown and recommends 3.5 Flash-Lite. [Pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.1-flash-lite) and [lifecycle](https://ai.google.dev/gemini-api/docs/deprecations#gemini-3-models)
- Check the project's [active limits in AI Studio](https://aistudio.google.com/rate-limit) before sizing a run. [Google's limits](https://ai.google.dev/gemini-api/docs/rate-limits) vary by tier and account status, and capacity can fluctuate.

## GroqCloud

- **Try `openai/gpt-oss-120b` as a second model family.** Keep `openai/gpt-oss-20b` as an alternative. Groq lists both as [production models](https://console.groq.com/docs/models). Both support [strict JSON Schema](https://console.groq.com/docs/structured-outputs) with every field required and `additionalProperties: false` on every object. Validate scores and evidence separately.
- Groq's [Free Plan limits](https://console.groq.com/docs/rate-limits) list the same ceilings for each model, shared across the organization. Allow 10 requests per minute, 100 per day, 8,000 tokens per minute and 200,000 per day. At 4,000 counted tokens per call, plan for at most two calls per minute and 50 per day before retries or other traffic. Check the [organization's limits](https://console.groq.com/settings/organization/limits) before scheduling both suites.

## Cloudflare Workers AI

Cloudflare also [hosts GPT-OSS 120B](https://developers.cloudflare.com/workers-ai/models/gpt-oss-120b/) as `@cf/openai/gpt-oss-120b`. The [daily free allocation](https://developers.cloudflare.com/workers-ai/platform/pricing/) is 10,000 neurons. At 31,818 neurons per million input tokens and 68,182 per million output tokens, an illustrative 3,500 input and 500 output tokens per call would use about 4,364 neurons for 30 calls or 8,727 for 60. Other usage and reasoning tokens can exhaust that margin. Workers Paid bills overages. Verify the exact [JSON schema](https://developers.cloudflare.com/workers-ai/features/json-mode/) before adopting this route. Switching hosts for the same model adds capacity without providing an independent opinion.

## Recommendation for SCC

Use a Free tier Gemini key for synthetic data only. Follow [Google's restrictions on unpaid inputs](https://ai.google.dev/gemini-api/terms). The [entry point](../../evals/run.eval.ts) already accepts a Gemini judge by ID through `--judge`. Groq and Cloudflare would need provider wiring. Keep the judge fixed within each comparison and resume after throttling. Leave incomplete runs inconclusive and require explicit opt-in for paid calls. Free judging still leaves generation costs.

| Workload | Judge calls before retries |
| --- | ---: |
| [Job Match](../../evals/job-match.md), 15 fixtures twice | 30 if all generations succeed |
| [Skills #267](../../evals/skills.md), 15 fixtures twice per version | 30 baseline + 30 candidate + one per changed candidate sample |
| Both suites | 90–120 |

For Skills, retain separate raw and displayed records. Reuse a successful judgement within a sample when the serialized inputs match exactly, including label order, history, rubric, schema and judge settings. Compare values across arrays. Do not rely on JavaScript reference equality or replacement counts. Preserve independent repeats and run all displayed checks. This saves 30–60 calls versus judging all 120 Skills records independently.

Before choosing a default, compare Helium and 3.5 Flash-Lite on identical saved samples with human scores, including prompt injection, license mismatch and the janitor. Inspect missed unsupported claims and disagreements around pass thresholds. Record actual token usage, retries and schema failures. The [Job Match judge](../../evals/job-match-run.ts) allows 16,000 output tokens and two retries, so budget from observed usage. At the same illustrative 3,500 input and 500 billed output tokens, 30 paid 3.5 Flash-Lite calls cost $0.069. Keep published rates separate from actual free usage and the generator cost bar.
