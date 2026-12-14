<!-- SIGNPOST | 2/5: PLAN (stage 1 of 4) | single source of truth for this stage; divergence means amending this file | Prev: IMPLICIT_SPEC.md | Next: PLAN_VALIDATION.md -->
# Stage 1 — per-request probe User-Agent seam in the core fetcher
scale: medium
done means: boxes ticked with output; the three existing UA tests unchanged and green; new probe tests green; `npm run typecheck && npm test` green; the SC-12 comment/docs state the amended rule
stop and ask only if: a probe request can ever carry a UA string not built by `buildProbeUserAgent`, or the seam needs a change to `fetchWithRedirects` that alters default redirect/retry behaviour
questions: Q1 → answered: user chose B (this stage implements the seam) · Q2 → carried: confirmed assumption (PLAN_4 not-doing) · Q3 → carried: confirmed assumption (PLAN_4 not-doing)

## Overview
Add the single code path through which a request may carry `probe=<token>` in its UA; keep every other path byte-identical.

## Current State
- `USER_AGENT` and its SC-12 comment — `packages/core/src/ua.ts:2-11` [V]; stamped on EVERY attempt inside `attemptOnce` via `headers.set('user-agent', USER_AGENT)` — `core/src/fetcher.ts:163` [V]; caller UA overridden — test `fetcher-basics.test.ts:22-34`, UA regex `:19`, version sync `:36-40`; robots UA — `robots.test.ts:113-118` [V]
- Per-call options travel on `FetchCallInit extends RequestInit {timeoutMs?}` (`fetcher.ts:22-32`); `init` is spread through every redirect hop and retry (`fetchWithRedirects`/`attemptWithRetries`, `fetcher.ts:263-300`, `hopInit = stripToCrossOriginSafe(hopInit)` keeps non-header fields via `{...src, headers}` `:256-262`) [V], so a per-call field survives retries and cross-origin hops by construction.
- Unknown init fields are stripped before the transport call (`const { timeoutMs: _perCallTimeout, ...transportInit } = init`, `fetcher.ts:164-166`) [V].

## Desired End State
`FetchCallInit.probeToken?: string`; when present and valid the UA for every attempt/hop of that call is `buildProbeUserAgent(token)`; invalid token ⇒ `TypeError`-style `ConfigError`-class failure before any network; default path untouched.

## What We're NOT Doing
No config key, no CLI (Stage 3), no pass-through of 429/5xx (Stage 2), no UA for robots loading in the crawl.

## Approach
Compute the effective UA once from `init.probeToken` and use it in `attemptOnce` in place of the constant; the field is stripped before transport like `timeoutMs`.

