# Publicise lumen — where to list and launch (2026-11-10)

> Owner-ready checklist. Run in order; each row is one paste-and-submit. Verified 2026-11-10 via
> web_search + repo state (`main @ c7d8e83`, repo PUBLIC, npm 0.3.0, Registry listed).

## 0. Canonicals (done, re-verify per release)

```bash
curl -s "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.nitishagar/lumen" | head -c 400
npm view @lumen-seo/cli version          # → 0.3.0
gh release view v0.3.0 --json assets    # lumen.mcpb attached
npx -y @lumen-seo/cli@0.3.0 audit https://example.com --json | head -c 400
```

## 1. Directories — do these first (free)

| # | Directory | Submit |
|---|---|---|
| 1 | **Glama** | Sign in at <https://glama.ai/mcp/servers> → Add/Claim → point at `io.github.nitishagar/lumen`. Auto-indexes after claim. |
| 2 | **Smithery** | <https://smithery.ai/new> → npm `@lumen-seo/cli`, stdio `npx -y @lumen-seo/cli mcp`. Free. |
| 3 | **mcp.directory** | Auto-import from Registry; then `/submit` or claim. Free. |
| 4 | **PulseMCP** | Hand-reviewed; submit after Tier 1 (<https://www.pulsemcp.com/>). |

## 2. SEO-specific (catered)

- **RankSpot awesome-seo-mcp** — PR `github.com/rankspotai/awesome-seo-mcp`: add under SEO MCP servers:
  `lumen — deterministic 36-rule audit + CWV/rank/keywords, free/BYOK, MCP-first — https://github.com/nitishagar/lumen`
- **mcpservers.org** — submit URL (<https://mcpservers.org/>). Free tier; $39 premium = dofollow badge.
- **mcp.so** — submit via site. $39 one-time to skip queue — worth it after Glama/Smithery signal.

## 3. Launch posts (one per day, human fires)

**Show HN** (launch moment — post Tue–Thu 8–10am ET):
> Show HN: lumen — honest SEO audits for coding agents, free/BYOK, MCP-first
> I built lumen after watching prompt-skills (`claude-seo`, 17.8k★) return LLM-guessed SEO numbers. lumen is the deterministic backend: a bounded local audit (36 rules, robots-safe), PSI + CrUX CWV when you bring keys, ranked/grouped findings with fix hints, SARIF for CI, and provenance on every number. No volume/backlink fabrication — when there's no free source, it says so. `npx -y @lumen-seo/cli audit https://example.com`; MCP tools in Claude Code/Cursor. Apache-2.0, no telemetry, audit `localhost` with `--allow-private`.

**Reddit** `r/SEO` / `r/webdev` — feedback ask, lead with CI gate:
> What's missing from SEO tooling is a deterministic regression gate — not another LLM prompt. lumen audits localhost + preview URLs, baselines 400 legacy warnings and gates only new ones, outputs SARIF for PR annotations, and an MCP payload your agent can prioritize in ≤4KB. Free keys only (PSI/CrUX/OPR), no dashboard. Happy to add your site to the fixture — what would make you block a PR on SEO?

**Product Hunt** — tagline: `Honest SEO audits for agents — local, free/BYOK, MCP-first (36 rules, CWV + rank)`. Gallery: CLI audit JSON, try-it widget, SARIF PR annotation. First comment: link docs + MCP Registry + quickstart `lumen doctor`.

**X / dev.to / Indie Hackers**
> "SEO regression gate in 5 lines of YAML" (Action + `--allow-private` + baseline) — dev.to tutorial.
> "What your robots.txt actually tells ChatGPT and Claude" (AI-crawler matrix + llms.txt) — IH post.

## 4. Complement, don't compete (PRD D5)

- Open extension PR on **claude-seo** offering lumen as deterministic audit backend. Their users = lumen personas A.
- awesome-mcp-servers PR #15460 — add one-line pitch in "SEO / web analysis" if maintainer stalls.

## Metrics to watch (public signals only, P-NoTelemetry)
npm weekly (target 150 by v0.4), GitHub stars (100), Action dependents (10), Registry `useCount`.
Record weekly in `docs/publicise.md` changelog below.

## Log
- 2026-11-10 — Plan created; eslint `.wrangler` hygiene fix in this commit; full validate pending (spawn-heavy, 223s).
