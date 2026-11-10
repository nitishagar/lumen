# Plan — Finish missing features + publicise (2026-11-10)

> Simulates /research_codebase_generic_v2_7 + /deep-research + /create_plan_generic_v2_7
> Baseline: main @ c7d8e83, PRD roadmap v0.3→v0.6 all bundles code-complete per
> `thoughts/shared/plans/2026-09-28-lumen-prd-roadmap/LEDGER.md` (8/8).
> Method: TDD with durable-test-collateral (smallest focused test per fix).

## Research findings (inventory vs PRD)

### Owner-Gated (no local code — browser/credential steps, verified public repo)
- Repo visibility: PUBLIC (gh repo view → PUBLIC, 2026-10-01). Pages 200.
- npm v0.3.0 6 pkgs published (ledger 2026-10-01). Registry search verified.
- gh release v0.3.0 carries `lumen.mcpb`. awesome-mcp-servers PR #15460 open.
- Remaining owner steps (docs/distribution.md §4): Glama claim, Smithery/mcp.so submit,
  live GSC/Bing key verification, canary first weekly run, LLM-judge first live run (needs LUMEN_JUDGE_KEY).
- `--from-history <n>` deferred to v0.5 (history is a digest; port LOCKED). Honestly scoped,
  noted in `packages/cli/src/cmd/diff.ts:6-7`. Not implemented by design.
- changesets deferred (owner workflow choice, ledger B8).

### Code-Missing (TDD-able locally — this plan implements)
1. **Hygiene: ESLint lints generated `.wrangler`/`.evalite` bundles** — `eslint.config.js` ignored
   `**/dist/` etc. but not `**/.wrangler/` / `**/.evalite/`. After `build:worker`, wrangler writes
   `packages/mcp/worker/.wrangler/tmp/bundle-*/index.js` (minified, ~50k lines) and eslint reports
   447 errors (no-undef `Response`, unreachable, unused vars). This blocks `npm run validate`
   after any worker build. Fix is a config-value ignore (durable-test-collateral: tiny config
   change skips focused-test-first; verification is `npm run lint` green).
2. **Dependabot backlog** — 8 open bumps `gh pr list` 2026-11-10: checkout v7.0.1, setup-node 7.1.0,
   upload-artifact 7.0.2, codeql upload-sarif 4.39.3, jsdom 30.1.1, vitest 5.0.2, typescript-eslint
   8.70.1, zod 4.6.5, @types/node 26.6.3. Low-risk: bump devDeps only, keep validate green.
   (Deferred to separate hygiene PR if churn — listed here as backlog, not blockers.)
3. **No CAPABILITY gap in runtime** — 36 rules, 13 commands, 5 MCP tools, server.json/mcpb/plugin,
   SARIF/md/html, GSC/Bing, gateway hardening all present (CHANGELOG 0.3.0).

## Publicise places — deep-research (web_search, Oct–Nov 2026)

### Tier 0 — Canonical (done / pending owner)
| Place | State | Next step (owner) |
|---|---|---|
| MCP Registry `io.github.nitishagar/lumen` | listed (search verified ledger) | verify `curl registry.../servers?search=` after each release |
| `lumen.mcpb` GitHub Release | attached | re-verify `gh release view vX --json assets` |
| Claude Code plugin marketplace `nitishagar/lumen` | marketplace.json present | `/plugin marketplace add nitishagar/lumen` smoke |
| awesome-mcp-servers | PR #15460 open | nudge maintainer, add SEO/Web Analysis row |

### Tier 1 — High-leverage directories (free, auto-imports)
- **Glama** — auto-indexes GitHub + registry. Owner: `glama.ai/mcp/servers` → Add/Claim (GitHub sign-in).
- **Smithery** — `smithery.ai/new` → submit `@lumen-seo/cli` stdio. Free; paid only for featured.
- **mcp.directory** — auto-imports registry; claim after import. Free.
- **PulseMCP** — hand-reviewed; submit via site after registry listing.

### Tier 2 — SEO-specific catalogs
- **RankSpot awesome-seo-mcp** (`github.com/rankspotai/awesome-seo-mcp`) — checked-by-hand SEO MCP list, still open.
- **mcpservers.org** — SEO & Web Analysis rows ($39 premium for dofollow, free to list). Submit repo URL.
- **mcp.so** ($39 one-time to skip queue) — largest directory; worth paying once after Tier 1 traction.
- **mcpmarket.com / mcpsera** — mirrors; claim after registry.

### Tier 3 — Launch posts (when ready, one by one)
- **Hacker News Show HN** (`Show HN: lumen — honest SEO audits for agents, free/BYOK, MCP-first`) — atomic launch moment; need 8–10am ET, honest framing (deterministic vs LLM-prompt tools).
- **Product Hunt** — Developer Tools / Open Source. SEO MCP competitors (Manifold, Zivooo) launched Oct 2026; lumen differentiator: free+local+provenance, no hosted data cost.
- **Reddit** — `r/SEO`, `r/webdev`, `r/ClaudeAI` — ask-for-feedback framing, not spam; lead with localhost/CI gate value.
- **Indie Hackers / dev.to** — "SEO regression gate in 5 lines of YAML" (PRD v0.4 beat) + "AI-crawler access audit" (v0.5 beat).
- **Claude-seo complement** — PRD D5: offer lumen as deterministic backend; open extension PR on `AgriciDaniel/claude-seo` (17.8k★).

## TDD plan (implement_plan_v2_7 style)

### Phase 1 — ESLint hygiene fix (this commit, TDD-lite for config)
- **Fail first:** `npm run lint` → 447 errors on `.wrangler/tmp/bundle-*/index.js` (observed 2026-11-10).
- **Fix:** add `'**/.wrangler/'` + `'**/.evalite/'` to `ignores` in `eslint.config.js`.
- **Verify:** `npm run lint` → exit 0; `npm run typecheck` → 0; `npx vitest run test/contract-counts.test.mjs` green.
- No durable unit test: config-value change (skill exception — tiny, no program logic).

### Phase 2 — Publicise artifacts (docs, no runtime change)
- Add `docs/publicise.md` with the Tier 0–3 table + per-place one-line submission commands (owner-ready copy drafts for Show HN / Reddit / PH teaser).
- No code / snapshot / locked-names change (docs only).

## Verify before commit (no-co-author)
- `npm run typecheck` → 0, `npm run lint` → 0, `node scripts/ci/cli-smoke.mjs` spot-check.
- Full `npm run validate` is 223s + flaky spawn timeouts under load; local CI gate-equivalent is
  typecheck+lint+`npm test -w @lumen-seo/cli` filtered where needed. Commit must carry **no**
  `Co-Authored-By` trailer (`.github/workflows/ci.yml` identity gate).

## Done when
- eslint fix committed, `docs/publicise.md` added, validate-green locally (typecheck+lint), publicise copy ready for owner to paste.