## Design Analysis
- **Invariants → mechanism → criterion:** I1 → default branch keeps `USER_AGENT` literal when `probeToken` undefined → existing tests `fetcher-basics.test.ts:19-34,36-40` and `robots.test.ts:113-118` unchanged. I2 → `isProbeToken(t)` = `/^[A-Za-z_-]{1,64}$/` and `t !== '__usage_ai-training'` (RFC 9309 product-token charset `ALPHA/-/_` — same as #55 data test D2 — no digits, `;`, `)`, CR/LF, space; the shared preference token is not a crawler and is rejected explicitly), `buildProbeUserAgent` is the only constructor (exported from `ua.ts`, Workers-safe literal) → test P-ua-inject: tokens `a)b`, `x;y`, `a\r\nHost: evil`, `''`, 65 chars, `a1` (digit), `__usage_ai-training` all rejected, while `GPTBot`, `Claude-User`, `meta-externalagent` accepted with zero transport calls; a caller `headers: {'user-agent': 'x'}` is still overridden together with a valid token (suffix wins only via the builder). I11 → per-call field in `init` survives retries and hops → tests: probe call that gets 503,503,200 sends the probe UA on all 3 attempts; a probe call redirected cross-origin (`a.example`→`b.example`) sends the probe UA on both hops; a default call after a probe call on the same fetcher instance sends the plain UA (no state retained).
- **Failure & concurrency:** pure per-call computation, no shared state, nothing to release; invalid token fails before the SSRF/transport step.
- **Simplicity:** one exported builder + one regex; no config, no DI. Not taken: a second `createFetcher` instance for probes (duplicates SSRF/retry config); a UA header override via init headers (re-opens the SC-12 hole).
- **Blast radius:** `fetcher.ts` (all fetches), `ua.ts`, tests above; `FetchCallInit` consumers: `providers`/`audit`/`mcp` pass-through (none set the field) [R grep at implement: `grep -rn FetchCallInit packages --include=*.ts`]; `FakeFetcher` ignores unknown init fields but records `init` (`testing/fake-fetcher.ts:131`) so audit-level tests can assert `init.probeToken`.
- **Docs/contract:** `ua.ts` header comment and `fetcher.ts:8,163` comments amended to "fixed by default; an explicit per-call probe suffix is the only exception"; `SECURITY.md` gains a short "User-Agent identity" section (fixed UA, probe opt-in is CLI-flag-only, suffix format, what it is not) — verified text via a docs test is not available, manual box.
- **Interrogation:** break → anything relying on `USER_AGENT` identity in robots/providers (unchanged); riskiest step → redirect-hop survival (first test below); not taken → header override, second fetcher, config key.
- **Verification design:** pure fetcher tests with an injected `delegate` transport (`fetcher-basics.test.ts:22-34` pattern) capturing headers per attempt; no Gap: the capture-delegate observes the real stamped UA (unlike `FakeFetcher`, which does not stamp, `fake-fetcher.ts:131`).

## Phase 1: seam + tests
### Changes
- Land FIRST of the fetcher-touching stages: introduce a small `stripCallFields(init)` helper in `fetcher.ts` replacing the `const { timeoutMs: _perCallTimeout, ...transportInit } = init` destructure at `:164-166`, so stage 2 only adds a field name to it (both stages edit that line). `packages/core/src/ua.ts`: add `isProbeToken`, `buildProbeUserAgent(token)` (`lumen/<v> (+https://github.com/nitishagar/lumen; probe=<token>)`), comment amendment. `packages/core/src/fetcher.ts`: `FetchCallInit.probeToken?`, validate at top of `fetch()`, thread to `attemptOnce`, strip before transport. `packages/core/src/index.ts`: export the builder/validator. `SECURITY.md` section.
- New tests in `packages/core/src/fetcher-probe-ua.test.ts` (P-ua-* cases above).
### Success Criteria
- [x] Failing test first: `fetcher-probe-ua.test.ts` (retry 503,503,200 with probe UA on every attempt; cross-origin redirect keeps the suffix; invalid-token table; no state leak to the next call) fails before the change (field unknown) and passes after without edits.
  ✓ 15/15 failed pre-change (missing exports/field), 15/15 pass post-change unedited
- [x] Local: `npx vitest run packages/core/src/fetcher-probe-ua.test.ts packages/core/src/fetcher-basics.test.ts packages/core/src/robots.test.ts` → all pass, the three pre-existing UA tests unchanged · a miss localizes to: seam (new file) vs default path (pre-existing files)
  ✓ 50/50 green; `git diff` on the two pre-existing files empty
- [x] End-to-end: `npm run typecheck && npm test` → green
  ✓ full `npm run validate` EXIT:0 (1524 passed | 2 skipped — 1509 + 15 new — plus typecheck/lint/site build/CLI smoke), first-try green
- [x] Manual: read the amended `ua.ts`/`SECURITY.md` wording (no command observes prose)
  ✓ amended rule stated in `ua.ts` header, `fetcher.ts` header + stamp site, new SECURITY.md "User-Agent identity" section
## Testing Strategy
Hostile-token table, retry survival, hop survival, default-after-probe, version-sync test still green.
## Amendments
- AMENDED 2026-12-14 per-attempt derivation [design, internal]: validation still happens once at the top of `fetch()` (throw before any network), but `attemptOnce` re-derives the builder output per attempt from the surviving `probeToken` field instead of receiving a threaded UA string — this keeps the retry/redirect loop signatures untouched (stop-line), with identical observable behavior pinned by the P-ua tests.
## References
Research doc I1, I2, I11; `fetcher-basics.test.ts:22-34`.
