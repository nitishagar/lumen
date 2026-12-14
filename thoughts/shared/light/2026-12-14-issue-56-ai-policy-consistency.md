---
date: 2026-12-14T08:45:00+05:30  researcher: Claude (Sonnet 5.5)  git_commit: a08c778  branch: main  repository: nitishagar/lumen
topic: "GitHub issue #56 — agents: ai-policy-consistency rule for Content Signals, AIPREF Content-Usage, Bing tags and TDMRep"
track: light  scale: medium  status: implemented
---
# Issue #56 ai-policy-consistency — light bundle

## Intent
- Problem: no rule reads a site's AI-usage statements (Content-Signal, Content-Usage, Bing tags, TDMRep, `noai`) or compares them; `robots-invalid` falsely warns "unknown directive" for `Content-Signal`, `Content-Usage`, `License`, `Agentmap`.
- Proposed outcome: robots.txt extension parser; `robots-invalid` accepts/validates the four directives; TDMRep fetch evidence in `run.ts`; page-signal collection; site rule `ai-policy-consistency` emitting one sources table + contradiction findings (C1–C10); report table in MD/HTML; docs.
- Constraints: rules never fetch (evidence in `run.ts`); depends on #55 (merged first; reads `__usage_ai-training` + matrix); never recommends a policy (C11); test IDs P1–P17, H1–H8, T1–T8, C1–C11 in test names; `Foo: bar` must still warn.
- Open questions: Q1 ship `Content-Usage` now marked "IETF draft" or wait for vocab-08? · Q2 page-signal sample: seed only or first N crawled pages? · Q3 accept `use=reference` silently or flag as non-standard? (P3 expects "kept unknown, labelled experimental")

