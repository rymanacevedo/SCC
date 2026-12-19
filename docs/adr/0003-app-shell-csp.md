---
status: accepted
date: 2026-12-19
---

# ADR-0003 — Use Workers request metrics and restrict app shell resources

For [#252](https://github.com/rymanacevedo/SCC/issues/252), use
[Cloudflare Workers metrics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/)
for request volume and errors. Remove the Web Analytics beacon and leave automatic
script injection disabled. We lose browser performance measurements and visibility
into client-side navigation. A Worker request count cannot measure visits or steps
completed in the builder.

Any script executing in the page can read resume fields, drafts and the raw recovery
copy in session storage (`scc:user` and `scc:user:backup`). Allowing a script's
origin in CSP grants no isolation from that data. Removing the beacon eliminates
that access for analytics, including future changes to the vendor script.

[Turnstile](https://developers.cloudflare.com/turnstile/reference/content-security-policy/)
remains a trust decision. The app loads its script only when the Worker challenges
a suggestion request. Its loader has the same page access. Allow its host for
scripts and frames. Browser connections stay same-origin because the Worker contacts
the AI provider and GitHub. The app serves its own styles, fonts, images and export
modules. Export downloads use local blob links and need no blob script permission.

[Static headers](../../public/_headers) start in report-only mode. Framing denial
and MIME sniffing protection apply immediately. Follow the [rollout](../runbooks/csp.md)
before enforcing CSP.

Browsers can send full URLs and referrers in native reports. Send them only to
the same-origin Worker. It reads at most 8 KiB per report, logs only a fixed event
and an allowlisted directive to Workers Logs, and discards the rest. No GitHub
issue is created. Reports can be forged or lost. Reproduce violations locally
before changing the policy.
