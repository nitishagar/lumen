---
date: 2026-12-14T08:55:00+05:30  researcher: Claude (Sonnet 5.5)  git_commit: a08c778  branch: main  repository: nitishagar/lumen
topic: "GitHub issue #57 — agents: update llms-txt rule to llms.txt v2.1 and match Lighthouse's llms-txt audit"
track: light  scale: medium  status: escalated
---
> **SUPERSEDED** — escalated to the v2_7 track; the authoritative document is `thoughts/shared/plans/2026-12-14-issue-57-llms-txt-v2-1/PLAN.md`. This light bundle is kept as history and is expected to fail the light gate.

# Issue #57 llms.txt v2.1 + Lighthouse parity — light bundle

## Intent
- Problem: `fetchLlmsTxt` discards status and content-type; `llmsShapeOk` demands blockquote + link list (v2.1 requires only an H1); no link checking, `Base URL:`, subpath files, HTML/robots-copy detection; disclaimer has no evidence.
- Proposed outcome: richer `LlmsTxtEvidence`; pure parser `llms-txt-parse.ts`; v2.1 checks; Lighthouse-parity sub-result (pass/fail/not-applicable + reason); broken-deployment findings; budgeted link checks; subpath probes; policy-text note; evidence-based disclaimer; docs.
- Constraints: absent stays info; link checks within a cap and the crawl limiter; cross-origin links only if `crawl.checkExternal`; Lighthouse logic must be taken from its source file, not the issue's summary.
- Open questions: Q1 check `/llms-full.txt` (info-only)? · Q2 link-check cap default 50? · Q3 follow redirects at /llms.txt or report them (Lighthouse behaviour decides)?

## Research
- `fetchLlmsTxt`: one GET `/llms.txt`, `redirect:'manual'`; 404→absent; other non-2xx→fetch_failed; 2 MB cap, oversize→fetch_failed; status/content-type dropped — `packages/audit/src/run.ts:227-244` [V]
- `LlmsTxtEvidence = {body, outcome: ok|absent|fetch_failed|skipped}` — `packages/audit/src/types.ts:74-78` [V]
- Evidence is gathered only when a site rule with id `llms-txt` is selected — `run.ts:223-224,130-136` [V]
- `llmsShapeOk` requires H1, `> ` blockquote, ≥1 `- [x](y)` line — `packages/audit/src/rules/ai-search.ts:~95-105` [V]; rule branches: non-ok → info "absent/could not be fetched" + `LLMS_TXT_DISCLAIMER` — `ai-search.ts:~112-125` [V]
- `Fetcher.fetch(url, init)` merges caller headers and forces only `user-agent` — `packages/core/src/fetcher.ts:162-163` [V]; the core fetcher follows redirects itself (see the next fact) — `redirect:'manual'` at call sites has no effect [V]
- Limiter: `limiter.waitForTurn(host, signal)` — `packages/audit/src/crawl/rate-limiter.ts:41` [V]
- Existing external-link policy key `crawl.checkExternal` and `externalLinkCap` — `packages/core/src/config.ts:58,64` [V]
- Lighthouse `core/audits/agentic/llms-txt.js` (main, read 2026-12-14 via raw GitHub) [V]: errorMessage or no status → fail; status ≥500 or ==429 → fail; other ≥400 → notApplicable; `content===null` → fail; HTML if `/^\s*<(!doctype\s+html|html)\b/i` on body OR (content-type matches /html/i AND body matches `/^\s*<(!doctype|html|head|body|meta|title|script|style|link)\b/i`) → fail; else `hasH1 = /^[^\S\r\n]*#[^\S\r\n]+.+/m`, `hasLink = /\[[^[\]\r\n]+\]\([^)\r\n]+\)/`, `tooShort = content.length < 50` (strictly <50) → pass only with all three OK. Gatherer's redirect handling not read `[R]` (browser fetch follows redirects).
- Core fetcher ignores `redirect:'manual'` at the call site: `fetchWithRedirects` follows ≤5 hops (`packages/core/src/fetcher.ts:264-300`) and returns a 3xx only when it has no Location; retryable 429/5xx are retried and, once exhausted, THROWN as `RetryExhaustedError{status}` (`fetcher.ts:206-216`, `errors.ts:100-108`; FakeFetcher mirrors this, `testing/fake-fetcher.ts:3-12`) [V].
- Existing llms tests location: `rule-pack-acceptance.test.ts` and `rules.test.ts` `[R]`.
- Historical: none.

