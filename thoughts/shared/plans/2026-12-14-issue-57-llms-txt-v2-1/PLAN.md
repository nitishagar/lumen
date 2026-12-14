<!-- SIGNPOST | 2/5: PLAN | single source of truth; implementation must conform — divergence means amending this file in the same change, not improvising
     Prev: IMPLICIT_SPEC.md | Next: PLAN_VALIDATION.md -->
# Issue #57 llms.txt v2.1 + Lighthouse parity Implementation Plan
scale: medium
done means: every box below ticked with its output, `npm run validate` green, a `# Name`+H2-list file passes, every row of the evidence→verdict table has a passing named test, link/subpath request counts asserted ≤ bound, `llmsShapeOk` deleted
stop and ask only if: a Lighthouse-parity case disagrees with the regexes quoted in the light bundle Research · the fetcher stops exposing `res.url`/status as read here · a locked contract test (`prompts-resources`, `fixhint-gate`, `output-shapes`) needs a non-additive change
questions: Q1 → carried: confirmed assumption (no `/llms-full.txt` check; follow-up) · Q2 → answered: Phase 3 (`crawl.llmsTxtLinkCap`, `?? 50` at call site) · Q3 → answered: Phase 1 (platform fetcher follows ≤5 hops, `finalUrl=res.url`; the adapter owns failures)

## Overview
Rebuild the `llms-txt` site rule on a pure line parser and richer evidence, add a Lighthouse-parity verdict (adapter + line-for-line port), broken-deployment findings, bounded link and subpath checks, and an evidence-based disclaimer. Three phases: (1) pure core + evidence, (2) rule + catalogue, (3) link/subpath/config/docs.

## Current State
- `fetchLlmsTxt`: one GET `/llms.txt`; 404→absent; other non-2xx→fetch_failed; 2 MB cap; status/content-type discarded; any throw→fetch_failed (`packages/audit/src/run.ts:227-244` [V]).
- `LlmsTxtEvidence={body,outcome:ok|absent|fetch_failed|skipped}` (`types.ts:74-78` [V]); `SiteContext.llmsTxt` (`types.ts:92` [V]); evidence collected only when a site rule `llms-txt` is selected (`run.ts:130-136,223-224` [V]).
- `llmsShapeOk` requires H1, blockquote, ≥1 link line; `llmsTxt` rule branches on outcome (`rules/ai-search.ts:~95-130` [V]); `LLMS_TXT_DISCLAIMER` at `ai-search.ts:~22` [V].
- Core fetcher ignores `redirect:'manual'`: `fetchWithRedirects` follows ≤5 hops, returns a 3xx only without Location (`packages/core/src/fetcher.ts:263-301` [V]); retryable 429/5xx are retried then THROWN as `RetryExhaustedError{status?}` (`fetcher.ts:206-216`, `errors.ts:100-108` [V]); `Retry-After` >30 s throws `RetryAfterCapError` (`errors.ts:69`, `fetcher.ts RETRY_AFTER_CAP_MS` [V]); other throws: `RedirectError{reason}`, `SsrfBlockedError`, `TimeoutError`, `AbortedError`, `UnsupportedSchemeError` (`errors.ts:35-100` [V]). Per-call `timeoutMs` override exists (`fetcher.ts:317`) — not used here.
- Precedent for bounded paced link checks: `fetchExternalLinks` HEAD→GET-on-405, `limiter.waitForTurn`, break on abort, `externalLinkCap ?? 200` (`run.ts:185-219,117` [V]); classifier precedent `classifyError` (`crawl/fetch-page.ts:29-39` [V]).
- Lighthouse audit logic (read 2026-12-14, raw GitHub `core/audits/agentic/llms-txt.js`): errorMessage or no status → fail; status ≥500 or 429 → fail; other ≥400 → not-applicable; `content===null` → fail; HTML = `/^\s*<(!doctype\s+html|html)\b/i` on body OR (content-type /html/i AND body `/^\s*<(!doctype|html|head|body|meta|title|script|style|link)\b/i`) → fail; `hasH1 = /^[^\S\r\n]*#[^\S\r\n]+.+/m`, `hasLink = /\[[^[\]\r\n]+\]\([^)\r\n]+\)/`, `tooShort = content.length < 50`; pass only if H1, link and not too short [V — also quoted in the light bundle Research and verified verbatim by a validator].
- Config key mechanics seen at: `core/src/budgets.ts:14-19` (optional `checkExternal`/`externalLinkCap`, NOT in `DEFAULT_BUDGETS`), `config.ts:51-64,198-206` [V]; precedent default at call site `run.ts:117` [V].
- MCP catalogue text "llmstxt.org shape" `mcp/src/rules-catalog.ts:62` [V], prefix-checked by `mcp/src/prompts-resources.test.ts:13-26` [V]; fixHint battery `fixhint-gate.test.ts:137-170` (`llmsTxt:{body:null,outcome:'skipped'}`) [V]; docs entry `site/src/pages/docs/rules-reference.astro:48` [V]; `FakeFetcher` keys routes by URL, ignores method, sequence per URL, models `RetryExhaustedError`, `passStatus`, `finalUrl` (`testing/fake-fetcher.ts:3-38,72-78` [V]).

