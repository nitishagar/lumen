---
date: 2026-12-14T09:10:00+05:30  researcher: Claude (Sonnet 5.5)  git_commit: a08c778  branch: main  repository: nitishagar/lumen
topic: "GitHub issue #59 — agents: markdown-negotiation rule for Accept: text/markdown, .md URLs and alternate links"
track: light  scale: medium  status: planned
---
# Issue #59 markdown-negotiation — light bundle

## Intent
- Problem: crawler sends one GET per page with default `Accept`; nothing probes `Accept: text/markdown`, `.md` URLs, or reads `<link rel="alternate" type="text/markdown">` / `Link` headers.
- Proposed outcome: page-level discovery (no extra requests) + capped probe evidence in `run.ts` + rule checks (negotiation works, `Vary: Accept`, truncation <30% of visible words, broken alternate, cache safety on seed) + fix hints + `agents`/Understanding category + docs.
- Constraints: rules never fetch; probe count capped (`crawl.markdownProbeCap`, default 5 pages, one `.md` guess per page, +1 cache-safety request on seed); counts toward crawl budget; pace via limiter; no-support site gets exactly one info finding; budget exhausted → honest "not checked".
- Open questions: Q1 also probe with a known AI UA (depends on #58 Q1) · Q2 does `text/plain` count as Markdown support? · Q3 guess `.md` URLs when nothing is advertised, or follow advertised links only? · Q4 does "counts toward the crawl budget" mean consuming `maxPages`/duration, or only bounded post-crawl probes?

## Research
- Page fetch: one GET per page, `redirect:'manual'`, no `Accept` set; HTML only is parsed — `packages/audit/src/crawl/fetch-page.ts:41-47` [V]
- Caller headers flow through the fetcher (only `user-agent` is forced), so `Accept: text/markdown` is permitted without changing SC-12 — `packages/core/src/fetcher.ts:162-163` [V]
- `PageContext.headers: Headers` is available to page rules, so `Link` headers and `<link rel=alternate>` (via `dom`) can be read with zero new requests — `packages/core/src/page.ts:14-18` [V]
- Fetch-needing evidence is collected in `run.ts` next to limiter/deps; pattern: `limiter.waitForTurn`, manual redirect, status mapping — `run.ts:227-244` [V]. `siteRulesWanted` only recognises `llms-txt` — `run.ts:223-224` [V]
- `SiteContext` has no slot for probe evidence; `CrawlIndexEntry` lacks headers/visible-word count — `types.ts:85-95,107-121` [V]
- `visibleWordCount(dom)` exists (exported) — `packages/audit/src/rules/integrity.ts:225` [V]; needs the original page DOM, which site rules do not get (only index entries) — sampling design must carry the HTML word count to the evidence
- Rule category today `ai-search`; target `agents`/Understanding depends on #60 — `rule-set.ts:60-69` [V]
- Link-header parsing helper: none found (`grep -rn "rel=" packages/audit/src` not run) `[R]`
- Historical: none.

## Spec — invariants any change must uphold
- **I1 Zero-request discovery:** advertised alternates found from `<link rel="alternate" type="text/markdown">` and `Link: <…>; rel="alternate"; type="text/markdown"` (multiple links, quoted params, relative URLs) on every crawled page.
- **I2 Negotiation passes only if** status 200, `Content-Type` is `text/markdown` (or `text/plain` with a Markdown body, pending Q2), and body is not HTML. Edge: Cloudflare `x-markdown-tokens`, front matter.
- **I3 `Vary: Accept` missing on a negotiated response → warning;** advertised alternate returning HTML/404 → warning; Markdown text <30% of the HTML's visible words → warning.
- **I4 Cache safety:** after a Markdown request, a normal request to the same seed URL still returns `text/html` (one extra request, seed only).
- **I5 Budget:** total extra requests ≤ documented cap (pages × (1 negotiation + 1 alternate-or-guess) + 1), limiter-paced, counted against crawl budget; budget exhausted → rule reports "not checked", not a pass.
- **I6 One finding per site when unsupported** (info, with fix guidance: Cloudflare toggle, Next.js rewrite on `Accept`, nginx `map $http_accept`, Netlify/Vercel headers, build-time `.md` siblings, `<link rel="alternate">`); supported site with `Vary: Accept` + alternate → exactly one info line.
- **I7 Rules never fetch**; probe evidence lives in the audit context collected by `run.ts`; `.md` guesses: one per page, `<path>.md` or `<path>/index.md` for directory URLs.
- Bounding assumptions: sample = seed + ≤5 pages from different path prefixes; AI-UA probe (Q1) excluded unless #58 Q1 allows; fix hints are text only.

## Verification Surface
- Commands: typecheck `npm run typecheck` · lint `npm run lint` · test-all `npm test` · full `npm run validate` (`package.json:16-19` [V]) · **test-one** `npx vitest run packages/audit/src/rule-pack-acceptance.test.ts -t "markdown"` (invocation form [V] in `thoughts/shared/VERIFICATION_SURFACE.md`; test name to be created)
- Oracle: none external; vendor conventions (Cloudflare/Vercel/Mintlify) are the issue's fixtures; `FakeFetcher` routes that branch on the `Accept` header must be built (existing `FakeRoute` per-URL shape — whether it can inspect request headers is unread `[R]`).
- Run & drive: `lumen audit <url> --only markdown-negotiation --format md`; real sites: a Cloudflare zone with Markdown for Agents, a Mintlify docs site.
- Fixtures: `FakeFetcher`, `makeTestDeps`, `makePage(html,{headers})` [V per VERIFICATION_SURFACE].
- Gaps: truncation ratio needs a representative page/Markdown pair; no oracle for caches (`Vary`) beyond header assertions.

## Hard Cores
- Carrying per-page HTML evidence (visible word count, alternate link, headers) from the crawl to a site-level probe within the crawl budget and limiter.

## Coverage & Open Questions
- Not searched: whether `FakeRoute` can vary by request headers; existing Link-header parsing; limiter/crawl budget accounting (`crawler.ts`, `rate-limiter.ts`) beyond signatures; docs rules-reference.
- Unconfirmed `[R]`: Link-header helper absent; `FakeFetcher` header-aware routing; all vendor behaviour (issue-supplied).
- Dependencies: #60 (category/group), optionally #58 Q1 (UA for probes).

## Plan
scale: medium · phases: 3 · riskiest: Phase 2 — probe collection staying inside request caps and the limiter · earliest check: `npx vitest run packages/audit/src/rules/markdown-negotiation.test.ts` request-count test (calls ≤ `2*(cap+1)+1`) green
done means: every box ticked, `npm run validate` green, fixtures produce the five issue findings (+ the one-line pass and the one-line "no support"), probe requests never exceed the documented cap, rule says "not checked" when the crawl did not complete · stop and ask only if: the crawl-time capture (`crawler.ts` `metaOf`) cannot carry the needed signals without changing the locked `CrawlIndexEntry` consumers' tests, or `FakeFetcher` header routing breaks the public `@lumen-seo/audit/testing` export
questions: Q4 → carried: assumption — "counts toward the crawl budget" means: probes are post-crawl, bounded by the cap, paced by the limiter, and skipped ("not checked") when the crawl stopped early (`stop !== 'completed'`, which includes the time budget `crawler.ts:100,209`) or the signal aborted (test: crawl stopped by `maxDurationMs` ⇒ rule reports "not checked"); they do NOT consume `maxPages` · Q1 → carried: assumption — probes use lumen's fixed UA only (no AI UA; depends on #58 Q1) · Q2 → carried: assumption — `text/plain` counts as support only when the body is not HTML AND begins with a Markdown H1 or front matter · Q3 → carried: assumption — one `.md` guess per page, only when nothing is advertised (cap-bounded; documented as costing requests)

### Current state → Desired end state
- Crawler sends default `Accept`, parses HTML only (`fetch-page.ts:41-47` [V]); DOM discarded after `metaOf(dom)` (`crawler.ts:147-170,290` [V]) → per-page `meta` also keeps visible word count and an advertised Markdown alternate; verified by crawler unit tests.
- No probe evidence in `SiteContext` (`types.ts:85-95` [V]) → `markdown` evidence collected in `run.ts`; verified by fake-fetcher fixtures.
### Not doing
- AI-UA probes (Q1), Markdown sitemaps, token-count validation, auto-fix engine, #60 re-categorisation (stays `ai-search`).
### Approach & design notes
- Invariants → mechanism: I1 → `packages/audit/src/rules/link-header.ts` pure parser (multiple links, quoted params, relative URLs) + `<link rel=alternate type=text/markdown>` read inside `metaOf`; stored as `meta.markdownAlternate` and `meta.visibleWords` (`visibleWordCount` `integrity.ts:225` [V]) on `CrawledPage`/`CrawlIndexEntry` (types `crawler.ts:51`, `types.ts:121-128`; `index entry` copy at `crawler.ts:343`) — `metaOf` currently returns `undefined` when nothing notable, so extend its early-return. I7/I5 → `run.ts` `collectMarkdownEvidence(index, seed, deps, limiter, signal, cap)`: sample = seed + ≤`crawl.markdownProbeCap` (default 5, new numeric key beside `core/src/config.ts:52-58` — mechanics: optional field `markdownProbeCap?` in `CrawlBudgets` (`core/src/budgets.ts:7-30`, optional like `externalLinkCap`, default applied in code `?? 5` as `run.ts:117` does for external links), name in `CRAWL_KEYS` (`config.ts:51-60`), `NumericCrawlKey` Exclude (`:64`), integer ≥1 branch (`:200-206` pattern); `config.test.ts` accept/reject/absent-default cases; `config show` prints it via existing crawl dump [R: locate in `cli/src/cmd/config-show.ts`]; docs `site/src/pages/docs/configuration.astro` entry 200-status HTML index entries with distinct first path segment; sample = seed + ≤`cap` other pages ⇒ ≤ cap+1 pages; per page ≤2 caller-level requests (negotiate; then advertised alternate, else one `.md`/`index.md` guess) + 1 cache-safety request on the seed ⇒ bound `2*(cap+1)+1` = 13 at default cap 5 (unit = one `fetcher.fetch` call; the core fetcher's internal retries and ≤5 redirect hops are not counted, documented). Outcomes: a thrown `RetryExhaustedError`/any error on any probe ⇒ that probe `fetch_failed` ⇒ info "probe failed (HTTP <status>/error) — not judged", never a pass; redirects are followed by the fetcher and the FINAL response is judged (an off-origin final URL ⇒ info note, not support); every request via `limiter.waitForTurn`, `Accept` set through request init (passes the fetcher: only UA forced, `fetcher.ts:162-163` [V]); skipped with outcome `not_checked` when `result.stop !== 'completed'` or the signal aborted. I2/I3 → rule `markdown-negotiation` (site kind, `ai-search`, info default): support test per Q2; `Vary` must contain `accept` (case-insens.); alternate non-200/HTML ⇒ warning; truncation = markdown words < 30% of `meta.visibleWords` ⇒ warning. I4 → seed re-request with default `Accept`, content-type must still be `text/html`. I6 → exactly one info issue for no support or full pass; fix hints from the issue. I7 → rules never fetch (test: rule runs with `FakeFetcher` untouched).
- Failure & concurrency: sequential probes (no pool); any throw ⇒ page marked `fetch_failed`, never aborts the audit; `runSiteRules` isolates rule throws (`run.ts:246-262` [V]); abort ⇒ `markdown_check_aborted` warning like llms.
- Blast radius: `siteRulesWanted` (`run.ts:223-224`) hard-coded to `llms-txt` → replace by per-evidence `wants(id)` (both llms and markdown callers); `CrawlIndexEntry`/`CrawledPage` meta consumers (`integrity` rules via `index.meta`) — additive optional fields; `BUILT_IN_RULES` + MCP `RULES_CATALOG` entry + parity test `packages/mcp/src/prompts-resources.test.ts:22` [V]; fixHint gate battery `fixhint-gate.test.ts:137` needs a markdown-evidence entry or the registry-wide "every rule emits" test fails; docs `rules-reference.astro`. Rollback: revert; no persisted format.
- Interrogation: could break → existing crawler/integrity tests (meta shape), public testing export; riskiest → Phase 2; not taken → re-fetching HTML in the rule, parsing alternates at probe time (needs DOM kept).
- Simplicity: one config key; no new dependency; probe is sequential, no pool.
- Verification design: `FakeRoute` is sequence-per-URL (`fake-fetcher.ts:72-78` [V]) — cannot branch on `Accept`; add optional `whenHeaders?: Record<string,string>` to `FakeRoute` (first matching route wins, else existing sequence) in Phase 1, covered by its own test (it is part of the supported `@lumen-seo/audit/testing` export — additive).

### Phase 1: signals + helpers
- Changes: `rules/link-header.ts`+test; `crawler.ts` `metaOf`/page `meta` (+`visibleWords`, `markdownAlternate` from `<link>` and `Link` header at `~290`); index-entry copy `~343`; `types.ts`; `testing/fake-fetcher.ts` `whenHeaders`+test.
- [x] Local: `npx vitest run packages/audit/src/rules/link-header.test.ts packages/audit/src/testing packages/audit/src/crawl` → pass · miss localizes to: parser vs crawler capture vs fake
  ✓ `Tests 92 passed (92)` (20 new: 10 link-header + 4 whenHeaders + 6 crawler capture); new tests failed pre-code (missing module/fields/branching)
- [x] End-to-end: `npm run typecheck && npm test` → green
  ✓ typecheck exit 0; `1478 passed | 2 skipped`, 2 failed — both the known baseline.spawn load flakes, 8/8 green serially
### Phase 2: probe evidence + rule (riskiest)
- Changes: `config.ts` `crawl.markdownProbeCap`(+test); `run.ts` `wants(id)` refactor + `collectMarkdownEvidence`; `types.ts` `SiteContext.markdown` (OPTIONAL so `SiteContext` literals in `fixhint-gate.test.ts:137-170` and other tests still compile; `grep -rln SiteContext packages` = types, run, rules/site, fixhint-gate.test only [V]); `rules/markdown-negotiation.ts` + registry entry; tests (failing-first fixtures: pass with Vary+alternate; missing Vary; HTML for markdown Accept; broken alternate; truncated; no support → exactly 1 info; budget stop → "not checked"; crawl stopped by `maxDurationMs` ⇒ "not checked" (named test `markdown-negotiation: not checked when crawl stopped by time budget`); I4: seed re-request with default `Accept` returns `text/markdown` ⇒ warning; thrown `RetryExhaustedError` on negotiate ⇒ "probe failed" info; `.md` redirect judged on final response; `FakeFetcher` asserts the probe call carried `Accept: text/markdown` (init recorded in `FakeCall`); call count ≤ `2*(cap+1)+1`).
- [x] Local: `npx vitest run packages/audit/src/rules/markdown-negotiation.test.ts packages/audit/src/run.test.ts` → pass · miss localizes to: collection vs rule
  ✓ `Tests 28 passed (28)`; the new file failed pre-code (missing modules + invalid `--only` token)
- [x] End-to-end: `npm test` → green; `--only markdown-negotiation` e2e through `audit()`+`FakeFetcher`
  ✓ e2e cases in-file (page_budget finding + maxDurationMs degenerate path); live CLI: example.com → no-support info, llmstxt.org → supported 6/6 (.md), cloudflare docs → honest not-checked on page_budget; suite green in Phase 3 box run
### Phase 3: catalogue, gate battery, docs
- Changes: `mcp/src/rules-catalog.ts` entry; `fixhint-gate.test.ts` battery; `rules-reference.astro`; fix-hint texts (Cloudflare toggle, Next.js rewrite, nginx `map $http_accept`, Netlify/Vercel headers, `.md` siblings, alternate tag); CHANGELOG.
- [x] Local: `npx vitest run packages/mcp/src/prompts-resources.test.ts packages/audit/src/fixhint-gate.test.ts` → pass · miss localizes to: catalogue vs battery
  ✓ `Tests 10 passed (10)`; plus the wider touch-surface run (117/117: 5 agent rules, understanding 2/2, cloudflare 3/15, 38 built-ins + plugin)
- [x] End-to-end: `npm run validate` → green
  ✓ EXIT:0 — typecheck + lint + site build + `1509 passed | 2 skipped` + CLI smoke; earlier reds were probe-visibility ripples (fixed: explicit Accept on every probe, `pageCalls`/`countFor` exclusions, `undefer` latch, counts 37→38, agent-list + render snapshot updates) and load flakes (spawn timeouts, green serially 22/22)
### Testing strategy
- Edges: Link header with several links/quotes/relative; `Vary: Accept, Accept-Encoding`; markdown body served as `text/plain`; HTML 200 for markdown Accept; redirect on `.md`; abort mid-probe; crawl `page_budget` stop ⇒ not checked; zero crawled HTML pages (seed only).
### References
- bundle · issue #59 · Cloudflare/Vercel/Mintlify docs (issue Sources)

> Coordination note (added after #57 v2_7 review): this rule is tagged `ai-search`. When #60 lands, verify whether its alias maps built-in rule categories or only `--only` tokens; if only tokens, re-tag this rule to `agents` (+ `agentGroup`, `specs`, `gateDefault`) in this change, otherwise it runs under neither `--only agents` nor the groups block and escapes #60's specs-per-agent-rule test.

## Amendments
- AMENDED 2026-12-14 stopped-crawl tests [design, internal]: `maxDurationMs: 1` deterministically yields zero pages (budget trips before the first take), so no finding can attribute — the named test splits in two: `page_budget` asserts the not-checked finding on the seed row, `maxDurationMs` asserts `time_budget` + the dropped-issue warning (proving the rule ran).
- AMENDED 2026-12-14 evidence module [design, internal]: collection lives in `packages/audit/src/markdown-evidence.ts` (exported for direct tests, mirroring `llms-evidence.ts`) and is wired in `run.ts`, rather than inline in `run.ts` as the Changes prose says.
- AMENDED 2026-12-14 no `wants(id)` refactor [factual]: `siteRulesWanted(ruleSet, id)` already takes an id (#56 generalized it), so the planned refactor is a call-site line only.
- AMENDED 2026-12-14 agent tagging [design, internal]: the rule ships as `agents`/`understanding` with specs + `gateDefault: false` in this change (#60 already landed; its alias covers `--only` tokens only, so the coordination re-tag applies immediately).
- AMENDED 2026-12-14 `.html` guesses [design, internal]: the one `.md` guess replaces a trailing `.html?` extension (`/old.html` → `/old.md`) instead of appending, per the issue's "or replace the extension".
- AMENDED 2026-12-14 explicit Accept on every probe [design, internal]: the cache re-request sends an explicit `Accept: text/html` (a normal-request simulation, equivalent-or-better than a bare default) instead of no `Accept`, and the alternate/guess probe sends `Accept: text/markdown`; all probes pass real `Headers` instances. Crawl fetches never send `Accept`, so the header also identifies probes in fetch logs: `FakeFetcher.pageCalls()`/`countFor()` exclude `Accept`-carrying calls (their contract stays "crawl fetches"), plus an `undefer()` latch for the concurrency test's post-crawl probes. The oversized-body test allowlists the new site rule alongside the existing site-rule allowlist.

## Ledger
- baseline 88a2c53: `npm run validate` → green on main at #57 close (1460 passed | 2 skipped), recorded as #59's baseline; #59 closes at 1509 passed | 2 skipped.

## Plan Validation
Round 1 (fresh reviewer): MINOR-FAIL — probe-count unit/arithmetic and fetcher retry/redirect outcomes unspecified, "counts toward budget" had no mechanism, config mechanics (`budgets.ts`) wrong, I4 had no failing fixture, `SiteContext.markdown` not optional, unread [R] items. All fixed (Q4 assumption; `2*(cap+1)+1`; optional field; Accept-header assertion).
Round 2 (same reviewer resumed): three small items (stale earliest-check bound, Q4 duplicated, duration skip mechanism) fixed; named `maxDurationMs` test added to Phase 2.
VERDICT: PASS

## Review
Implementation review (read the seams + ran the gates this session):
- I1: `link-header.ts` pure parser (multiple links, quoted params, relative URLs) + `<link rel=alternate type=text/markdown>` read in `metaOf`; stored as `meta.markdownAlternate` + `meta.visibleWords` on page and index entry; `metaOf` always-defined extension covered by crawler capture tests.
- I2/I3: per-page support test (Vary must contain `accept`, case-insensitive); alternate non-200/HTML ⇒ warning; truncation (markdown words < 30% of `visibleWords`) ⇒ warning; `.html` guesses replace the extension; `Vary: *` satisfies.
- I4: seed cache re-request with explicit `Accept: text/html` must still be `text/html`, else warning (amended from bare default; equivalent-or-better normal-request simulation).
- I5: sample = seed + spread others up to `crawl.markdownProbeCap` (default 5); per page ≤2 requests + 1 seed cache request ⇒ bound `2*(cap+1)+1`, pinned by the M-bound log-length test.
- I6: exactly one info issue for no-support or full pass; fix hints from the issue (Cloudflare toggle, Next.js rewrite, nginx map, Netlify/Vercel headers, `.md` siblings, alternate tag).
- I7: rules never fetch (rule runs with `FakeFetcher` untouched); collection sequential + limiter-paced; thrown errors ⇒ `fetch_failed` info, never a pass; off-origin finals noted, not supported; abort/early-stop ⇒ honest `not_checked`.
- Probe visibility: every probe carries explicit `Accept` (negotiate/alternate/guess `text/markdown`, cache `text/html`) as real `Headers`; `pageCalls`/`countFor` exclude `Accept`-carrying calls so their "crawl fetches" contract holds; `undefer()` latch drains post-crawl probes in the deferral test; A11 untouched (no conditional headers).
- Wiring: `agents`/`understanding` group, 2 specs, `gateDefault: false`; registry + MCP catalogue + fixhint battery + `--only agents` (5 rules) + render snapshot + counts 37→38 all updated; done `npm run validate` EXIT:0 (1509 passed | 2 skipped).
VERDICT: PASS
