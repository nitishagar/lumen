---
date: 2026-12-14T08:12:24+05:30  researcher: Claude (Sonnet 5.5)  git_commit: a08c778  branch: main  repository: nitishagar/lumen
topic: "GitHub issue #55 — agents: versioned AI user-agent data file with every vendor token and __usage_ai-training"
track: light  scale: medium  status: implemented
---
# Issue #55 AI user-agent data file — light bundle

## Intent
- Problem: AI token list is 10 hard-coded tokens in two groups (training/retrieval); no purpose, robots-obedience, fallback rules, per-token sources, or `__usage_ai-training`; matrix is cut to 280 chars.
- Proposed outcome: versioned data file (~34 entries + shared token), group-aware `robotsMatrixDetailed`, rebuilt `ai-crawler-access` with structured matrix evidence, new provenance warnings, deprecated `AI_CRAWLER_UAS` view, docs, CHANGELOG. Test IDs U1–U14, D1–D7, R1–R10 in test names.
- Constraints: Workers-safe data (`.ts` frozen object or `.json`); keep never-recommend-training rule; `robots-parser` stays (add a group scanner only if needed); no network in tests (rule I9); `npm run validate` green; issues 56/58/60 read this file.
- Open questions: Q1 use ai.robots.txt `robots.json` only in a non-shipped freshness job? · Q2 ads/preview bots in the main matrix or a collapsed "other" group? · Q3 default severity `info` vs `warning` for a blocked search bot · Q4 where structured matrix evidence lives (issue suggests `evidence.details`, optional field on `IssueEvidence`) and how Markdown/HTML renderers get it

## Research
- `AI_CRAWLER_UAS` is inline: asOf `2026-09-01`, sourceUrl = lumen's own file, 6 training + 4 retrieval (`ChatGPT-User` counted as retrieval) — `packages/audit/src/rules/ai-search.ts:16-21` [V]
- `aiCrawlerAccess` has 3 branches: `bypassed` → "matrix unknown"; `absent`/null body → allow-all message; else per-group `robotsMatrix` — `ai-search.ts:26-98` [V]
- Message embeds "retrieval N/M allowed" and "RETRIEVAL bots blocked (…)"; snippet is `token:allow|block` joined, `.slice(0,280)` — `ai-search.ts:66-83` [V]
- `robotsMatrix(body,url,tokens)` returns only `{token, allowed|null}`; one `robots-parser` call per token, `?? true` — `packages/core/src/robots.ts:104-114` [V]
- `robots-parser` is wrapped via a structural `ParsedRobots` type exposing only `isAllowed/getCrawlDelay/getSitemaps` — `robots.ts:20-26` [V]; v3.0.1 installed; it also has `getMatchingLineNumber(url, ua)` [V by probe]
- Probe: with groups `*`/Disallow:/, `__usage_ai-training`/Disallow:/, `Googlebot`/Allow:/ → `isAllowed(__usage_ai-training)=false` (own group works, underscore ok), `Applebot=false` (falls to `*`, ignores Googlebot), line numbers `GPTBot→2` (star group), `__usage_ai-training→5` [V]. Group name returned: not available (library reports line only).
- `IssueEvidence` is `{selector?, snippet?}` only — `packages/core/src/page.ts:26-29` [V]
- Provenance: `warnings.push('ai_crawler_uas_asOf:…')` and `…_source:…` — `packages/audit/src/run.ts:144-145` [V]; other consumer of the constant: `rule-pack-acceptance.test.ts:11,115-116` [V]
- Tests that pin today's output: `rule-pack-acceptance.test.ts:104-109` ("retrieval 3/4 allowed", "RETRIEVAL bots blocked (OAI-SearchBot)", snippet `OAI-SearchBot:block`); `crawl/robots-policy.test.ts:112` filters `ai_crawler_uas_` prefix [V]
- No `packages/audit/src/data/` and no `testing/fixtures/` directories exist today [V `ls`].
- Historical: none in thoughts/ concerns this (roadmap docs of 2026-09/11 predate it).