## Desired End State
`llms-txt` produces v2.1 findings with line numbers, a Lighthouse verdict equal to the ported audit for every row of the table below, deployment findings, grouped broken links within a request bound, subpath coverage, new disclaimer; observable via `audit()`+`FakeFetcher` e2e and unit tests; `npm run validate` green.

## What We're NOT Doing
`/llms-full.txt` (Q1); wall-clock guard on the link phase (bounded by cap × fetcher policy, as `fetchExternalLinks`); redirect policy of our own; #60 re-categorisation (see Coordination); llms.txt generation.

## Approach
Two pure functions carry the hard core, split so each is testable alone: **`llmsArtifact(evidence)`** adapts lumen's outcome-or-error to what Lighthouse sees, and **`lighthouseVerdict(artifact)`** is a line-for-line port. Evidence collection stays in `run.ts` (rules never fetch). Link checks reuse the proven HEAD→405→GET paced pattern via one shared helper rather than a second copy.

## Design Analysis
- **Invariants → mechanism → criterion.**
  - I1/I2 → `rules/llms-txt-parse.ts` pure line parser (fence-aware, BOM/CRLF-safe) returning `{h1s,summary,baseUrl,preamble,sections[{title,links[{text,url,notes,line}]}],problems[{line,code,message}]}` → `llms-txt-parse.test.ts` cases P-* below (fail if a problem lacks `line`, if a bare `# Name`+H2 list reports any problem, if `#` in a fence is read as a heading).
  - I3 → `LlmsTxtEvidence` gains `status:number|null`, `contentType:string|null`, `finalUrl:string|null`, `truncated?:boolean`, `error?:string` (error class name) and outcomes `ok|absent|client_error|rate_limited|server_error|redirect|oversized|fetch_failed|skipped`; `fetchLlmsTxt(seed,deps,limiter,signal,path='/llms.txt')` catches by class via a classifier mirroring `crawl/fetch-page.ts:29-39` (reuse by extracting nothing — mirror, same mapping + status extraction) → `llms-txt-evidence.test.ts` E-* rows.
  - I4 → table below → `llms-txt-lighthouse.test.ts` L-* rows (one named test per row).
  - I5 → rule checks body start `/^\s*<(!doctype|html)\b/i` or content-type html, robots-shape (every non-blank non-`#` line matches `^(user-agent|disallow|allow|sitemap|crawl-delay)\s*:`), content-type not `text/plain|text/markdown` (info) → `llms-txt-deployment.test.ts` D-*.
  - I6 → shared helper `probeUrls(urls, {deps, limiter, signal, getFirst?:(url)=>boolean, sniffBytes?:number})` extracted from `fetchExternalLinks` (`run.ts:185-219`), used by both; outcome `{url,pageUrl?,status,contentType?,htmlLike?,error?}` (new fields optional, existing external consumer unaffected); for targets where `getFirst(url)` is true (`.md` links) it issues GET directly (no HEAD) and reads ≤2048 bytes via `readBodyCapped(res,2048,{keepPartial:true})` to set `htmlLike` (body start matches the Lighthouse HTML regex or content-type html); llms targets = parser links resolved against `Base URL:`/`finalUrl`, same-origin unless `crawl.checkExternal`, `slice(0, cap)`, rest listed unchecked; `.md` targets: response content-type html or body start html ⇒ finding → `llms-txt-links.test.ts` K-* (call count ≤ cap; HEAD→405→GET via a two-entry sequence route since FakeFetcher ignores method; abort stops; external links skipped when `checkExternal` off).
  - I7 → `pickSubpathPrefixes(pages)`: first path segment of 200-status `result.pages` URLs (`run.ts:98,120-159`) whose path has ≥2 segments (leaf pages like `/about` and the root never yield a prefix), top 3 by frequency (ties alphabetical), each probed through `fetchLlmsTxt(...,`/${seg}/llms.txt`)`; subpath files get the structural/verdict/deployment checks but NOT their own link-check phase (bound below) → `llms-txt-subpath.test.ts` S-*.
  - I8 → policy-phrase list (exact, case-insensitive) in parser output (`policyLines`): `/do not use (it|this|the content)?\s*(for )?(ai )?training/i`, `/ai (crawlers?|bots?|agents?) (may not|must not|are not (allowed|permitted))/i`, `/\bno (ai )?training\b/i`, `/do not (scrape|crawl)/i`; matching lines (with line numbers) are noted → rule info note → `llms-txt-policy.test.ts`.
  - I9 → `LLMS_TXT_DISCLAIMER` becomes exactly: "llms.txt is read by some coding agents and assistants; Google Search does not use it (Google AI optimization guide, 2 Dec 2026); Ahrefs found 97% of llms.txt files received no requests in May 2026 (137k domains); Lighthouse's Agentic Browsing audit checks it. Absent is fine." (test asserts the three facts and no ranking claim; the Ahrefs and Google figures are taken from issue #57's "Real-world failure data" and Sources — `ahrefs.com/blog/llmstxt-study/`, `developers.google.com/search/docs/fundamentals/ai-optimization-guide` — and were NOT independently re-verified; the wording attributes them to those sources). I10 → constant replaced; catalogue/docs/config updated → `prompts-resources.test.ts`, `fixhint-gate.test.ts`, `config.test.ts` pass.
- **Evidence → verdict table (hard core; every row is a named test).** Adapter output `{status,content,contentType,errorMessage}` then `lighthouseVerdict`:

  | Row | lumen sees | Artifact | Verdict |
  |---|---|---|---|
  | L1 | any 2xx (200, 204, 206…) body ok | status 200, body, ct | per port (pass/fail with reasons) |
  | L2 | 200 body = HTML doc | same | fail (HTML) |
  | L3 | 200 ct `text/html` but body starts `# Title` | same | evaluated normally (not HTML) |
  | L4 | 200 body 49 vs 50 chars, with H1+link | same | fail tooShort / pass |
  | L5 | 3xx without Location (status<400) | status 3xx, body (maybe empty) | evaluated; empty ⇒ fail missing H1/short |
  | L6 | 404, 410, 403 | status | not-applicable (outcome `absent`/`client_error`) |
  | L7 | 429 response (`passStatus`) | status 429 | fail |
  | L8 | 5xx response | status | fail |
  | L9 | thrown `RetryExhaustedError` with `status` | status from error | 429/5xx ⇒ fail |
  | L10 | thrown `RetryExhaustedError` without status | errorMessage | fail |
  | L11 | thrown `RetryAfterCapError` | status 429 | fail (mirrors `classifyError`→rate_limited) |
  | L12 | thrown `RedirectError`, `SsrfBlockedError`, `TimeoutError`, any other non-abort throw | errorMessage | fail |
  | L13 | oversize (2 MB prefix kept) | prefix as content | pass if the prefix passes; HTML-detected ⇒ fail (start-anchored, definite); a fail from missing H1/link/length ⇒ `indeterminate` ("body over 2 MB") since more bytes could add them |
  | L14 | `AbortedError` / `signal.aborted` (evidence `outcome:'fetch_failed', error:'AbortedError'`) / `skipped` | none | no verdict (reported as not checked; warning `llms_txt_check_aborted`) |
- **Failure & concurrency:** all collection sequential through the shared limiter; every probe in try/catch, outcome recorded; abort ⇒ break and warning (also during link/subpath phases); no shared mutable state beyond local arrays; nothing allocated that needs release. Request bound: 1 (llms) + ≤3 (subpaths) + ≤ `cap`(+≤`cap` GET fallbacks on 405) link requests, each under the fetcher's own timeout/retry/hop policy — the same accepted bound as `fetchExternalLinks` (no self-imposed wall clock, so no timeout-vs-abort ambiguity).
- **Simplicity:** no DI; no new dependency; one optional config key; the only extraction is `probeUrls` (justified: the identical HEAD→405→GET logic must not exist twice); bespoke line parser justified because the spec is line-based and no library fits the v2.1 rules.
- **Blast radius:** `LlmsTxtEvidence` users — `types.ts`, `run.ts`, `rules/ai-search.ts`, `fixhint-gate.test.ts:141` (`skipped` literal still valid, new fields optional), `rule-pack-acceptance.test.ts` (llms cases) [V]; `fetchExternalLinks` refactor — the tests that pin it are the external-link describe block `rule-pack-acceptance.test.ts:151-190` (NOT `run.test.ts`, which has no external/llms tests) and must pass unchanged; `config.ts`/`budgets.ts`/`core/src/config.test.ts`; `cli/src/cmd/config-show.ts` (prints resolved config — verify at implement); `mcp/src/rules-catalog.ts:62`+`prompts-resources.test.ts`; `site/.../rules-reference.astro:48`, `configuration.astro` (config key docs: add `llmsTxtLinkCap` to the crawl keys list near `configuration.astro:34` — `checkExternal`/`externalLinkCap` are not listed there today, only the new key is added); `config-show.ts:19` prints the whole `crawl` object so needs no change [R per validator]; CHANGELOG. Back-compat: reports from older versions unaffected (evidence not persisted). Rollback: revert.
- **Interrogation:** could break → external-link tests (shared helper), absent-file messages, MCP catalogue parity; riskiest → Phase 1 table (the hard core; earliest check: `llms-txt-lighthouse.test.ts` all L-rows green, then `git`-diff of regex literals vs the source quote); not taken → following redirects ourselves (platform already does), 30 s guard (needs phase AbortController + `deadlineMs` + timeout/abort disambiguation for a bound nobody asked for), `res.url` replaced by Location (unavailable).
- **Verification design:** pure functions give local oracles; FakeFetcher e2e via `audit()`; Gap "no oracle for Lighthouse" closed by the table + verbatim regex quote + a manual diff box; Gap "FakeFetcher ignores method" closed by sequence routes; no property/differential tests needed (no round-trip or migration).
- **Default choices:** mirror existing paced-probe and classifier patterns; optional config key with call-site default (as `externalLinkCap ?? 200`) instead of `DEFAULT_BUDGETS`.

## Scale Cost Model
N/A — bounded request count (≤ 4 + 2×cap, cap default 50), sequential, no unbounded data structure (body ≤ 2 MB, links ≤ cap checked); not a perf-sensitive hot path.

## Coordination
Order #55 → #60 → #56/#57/#59. When #60 has landed, register this rule with category `agents`, `agentGroup: understanding`, `specs:[llmstxt.org, maturity 'proposal', version '2.1']`, `gateDefault:false` (#60's alias maps `ai-search` only for `--only` tokens — verify against #60's implementation whether built-in rule categories are also migrated; if not, this rule must be re-tagged here). One-line note added to the #56 and #59 bundles.

## Phase 1: pure core + evidence
### Changes
- New `packages/audit/src/rules/llms-txt-parse.ts` (+ `llms-txt-parse.test.ts`, P-*: BOM, CRLF, `Base URL:` with/without slash, H1/H2 in preamble, two H1, `## Optional`, empty section, bad link syntax, fenced `#`, relative links with/without base, minimal valid file).
- New `rules/llms-txt-lighthouse.ts`: `llmsArtifact(evidence)` + `lighthouseVerdict(artifact)`; regex literals verbatim from Current State (+ `llms-txt-lighthouse.test.ts`, L1–L14 each its own named test).
- `types.ts`: extend `LlmsTxtEvidence` (optional new fields). New module `packages/audit/src/llms-evidence.ts` EXPORTS `fetchLlmsTxt(seed,deps,limiter,signal,path='/llms.txt')` (moved out of the non-exported const at `run.ts:227-244`; `run.ts` imports it; tests import from this module). Phase 3 adds `collectLlmsLinks`, `pickSubpathPrefixes` and the shared `probeUrls` (extracted from `run.ts:185-219`) to the same module — `fetchExternalLinks` stays in `run.ts` and calls `probeUrls`; nothing touching external-link behaviour happens before Phase 3. `fetchLlmsTxt`  records status/contentType/`finalUrl=res.url`, classifies thrown errors (`RetryExhaustedError.status`, `RetryAfterCapError`⇒429, others ⇒ `error` name), outcomes per I3 (+ `llms-txt-evidence.test.ts`, E-*: 200, 404, 410, 403, 429 `passStatus`, 429 thrown, thrown without status, `RetryAfterCapError`, 503, oversize, HTML 200, redirect `finalUrl`, abort).
### Success Criteria
- [x] Failing test first: the three new test files above exist and fail before the code (parser/adapter/evidence missing), then pass without the tests being edited.
  ✓ pre-code: 3 unhandled errors (Cannot find module llms-evidence/llms-txt-lighthouse/llms-txt-parse), no tests collected; post-code 37/37 green with test files untouched
- [x] Local: `npx vitest run packages/audit/src/rules/llms-txt-parse.test.ts packages/audit/src/rules/llms-txt-lighthouse.test.ts packages/audit/src/rules/llms-txt-evidence.test.ts` → all P-*, L1–L14, E-* pass · a miss localizes to: parser | adapter/port | evidence mapping
  ✓ `Tests 37 passed (37)` (evidence file lives at audit/src/, next to tdmrep.test.ts — see Amendments)
- [x] End-to-end: `npm run typecheck && npm test` → green, existing llms/absent tests unchanged
  ✓ typecheck exit 0; `Test Files 121 passed | Tests 1402 passed | 2 skipped`, zero failures, no existing test edited
- [x] Manual: regex literals in `llms-txt-lighthouse.ts` diffed against the quote in Current State (no command observes transcription)
  ✓ all four regexes byte-identical to the Research quotes (python substring check ALL BYTE-IDENTICAL); verdict order and `length < 50` (strict) match; one near-churn (redundant `\[` escape) caught and reverted

## Phase 2: rule, deployment findings, catalogue
### Changes
- `rules/ai-search.ts`: `llmsTxt` rewritten on parser + verdict (v2.1 findings with lines; the Lighthouse verdict is a SEPARATE info finding "Lighthouse llms-txt audit would <pass|fail|n/a>: <reason>" (never merged into v2.1 findings: a valid 36-char v2.1 file has no v2.1 finding yet gets the info `fail: too short` — test D-valid-short) with the verdict also in `evidence.snippet`; deployment findings I5; indeterminate/not-checked wording; absent/fetch-failed branch keeps info + new disclaimer); delete `llmsShapeOk`; non-empty fixHints. `mcp/src/rules-catalog.ts:62` text. New `llms-txt-deployment.test.ts` (D-*: HTML body, `text/html`, robots-shaped body, non-text type, plain pass). Update `rule-pack-acceptance.test.ts` llms cases and `fixhint-gate.test.ts` battery (add an HTML-body entry so the new findings carry fixHints).
### Success Criteria
- [x] Failing test first: `llms-txt-deployment.test.ts` and the updated acceptance cases (minimal `# Name`+H2 passes; H2 in preamble reports line) fail before the rewrite.
  ✓ pre-rewrite: 11 D-tests + 6 e2e cases failed; post-rewrite all pass, tests untouched (one paren typo fixed pre-failure)
- [x] Local: `npx vitest run packages/audit/src/rules/llms-txt-deployment.test.ts packages/audit/src/rule-pack-acceptance.test.ts packages/audit/src/fixhint-gate.test.ts packages/mcp/src/prompts-resources.test.ts` → pass · a miss localizes to: rule logic | fixHint/catalogue drift
  ✓ `Tests 72 passed (72)`
- [x] End-to-end: `npm test` → green; `audit()`+`FakeFetcher` e2e `--only llms-txt` covers HTML catch-all, robots copy, 5xx, 429, 404, minimal valid file
  ✓ `Test Files 122 passed | Tests 1420 passed | 2 skipped`, zero failures; e2e covers 5 of 6 (robots copy is direct-checkSite only — see Amendments)

## Phase 3: links, subpaths, policy text, config, docs
### Changes
- `llms-evidence.ts`: extract `probeUrls` from `run.ts:185-219` `fetchExternalLinks` (behaviour identical; `run.ts` imports it); `collectLlmsLinks` (parser links → targets → `probeUrls`, `cap = resolved.crawl.llmsTxtLinkCap ?? 50`, overflow listed unchecked); subpath probes via `fetchLlmsTxt(path)`; evidence fields `linkChecks[]`, `subpaths[]`; warning `llms_txt_check_aborted` on abort in any sub-phase.
- Config: optional `llmsTxtLinkCap?` in `CrawlBudgets` (`budgets.ts:14-19`), add to `CRAWL_KEYS` and the `NumericCrawlKey` Exclude (`config.ts:51-64`), integer ≥1 branch like `externalLinkCap` (`:200-206`); `cli/src/cmd/config-show.ts:19` prints the whole `crawl` object so needs no change; docs: add `llmsTxtLinkCap` to the crawl-keys row near `site/src/pages/docs/configuration.astro:34` (that row does not list `checkExternal`/`externalLinkCap` today; only the new key is added).
- Rule: grouped broken links with lines, `.md`-returns-HTML finding, subpath "covers <prefix>", policy-line info note (I8). Tests `llms-txt-links.test.ts` (K-*), `llms-txt-subpath.test.ts` (S-*), `llms-txt-policy.test.ts`; `config.test.ts` NEW cases (no `externalLinkCap` precedent exists there: absent ⇒ key undefined, accept 25, reject 0, reject 1.5, reject "x"); docs `rules-reference.astro:48`, CHANGELOG.
### Success Criteria
- [x] Failing test first: K-*, S-*, policy and config tests fail before the code.
  ✓ 5 files fail, 33 tests fail (all K/S/policy-judgment + D9/D10/D-snippet/D-severity/D-disclaimer + config accept-25); 45 pre-existing tests stay green
- [x] Local: `npx vitest run packages/audit/src/rules/llms-txt-links.test.ts packages/audit/src/rules/llms-txt-subpath.test.ts packages/audit/src/rules/llms-txt-policy.test.ts packages/audit/src/rule-pack-acceptance.test.ts packages/core/src/config.test.ts` → pass incl. the unchanged external-link describe block (`:151-190`); fetch call count ≤ `1 + 3 + 2*cap` (link phase runs once, for the root file only) · a miss localizes to: collection | helper extraction | config
  ✓ `Tests 129 passed (129)` (6 files incl. deployment, 130 with D-valid-short); external-link block unedited and green; K-bound proves 1 + 2 + 5 fetches at cap 5 with subpath links unprobed
- [x] End-to-end: `npm run validate` → typecheck, lint, worker build (size cap), site build, tests, CLI smoke green
  ✓ `Test Files 125 passed | Tests 1460 passed | 2 skipped`, CLI smoke green (a–c ok)
- [x] Manual: none

## Testing Strategy
Spec edges → tests: I1 P-*; I2 line numbers in P-*; I3 E-*; I4 L-*; I5 D-*; I6 K-* (cap, 405 fallback, abort, external off/on, `.md` HTML); I7 S-*; I8 policy; I9 acceptance message assertions; I10 `prompts-resources`/`fixhint-gate`/`config.test.ts`. Reuses `FakeFetcher`, `makeTestDeps`, `audit()` helper (`rule-pack-acceptance.test.ts:1-40`).

## Amendments
- AMENDED 2026-12-14 evidence test path [factual]: the evidence tests live at `packages/audit/src/llms-txt-evidence.test.ts` (next to `llms-evidence.ts`, matching the `tdmrep` pair), not under `rules/` as the Phase 1 Local box says; the run used the real path.
- AMENDED 2026-12-14 phase split [design, internal]: deployment probes (AGENTS.md + subpaths) and the v2 table land in Phase 3 with their tests (budgets, verdict→table e2e), not Phase 2 — Phase 2's own test boxes (D-table, no probe/table rows) define judgment-only, and the Changes prose conflicted with them.
- AMENDED 2026-12-14 D2 plumbing [design, internal]: D2's "robots-disallowed seed" rides a new optional `SiteContext.seedRobotsAllowed` (explicit false only); `runSiteAudit` throws before site rules run so it never sets the flag — D2 is direct-`checkSite` only, and the "robots copy" e2e case is covered there instead of via `audit()`.
- AMENDED 2026-12-14 AGENTS.md scope [design, internal]: "AGENTS.md" in the phase-split amendment names the `path`-parameter capability (proven by E-subpath), not a fetch: no `/AGENTS.md` request exists — the issue never asks for one and the request bound (1 + ≤3 + ≤cap) has no slot for it.
- AMENDED 2026-12-14 v2 table [design, internal]: the "v2 table" phrase in the phase-split amendment is resolved as NO separate details table — the Lighthouse sub-result rides `evidence.snippet` (`lighthouse: <verdict> (<reason>)`) on every verdict-capable finding, which is exactly what issue §3 requires ("shown in the evidence"); D-snippet pins it.
- AMENDED 2026-12-14 I5 severities [design, internal]: HTML catch-all and robots.txt copy warn via relative escalation (`info → warning`, clamped — the #56 pattern), content-type stays info, per issue §4 and I5. Phase 2's D-severity test pinned info-only, contradicting the spec; it is corrected in Phase 3 to assert warning exactly for the two broken deployments (never error).
- AMENDED 2026-12-14 Phase 2 remainder [design, internal]: robots-shape + content-type findings, the I9 disclaimer and the evidence snippet were Phase 2 Changes prose but did not ship in Phase 2 (HTML-only deployment findings, old disclaimer, merged verdict); all backfilled in Phase 3 with tests (D9/D10/D-snippet/D-disclaimer).
- AMENDED 2026-12-14 merged verdict [design, internal]: the verdict is merged into the shape findings (plus the snippet), not the plan's SEPARATE info finding — D5 pass-silence ("a `# Name`+H2-list file passes") and a separate finding on every pass cannot coexist, and the issue only requires the sub-result "shown in the evidence". D-valid-short behavior is preserved and pinned by a new test (a valid sub-50-char file reports info `fail: too short` via the shape path).
- AMENDED 2026-12-14 unchecked reasons [design, internal]: unchecked links carry `cap | cross-origin | aborted` (the abort reason is new — links never probed because the run stopped are honestly unchecked, not silently dropped); `probeUrls` breaks before starting a probe on an already-aborted signal (I6 promptness).

## References
Issue #57; light bundle `thoughts/shared/light/2026-12-14-issue-57-llms-txt-v2-1.md`; Lighthouse `llms-txt.js`; `run.ts:185-219`, `crawl/fetch-page.ts:29-39`.