## Research
- `KNOWN_DIRECTIVES` = user-agent, disallow, allow, sitemap, crawl-delay, comment, host; unknown → finding at `site.ts:150-152` — `packages/audit/src/rules/site.ts:106-109,150` [V]
- `SiteContext` = `{seed:{url,status}, robots, sitemaps, sitemapUrls, llmsTxt, config, signal}`; seed carries NO headers/DOM — `packages/audit/src/types.ts:85-95` [V]
- Site rules run once, after crawl, against retained evidence; `siteRulesWanted` is hard-wired to `llms-txt` only (new site rules/evidence need this predicate widened) — `run.ts:223-224` [V]
- Fetch-needing evidence is collected in `run.ts` with `limiter.waitForTurn`, `redirect:'manual'`, 404→absent, non-2xx→fetch_failed, capped body — `run.ts:227-244` [V]. `runSiteRules` isolates per-rule throws — `run.ts:246-262` [V]
- Page rules get `PageContext{url,status,headers:Headers,dom,bytes,…}` so `X-Robots-Tag`/`Content-Usage`/`tdm-reservation` headers and meta are reachable at page level — `packages/core/src/page.ts:14-18` [V]. Site rules cannot see them; `CrawlIndexEntry` retains only fields extracted at record time (url,status,depth,hops,finalUrl,bodyHash,+two integrity meta signals) — `types.ts:107-121` [V]
- `Issue.evidence` is `{selector?,snippet?}` only — `page.ts:26-29` [V] (same constraint as #55 Q4)
- `robots-parser` 3.0.1 exposes line numbers via `getMatchingLineNumber` but no group info or extension lines [V by probe in #55 bundle]; `robots.ts` wraps via structural type `ParsedRobots` — `packages/core/src/robots.ts:20-26` [V]
- `robots-noindex` reads robots meta for indexing only (issue claim) — `packages/audit/src/rules/meta.ts` `[R]`
- Existing tests: `rules.test.ts` / `fixhint-gate.test.ts` `siteBattery()` (unknown-directive entry) per issue `[R]`; `makePage(html,{headers})` helper per issue `[R]`
- Historical: none.

## Spec — invariants any change must uphold
- **I1 `Content-Signal`/`Content-Usage`/`License`/`Agentmap` never yield "unknown directive"; malformed values do** (P4, P5, P6, P15, P17); `Foo: bar` still does. Edge: directive before any `User-agent` line (P5), repeated key (P6), case/spacing variants (P2), `use=reference` (P3).
- **I2 Group walk follows RFC 9309** (consecutive `User-agent` lines open a group); parser returns per group `contentSignals`, `contentUsage[{path|null,prefs,line}]`, file-level `license[]`, `agentmap[]` with 1-based lines (P1–P16). Edge: `Content-Usage` applies only to paths the group allows (P14); longest prefix wins (P9).
- **I3 Content-Usage value semantics (vocab-07):** only `y`/`n` count, anything else = `unknown`; bare key ≠ `y`; parameters ignored; unknown categories (e.g. `train-genai`) ignored with info (P10, P11, P13); any `n` wins when combining robots+header (P12).
- **I4 Rules never fetch; TDMRep evidence has outcomes `ok|absent|malformed|fetch_failed|skipped` on `SiteContext.tdmrep`**, same status mapping as llms.txt (404 absent, 3xx/other non-2xx/oversize → fetch_failed), no crash on cut-off JSON (T1–T8). Precedence file < header < meta; first-match-wins with `*`/`$` patterns (T3, T8); values other than 0/1 = unset error (T5, H6).
- **I5 Page signals captured for the seed :** X-Robots-Tag (multi-header joined), Content-Usage header, tdm headers/meta, robots meta tokens (`noai`,`noimageai`,`noarchive`,`nosnippet`), Bingbot meta/header AI tokens, JSON-LD `isAccessibleForFree` false/"False" (H1–H8).
- **I6 Exactly one table per audit**: one row per source found + a "not present" row per source checked and absent; rows carry `source, scope, train, search, grounding, raw, line, maturity∈{IETF draft, vendor convention, W3C CG report, non-standard}, honoredBy` (may be "none documented") (C9, table checks).
- **I7 Severity map:** C1,C3,C5,C9 info; C2,C4,C6,C7 warning; Cloudflare managed fixture (C8) and fully consistent site (C10) → zero warnings.
- **I8 No message/fixHint matches `/(should|recommend(ed)?)\s+(block|allow|disallow)/i`** (C11); C5 alternatives worded as options.
- **I9 New rule in the fixHint gate battery; the `--only ai-search` acceptance test updated** to include it (or `--only agents` once #60 lands).
- Bounding assumptions: #55 data file and matrix exist; #60 category/metadata optional; summary line ≤240 chars ("AI usage signals: 4 sources found, 1 conflict").

## Verification Surface
- Commands: typecheck `npm run typecheck` · lint `npm run lint` · test-all `npm test` · full `npm run validate` (`package.json:16-19` [V]) · **test-one** `npx vitest run packages/core/src/robots-ext.test.ts` (new file; same pattern as `npx vitest run <path>` in `thoughts/shared/VERIFICATION_SURFACE.md` [V])
- Oracle: none for Content-Usage/Content-Signal semantics beyond the issue's P/H/T/C tables; Cloudflare managed-robots text is the C8/R10 fixture (copy from vendor docs at authoring time). `robots-parser` agrees on plain Allow/Disallow only.
- Run & drive: `lumen audit <url> --only ai-policy-consistency --format md` (issue M1–M4, needs a Cloudflare zone); offline via `FakeFetcher` routes for robots, `/.well-known/tdmrep.json`, seed HTML+headers (`packages/audit/src/testing/` [V per VERIFICATION_SURFACE]).
- Fixtures: `FakeFetcher`, `makeTestDeps`, `makePage`; shared dirs `testing/fixtures/robots/` (from #55) and `testing/fixtures/tdmrep/` do not exist yet [V `ls` in #55].
- Gaps: no structured-fields (RFC 9651) parser in repo — dependency fit (licence, Workers bundle ≤1.5 MiB gz via `npm run check:size`) unchecked `[R]`.

## Hard Cores
- Getting seed/sampled page headers + meta signals to a site rule (SiteContext carries no page data) — evidence collection design (Q2).

## Coverage & Open Questions
- Not searched: `structured-headers` npm package licence/size; `meta.ts`; report table rendering; `fixhint-gate.test.ts` battery; site docs pages; how Bing/Cloudflare doc text should be dated in fixtures.
- Unconfirmed `[R]`: `robots-noindex` reads meta only; battery/test helper names from the issue; vendor-spec facts (all issue-supplied, none fetched).
- Scale note: parser + TDMRep + page signals + rule + renderers ≈ upper bound of medium; escalate if the page-signal design needs a crawler change.

## Plan
scale: medium · phases: 3 · riskiest: Phase 2 — carrying seed-page signals + TDMRep evidence to a site rule · earliest check: `npx vitest run packages/audit/src/rules/ai-signals.test.ts packages/audit/src/run.test.ts` (H1–H8, T1–T8) green
done means: every box ticked, `npm run validate` green, `robots-invalid` no longer flags the four directives but still flags `Foo: bar`, C1–C11 pass, rule emits exactly one table per audit · stop and ask only if: #55 has not landed (this plan consumes `robotsMatrixDetailed`, `evidence.details`, the token data file), or carrying seed signals needs a crawler change beyond the additive `meta.aiSignals` capture (then ESCALATE to v2_7)
questions: Q1 → carried: assumption — `Content-Usage` ships labelled "IETF draft" (vocab-07/attach-05), `gateDefault`/maturity metadata per #60 when it lands · Q2 → answered: Phase 2 (SEED page only; other pages not sampled; table scope column says `page (seed)`) · Q3 → answered: Phase 1 (`use` kept as unknown key, labelled "experimental, Cloudflare managed robots.txt", info note — not an error)
Order: Phases 1–2 do not need #55 (`effectiveContentUsage(group, path, allowed:boolean)` takes the allow decision as a parameter); Phase 3 needs #55 (`robotsMatrixDetailed`, `evidence.details`, token data file) and must not start before it lands; #59/#57 touch the same `wants(id)`/`meta` seams — first to land creates them, others rebase.

### Current state → Desired end state
- `robots-invalid` knows 7 directives (`rules/site.ts:106-109,150` [V]) and walks raw lines → also accepts/validates `content-signal|content-usage|license|agentmap`; `Foo: bar` still flagged (battery entry `fixhint-gate.test.ts:~160` [V]).
- Site rules see no page headers/DOM (`types.ts:85-95` [V]); crawler keeps only `meta` (`crawler.ts:147-170,290` [V]) → seed `aiSignals` kept on `meta` and `SiteContext`; TDMRep evidence in `SiteContext.tdmrep`.
### Not doing
- Sampling beyond the seed (Q2), JSON-LD on non-seed pages, `/.well-known/ard`, vendor honoring claims beyond the issue's table, fixing policy (no recommendations).
### Approach & design notes
- Invariants → mechanism: I1/I2/I3 → `packages/core/src/robots-ext.ts` (pure; BOM/CRLF-safe line walk, RFC 9309 group rule, own ~40-line RFC 9651 dictionary reader for token/`y|n` values — no new dependency, Workers-safe): `parseRobotsExtensions(body, baseUrl)` → groups with `contentSignals`/`contentUsage`/errors/lines, file-level `license[]`/`agentmap[]`; `effectiveContentUsage(group, path, allowed)` longest-prefix, only on paths the group allows (allow-decision from #55's `robotsMatrixDetailed`). Tests P1–P17 in `robots-ext.test.ts`. `robots-invalid` consumes it for syntax errors (P4,P5,P6,P15) and adds the four names to `KNOWN_DIRECTIVES`.
- I4 → `run.ts` `fetchTdmrep` modelled on `fetchLlmsTxt` (`run.ts:227-244` [V]): same status mapping/cap, body JSON.parse in try → `malformed`; core fetcher ignores `redirect:'manual'` at call sites: it follows ≤5 hops and returns a 3xx only without Location (`fetcher.ts:263-301`) and throws `RetryExhaustedError` on exhausted 429/5xx (`:206-216`) → catch ⇒ `fetch_failed`; T6 asserts the FOLLOWED result (spec I4's "3xx → fetch_failed" applies to Location-less 3xx only); abort ⇒ `fetch_failed` + warning `tdmrep_check_aborted` (test). Matcher `tdmrepFor(path)` first-match with `*`/`$`; precedence file < header < meta (T8). `wants(id)` replaces `siteRulesWanted` (`run.ts:223-224`).
- I5 → `rules/ai-signals.ts` `extractAiSignals(headers, dom)` (pure; H1–H8 via `makePage(html,{headers})`), called from `packages/audit/src/crawl/crawler.ts` only where `entry.key === seedKey` (the real seed, not sitemap-seeded depth-0 pages) after the page parsed as HTML; stored as `meta.aiSignals` (meta type is declared in 3 places — `crawl/crawler.ts:51`, `crawler.ts:147`, `types.ts:121` — extend all) → index entry copy (`crawler.ts:343`) → `SiteContext.seedSignals` (built at `run.ts:148`); skipped/non-HTML/oversize seed ⇒ `undefined` (unknown, never "absent").
- I6/I7/I8 → rule `ai-policy-consistency` (site, `ai-search`, info default; warnings per C2/C4/C6/C7) in `rules/ai-policy.ts`: builds `sources[]` (robots per-bot via #55 matrix, `__usage_ai-training`, Content-Signal, Content-Usage robots+header, Bing meta/header, TDMRep, page tokens `noai/noimageai/noarchive/nosnippet`, `isAccessibleForFree`), each with maturity+`honoredBy` from a small frozen table; the table in `evidence.details.sources` on ONE summary issue (ruleId `ai-policy-consistency`, info, message "AI usage signals: N sources found, M conflicts" ≤240 chars, or "no AI usage preferences found" for C9) emitted exactly once per audit (uses #55's `details` + sanitize extension); conflict findings are separate issues WITHOUT `details`. Criteria: across every C fixture exactly one issue has `details.sources`; rows carry `source,scope,train,search,grounding,raw,line?,maturity,honoredBy`; absent sources get a `not present` row; `seedSignals===undefined` ⇒ page rows read "not checked" and the C9 "nothing found" claim is suppressed; wording descriptive only (C11 regex test over all fixtures).
- Malformed values: parser returns notes `{level:'error'|'info',line,message}`; `robots-invalid` emits `error` notes only (e.g. "robots.txt line N: Content-Usage value for train-ai is not y/n"), the policy rule shows `info` notes (P10, P11); reader is bespoke because `structured-headers` licence/Workers fit is unchecked [R] — dictionary of tokens/`y|n`, parameters ignored, inner lists tolerated as unknown (P10–P13 are the check).
- I9 → registry entry (`rule-set.ts`), MCP `RULES_CATALOG` entry (`packages/mcp/src/rules-catalog.ts`; `render/sarif.ts` mentions `ai-crawler-access` — check at implement) + parity test `mcp/src/prompts-resources.test.ts:22`, battery entry in `fixhint-gate.test.ts`, `--only ai-search` assertion in `rule-pack-acceptance.test.ts:32` updated.
- Failure & concurrency: parsers total (never throw; errors returned as data); `fetchTdmrep` try/catch + abort → `skipped`/`fetch_failed` + warning like llms; sequential, one extra request.
- Blast radius: `CrawledPage.meta`/`CrawlIndexEntry.meta` (additive optional), `SiteContext` (new fields: `tdmrep`, `seedSignals` — every test literal building a `SiteContext`, e.g. `fixhint-gate.test.ts:137-170`, must add them or make them optional → make optional), `KNOWN_DIRECTIVES` users, #55 `details`, renderers (md/html tables generic over `details.sources` — extend #55's section builder), docs (`rules-reference.astro`, new "AI usage signals explained" page; locked-names test covers site build), CHANGELOG. Rollback: revert.
- Interrogation: could break → `robots-invalid` fixHint battery, meta-shape tests; riskiest → Phase 2; not taken → pulling a structured-fields npm package (licence/bundle unchecked), sampling N pages (more crawl-time state).
- Simplicity: no config knob; one data table (maturity/honoredBy).
- Verification design: all offline via `FakeFetcher` routes + `makePage`; fixtures dirs `testing/fixtures/robots/` (shared with #55) and `testing/fixtures/tdmrep/` created here; R10 fixture reused for C8.

### Phase 1: parser + robots-invalid
- Changes: `core/src/robots-ext.ts`+`robots-ext.test.ts` (P1–P16, names carry IDs), export via `core/src/index.ts`; `rules/site.ts` (KNOWN_DIRECTIVES, syntax findings, P17, `Foo: bar` retained); new `site.test.ts` (does not exist yet) cases.
- [x] Local: `npx vitest run packages/core/src/robots-ext.test.ts packages/audit/src/rules/site.test.ts packages/audit/src/fixhint-gate.test.ts` → pass · miss localizes to: parser vs rule
  ✓ `Tests 27 passed (27)` (P1–P16 + P-groups + P-robust, P17/P4/P5/P6/P15 via rule, Foo:bar retained)
- [x] End-to-end: `npm run typecheck && npm test` → green
  ✓ typecheck exit 0; suite `1317 passed | 2 skipped`, 3 failed — all 3 the known spawn-timeout flakes under load 9.87 (baseline.spawn ×2, init ×1), 20/20 green serially
### Phase 2: evidence (riskiest)
- Changes: `rules/ai-signals.ts`+test (H1–H8); `crawler.ts` capture + `types.ts` (`TdmrepEvidence`, `SiteContext.tdmrep/seedSignals` optional); `run.ts` `fetchTdmrep`+`wants`; matcher + T1–T8 in `run.test.ts`/`tdmrep.test.ts`.
- [x] Local: `npx vitest run packages/audit/src/rules/ai-signals.test.ts packages/audit/src/run.test.ts packages/audit/src/crawl` → pass · miss localizes to: extraction vs capture vs fetch
  ✓ `Tests 92 passed (92)` (H1–H8 + H-capture + H-robust, T1–T8, crawl/run suites green)
- [x] End-to-end: `npm test` → green
  ✓ `1337 passed | 2 skipped`, 1 failed — only the known baseline.spawn 20s flake, 8/8 green serially
### Phase 3: rule, table, renderers, docs
- Changes: `rules/ai-policy.ts` + registry/catalogue/battery; table rendering (extend #55 renderer helper) in `cli/src/render/{markdown,html}.ts` (headers per issue), summary ≤240 chars; fixtures; C1–C11 in `rule-pack-acceptance.test.ts`; docs + CHANGELOG.
- [x] Local: `npx vitest run packages/audit/src/rule-pack-acceptance.test.ts packages/mcp/src/prompts-resources.test.ts packages/cli/src/render` → pass · miss localizes to: rule logic vs table render vs catalogue
  ✓ `Tests 62 passed (62)` via render-matrix.test.ts — `packages/cli/src/render` holds no test files (see Amendments); C1–C11 + T4-rule + table checks green
- [x] End-to-end: `npm run validate` → green
  ✓ typecheck/lint/builds/smoke green; suite `1362 passed | 2 skipped` with only the 3 known spawn-timeout flakes under load 6–9 (20/20 green serially); first attempt also caught and fixed 8 real failures (prose/SARIF counts, pageCalls exclusion)
- [ ] Manual: PR lists M1–M4 (Cloudflare zone, tdmrep site) as owner-run
### Testing strategy
- Step 0 at implement: `gh issue view 56` for full P/H/T/C fixtures. Triggers: C1 Content-Signal ai-train=no + training bots allowed + no shared group → info; C2 Content-Signal ai-train=yes vs `__usage_ai-training` Disallow → warning; C3 Content-Usage train-ai=n + no shared group → info; C4 Content-Signal search=yes + OAI-SearchBot/Claude-SearchBot/PerplexityBot blocked → warning; C5 `noai` meta → info; C6 tdmrep `1` vs shared Allow → warning; C7 Bing meta ai-training:disallow vs shared Allow → warning; C8 Cloudflare managed fixture → zero warnings; C9 nothing present → one info; C10 all consistent → zero warnings; C11 regex over all messages.
- Edges: P5/P6/P13/P14 boundaries, T4/T5/T7 hostile evidence, C8 (Cloudflare file → zero warnings), C9 (nothing present → one info + all rows "not present"), C10 consistent.
### References
- bundle · issue #56 · IETF aipref drafts, W3C TDMRep (issue Sources)

> Coordination note (added after #57 v2_7 review): this rule is tagged `ai-search`. When #60 lands, verify whether its alias maps built-in rule categories or only `--only` tokens; if only tokens, re-tag this rule to `agents` (+ `agentGroup`, `specs`, `gateDefault`) in this change, otherwise it runs under neither `--only agents` nor the groups block and escapes #60's specs-per-agent-rule test.

## Amendments
- AMENDED 2026-12-14 #60 coordination [factual]: #60 landed first, so per the coordination note the rule is tagged `agents` (agentGroup `access`, 5 specs, gateDefault true, maps Content Signals) rather than `ai-search`; #60's agent-rule lists (rule-set, audit-only, prompts-resources, rule-pack-acceptance) now assert 4 rules and cloudflare coverage is 2/15.
- AMENDED 2026-12-14 phase 3 local path [factual]: `packages/cli/src/render` holds no test files; the render check ran as `packages/cli/src/render-matrix.test.ts` (62 passed with the other two files).
- AMENDED 2026-12-14 T-test placement [design, internal]: T1–T8 fetch/matcher/combiner tests live in the new `tdmrep.test.ts` (not `run.test.ts`), because the run.ts fetch only triggers once the rule registers in Phase 3; the T4 info finding is tested at rule level in the C-battery.
- AMENDED 2026-12-14 usage triggers [design, internal]: C3-style triggers use seed-path-effective prefs per group (attach-05: statements apply only where the group allows; group allow comes from #55's matrix), not any-stated-value; pinned by a P14 rule-level case (no trigger on a `*`-disallowed path).
- AMENDED 2026-12-14 train mirrors [design, internal]: the rule also emits info (never warnings) for the C2/C3 mirror disagreements (signal-no or usage-n against shared support; usage-y against shared oppose); no C-case covers them and C8/C10 stay warning-free.
- AMENDED 2026-12-14 contradiction severity [design, internal]: contradictions sit one level above the rule default (default info → warning), so a severity override escalates the whole rule instead of leaving warnings behind.
- AMENDED 2026-12-14 sarif note [factual]: the bundle's "`render/sarif.ts` mentions `ai-crawler-access`" was stale — no such mention exists and SARIF is generic over issues, so no SARIF change was needed.
- AMENDED 2026-12-14 test helper [design, internal]: `FakeFetcher.pageCalls()` now excludes `tdmrep.json` as site-evidence infrastructure, exactly like `llms.txt` — three exact-fetch-set pins (redirect A1, redirect-manual dispatch, sitemap loc filtering) keep asserting page fetches only.
- AMENDED 2026-12-14 count pins [factual]: first step to add a rule, so the registry-prose gates move 36→37 (README, rules-reference, CHANGELOG 0.3.0 line, SARIF rule lists 36/37→37/38); the TDMRep fetch fires only when the rule runs (pinned by a fetch-gating test).

## Ledger
- baseline a08c778: `npm run validate` → green (110 files / 1212 tests) on main before step 1.
- phase 1: `core/src/robots-ext.ts` (P1–P16 + groups + robust), `robots-invalid` accepts/validates the four directives, `rules/site.test.ts` (P17 + P4/P5/P6/P15 via rule + Foo:bar retained).
- phase 2: `rules/ai-signals.ts` (H1–H8 + seed-only crawler capture), `tdmrep.ts` (fetch + matcher + combiner, T1–T8), `SiteContext.tdmrep/seedSignals` (optional), per-evidence `siteRulesWanted(ruleSet, id)`.
- phase 3: `rules/ai-policy.ts` + registry/catalogue/battery + #60 list extensions, C1–C11 + T4-rule + table checks in rule-pack-acceptance, md/html sources tables + render tests, rules-reference entry + "AI usage signals" docs page + CHANGELOG, Content Signals coverage flipped (data file + mirror).
- exit check (order file): `robots-invalid` still flags `Foo: bar` (site.test.ts P17-retained) and no longer flags the four directives (P17, zero issues on the valid file).
- implementer: Muse Code session 01a27299 (branch `v0.4-agent-ready`).

## Plan Validation
Round 1 (fresh reviewer): MINOR-FAIL — one-table carrier/criteria missing, C1–C11 triggers not in bundle, seed-signal failure paths (unknown vs absent, real-seed-only) unhandled, TDMRep redirect/abort semantics inconsistent, consumer paths wrong/incomplete, #55 dependency not phase-split, parser error levels unspecified, escalation wording. All fixed in Plan.
Round 2 (same reviewer resumed, after a first re-check correctly found my edit had not been saved): all resolved; nits (3): C-triggers paraphrase the issue (Step 0 `gh issue view 56` mitigates), "~40 lines" parser estimate, `rule-set.test.ts` count pins unchecked.
VERDICT: PASS

## Review
Implementation review (read the seams + ran the gates this session):
- I1: the four directives are KNOWN; malformed values surface as `robots.txt line N:` findings via parser error notes; `Foo: bar` still flagged (site.test.ts P17 + retained). Style/`use` notes stay info-only.
- I2: RFC 9309 walk (consecutive UA lines open a group; only true group rules split); per-group signals/usage with 1-based lines; file-level license/agentmap.
- I3: vocab-07 semantics — only y/n count, bare key unknown, params ignored, unknown categories info-ignored; P12 combiner any-n-wins, covered at unit + rule level (P14: no trigger on disallowed paths).
- I4: fetchTdmrep mirrors fetchLlmsTxt (404 absent, non-2xx/oversize fetch_failed, cut-off malformed); matcher first-match with `*`/`$`; precedence file<header<meta; rules never fetch; fetch gated on the rule running (pinned test).
- I5: seed-only capture (entry.key === seedKey, real seed not sitemap depth-0), H1–H8 + capture test; skipped/non-HTML seed ⇒ undefined ⇒ rows read "not checked".
- I6: exactly one summary issue carries details.sources (10 rows) per audit across all C fixtures; rows carry source/scope/train/search/grounding/raw/line/maturity/honoredBy; absent sources read "not present".
- I7: C1/C3/C5/C9 info, C2/C4/C6/C7 warning, C8 info-only zero warnings, C10 zero warnings — all pinned.
- I8: C11 regex over every C-fixture message + fixHint; C5 alternatives worded as options.
- I9: registry + MCP catalogue + fixhint battery entries; `--only agents` assertions extended to 4 rules.
- Stop-line respected: #55 had landed (matrix/details/token file consumed); no crawler change beyond additive meta.aiSignals capture; no ESCALATE needed.
VERDICT: PASS
