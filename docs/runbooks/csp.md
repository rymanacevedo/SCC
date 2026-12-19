# App shell CSP rollout

## 1. Deploy report-only

Keep Web Analytics auto-injection off. Build and confirm that
`cmp public/_headers dist/client/_headers` succeeds. Deploy through the usual
release process. Check the deployed origin after **each** rollout stage.

```sh
origin=https://scc.ryan-avocado-6a07yrtc.workers.dev
for path in / /summary /resume; do
  curl -fsS -D - -o /dev/null -H 'Accept: text/html' -H 'Sec-Fetch-Mode: navigate' "$origin$path"
done
```

Expect HTTP 200, HTML, one CSP matching [the deployed revision](../../public/_headers),
`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and
`Referrer-Policy: strict-origin`. Initially the header name must be
`Content-Security-Policy-Report-Only`. Check the Network panel for the same
headers on a hard reload. Confirm no Cloudflare Insights script or RUM request.

## 2. Check browser behavior and real traffic

Use a clean browser profile and synthetic resume. Repeat these checks in an
enforcing preview and after promotion.

- Start a fresh resume. Verify the Turnstile frame appears when challenged,
  verification completes and experience, skills and summary suggestions load.
- Open Preview, download PDF and DOCX, and open both files.
- On a preview with a test issue sink, submit a user report. Set
  `sessionStorage.setItem('scc:user', 'invalid')` in the disposable tab and reload
  to trigger storage error telemetry. Check successful POSTs to
  `/api/report-issue` and `/api/errors`. Avoid generating production issues.
- Check Workers & Pages → scc → Metrics for request activity during the API checks.
- In a preview console, run
  `document.head.append(Object.assign(document.createElement('script'), {text: 'window.cspProbe = true'}))`.
  Expect a policy diagnostic and a 204 POST to `/api/csp-report`. In a new tab
  `window.cspProbe` becomes true in report-only mode and stays undefined under
  enforcement. Confirm a `csp_violation` event in Workers Logs.

Review production Workers Logs for `csp_violation` grouped by directive over
representative traffic. Check rejected report responses too. Investigate unexpected
events in DevTools and repeat validation after any policy change. Record the
deployment revision, observed headers, review interval and smoke results in #252.
Omit URLs containing user data and report bodies.

## 3. Enforce in a second release

Once the flows pass and app violations are resolved, rename only
`Content-Security-Policy-Report-Only` to `Content-Security-Policy` in
`public/_headers`. Keep reporting enabled. Verify on a preview, deploy and
repeat the production checks above. If a required flow breaks, restore the
report-only revision and reproduce the violation before retrying.
