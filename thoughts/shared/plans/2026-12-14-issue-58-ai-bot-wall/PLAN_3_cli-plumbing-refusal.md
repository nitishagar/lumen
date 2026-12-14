<!-- SIGNPOST | 2/5: PLAN (stage 3 of 4) | single source of truth for this stage | Prev: IMPLICIT_SPEC.md | Next: PLAN_VALIDATION.md -->
# Stage 3 — launch-flag-only plumbing and refusal by MCP / Worker / config
scale: medium
done means: boxes ticked with output; `lumen audit --probe-agents` reaches the runner as `AuditConfig.probeAgents`; MCP (stdio and remote), the Worker and a config file cannot enable it, each with a test; `npm run validate` green (incl. worker build + bundle-scan)
stop and ask only if: the stdio MCP can obtain `probeAgents` through any path other than a CLI launch flag, or the Worker bundle would need to import `@lumen-seo/audit`
questions: Q1 → carried: confirmed assumption (user chose B) · Q2 → carried: confirmed assumption · Q3 → carried: confirmed assumption

## Overview
Thread an explicit CLI-launch-only probe request to the audit engine and prove every other entry refuses it.

## Current State
- CLI flags: `parseArgs` strict, option types only `string`|`boolean` — `cli/src/args.ts:20,153-157`; `audit` block `args.ts:22-36` (`allow-private` boolean, `only` string) [V]; `--only` split on commas `cli/src/cmd/audit.ts:48-49`; scope built `audit.ts:50-57` and passed to `buildDeps(ctx.configPathFlag, scope)` `:58` [V/R].
- `RunnerScope{privateScope?,canonicalOrigin?,only?}` — `cli/src/composition/audit-adapter.ts:81-86` [R]; `effectiveScope = { privateScope, canonicalOrigin }` drops `only` — `composition/node.ts:74` [V] (pre-existing defect; fixed by #60 Phase 1 in the same line — this stage ADDS `probeAgents` to the same object literal and must be rebased on that fix).
- `AuditConfig` built at `audit-adapter.ts:109-121` with `crawl:{...config.crawl}` and conditional `only`/`canonicalOrigin` spreads [V]; `resolveAuditConfig` copies `only` — `audit/src/config.ts:74` [V].
- Crawl config keys are an allow-list: unknown key under `crawl` ⇒ ConfigError `unknown key. Valid keys under "crawl"` — `core/src/config.ts:184-190` [R].
- MCP: `lumen_audit_site` args `['url','maxPages','failThreshold','response_format']`, `strictArgs` + `z.strictObject` — `mcp/src/schemas.ts:28-37`, `strict-args.ts:15-24`; runner receives `{url,maxPages}` only — `server.ts:122-131`; stdio MCP builds deps with `buildDeps(ctx.configPathFlag, …)` from the same config file — `cli/src/cmd/mcp.ts:46-47`, `composition/node.ts:118-121` [R]; Worker has no `auditRunner` — `mcp/worker/providers.ts:18,108`; `bundle-scan.test.ts:12,44-62` bans `@lumen-seo/audit` and `/createPrivateScopePolicy|allowPrivate/` in Worker sources [R].

## Desired End State
`lumen audit <url> --probe-agents [--probe-tokens a,b,c]` ⇒ `RunnerScope.probeAgents = {tokens?: string[]}` ⇒ `AuditConfig.probeAgents`. No config key exists. MCP and Worker never set it.

## What We're NOT Doing
No `crawl.probeAgents` config key (spec bounding assumption; I3), no MCP tool argument, no env var, no probe logic (Stage 4).

## Approach
Mirror the launch-flag precedent (`--allow-private`: "scope can never come from a tool argument", `server.ts:100-101`). The probe request travels only in `RunnerScope`, which only `cmd/audit.ts` constructs.

## Design Analysis
- **Invariants → mechanism → criterion:** I3 → (a) `args.ts` adds `'probe-agents': boolean` and `'probe-tokens': string` to the `audit` block only; (b) `audit.ts` builds `probeAgents` into `scope` only when the boolean flag is set (tokens validated with `isProbeToken` from stage 1, invalid ⇒ `UsageError` before any network; `--probe-tokens` without `--probe-agents` ⇒ `UsageError`); (c) `node.ts:74` forwards `probeAgents`; (d) `audit-adapter.ts`: extract the inline `AuditConfig` construction (`:109-121`) into an exported pure `buildAuditConfig(input, config, scope, policy)` (the test seam — today nothing observes it) that sets `probeAgents` ONLY from `scope`; `resolveAuditConfig` (`audit/src/config.ts:~74`) carries it; (e) config file: `crawl` keys (`config.ts:184-190`) and top-level keys (`VALID_TOP_LEVEL_KEYS`, `config.ts:39`) are closed vocabularies, so a `probeAgents` key is rejected loudly — tests: `config.test.ts` cases `{"crawl":{"probeAgents":true}}` AND `{"probeAgents":true}` ⇒ ConfigError naming the key (no code needed; the tests pin it so adding either key later fails them); (f) `cmd/mcp.ts` builds scope without `probeAgents` ⇒ the stdio MCP runner can never probe — tests: `buildAuditConfig(input, config, scopeWithoutProbe)` yields `probeAgents === undefined` for a config containing every valid crawl key; and `lumen mcp --probe-agents` exits 2 as an unknown flag (`mcp` OPTIONS block has no such option, strict parseArgs `args.ts:153-157`; spawn test pins it); (g) MCP tool surface: `schema-contract.test.ts` unchanged (still `additionalProperties:false`; add an explicit case `lumen_audit_site` with `probeAgents: true` ⇒ `INVALID_ARGUMENTS`); (h) Worker: extend `bundle-scan.test.ts` regex to also ban `/probeAgents|probe-agents/` in `mcp/worker/**` sources.
- **I13 boundaries:** `--probe-agents` with no tokens ⇒ default token set resolved in Stage 4 from the #55 data file; duplicates removed preserving order; `--probe-tokens ''` ⇒ UsageError; >16 tokens ⇒ UsageError (cap documented; stage 4 enforces the request cap too).
- **Failure & concurrency:** pure parsing; errors before any network; no state.
- **Simplicity:** one boolean + one string flag instead of an optional-value flag (parser limitation); no config key by design.
- **Blast radius:** `args.ts` OPTIONS and `help.ts:50-70` text + `__snapshots__/help-spawn.test.ts.snap` (update snapshot deliberately), `cmd/audit.ts`, `composition/node.ts`, `audit-adapter.ts`, `audit/src/config.ts` + `AuditConfig` type, tests above, `site/.../cli-reference.astro` (flags), CHANGELOG. Rebase note: `node.ts:74` is also edited by #60 Phase 1.
- **Interrogation:** break → `--only` plumbing (shared line), help snapshot; riskiest → proving refusal through the config-sharing stdio MCP (tests e,f); not taken → config key + MCP check at runtime (a runtime check can be bypassed by a new caller; absence is stronger), env var.
- **Verification design:** CLI-level via the spawn pattern of `allow-private.spawn.test.ts` (in-process server on 127.0.0.1, `--allow-private --max-pages 1 --fail-threshold off`) asserting `--probe-agents` is accepted and `--probe-tokens x` alone is a UsageError (exit 2); composition tests for (f); gaps (c)/(g)/(h) of the research doc closed by those tests.

## Phase 1: flags and engine config
### Changes
- `args.ts`, `help.ts` (+snapshot), `cmd/audit.ts`, `node.ts:74`, `audit-adapter.ts`, `audit/src/config.ts`/types, docs (`cli-reference.astro`), CHANGELOG.
### Success Criteria
- [x] Failing test first: `packages/cli/src/probe-flags.test.ts` — `--probe-tokens x` without `--probe-agents` exits 2; invalid token (`a b`) exits 2 before any request (hit counter 0); `--probe-agents` produces `AuditConfig.probeAgents` asserted via `buildAuditConfig`; `lumen mcp --probe-agents` exits 2; fails before.
  ✓ 5 failed pre-change (3 spawn message assertions + 2 missing exports), mcp-refusal guard passed pre and post; all 6 pass unedited post-change
- [x] Local: `npx vitest run packages/cli/src/probe-flags.test.ts packages/cli/src/help-spawn.test.ts` → pass · a miss localizes to: arg parsing vs scope forwarding vs help snapshot
  ✓ 6/6 + 17/17 green (help snapshot updated deliberately, +3 lines)
- [x] End-to-end: `npm run typecheck && npm test` → green
  ✓ covered by the stage-close `npm run validate` (see Phase 2 E2E box)
## Phase 2: refusals
### Changes
- `core/src/config.test.ts` case (e); composition test (f); `mcp/src/schema-contract.test.ts` case (g); `mcp/src/bundle-scan.test.ts` regex (h).
### Success Criteria
- [x] Failing test first: the (h) regex test fails if a Worker source file mentions `probeAgents` (add a temporary probe in a scratch fixture inside the test, not in real sources) and (g) `probeAgents` arg ⇒ `INVALID_ARGUMENTS`; (e)/(f) are pin tests that pass before and after (they guard the future).
  ✓ (h) failed with a scratch `probeAgents` fixture under worker/ (removed after), passes without; (g) pins INVALID_ARGUMENTS; (e)/(f) pass as future-guards
- [x] Local: `npx vitest run packages/core/src/config.test.ts packages/mcp/src/schema-contract.test.ts packages/mcp/src/capabilities.test.ts packages/cli/src/probe-flags.test.ts` → pass · a miss localizes to: config allow-list vs MCP schema vs composition
  ✓ 60/60 green
- [x] End-to-end: `npm run validate` → green (worker build, `bundle-scan.test.ts`)
  ✓ EXIT:0 — 1572 passed | 2 skipped (first-try green), incl. typecheck/lint/site build/worker build/CLI smoke
## Testing Strategy
Every entry point (CLI flag, config file, stdio MCP launch, MCP tool arg, Worker) has one test; default CLI run proves `probeAgents` undefined.
## Amendments
[Empty at authoring.]
## References
Research I3, I13; `--allow-private` precedent `server.ts:100-101`, `cmd/mcp.ts:46-47`.
