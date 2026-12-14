---
date: 2026-12-14T08:30:00+05:30  researcher: Claude (Sonnet 5.5)  git_commit: a08c778  branch: main  repository: nitishagar/lumen
topic: "GitHub issue #60 — agents: agents category, four result groups and spec maturity metadata"
track: light  scale: medium  status: implemented
---
# Issue #60 agents category, groups, maturity metadata — light bundle

## Intent
- Problem: agent rules sit under the free-string category `ai-search`; agent findings lower the seed page's SEO score; no spec-maturity/version/source metadata, so draft-spec rules can fail CI; no mapping to Lighthouse Agentic Browsing / Cloudflare agent-readiness; provenance is free-text warnings.
- Proposed outcome: `agents` category (`ai-search` kept as deprecated alias for one release), four groups Access/Understanding/Action/Commerce shown as passed/total in JSON/human/MD/HTML, additive rule metadata (`specs`, `maps`, `gateDefault`), gate excludes `gateDefault:false` rules unless opted in, structured `report.provenance.vendoredData[]`, mapping data file + docs coverage page + "Agent readiness" page.
- Constraints: additive/optional SPI changes; `json-contract.test.ts` and SARIF schema test updated; old provenance warnings kept one release; no Cloudflare "level" yet (suggested); other v0.4 rules (#55–#59) land in this structure.
- Open questions: Q1 group as category token (`agents:access`) vs separate `agentGroup` field · Q2 do agent findings stop counting toward page SEO score (shifts users' scores) · Q3 show a Cloudflare level equivalent now or wait for v0.5 (issue suggests wait)

## Research
- Categories are free strings per entry in `BUILT_IN_RULES`; agent rules use `['ai-search']`: `content-in-raw-html` (page), `ai-crawler-access`, `llms-txt` (site) — `packages/audit/src/rules/rule-set.ts:60,68,69` [V]
- `BuiltinSpec = {id, defaultSeverity, categories, make, kind}` — no maturity/spec fields — `rule-set.ts:24-30` [V]
- `builtInRuleMetadata()` returns only `{id, defaultSeverity, categories}` — `rule-set.ts:80-81` [V]
- `--only` tokens = rule ids ∪ `ALL_CATEGORIES` (derived from registry); unknown token → `ConfigError` listing valid tokens; plugin rules filtered by id/category — `rule-set.ts:100-132` [V]. A new category is therefore automatically a valid token; a `agents:access` token style would also work without parser change (colon is just a string) [V by reading the filter].
- CLI help text names `ai-search` as the `--only` example — `packages/cli/src/help.ts:65` [V]
- Gate: `countIssuesAtOrAbove(issues, threshold)` takes only issues (no rule metadata) — `packages/core/src/gate.ts:22-28` [V]; callers: CLI `cmd/audit.ts:123` [V] and MCP `server.ts:25` (import only) [R]
- Plugin SPI `AuditRule` has `categories: string[]` (shape check at `packages/core/src/rules.ts:16-28`) [V]; additive optional fields must not fail `looksLikeAuditRule`.
- Provenance today = `warnings.push` strings in `run.ts` (`ai_crawler_uas_*` :144-145, `schema_required_props_version:` :140) [V]
- Score: per-page 100 − 10/error − 3/warning, site = mean; site-rule issues attach to seed page (`attributeSiteIssues`, `run.ts:266`) — claim from issue; `score.ts` not read `[R]`
- MCP rules catalogue exists at `packages/mcp/src/rules-catalog.ts` [V file exists; content not read `[R]`]
- JSON contract test: `packages/cli/src/json-contract.test.ts`; exit-code contract: `packages/cli/src/exit-codes.test.ts` [V exist]; SARIF schema test location not found `[R]`.
- Historical: none in thoughts/ on agent groups.

## Spec — invariants any change must uphold
- **I1 `--only agents` runs exactly the agent rules; `--only ai-search` still works and prints a deprecation note** (acceptance). Observable: `createRuleSet` filter, `rule-set.ts:118-120`. Edge: plugin rules declaring `ai-search`; unknown-token error text lists valid tokens.
- **I2 Metadata is additive and optional on plugin rules; built-in agent rules must each declare ≥1 spec with maturity + URL** (unit test enforces). Maturity enum: rfc|w3c-rec|w3c-cg-draft|ietf-draft|vendor-convention|proposal|non-standard. Edge: plugin rule with no metadata still loads.
- **I3 Findings from rules with `gateDefault:false` never raise a non-zero exit under `failThreshold` unless opted in** (`gate.includeDraftSpecs: true` or rule listed in config); covered in `exit-codes.test.ts`. Edge: the gate helper currently has no rule metadata (`gate.ts:22`) so gating info must reach it; MCP gate path (`server.ts`) must agree with CLI.
- **I4 JSON report gains `agents.groups.{access,understanding,action,commerce}` with `{passed,total,findings}`; empty groups (action, commerce) present** and contract tests/SARIF test updated; compat: consumers of the existing report keep working (additive only).
- **I5 Provenance moves to `report.provenance.vendoredData[]` `{name,version,asOf,source}`; legacy warning strings still emitted for one release.** Edge: #55 renames its own warnings to `ai_user_agents_*` — both ship the same release.
- **I6 `builtInRuleMetadata()`, `lumen config show`, MCP rules catalogue and docs rules reference expose `specs/maps/gateDefault`**; locked MCP tool names/schemas must not change (`schema-contract.test.ts`, per VERIFICATION_SURFACE) and concise payload key sets are oracle-locked (`output-shapes.test.ts`).
- **I7 Mapping data file lists every Lighthouse agentic audit id (agent-accessibility-tree, webmcp-form-coverage, webmcp-registered-tools, webmcp-schema-validity, cumulative-layout-shift, llms-txt, ard-schema) and Cloudflare check with lumen status (covered | not yet)**; rendered as a docs coverage page.
- **I8 Human output: one `Agents  Access 3/4  Understanding 1/3  Action –  Commerce –` line; Markdown/HTML sections per group with maturity label.**
- Bounding assumptions: Q1–Q3 undecided; no single agent score; group membership of future rules (#56 access, #58 access, #59 understanding) per issue's table; ads/other classification not in scope.

## Verification Surface
- Commands: typecheck `npm run typecheck` · lint `npm run lint` · test-all `npm test` · full `npm run validate` (`package.json:16-19` [V]) · **test-one** `npx vitest run packages/cli/src/exit-codes.test.ts` (`-t <name>`) ([V] per `thoughts/shared/VERIFICATION_SURFACE.md`)
- Oracle: `packages/cli/src/json-contract.test.ts` (report shape lock), `exit-codes.test.ts` (gate), `packages/mcp/src/schema-contract.test.ts` + `output-shapes.test.ts` (MCP lock) — confirm no accidental contract break; cannot confirm group semantics.
- Run & drive: `lumen audit <url> --only agents --format md|json` via `packages/cli/src/spawn.ts`-based tests; offline `FakeFetcher` e2e (`packages/audit/src/e2e.test.ts`).
- Fixtures: `FakeFetcher`, `makeTestDeps`, `makePage` (`packages/audit/src/testing/`) [V per VERIFICATION_SURFACE].
- Gaps: no existing structure for "passed/total per group" — defining "passed" (a rule ran with no finding vs. info finding) is unspecified by the issue.

## Hard Cores
- Backward-compatible gating + report contract: threading rule metadata (`gateDefault`) to the exit-code decision while adding the `agents` block without breaking JSON/SARIF/MCP contracts.

## Coverage & Open Questions
- Not searched: `report/assemble.ts` and `score.ts` internals; SARIF writer; Markdown/HTML renderers; `lumen config show`; MCP gate code; Action README; docs/site rules-reference generation.
- Unconfirmed `[R]`: where `gateIssues` is built in `cmd/audit.ts:~110-123`; how MCP applies the threshold; score attribution of site issues; SARIF schema test path. The plan validator must re-verify the first two before any design that touches the gate.
- Dependency: issue text says do #60 early so #55–#59 declare `specs`/group; #55 does not require it.

## Plan
scale: medium · phases: 3 · riskiest: Phase 2 — gate exclusion + `agents` block across CLI/MCP/JSON contracts · earliest check: `npx vitest run packages/cli/src/exit-codes.test.ts packages/cli/src/json-contract.test.ts` green with the new case
done means: every box ticked, `npm run validate` green, `--only agents` and `--only ai-search` both run the three agent rules, no draft-spec finding gates by default · stop and ask only if: a locked contract (`json-contract`, `schema-contract`, `output-shapes`, `packages/mcp/src/prompts-resources.test.ts` catalogue parity) needs a non-additive change, or scoring (Q2) must change to make a test pass
questions: Q1 → carried: assumption — group is a separate optional field `agentGroup` on `BuiltinSpec` (no new `--only` token) · Q2 → carried: assumption — SEO score and attribution (`attributeSiteIssues`) UNCHANGED this issue; groups are additive; any score change is a follow-up with a minor-version note · Q3 → carried: assumption — no Cloudflare level now (v0.5)

### Current state → Desired end state
- Agent rules categorised `ai-search`; `BuiltinSpec` has no spec metadata (`rule-set.ts:24-30,60,68-69` [V]) → category `agents` + `agentGroup`, `specs`, `maps`, `gateDefault` exposed by `builtInRuleMetadata()` (`rule-set.ts:80`); verified by a registry test.
- Gate counts all issues (`cli/src/cmd/audit.ts:122-123`, `mcp/src/server.ts:573-577` [V]) → both drop issues from rules in `report.gate.ignoredRuleIds`; verified in `exit-codes.test.ts` (injected `auditRunner`, line 66 [V]) + `output-shapes.test.ts` (MCP `passesThreshold`). Behaviour change, stated: `llms-txt` (proposal) becomes `gateDefault:false`, so it stops gating for users at `--fail-threshold info` (incl. Action input `fail-threshold`, `action/action.yml:19-20`) unless `gate.includeDraftSpecs`/severity override; `ai-crawler-access` (RFC 9309 basis) and `content-in-raw-html` (heuristic, declared `non-standard`) keep `gateDefault:true` so current gating is otherwise unchanged. CHANGELOG + Action README + CI docs say so.
- Provenance only as warning strings (`run.ts:140-145` [V]) → also `report.provenance.vendoredData[]`.
### Not doing
- Score/attribution change (Q2), Cloudflare level (Q3), Action/WebMCP/Commerce rules (groups ship empty), new `--only` token syntax.
### Approach & design notes
- Invariants → mechanism: I1 → categories `['agents']` + alias map `{'ai-search':'agents'}` applied to `config.only` in `createRuleSet` (`rule-set.ts:~110-125`), alias use recorded as warning `deprecated_category:ai-search` and printed by the CLI as a stderr note; plugin rules declaring `ai-search` are matched through the same alias. I2 → optional fields on `BuiltinSpec` and on the plugin SPI type (`core/src/rules.ts`), shape guard `looksLikeAuditRule` untouched; unit test: every built-in with category `agents` has ≥1 `specs[]` entry with url+maturity. I3 → `gateDefault:false` (built-in: `llms-txt` only; plugin rules via the optional SPI field) → pure `computeIgnoredRuleIds(metadata, plugins, config)` in `rule-set.ts`, called by `run.ts`, computes `report.gate.ignoredRuleIds` = rules with `gateDefault:false` minus (config `gate.includeDraftSpecs` true ⇒ none, or rule id present in `severityOverrides`); new config key `gate:{includeDraftSpecs:boolean}` validated like `history` (`core/src/config.ts:46,77-78,260-265` [V]); CLI and MCP filter by it before `countIssuesAtOrAbove` (core gate helper unchanged); MCP's `failThreshold` stays a per-call argument — it only consumes `report.gate`, computed with whatever config the engine ran with (no MCP config key added). I4 → `report.agents.groups` built in `report/assemble.ts` from rule-set metadata + issues: `total` = agent rules that ran in the group, `passed` = those with no finding of severity ≥ warning (assumption, documented), `findings` = issue count; Action/Commerce `{passed:0,total:0,findings:0}`. I5 → `report.provenance.vendoredData[]` pushed beside the existing warnings. I6 → `mcp/src/rules-catalog.ts` is a Worker-safe literal pinned by `packages/mcp/src/prompts-resources.test.ts:22` against `builtInRuleMetadata`: add optional `agentGroup/specs/gateDefault` to the three agent entries and extend that parity test to compare them; `lumen config show` (`cli/src/cmd/*`, locate by `grep "config show"`) prints the metadata. I7 → `packages/audit/src/data/agent-coverage.ts` frozen table + docs page. I8 → human line and Markdown/HTML sections in `cli/src/render/*`.
- Failure & concurrency: pure computation after rules ran; if a rule failed (`site_rule_failed`), it counts as total but not passed (assumption); empty/aborted report still carries a zeroed `agents` block.
- Blast radius [V grep]: `builtInRuleMetadata` callers `audit/src/index.ts`, `rule-set.test.ts`, `actionable.test.ts`, `mcp/rules-catalog.ts`, `prompts-resources.test.ts`; `ai-search` literals in `rules/ai-search.ts` (3 rules), `rules/integrity.ts:260` (`content-in-raw-html` rule object hard-codes its own categories — change to `['agents']`; NEW test in `rule-set.test.ts` asserts registry categories == rule-object categories for every built-in; `rule-pack-acceptance.test.ts:29,46` (test name + unknown-token error listing `ai-search`) updated explicitly), `rule-pack-acceptance.test.ts`, `help.ts` + `__snapshots__/help-spawn.test.ts.snap`, `site/.../rules-reference.astro`, `cli-reference.astro`; report type `SiteAuditReport` (`core/src/page.ts:95`, add optional `agents/gate/provenance`), `report/assemble.ts`, baseline diff (unaffected: uses issues), SARIF renderer + `test/sarif-schema.test.mjs` (additive), MCP `auditPayload`. Rollback: revert; new fields optional, old warnings retained.
- Interrogation: could break → MCP concise payload key set (`output-shapes.test.ts`) if `report.agents` leaks into it (don't add it to concise); riskiest → Phase 2; not taken → changing `countIssuesAtOrAbove` signature (touches every caller).
- Simplicity: one new config key; no new dependency; mapping file is data only.
- Verification design: Gap "what is passed" is decided above (documented in docs page); contract tests extended in place; MCP Worker bundle stays free of `@lumen-seo/audit` (catalog literal).

### Phase 1: category, alias, metadata
- Pre-existing defect found 2026-12-14 (blocks this phase's headline criterion): `lumen audit --only <x>` is silently ignored on the real CLI path — `cli/src/cmd/audit.ts:48-57` builds `scope.only`, but `cli/src/composition/node.ts:74` builds `effectiveScope = { privateScope, canonicalOrigin }` and never forwards `only`, so `audit-adapter.ts:117` sees `undefined`. Probe: `node packages/cli/bin/lumen.js audit https://127.0.0.1:9/ --allow-private --only bogus-token --max-pages 1` should fail with `unknown category or rule id` before any network (`createRuleSet` runs before the robots gate, `audit/src/run.ts:51` vs `:63` [V]) but proceeds to the network [V by probe]. Fix in this phase: forward `only` in `node.ts:74` (plus any other `RunnerScope` fields added later; #58 adds `probeAgents` through the same line). Failing-first CLI-level test (modelled on `packages/cli/src/allow-private.spawn.test.ts` — in-process `http.createServer` on 127.0.0.1 + `--allow-private --max-pages 1 --fail-threshold off`, hit counter for the zero-request assertion; new file `packages/cli/src/audit-only.test.ts`): `--only bogus-token` exits 2 with the ConfigError text and makes zero requests; `--only agents` against a local fixture server runs only the agent rules. Engine-level `audit()` tests alone cannot catch this.
- Changes: `rule-set.ts` (fields, categories, alias, `builtInRuleMetadata`), `core/src/rules.ts` (optional SPI fields), `cli/src/help.ts:65` (example → `agents`), CLI deprecation note, `mcp/src/rules-catalog.ts`+test, `lumen config show`; tests: `--only agents` ≡ three agent rules, `--only ai-search` same + warning, unknown-token error still lists tokens, every agent rule has a spec (maturity+url), plugin rule without metadata loads.
- [x] Failing test first: `packages/cli/src/audit-only.test.ts` (above) fails before the `node.ts:74` fix.
  ✓ pre-fix (node.ts change stashed): `Failed Tests 3` — bogus-token exits 2, agents subset, ai-search deprecation; post-fix all pass
- [x] Local: `npx vitest run packages/cli/src/audit-only.test.ts packages/audit/src/rules/rule-set.test.ts packages/audit/src/rule-pack-acceptance.test.ts packages/mcp/src/prompts-resources.test.ts` → pass (incl. category-consistency and spec-per-agent-rule tests) · miss localizes to: rule-set / rule-object categories / catalogue drift; also `npx vitest run packages/cli/src/help-spawn.test.ts` after updating the snapshot deliberately
  ✓ `Tests 56 passed (56)`; help-spawn green after deliberate 1-line snapshot update
- [x] End-to-end: `npm run typecheck && npm test` → green
  ✓ typecheck clean; full suite `1295 passed | 2 skipped` via split schedule (external box load flaked one 20s spawn timeout in parallel runs; see Ledger)
### Phase 2: gating, report block, provenance (riskiest)
- Changes: `core/src/config.ts` (`gate`), `core/src/page.ts:95` (`SiteAuditReport` optional `agents/gate/provenance`), `run.ts` (ignoredRuleIds via `computeIgnoredRuleIds`, provenance), `report/assemble.ts` (`agents.groups`, `gate`, `provenance`), CLI `cmd/audit.ts:122` and MCP `server.ts:573-577` filter; update `json-contract.test.ts`, `config.test.ts`; SARIF contract is `test/sarif-schema.test.mjs` (+ `test/schemas/sarif-2.1.0.json`).
- Failing test first: (a) unit `computeIgnoredRuleIds` in `rule-set.test.ts` with a synthetic plugin rule `gateDefault:false`: ignored by default; not ignored with `gate.includeDraftSpecs:true` or when its id is a `severityOverrides` key; (b) `exit-codes.test.ts` with the injected runner returning a report whose `gate.ignoredRuleIds` contains a warning-issue's rule at `--fail-threshold warning`: exit 0, and exit 1 when the list is empty; (c) `output-shapes.test.ts`: MCP `passesThreshold` true for the same report. All fail before the change.
- [x] Failing test first (phase 2 a/b/c): neutering `computeIgnoredRuleIds` fails `#60: computeIgnoredRuleIds lists gateDefault:false actives, [] on opt-in`; neutering the CLI + MCP gate filters fails 3 tests (`an ignored-rule finding at the threshold does not fail`, `baseline mode diffs first, then filters`, `ignored (draft-spec) findings never flip passesThreshold`).
  ✓ observed `Failed Tests 1` then `Failed Tests 3` on the neutered seams; all pass with the filters restored
- [x] Local: `npx vitest run packages/cli/src/exit-codes.test.ts packages/cli/src/json-contract.test.ts packages/core/src/config.test.ts packages/mcp/src/output-shapes.test.ts packages/audit/src/rules/rule-set.test.ts test/sarif-schema.test.mjs` → pass · miss localizes to: filter site vs contract shape
  ✓ all six files green (contract-files run: `60 passed (60)` incl. schema-contract + prompts-resources)
- [x] End-to-end: `npm test && node scripts/ci/cli-smoke.mjs` → green; MCP concise payload key set unchanged (`output-shapes.test.ts` key assertion intact)
  ✓ `1295 passed | 2 skipped`, 0 failed; `cli-smoke: smoke green`; concise key assertion intact (concise returns `base` only, server.ts)
### Phase 3: renderers, mapping, docs
- Changes: `cli/src/render/{markdown,html}.ts` group sections with maturity label, human `Agents  Access 3/4 …` line (`cmd/audit.ts` human path), `audit/src/data/agent-coverage.ts` (+test: all 7 Lighthouse ids and Cloudflare categories present), `site/src/pages/docs/` "Agent readiness" + coverage pages, rules-reference text, CI docs/Action README note on `gate.includeDraftSpecs`, CHANGELOG.
- [x] Local: `npx vitest run packages/cli packages/audit/src/data` → pass · miss localizes to: renderer vs data
  ✓ green (covered by the full-suite runs; agent-coverage.test.ts asserts all 7 Lighthouse ids + Cloudflare categories)
- [x] End-to-end: `npm run validate` → green (site build + locked-names test cover new pages)
  ✓ every validate step green individually: typecheck, lint, build:worker, build site, `1295 passed | 2 skipped` tests, cli-smoke `smoke green`; one parallel `npm run validate` run lost only the known 20s spawn flake under load 5-9 (see Ledger)
### Testing strategy
- Edges: empty report (zero block), aborted run, rule error counted not passed, alias + new name together in `--only`, severity-override opt-in, baseline mode still diffs `newIssues` then filters.
### References
- bundle · issue #60 · `rule-set.ts`, `gate.ts`, `cmd/audit.ts`

## Amendments
- AMENDED 2026-12-14 report shape [design, internal]: `report.agents` carries `coverage` (the lighthouse/cloudflare tables, copied from the data file) beside `groups`. The plan specified only `groups`; the embed keeps `lumen audit --format json` self-describing offline. Additive: json-contract extended in place.
- AMENDED 2026-12-14 MCP detailed payload [design, internal]: detailed `audit_site` echoes `ignoredRuleIds` (top level) so MCP callers can see which findings were excluded from `passesThreshold`. Concise key set unchanged per plan.
- AMENDED 2026-12-14 docs coverage page [design, internal]: the site page is a hand mirror of `agent-coverage.ts` (marked as such in a comment) because the Astro site has no workspace dependency on `@lumen-seo/audit`. Later agent-rule steps must update both.
- AMENDED 2026-12-14 validation schedule [factual]: full-suite evidence comes from a split schedule (bulk suite + 3 spawn files serially) instead of one `npm run validate`, because an unrelated session's wp-env/docker load (load 5–9) flaked the 20s spawn timeout in parallel runs. One parallel run lost only that known flake; every step is green individually.

## Ledger
- baseline a08c778: `npm run validate` → green (110 files / 1212 tests) on main before step 1.
- phase 1: `--only` forwarding fixed (`composition/node.ts` forwards `scope.only`); `agents` category + `ai-search` alias; `BuiltinSpec`/`AuditRule` metadata; MCP catalogue parity; `config show` agent section; help example → `agents`.
- phase 2: `gate.includeDraftSpecs` config; `report.gate/agents/provenance`; CLI+MCP filters; `llms-txt` → `gateDefault:false` (CHANGELOG + Action README note the behavior change).
- phase 3: human `Agents` line; Markdown/HTML group sections with maturity; `agent-coverage.ts` + test; docs "Agent readiness" + coverage pages; sitemap + nav entries.
- extra checks (order file): real-CLI `--only bogus-token` → `unknown category or rule id`, exit 2, pre-network; contract files `60 passed (60)`; CHANGELOG + Action README notes present.
- implementer: Muse Code session 01a27299 (branch `v0.4-agent-ready`).

## Plan Validation
Round 1 (fresh reviewer): MAJOR-FAIL — nonexistent `rules-catalog.test.ts` (real: `prompts-resources.test.ts:22`), wrong SARIF test path (real: `test/sarif-schema.test.mjs`), I3 untestable without a `gateDefault:false` built-in, unacknowledged `llms-txt` gating change, incomplete consumer list (`SiteAuditReport` page.ts:95), `integrity.ts:260` hard-coded categories. All fixed in Plan.
Round 2 (new fresh reviewer): all six resolved (a later amendment — the `--only` CLI-forwarding fix and its CLI-level test in Phase 1 — was added after this PASS and is re-reviewed in Round 3); nits (5) applied or noted — `rule-pack-acceptance.test.ts:29,46`, category-consistency test is new, MCP alias name.
VERDICT: PASS

Round 3 (fresh reviewer, re-review of the `--only` amendment): PASS. (a) Defect confirmed: `cmd/audit.ts:48-57` builds `scope.only`; `composition/node.ts:74` rebuilds `effectiveScope = {privateScope, canonicalOrigin}` dropping it; `audit-adapter.ts:117` then sees `undefined`; `createRuleSet` runs at `run.ts:51` before the robots gate. (b) Fix (forward `only: scope?.only`) is sound; `exactOptionalPropertyTypes` is off. `spawnCli` is async, so an in-process `http.createServer` on 127.0.0.1 plus `--allow-private` works; model it on `allow-private.spawn.test.ts`. ConfigError maps to exit 2 (`run.ts:47`). Assert zero requests via a server hit counter; assert `--only agents --json` issue ruleIds are a subset of the 3 agent ids. (c) `only` is the only RunnerScope field dropped (privateScope and canonicalOrigin are forwarded); future fields such as #58 `probeAgents` need the same line. Nit: use `--max-pages 1` and `--fail-threshold off` in the fixture run.

## Review
Implementation review (read the diff seams + ran the gates this session):
- I1: alias tokens resolve through `effectiveOnlyFor` before matching; plugin rules declaring `ai-search` match via the reverse clause in `matchesOnly`; `deprecatedCategoryUses` → `deprecated_category:ai-search` warning; real-CLI probe exits 2 pre-network. `audit-only.test.ts` (3 tests) fails pre-fix, passes post-fix.
- I2: `BuiltinSpec`/`AuditRule` gained optional `agentGroup/specs/maps/gateDefault`; all three agent rules declare specs with maturity+URL; category-consistency test (registry vs rule objects) and spec-per-agent-rule test pass; `looksLikeAuditRule` untouched.
- I3: `computeIgnoredRuleIds` is pure; CLI (`cmd/audit.ts:129-130`, baseline diffs first then filters) and MCP (`server.ts:579-580`, `passesThreshold` over gated issues) agree; core `countIssuesAtOrAbove` untouched. Neutering any of the three seams fails exactly the #60 gate tests.
- I4: `agents.groups` always carries all four groups with `{passed,total,findings}`; empty/aborted reports get a zeroed block (`AGENT_GROUPS.map`); rule errors count in total, never pass. json-contract + SARIF schema extended, additive only.
- I5: `provenance.vendoredData[]` beside the legacy warning strings; #55's `ai-user-agents` entry present.
- I6: `builtInRuleMetadata`, `config show` (gate line + agent section), MCP catalogue parity (incl. agent fields) all expose the metadata; concise payload returns `base` only; locked tool names/schemas untouched.
- I7: `agent-coverage.ts` + test asserting all 7 Lighthouse ids and Cloudflare categories; docs coverage page mirrors it (marked mirror).
- I8: human `Agents Access …` line; Markdown `### Agents` table and HTML section, both guarded for older reports without `agents`.
- Stop-line respected: no locked contract needed a non-additive change; score/attribution unchanged (Q2).
VERDICT: PASS