## Spec — invariants any change must uphold
- **I1 Own-group-first, then documented fallback, then `*`** for every token except the shared token. Observable: `matchedGroup` ∈ own|fallback:<t>|star|none (issue U2–U7). Edge: one group listing two agents (U9); case-insensitive agent names, CRLF+BOM (U8, U12).
- **I2 `__usage_ai-training` never takes its answer from `*`**; no own group → preference `unset`; own group → oppose/support by longest-match with Allow winning ties (U2, U4, U10, U11). `robots-parser` itself returns `*` answers for it today (probe) [V].
- **I3 Every row reports the deciding 1-based line** (or none) (U2–U4, completion criteria).
- **I4 Absent robots = all allowed, `none`; `bypassed` = unknown.** Corrected after validation: `robots-policy.ts:101` maps any status ≥400 to evidence `{body:null,outcome:'absent'}` and `RobotsEvidenceOutcome` is `ok|absent|bypassed` (`types.ts:58`); a robots 429/5xx/network failure yields `disallowAll` policy, so `run.ts:74` throws `LumenSeedDisallowedError` before any site rule runs — the rule never sees a disallow-all matrix (issue R8's third clause is therefore pre-existing audit behaviour, pinned not re-implemented). [V by validator]
- **I5 Never recommend allowing/blocking training**; no message or fixHint matches `/(should|recommend(ed)?)\s+(block|allow|disallow)/i` (R9). Existing wording is "no recommendation" (`ai-search.ts:76`) [V].
- **I6 Summary line ≤240 chars; full matrix lives in structured evidence**, one row per data-file token with `token,vendor,purpose,allowed,matchedGroup,line,obeysRobots` (R2, R3); Markdown and HTML reports render the table with header `| Token | Vendor | Purpose | Allowed | Matched group | Obeys robots.txt |` (R4).
- **I7 Tokens whose vendor says robots.txt may not apply** (ChatGPT-User, Google-Agent, Perplexity-User, Amzn-User, meta-externalfetcher) carry that label everywhere, plus IP-list URL when known (R5).
- **I8 Data file schema is test-enforced** (D1–D7): unique case-insensitive tokens, `^[A-Za-z_-]+$`, enum purpose/obeysRobots, https URLs, ISO `verifiedOn` ≤ `asOf`, valid `fallbackTo`. Compat: `AI_CRAWLER_UAS` still exported, `@deprecated`, `training`/`retrieval` still hold today's exact 10 tokens (D7).
- **I9 Provenance warnings become `ai_user_agents_asOf:<date>` and `ai_user_agents_schema:<n>`; old `ai_crawler_uas_*` removed** (R7); update the test at `rule-pack-acceptance.test.ts:115` and the prefix filter at `robots-policy.test.ts:112` accordingly.
- **I10 Contradiction finding (info) fires for search/retrieval blocked while vendor training allowed, not the reverse** (R6).
- Bounding assumptions: Ads/preview tokens' placement is Q2; severity default unchanged unless Q3 resolved; freshness-check CI job (issue step 6) is optional/follow-up; ByteDance `Bytespider` ships as `unknown`/unverified.

## Verification Surface
- Commands: typecheck `npm run typecheck` · lint `npm run lint` · test-all `npm test` · full `npm run validate` (`package.json:16-19` [V]) · **test-one** `npx vitest run packages/core/src/robots.test.ts` (`-t "U6"` by name) (`CONTRIBUTING.md`, `thoughts/shared/VERIFICATION_SURFACE.md` [V])
- Oracle: RFC 9309 behaviour via `robots-parser` for ordinary tokens (probe above); optional differential vs google/robotstxt (issue; not required) | for fallback/`__usage_ai-training` no oracle — the issue's U/R tables are the spec.
- Run & drive: `lumen audit <url> --only ai-crawler-access --format md` (issue M1–M4); offline path through `audit()` helper + `FakeFetcher` in `rule-pack-acceptance.test.ts:1-40` [V].
- Fixtures: `FakeFetcher`/`makeTestDeps` in `packages/audit/src/testing/` [V per VERIFICATION_SURFACE.md]; robots fixtures dir `packages/audit/src/testing/fixtures/robots/` does not exist yet (issue asks to create); R10 needs the Cloudflare managed robots.txt text copied from the vendor page (network read needed at authoring time).
- Gaps: R4 HTML/Markdown table assertions — renderer files not yet read `[R]`; `fixhint-gate.test.ts` battery requirement for new findings not yet read `[R]`.

## Hard Cores
- Group-aware matching with documented fallbacks and the `__usage_ai-training` no-`*` rule (`robotsMatrixDetailed`, since `robots-parser` returns line numbers but not group names).

## Coverage & Open Questions
- Not searched: report renderers (Markdown/HTML) and `IssueEvidence` consumers (JSON contract / SARIF tests); `fixhint-gate.test.ts`; site docs rules-reference page; CHANGELOG format.
- Unconfirmed `[R]`: renderer extension point for tables; whether adding optional `details` to `IssueEvidence` breaks `json-contract.test.ts`; vendor token table accuracy (issue-supplied, vendor pages not fetched).

## Plan
scale: medium · phases: 3 · riskiest: Phase 2 — fallback/`__usage_ai-training` semantics layered on robots-parser · earliest check: `npx vitest run packages/core/src/robots.test.ts` (U1–U14) green
done means: every box below ticked, `npm run validate` green, `AI_CRAWLER_UAS` still exported/deprecated, no `ai_crawler_uas_*` warning left · stop and ask only if: a U-case contradicts robots-parser in a way a thin scanner can't fix, a locked contract test (json-contract, models, output-shapes) fails for a reason other than the new additive field, or a vendor-table fact looks wrong
questions: Q1 → carried: assumption — ai.robots.txt NOT copied or shipped; freshness job is a follow-up · Q2 → carried: assumption — all tokens are matrix rows; summary counts only training/search/user-fetch/control, ads/preview/generic fold into "other N" · Q3 → carried: assumption — severity stays `info` (rule default untouched) · Q4 → answered: Phase 3 (optional `evidence.details`, rendered by CLI renderers)

### Current state → Desired end state
- 10 inline tokens, 2 groups, `robotsMatrix` → `{token,allowed}` only (`ai-search.ts:16-21,59-60`, `robots.ts:104-114` [V]) → data file (≈35 entries) + `robotsMatrixDetailed`; verified by D1–D7, U1–U14.
- Matrix only in a ≤280-char snippet (`ai-search.ts:83` [V]) → full matrix in `evidence.details`, ≤240-char summary; verified by R1–R10.
- Provenance `ai_crawler_uas_*` (`run.ts:144-145` [V]) → `ai_user_agents_asOf/schema`; verified by R7.
### Not doing
- Freshness CI job, differential test vs google/robotstxt, human `--verbose` flag, `Content-Signal`/policy checks (#56), manual checks M1–M4 (need real sites; listed in PR description for the user).
### Approach & design notes
- Invariants → mechanism: I8 → `packages/audit/src/data/ai-user-agents.ts` (frozen TS object, Workers-safe) + `ai-user-agents.test.ts` D1–D7. I1/I3 → `robotsMatrixDetailed` collects the set of lower-cased `User-agent:` names (BOM/CRLF-safe line scan, ~25 lines) to decide `matchedGroup`; allow/line come from robots-parser: `isAllowed(url, effectiveToken)` + `getMatchingLineNumber` (own → token; fallback → first `fallbackTo` token with a group; else token via `*`) — no path matching reimplemented. I2 → shared token: no own group ⇒ `preference:'unset'` without calling the library (it would return the `*` answer, probe [V]); own group ⇒ oppose/support only if a rule line matched, else unset (assumption). I4 → absent passes `''` (all allowed, `none`), `bypassed` branch untouched. I5/I10 → rule builds summary + one contradiction issue only for search-purpose token blocked via `star` while same-vendor training token allowed via `own`; wording is descriptive, no "should". I6 → `IssueEvidence.details?` (additive, `page.ts:26-29`) holding `{matrix,sources,preference,asOf,schemaVersion}`; `sanitizeIssue` allowlist (`sanitize.ts:26-31` [V]) would DROP it, so extend it to deep-sanitize strings of plain JSON; CLI renderers `packages/cli/src/render/markdown.ts`/`html.ts` get a matrix section (exact header from R4; HTML footer lists `sources`). I7 → row `note` "robots.txt may not apply" + `ipListUrl` for `obeysRobots` ∈ partial/unknown user-fetch tokens. I9 → run.ts warnings swapped; tests at `rule-pack-acceptance.test.ts:115` and `robots-policy.test.ts:112` updated.
- Failure & concurrency: pure synchronous functions, no shared state; malformed/hostile robots body (U13) must not throw — wrap library calls, `allowed:true`/`none` fallback.
- Blast radius: `AI_CRAWLER_UAS` users: `run.ts`, `rule-pack-acceptance.test.ts`, `ai-search.ts` only [V grep]; `robotsMatrix` stays exported unchanged; `IssueEvidence` consumers: `sanitize.ts`, `fingerprint.ts` (selector only) [V]. Rollback: revert PR; reports from older versions lack `details` (optional).
- Interrogation: could break → `models.test.ts:137` Issue-shape lock (evidence keys not locked [V]), JSON contract, SARIF; riskiest → Phase 2 (U10 tie-break and U14 are library-dependent, pinned by tests); not taken → replacing robots-parser (issue forbids), full own matcher (more code, drift).
- Simplicity: no new dependency; no config knob; scanner is the only bespoke parser and exists because the library hides group identity.
- Verification design: Phase 2 uses pure unit tests (no fetcher); Phase 3 uses `audit()`+`FakeFetcher` (`rule-pack-acceptance.test.ts`); R10 fixture text must be copied from Cloudflare's managed-robots docs page (needs one web read at implement time; URL+date in a comment); Gap: R4 HTML/MD tests live in `packages/cli` (new test files beside `render/`).

### Phase 1: data file, loader, provenance
- Step 0: `gh issue view 55` — its D/U/R tables, token table and Sources are the authoritative case/data definitions; test names carry the case ID.
- Changes: `packages/audit/src/data/ai-user-agents.test.ts` (new, D1–D7); `packages/audit/src/data/ai-user-agents.ts` (`{schemaVersion:1, asOf, entries:[…]}` frozen, fields per issue schema, every table row + `__usage_ai-training`, `verifiedOn` = ISO date, vendor `sourceUrl`s from issue Sources); `ai-search.ts` — import it, keep `AI_CRAWLER_UAS` as `@deprecated` view with the same 10 tokens; `run.ts:144-145` → `ai_user_agents_asOf:<asOf>`, `ai_user_agents_schema:<n>`; update the two tests named in I9.
- [x] Local: `npx vitest run packages/audit/src/data/ai-user-agents.test.ts` (D1–D7 in test names) → all pass · miss localizes to: data file
  ✓ `Test Files 1 passed (1)` · `Tests 8 passed (8)` (D0–D7)
- [x] End-to-end: `npm test` → green (provenance tests updated; R7 case in `rule-pack-acceptance.test.ts`)
  ✓ `Test Files 111 passed | 1 skipped (112)` · `Tests 1220 passed | 2 skipped (1222)` (earlier full runs flaked on spawn timeouts under box load 9+; green in isolation and on retry at low load)
### Phase 2: `robotsMatrixDetailed` (riskiest)
- Changes: `packages/core/src/robots.ts` — add `robotsMatrixDetailed(body,url,entries)` returning `{token,allowed,matchedGroup,line?,preference?}`; export from `core/src/index.ts`; extend `ParsedRobots` with `getMatchingLineNumber`; tests in `packages/core/src/robots.test.ts` named U1–U14 (U14 pins robots-parser's underscore behaviour, U12 BOM+CRLF). Mapping rules: library line `-1` ⇒ `line` omitted and `matchedGroup:'none'` when no group applies; own group but no rule matching the path ⇒ `preference:'unset'` (test U4b pins it); added test U15: odd agent lines (`GPTBot/1.0`, extra whitespace, trailing comment) — scanner `matchedGroup` and the library's answer must agree (line ≥1 whenever `own`/`star`/`fallback` and a rule exists). Equal-length Allow/Disallow tie → Allow confirmed by probe (U10).
- [x] Local: `npx vitest run packages/core/src/robots.test.ts` → U1–U14 pass · miss localizes to: scanner (group) vs library (allow/line)
  ✓ `Test Files 1 passed (1)` · `Tests 27 passed (27)` (10 pre-existing + U1–U15 incl. U4b/U6b)
- [x] End-to-end: `npm run typecheck && npm test` → green
  ✓ typecheck clean (all workspaces) · `Tests 1238 passed | 2 skipped (1240)`, exit 0
### Phase 3: rule output, evidence, renderers, docs
- Changes: `core/src/page.ts` add `details?`; `sanitize.ts` deep-sanitize it (+test); `ai-search.ts` rebuild `aiCrawlerAccess` (summary ≤240, `details`, user-fetch note, contradiction issue, fixHints non-empty); `cli/src/render/markdown.ts`+`html.ts` matrix section; `site/src/pages/docs/rules-reference.astro:47`; `CHANGELOG.md` `[Unreleased]` (rule output, renamed warnings, deprecated export); tests R1–R10 in `rule-pack-acceptance.test.ts` (update, don't delete, the existing retrieval-blocked test), fixtures in `packages/audit/src/testing/fixtures/robots/`, renderer tests R4 in `packages/cli`.
- [x] Local: `npx vitest run packages/audit/src/rule-pack-acceptance.test.ts packages/audit/src/report/sanitize.test.ts packages/audit/src/fixhint-gate.test.ts packages/cli/src/json-contract.test.ts packages/core/src/models.test.ts packages/mcp/src/output-shapes.test.ts` + renderer tests + sarif test (`grep -rln sarif packages/cli/src`) → R1–R10, gate and contracts pass · miss localizes to: rule builder vs sanitize vs fixture
  ✓ `Test Files 8 passed (8)` · `Tests 76 passed (76)` (acceptance + sanitize + fixhint-gate + json-contract + models + output-shapes + render-matrix + render) · `test/sarif-schema.test.mjs: 3 passed`
- [x] End-to-end: `npm run validate` → typecheck, lint, worker build (size cap), site build, tests, CLI smoke green; (no local site to drive the CLI against; the `audit()`+`FakeFetcher` e2e is the drive)
  ✓ `Tests 1252 passed | 2 skipped (1254)` · `cli-smoke: smoke green — lumen answered the initialize handshake` · exit 0 (two earlier runs flaked on the documented spawn timeouts under external box load; the flaked file passes 8/8 in isolation)
- [ ] Manual: PR description lists M1–M4 as pending for the owner (M1+M4 also driven locally against a stub server: no-robots site prints the 34-row md table and matching JSON details; M2/M3 still pending for the owner)
### Testing strategy
- Edges: U8/U9/U12/U13 (case, shared group, BOM/CRLF, unknown bot), R8 (bypassed → "matrix unknown"; robots 404 → evidence `absent` → all-allowed rows; robots 5xx/429 → audit rejects with `LumenSeedDisallowedError` before the rule — the test fails if the rule starts emitting a matrix there), R9 regex over every fixture.
### References
- bundle sections · issue #55 · `ai-search.ts`, `robots.ts`, `sanitize.ts`

## Amendments
- AMENDED 2026-12-14 R8 5xx/429 rejection class [factual]: the bundle's Testing strategy names `LumenSeedDisallowedError`, but `robotsGate` maps 5xx/429/network failures to `LumenRobotsUnreachableError` (`robots-policy.ts` `unreachable()`); the R8 test asserts the real class for 500/503/429.
- AMENDED 2026-12-14 U5 priority note wording [design, internal]: matrix rows carry no vendor names, so the shared-signal note reads "`<token>`'s own group takes priority for its vendor"; vendor attribution rides in the same row's `vendor` field and the data file.
- AMENDED 2026-12-14 summary length guarantee [design, internal]: blocked-token naming is adaptive (2→1→0 names, first fit ≤240 wins, counts-only fallback), so I6/R2 holds for every robots body by construction, not just the fixtures.
- AMENDED 2026-12-14 evidence row `line` shape [design, internal]: evidence rows carry `line: number | null` (always present) so R3 ("each row has line") holds literally while null reads as I3's "none".

## Ledger
- baseline a08c778: `npm run validate` → green (`Test Files 110 passed | 1 skipped (111)`, `Tests 1212 passed | 2 skipped (1214)`, cli-smoke green)
- implemented 2026-12-14 on branch `v0.4-agent-ready` (worktree /tmp/lumen-v04): phases 1–3 per plan + 4 AMENDED lines above; `npm run validate` green at exit (`Tests 1252 passed | 2 skipped (1254)`)
- data provenance: vendor table from issue #55; verified at authoring time — Cloudflare managed block (R10 fixture, exact directives from the vendor docs page), Perplexity IP-list URLs, Claude-Agent SAIL IP file (`unknown` obedience: the vendor doc states no robots.txt behavior), Google user-triggered JSON unverifiable (404) so no `ipListUrl` on the three Google user-fetch tokens
- `robots-parser` edge behavior pinned by probe before coding: exact (non-prefix) UA match, strips `#` comments and `/version`, tolerates BOM/CRLF/leading whitespace; U14 pins the raw underscore answer the I2 special case exists for

## Plan Validation
Round 1 (fresh reviewer): MINOR-FAIL — I4 mis-cited (robots failures never reach the rule), case tables not inline, `-1`/unset mapping and scanner-vs-library agreement unpinned, contract tests missing from local check. All fixed in Plan/Spec I4.
Round 2 (same reviewer resumed): earlier findings resolved; nit — where `unreachable()` becomes a policy not traced; R8 test settles it.
VERDICT: PASS

## Review
Reviewed the worktree diff (15 modified + 4 new files) against the Spec invariants and the issue's D/U/R tables:
- I1/I2/I3: `robotsMatrixDetailed` implements own→fallback→star→none with library-sourced allow/line; the shared token skips the library without an own group; U1–U15 (incl. U4b/U6b) pin every row shape. The scanner normalization (strip `#`, cut `/version`, exact compare) matches the probed library behavior, including the non-obvious cases (`GPTBot Extra` does NOT match, leading whitespace DOES).
- I4: null body → all-allowed/`none`; bypassed branch untouched; R8 pins absent rows and the 5xx/429/503 rejection with the real `LumenRobotsUnreachableError` class (amendment 1 verified against `robots-policy.ts`).
- I5/I10: R9 regex sweeps all fixtures; the contradiction fires only star-blocked-search + own-allowed-training per vendor, with the reverse pinned silent.
- I6: adaptive naming guarantees ≤240 by construction (amendment 3); R2 covers 6 bodies; R3/R4 pin details shape, the exact md header, and the html `<tr>` count.
- I7/I8/I9: R5 pins the 5 labels + 2 IP URLs; D0–D7 pin the 34-entry schema; no `ai_crawler_uas_` remains outside tests; `AI_CRAWLER_UAS` still exports the same 10 tokens.
- Live drives (beyond the plan): real CLI against a stub server with no robots.txt prints the 34-row md table and JSON details with identical answers (M1/M4); with the R10 body it prints real line numbers and the 2-name adaptive summary (229 chars).
- Not this step's bug: `--only ai-crawler-access` still ran every rule in the live drive — the known #60 `--only` forwarding break (`composition/node.ts`), confirmed as #60's premise.
VERDICT: PASS
