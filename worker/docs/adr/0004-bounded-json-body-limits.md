# ADR-0004: Derive JSON body limits from worst-case UTF-16 escape expansion and stream-enforce them

- **Status:** Accepted
- **Date:** 2026-12-20
- **Context scope:** Worker (`worker`)

## Context

Every `/api/*` `POST` route validates a JSON body whose string fields are capped by Zod schemas in code units (`MAX_PROMPT_LENGTH` for generation requests, `REPORT_FIELD_LIMITS` for Error telemetry and User reports). Without a byte limit before `request.json()`, a hostile or broken caller could send an arbitrarily large body and force the Worker isolate to buffer it in memory before schema validation runs. Conversely, choosing an arbitrary flat byte cap—or sizing the cap for UTF-8 alone (4 bytes per character)—risks rejecting a schema-valid JSON payload with `413` whenever characters are serialized as `\uXXXX` escapes.

## Decision

**1. Derive every JSON route's Body limit from its schema's maximum string length at 6 bytes per UTF-16 code unit plus structural overhead.** `jsonBodyLimit(maxStringLength)` in `worker/lib/body.ts` computes `maxStringLength * 6 + 1024`: 6 bytes per UTF-16 code unit covers worst-case `\uXXXX` JSON escaping, and 1,024 bytes covers JSON keys and wrapper delimiters. Routes with bounded arrays of structured objects (such as `/api/summaries` with `previous` Suggestions) add the per-entry structural overhead on top of the string-length cap in `worker/router.ts`.

**2. Enforce the limit without buffering oversized bodies.** `readBoundedJson` (`worker/lib/body.ts`) checks a declared `Content-Length` header first and immediately cancels the stream and returns `413` if it exceeds the limit. When `Content-Length` is absent, chunked, or understated, `readBoundedText` (`shared/boundedText.ts`) streams the body, counts bytes as chunks arrive, cancels the reader as soon as the limit is exceeded, and returns a `413` Error envelope before JSON parsing, schema validation, or any upstream call runs.

The same `readBoundedJson` bounds Job provider answers, under a fixed cap set in [ADR-0003](0003-upstream-bounds-and-cancellation.md).

*(Note: `/api/csp-report` uses a fixed 8 KiB cap rather than `jsonBodyLimit`, as recorded in [system ADR-0003](../../docs/adr/0003-app-shell-csp.md).)*

## Consequences

- Every payload accepted by a route's Zod schema is guaranteed to pass the route's byte limit and reach schema validation (getting a `400` Error envelope for invalid shapes rather than a false `413`).
- Oversized requests are rejected in bounded memory regardless of whether `Content-Length` is present or truthful.
- The worst-case `6×` multiplier admits more raw bytes than typical ASCII JSON requires (e.g., ~301 KiB for a 50,000-code-unit prompt), which is still well within Worker isolate memory.

## Alternatives considered

- **Size the limit at 4 bytes per character (UTF-8 worst case).** Rejected: valid JSON can escape any UTF-16 code unit as `\uXXXX` (6 ASCII bytes), so a 4× cap could return `413` on a schema-valid payload.
- **One fixed global body limit (e.g. 1 MiB) across all routes.** Rejected: lets small routes like `/api/report-issue` buffer megabytes unnecessarily, or silently falls out of sync when a schema limit changes.
- **Trust `Content-Length` alone.** Rejected: chunked requests omit `Content-Length`, and a caller can understate it.

Decided in https://github.com/rymanacevedo/SCC/issues/276.