## Spec — invariants any change must uphold
- **I1 v2.1 structure:** only H1 required (exactly one); optional blockquote; optional `Base URL:` line (absolute http(s), trailing slash normalized); no H1/H2 in preamble; H2 sections hold `- [name](url)[: notes]`. A file with only `# Name` + H2 link list passes (acceptance). Edge: BOM, CRLF, relative links with/without `Base URL:`.
- **I2 Findings carry line numbers** for H2-in-preamble, double H1, bad `Base URL:`, bad link syntax; `## Optional` → info "no special meaning (v2.1)" only; empty sections reported.
- **I3 Evidence outcomes** `ok|absent(404/410)|client_error|rate_limited(429)|server_error(5xx)|redirect|oversized|fetch_failed|skipped`, with `status`, `contentType`, `finalUrl` (from `res.url`; redirects are followed by the core fetcher, so `redirect` = the Location-less 3xx only); exhausted-retry 429/5xx arrive as thrown `RetryExhaustedError.status` and map to `rate_limited`/`server_error`; absent behaviour unchanged (info, never warning).
- **I4 Lighthouse parity verdict** pass|fail|not-applicable with reason equals the logic recorded in Research (regexes quoted verbatim, `length < 50`); fixtures include: 500, 429, 404 (n/a), HTML doc, `text/html` label with Markdown body (not HTML ⇒ evaluates normally), body with H1 but no link, 49-char vs 50-char body.
- **I5 Broken deployments detected:** HTML body/`text/html` → warning; robots.txt-shaped body → warning; non-`text/plain|markdown` type → info.
- **I6 Link checks bounded:** same-origin only by default, HEAD (GET on 405), cap (default 50, `crawl.llmsTxtLinkCap`), limiter-paced, `.md` targets must not be HTML; broken links grouped with line numbers.
- **I7 Subpath probes capped** (top N prefixes from crawl) and run the same checks, reporting "covers <prefix>".
- **I8 Policy-text lines are noted as not machine-readable** and compared with the #55 robots matrix.
- **I9 Disclaimer replaced by short evidence-based text; "absent is fine" stays at info.**
- Bounding assumptions: `llms-full.txt` handling per Q1; redirect policy per Q3; #55 matrix available for I8 only if #55 merged first; `crawl.llmsTxtLinkCap` is a new config key (config key list at `core/src/config.ts:52-58` must accept it).

## Verification Surface
- Commands: typecheck `npm run typecheck` · lint `npm run lint` · test-all `npm test` · full `npm run validate` (`package.json:16-19` [V]) · **test-one** `npx vitest run packages/audit/src/rules/llms-txt-parse.test.ts` (new file; invocation form [V] in `thoughts/shared/VERIFICATION_SURFACE.md`)
- Oracle: Lighthouse `llms-txt.js` source (to be read at plan/implement time; installable via `npm view lighthouse` or the raw GitHub file) — can confirm the parity verdict; none for v2.1 structure beyond llmstxt.org spec text.
- Run & drive: `lumen audit <url> --only llms-txt --format md`; offline via `FakeFetcher` routes per `/llms.txt` + linked paths (`packages/audit/src/testing/` [V per VERIFICATION_SURFACE]).
- Fixtures: `FakeFetcher`/`makeTestDeps`; no llms fixture files exist (grep not done) `[R]`.
- Gaps: Common Crawl/Ahrefs figures (HTML 40.36%, etc.) are issue-supplied, unverifiable offline; no oracle for subpath-file precedence.

