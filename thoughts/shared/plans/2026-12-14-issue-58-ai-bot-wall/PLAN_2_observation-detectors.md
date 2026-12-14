<!-- SIGNPOST | 2/5: PLAN (stage 2 of 4) | single source of truth for this stage | Prev: IMPLICIT_SPEC.md | Next: PLAN_VALIDATION.md -->
# Stage 2 — observing non-OK responses; challenge and 402/x402 detectors; crawl challenge reporting
scale: medium
done means: boxes ticked with output; default fetcher retry/throw behaviour proven unchanged; pure detectors + fixtures green; a 403/200 challenge page in the normal crawl yields a `bot-challenge` finding and no `thin-content`; `npm run validate` green
stop and ask only if: observing 429/5xx requires changing default retry behaviour for any existing caller, or a vendor marker cannot be justified from a saved fixture
questions: Q1 → carried: confirmed assumption (stage 1) · Q2 → carried: confirmed assumption · Q3 → carried: confirmed assumption

## Overview
Give the probe a way to receive 429/5xx responses intact, add pure versioned detectors, and surface challenge pages the crawl already receives.

## Current State
- Retryable = 429/5xx on GET/HEAD; `attemptWithRetries` returns non-retryables and THROWS `RetryExhaustedError` after `maxRetries` (default 2) even when `maxRetries` is 0, discarding headers/body — `core/src/fetcher.ts:211-228` (`attempt >= maxRetries` throw), `DEFAULTS` `:68-73` [V]; `maxRetries` is construction-time only [V]. `RetryAfterCapError` for Retry-After > 30 s — `fetcher.ts:184-202` [R].
- Crawl: `fetchPage` → `readBodyCapped` → `isHtmlContentType` → `loadDom`; no headers/body retained after record — `crawl/crawler.ts:225-294,333-345` [V/R agent+audit]; `SkipReason` has no challenge value — `types.ts:22-29` [V]; 429 gets one audit retry then `rate_limited` skip — `fetch-page.ts:56-67` [V]; `status-error` `<400` guard — `rules/technical.ts:32-33` [R]; `thin-content` reads only the DOM — `rules/integrity.ts:232-248` [R]; `PageContext{url,status,headers,dom,bytes,timingMs,robotsAllowed}` — `core/src/page.ts:14-18` [V].
- No challenge/x402 code anywhere [R grep]; only base64 encode helpers exist.

## Desired End State
`FetchCallInit.observeStatus?: boolean` means "single attempt": 429/5xx responses are returned as-is (no retry, no throw) AND network errors/timeouts are not retried (the per-call retry budget is 0, so the existing zero-budget path `fetcher.ts:236-240` surfaces the classified error); redirects still followed and SSRF-checked; `packages/audit/src/crawl/challenge.ts` exports `detectChallenge({status,headers,bodyPrefix}) → {vendor,marker,confidence}|null` + `CHALLENGE_MARKERS_VERSION`/`asOf`; `packages/audit/src/crawl/x402.ts` exports `decodePaymentRequired(headerValue)` and `parseCrawlerPrice(headers)`; the crawler attaches `challenge` to `PageContext`; new page rule `bot-challenge` reports it; pages with a detected challenge run only the safe-rule allow-list (no thin-content/title/h1/canonical findings).

## What We're NOT Doing
No pass-through in the crawl (429/5xx challenges keep surfacing as existing skips — spec bounding assumption), no payment, no Web Bot Auth, no change to default retry counts.