## Hard Cores
- Lighthouse parity: reproducing the audit's exact verdict (requires reading its source and mapping redirects/status handling to the new evidence outcomes).

## Coverage & Open Questions
- Not searched: Lighthouse source; existing llms tests; config key allow-list mechanics; docs rules-reference text for llms-txt; `readBodyCapped` internals.
- Unconfirmed `[R]`: Lighthouse logic; location of current llms tests; whether the crawl index exposes path prefixes for I7 (see `CrawlIndexEntry`, `types.ts:107-121` [V] has urls) — derivable but not designed.
- Note: `llms-txt` is a site rule registered with category `ai-search` — `rule-set.ts:69` [V]; #60 will re-categorise.

## Plan
scale: medium · phases: 3 · riskiest: Phase 2 — Lighthouse parity (source must be read first) · earliest check: `npx vitest run packages/audit/src/rules/llms-txt-lighthouse.test.ts` parity table green against the real audit source
done means: every box ticked, `npm run validate` green, a file with only `# Name` + H2 link list passes, HTML/robots-copy/5xx/429 cases give the Lighthouse verdict from its source, absent stays info · stop and ask only if: the fetcher cannot expose `res.url`/status as the plan assumes, or a Lighthouse-parity fixture disagrees with the regexes quoted in Research
questions: Q1 → carried: assumption — `/llms-full.txt` NOT checked (not in spec; follow-up) · Q2 → answered: Phase 3 (default cap 50, key `crawl.llmsTxtLinkCap`) · Q3 → answered: Phase 1 (nothing to decide at the call site — the core fetcher follows ≤5 SSRF-checked hops; record `finalUrl=res.url`; this matches Lighthouse's browser fetch)

### Current state → Desired end state
- `fetchLlmsTxt` drops status/content-type, 3xx→fetch_failed (`run.ts:227-244` [V]); `LlmsTxtEvidence={body,outcome(4)}` (`types.ts:74-78` [V]) → evidence with status, contentType, finalUrl, 9 outcomes; verified by evidence tests per outcome.
- `llmsShapeOk` needs blockquote+list (`ai-search.ts` [V]) → parser-based v2.1 checks; verified by parser unit tests + acceptance cases.
### Not doing
- `llms-full.txt` (Q1), `llms.txt` generation, CDN-specific advice, #60 re-categorisation (stays `ai-search` until #60 lands).
### Approach & design notes
- I4 → `llms-txt-lighthouse.ts` pure `lighthouseVerdict({status,contentType,body})` implementing the regexes in Research verbatim (test header cites the raw GitHub URL + date 2026-12-14). It is a transcription, so the fixture table (I4 list) is the check, plus a manual Phase 2 box diffing the regex literals against Research.
- Invariants → mechanism: I1/I2 → `packages/audit/src/rules/llms-txt-parse.ts` line parser (pure, BOM/CRLF-safe, fenced-code aware so `#` inside code is not a heading) returning issue list with `line`; criterion: parser tests per element. I3 → `fetchLlmsTxt` returns status/contentType/finalUrl (`res.url`); 404/410 absent, other 4xx `client_error`, 429/5xx from a response or a caught `RetryExhaustedError` → `rate_limited`/`server_error`, oversize `oversized`, abort → `fetch_failed`; absent branch message path unchanged. I5 → rule checks body prefix `<!doctype html|<html`, content-type, and a robots-shape test (every non-blank non-comment line starts `user-agent|disallow|allow|sitemap|crawl-delay`). I6 → in `run.ts` after parse: same-origin links from the parser, resolved against `Base URL:` or finalUrl, HEAD (GET on 405) through `limiter.waitForTurn`, cap `crawl.llmsTxtLinkCap` (config mechanics: field in `CrawlBudgets` `core/src/budgets.ts:18` + default in `DEFAULT_BUDGETS`, name in `CRAWL_KEYS` `config.ts:51-60`, `NumericCrawlKey` Exclude `:64`, integer ≥1 branch like `externalLinkCap` `:200-206`; `config.test.ts` accept/default/reject cases), results in `LlmsTxtEvidence.linkChecks[{url,line,status,isHtml}]`; `.md` target HTML ⇒ finding; cross-origin only when `crawl.checkExternal`. I7 → prefixes = first path segment of `CrawledPage.url` for 200-status pages in `result.pages` (in scope at `run.ts:98,120-159` [V]), the 3 most frequent (ties alphabetical), probe `<prefix>llms.txt` through the same evidence function, reported "covers <prefix>". I8 → regex for policy phrases ("do not use for training", "AI crawlers may not"); if #55's `robotsMatrixDetailed` exists, compare, else note only. I9 → new disclaimer constant; criterion: message contains the Google-ignores/Ahrefs wording and no ranking claim.
- Failure & concurrency: every probe wrapped in try/catch → `fetch_failed`/null status; link/subpath phase stops on abort (warning `llms_txt_check_aborted` also when abort happens during link checks) or after 30 s by `deps.now()` (constant `LLMS_LINK_PHASE_MAX_MS`), reporting "N links unchecked"; sequential through the limiter; caller-level requests ≤ 1 + cap + 3 subpath (fetcher-internal retries/redirects not counted, pacing still applies).
- Blast radius: `LlmsTxtEvidence` users: `run.ts`, `types.ts`, `fixhint-gate.test.ts:141` battery (`outcome:'skipped'` still valid), `ai-search.ts` rule; MCP `rules-catalog.ts:62` fixHint ("llmstxt.org shape") is prefix-checked by `prompts-resources.test.ts:13` — update together; new fields optional so existing literals compile. Rollback: revert; no persisted format.
- Interrogation: could break → existing absent/“could not be fetched” tests; riskiest → Phase 2; not taken → following all redirects (SSRF/loop surface), a markdown library (bespoke line parser is ≤80 lines and spec is line-based).
- Simplicity: one config key; parser pure; no DI added.
- Verification design: Phase 1 evidence via `FakeFetcher` routes (status/headers/body); Phase 2 parity table + parser tests; Phase 3 limiter-pacing test counts fetcher calls ≤ cap.

### Phase 1: evidence + parser
- Changes: `types.ts` (evidence + outcomes), `run.ts` `fetchLlmsTxt` (status/type/redirect), `rules/llms-txt-parse.ts` + test (BOM, CRLF, `Base URL:` with/without slash, H1/H2 in preamble, double H1, `## Optional`, relative links with and without base).
- Failing tests first (new files): `llms-txt-parse.test.ts` (I1/I2 elements, BOM, CRLF, `Base URL:` slash, relative links, fenced `#`), `llms-txt-evidence.test.ts` via `FakeFetcher` (200, 404, 410, 403, 429 `passStatus`, 429 thrown `RetryExhaustedError`, 503, oversize, HTML 200, redirect `finalUrl`, abort).
- [ ] Local: `npx vitest run packages/audit/src/rules/llms-txt-parse.test.ts packages/audit/src/rules/llms-txt-evidence.test.ts` → pass · miss localizes to: parser vs fetch mapping
- [ ] End-to-end: `npm run typecheck && npm test` → green (existing llms tests unchanged)
### Phase 2: rule modes + parity (riskiest)
- Changes: `llms-txt-lighthouse.ts`+table test (cases per I4); `llms-txt-deployment.test.ts` (I5: HTML body, robots-shaped body, `text/html`, non-text type); `ai-search.ts` `llmsTxt` rule rewritten on parser: v2.1 findings (warning/info per spec text), broken-deployment findings, `lighthouse` verdict in `evidence`/message, new disclaimer, fixHints non-empty; drop `llmsShapeOk`; update `mcp/src/rules-catalog.ts:62` text.
- [ ] Local: `npx vitest run packages/audit/src/rules/llms-txt-lighthouse.test.ts packages/audit/src/rule-pack-acceptance.test.ts packages/audit/src/fixhint-gate.test.ts packages/mcp/src/prompts-resources.test.ts` → pass · miss localizes to: verdict fn vs rule wiring
- [ ] Manual: diff the regex literals in `llms-txt-lighthouse.ts` against the Research quote
- [ ] End-to-end: `npm test` → green; `--only llms-txt` e2e via `audit()`+`FakeFetcher` covers HTML catch-all, robots copy, 5xx, 429, 404, minimal valid file
### Phase 3: link checks, subpaths, policy text, docs
- Changes: config key `llmsTxtLinkCap` (mechanics in design notes) + `config.test.ts` (default 50, reject 0/non-integer); `llms-txt-links.test.ts` (I6: same-origin only, `.md` HTML target, cap exceeded, 405→GET, abort mid-phase, 30 s guard, call count ≤ cap); subpath prefix test (I7); policy-text test (I8); `run.ts` link/subpath collection, rule reporting grouped broken links with line numbers, policy-text note, `site/src/pages/docs/rules-reference.astro` llms-txt entry, CHANGELOG.
- [ ] Local: `npx vitest run packages/audit/src/run.test.ts packages/core/src/config.test.ts` → link-cap and pacing tests pass (call count ≤ cap) · miss localizes to: collection vs rule
- [ ] End-to-end: `npm run validate` → green
### Testing strategy
- Edges: BOM/CRLF, oversize, redirect cross-origin, relative links without base, `.md` link returning HTML, abort mid-link-check, cap exceeded reports "N more unchecked".
### References
- bundle · issue #57 · llmstxt.org · Lighthouse source (Step 0)

## Amendments
[empty at authoring]

## Ledger
[empty at authoring]

## Plan Validation
Round 1 (fresh reviewer): MAJOR-FAIL — false "redirect:'manual' surfaces 3xx" claim (core fetcher follows ≤5 hops, throws `RetryExhaustedError` on exhausted 429/5xx), Lighthouse source unread, config mechanics (`budgets.ts`, `CRAWL_KEYS`, `NumericCrawlKey`) under-described, MCP catalogue consumer missing, no failing criteria for I2/I5/I6, unbounded link phase. Plan and bundle Research revised (Lighthouse source read and quoted [V]).
Round 2 (new fresh reviewer): earlier defects resolved, Lighthouse regexes match source verbatim. Remaining blocking: (1) Phase 2/3 local commands omit `llms-txt-deployment.test.ts`, `llms-txt-links.test.ts`, I7/I8 tests and failing-first is stated for Phase 1 only; (2) the 30 s guard checks only between requests — no per-call `timeoutMs` (`fetcher.ts:317`) or `waitForTurn` deadline, so one hanging host defeats "bounded"; (3) mapping from evidence outcomes (`redirect`, `oversized`, `fetch_failed`, thrown `RetryExhaustedError.status`) to Lighthouse's errorMessage/no-status/null-content branches unspecified — this is the hard core; (4) stale line in Plan Research ("manual redirect surfaces 3xx" in `## Research`). Smaller: `externalLinkCap` is optional with `?? 200` at `run.ts:117`, not in `DEFAULT_BUDGETS` (so "default 50" is under-specified); `fetchLlmsTxt` hard-codes `/llms.txt` (subpath refactor unstated); HEAD→405→GET test needs sequence routes in `FakeFetcher`.
VERDICT: MAJOR-FAIL (second consecutive — per the light-track rule, escalate to the user / `create_plan_generic_v2_7`; not marked ready)