## Approach
Explicit opt-in per call for pass-through (mirrors FakeFetcher's `passStatus`, `testing/fake-fetcher.ts:169-179`); detectors are pure functions over data tables; the crawler calls the detector at the seam after `readBodyCapped` and before the `non_html` check (`crawler.ts:233-251`).

## Design Analysis
- **Invariants → mechanism → criterion:** I6 → `observeStatus` check placed before the `attempt >= maxRetries` throw in the `Response` branch (`fetcher.ts:~224`): `if (!isRetryableStatus(s) || !retryableMethod || observe) return outcome` → tests: (a) with `observeStatus` a 429 with `Retry-After`, `cf-mitigated` and a body returns once (1 transport call), (b) a 503 challenge body is readable, (c) WITHOUT the flag the same 429/503 still retries then throws `RetryExhaustedError` (default unchanged), (d) cross-origin redirect still SSRF-checked and keeps flag, (e) WITH the flag a transport timeout/network error is attempted exactly once and surfaces the classified error (`TimeoutError`), WITHOUT the flag it still retries as before; stage 1's `stripCallFields` gains the `observeStatus` name. I7 → `challenge.ts` data table `{vendor, id, test:{status?,header?,bodyRegex?}}` with `CHALLENGE_MARKERS_VERSION='2026-12-14'`; markers named in the issue (`cf-mitigated: challenge`, "Just a moment...", `challenge-platform`, Akamai/PerimeterX/HUMAN/DataDome block pages, `hcaptcha.com`, `recaptcha`, `challenges.cloudflare.com/turnstile`); fixtures saved under `packages/audit/src/testing/fixtures/challenge/*.html|json` (site-specific data stripped); tests: each fixture ⇒ expected vendor; benign pages (a normal 403 JSON, a page that merely mentions "captcha" in prose, a 200 article) ⇒ `null` (false-positive guard); body prefix capped at 64 KB so no unbounded regex input; version surfaced as warning `bot_challenge_markers:<version>`. I8 → `decodePaymentRequired`: base64 (standard and url-safe) → JSON.parse in try → require `x402Version===2` and `accepts` array of `{scheme,network,amount,asset,payTo,maxTimeoutSeconds}` → `{ok:true,value}` or `{ok:false,reason}`; header > 8 KB ⇒ `too_large`; `parseCrawlerPrice` reads `crawler-price: USD 0.01`; tests: valid, invalid base64, non-JSON, wrong version, missing `accepts`, oversize, extra fields. Crawl reporting → crawler computes `detectChallenge({status:res.status,headers:res.headers,bodyPrefix:body.text.slice(0,65536)})` once per recorded HTML page, sets `PageContext.challenge`; `bot-challenge` page rule (severity warning, category `technical`, message "page served a bot challenge to lumen (<vendor>); content was not audited", fixHint non-empty); `thin-content` returns [] when `page.challenge` is set; `status-error` unchanged.
- **Failure & concurrency:** detectors are total (no throws; regex on capped text, linear patterns only); `observeStatus` adds no retained state; per-page detection is synchronous inside the existing worker.
- **Simplicity:** data tables not code branches per vendor; no new dependency; no config.
- **Blast radius:** `FetchCallInit` (additive), `fetcher.ts` retry branch (all callers — protected by test (c)); `PageContext` type in `core/src/page.ts:14-18`: the `ChallengeDetection` interface (`{vendor:string,marker:string,confidence:'high'|'medium'}`) is DEFINED in core `page.ts` (core cannot import audit) and the audit detector returns that type; the field is optional so every `PageContext` literal compiles (`grep -rn "robotsAllowed:" packages --include=*.ts` to list constructors at implement); `crawler.ts` seam; `rule-set.ts` registry + `mcp/src/rules-catalog.ts` entry + `prompts-resources.test.ts:22` parity; `fixhint-gate.test.ts:14-40` BATTERY must trigger `bot-challenge` (add a battery page with `challenge` set) or the registry-wide test fails; `site/.../rules-reference.astro`; CHANGELOG.
- **Interrogation:** break → default retry semantics (test c), thin-content counts on existing fixtures (`rule-pack-acceptance`), catalogue parity; riskiest → fetcher branch (earliest check: tests a–e); not taken → `maxRetries:0` per call (still throws, `fetcher.ts:221-228`), passing a custom delegate, keeping bodies for every page (memory).
- **Verification design:** fetcher tests use the capture-delegate pattern; detector tests are table-driven over saved fixtures; Gap "accuracy against real CDNs" is not observable offline — recorded as residual risk and a manual box; Gap "no 402 fixtures" closed by the x402 table.

## Phase 1: fetcher pass-through
### Changes
- `core/src/fetcher.ts`: `FetchCallInit.observeStatus?`, thread through `attemptWithRetries`, strip before transport; tests in `core/src/fetcher-observe.test.ts` (a–e above).
### Success Criteria
- [x] Failing test first: `fetcher-observe.test.ts` (a),(b),(d) fail before the change; (c),(e) pass before and after (guard).
  ✓ 5 failed pre-change (a, b, d, e-observe, strip), 2 guards passed pre and post; all 7 pass unedited post-change
- [x] Local: `npx vitest run packages/core/src/fetcher-observe.test.ts packages/core/src/fetcher-basics.test.ts` → pass · a miss localizes to: retry branch vs default behaviour
  ✓ 15/15 green
- [x] End-to-end: `npm run typecheck && npm test` → green
  ✓ covered by the stage-close `npm run validate` EXIT:0 (1563 passed | 2 skipped, incl. typecheck/lint/site build/CLI smoke)
## Phase 2: detectors
### Changes
- `audit/src/crawl/challenge.ts`, `audit/src/crawl/x402.ts` + fixtures dir + tests `challenge.test.ts`, `x402.test.ts`.
### Success Criteria
- [x] Failing test first: both test files fail before the modules exist, pass after without edits.
  ✓ 2 failed suites pre-modules (missing `./challenge.js`, `./x402.js`); 27/27 pass unedited post-change
- [x] Local: `npx vitest run packages/audit/src/crawl/challenge.test.ts packages/audit/src/crawl/x402.test.ts` → pass incl. false-positive guards · a miss localizes to: marker table vs decoder
  ✓ 27/27 green (16 challenge incl. 4 FP guards + cap test, 11 x402)
- [x] End-to-end: `npm test` → green
  ✓ covered by the stage-close `npm run validate` EXIT:0 (1563 passed | 2 skipped)
- [x] Manual: each marker's justification (vendor doc or saved real response) listed in the fixture README; no command observes provenance.
  ✓ `testing/fixtures/challenge/README.md` justifies all 10 markers + header precedence + status-gating rationale
## Phase 3: crawl reporting
Order: after stage 1 (shared `stripCallFields` edit in `fetcher.ts`).
### Changes
- `core/src/page.ts` (`PageContext.challenge?`), `crawler.ts` detector call at `~233-251`, rule `bot-challenge` (`rules/technical.ts` or new file) + registry/catalogue/battery/docs, challenge pages run ONLY an allow-list of page rules (`CHALLENGE_SAFE_RULES = ['bot-challenge','status-error','response-latency']`, filtered in `crawler.ts` `runRules` at `:169-182` when `ctx.challenge` is set) so title/h1/canonical/thin-content/etc. never fire on a challenge body; warning `bot_challenge_markers:<version>` in `run.ts`.
### Success Criteria
- [x] Failing test first: `rule-pack-acceptance.test.ts` case — seed returns 403 Cloudflare challenge HTML: the page's issue rule ids are a subset of `{bot-challenge,status-error,response-latency}` and include `bot-challenge`; a 200 challenge body likewise; a normal thin page still yields `thin-content` (guard); fails before. New `rules/bot-challenge.test.ts` covers the rule alone.
  ✓ bot-challenge.test.ts failed pre-module; 2 acceptance cases failed pre-change, guard passed; all pass unedited post-change (subset scoped to page-rule ids — site rules still attribute to the seed row)
- [x] Local: `npx vitest run packages/audit/src/rules/bot-challenge.test.ts packages/audit/src/rule-pack-acceptance.test.ts packages/audit/src/fixhint-gate.test.ts packages/mcp/src/prompts-resources.test.ts` → pass · a miss localizes to: crawler seam vs rule vs catalogue
  ✓ 65/65 green (catalog entry + battery page added for the 2 predicted parity failures)
- [x] End-to-end: `npm run validate` → green
  ✓ EXIT:0 — 1563 passed | 2 skipped; ripples fixed along the way (counts 38→39 in README/CHANGELOG/docs/render/SARIF, robots exact-warnings filter extended, MCP catalog + fixhint battery)
## Testing Strategy
Fetcher default-unchanged guard (c); hostile bodies (huge prefix, binary) to detectors; a 200 challenge body; false-positive pages.
## Amendments
- AMENDED 2026-12-14 conditional markers warning [design, internal]: `bot_challenge_markers:<version>` is pushed only when `bot-challenge` is in `ruleSet.effectiveSeverity` (same conditional pattern as `schema_required_props_version` / `ai_user_agents_*`), so `--only` runs carry only the provenance of rules that ran.
- AMENDED 2026-12-14 acceptance subset scoped to page rules [design, internal]: the subset assertion filters seed-row issues to `kind === 'page'` registry ids, since site rules (llms-txt, ai-policy, …) still attribute to the seed row; the allow-list governs page rules only, which is the plan's intent.
## References
Research I6–I8; `fetcher.ts:211-228`; `crawler.ts:233-251`.
