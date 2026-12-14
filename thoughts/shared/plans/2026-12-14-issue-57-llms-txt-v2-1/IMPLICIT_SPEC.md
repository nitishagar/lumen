<!-- SIGNPOST | 1/5: SPEC | requirements only, no designs | Next: PLAN.md
     Pipeline: SPEC -> PLAN -> PLAN_VALIDATION -> implement+review -> tests+TEST_VALIDATION -> green -->
# Issue #57 — llms.txt v2.1 + Lighthouse parity — Implicit Spec
Source: GitHub issue #57; research reused from `thoughts/shared/light/2026-12-14-issue-57-llms-txt-v2-1.md` (## Research/## Spec, git_commit a08c778 = HEAD for all cited files).

## Intent
- Problem: llms.txt evidence drops status/content-type; shape check demands a blockquote and link list (v2.1 requires only an H1); no link checks, `Base URL:`, subpath files, HTML/robots-copy detection; disclaimer unevidenced.
- Proposed outcome: v2.1-correct findings with line numbers, a Lighthouse-parity verdict, broken-deployment findings, bounded link and subpath checks, evidence-based disclaimer, docs.
- Constraints: absent stays info; link checks bounded and paced by the existing limiter; cross-origin links only with `crawl.checkExternal`; MCP/Worker bundle must not import the audit package; `@lumen-seo/audit/testing` export stays compatible.
- Open questions: Q1 check `/llms-full.txt`? · Q2 link-check cap default? · Q3 follow redirects at /llms.txt or report them?

## Invariants
- **I1 v2.1 structure.** Only an H1 is required, and exactly one. Optional blockquote summary and optional `Base URL:` (absolute http/https; trailing slash normalised). H1/H2 must not appear in the preamble. H2 sections hold `- [name](url)` items with optional `: notes`. A file with only `# Name` plus an H2 link list produces no v2.1-structure finding (the separate Lighthouse-parity verdict may still say fail, e.g. under 50 characters). Edges: BOM, CRLF, `#` inside fenced code is not a heading, relative links with and without `Base URL:`.
- **I2 Findings are located.** H2/H1 in preamble, a second H1, a bad `Base URL:`, bad link syntax and empty sections each report the 1-based line; `## Optional` yields an info note that it has no special meaning in v2.1, never a failure.
- **I3 Evidence is faithful.** The rule can distinguish 404/410, other 4xx, 429, 5xx, oversize, abort, and non-HTTP failures, and sees status, content-type and final URL. Absent-file behaviour is unchanged (info, never warning). Exhausted-retry 429/5xx arrive as thrown errors and must not be lost.
- **I4 Lighthouse parity.** The reported verdict (pass | fail | not-applicable, with reason) equals Lighthouse's `core/audits/agentic/llms-txt.js` on the same input, including every failure mode that is not an HTTP response (network, SSRF block, redirect loop/cap, retry exhaustion). A case Lighthouse could only judge from a complete body but lumen saw truncated is reported as indeterminate, never as a false fail.
- **I5 Broken deployments are named.** HTML served at /llms.txt (catch-all), a robots.txt-shaped body, and an unexpected content-type each produce a distinct finding (warning, warning, info).
- **I6 Link checks are bounded and polite.** Same-origin links by default; cross-origin only when `crawl.checkExternal` is on; at most `cap` checked requests (default 50, configurable), paced by the existing per-host limiter, HEAD with GET fallback on 405, stops promptly on abort; links beyond the cap are reported as unchecked. A `.md` target that returns HTML is a finding. Broken links are grouped with line numbers.
- **I7 Subpath files.** For the most common path prefixes in the crawl (at most 3), `<prefix>llms.txt` is probed once and, when present, receives the same checks and is reported as covering that prefix.
- **I8 Policy text is noted, not parsed.** Lines expressing an AI-use policy are reported as not machine-readable; no recommendation about policy is made.
- **I9 Disclaimer is evidence-based** (who reads llms.txt, that Google Search ignores it, the Ahrefs figure, that Lighthouse checks it); no ranking claim.
- **I10 Discoverability of the change.** Rules reference, MCP rules catalogue and config docs/`config show` describe the new behaviour and key; the registry-wide fixHint gate still passes.

## Bounding assumptions
- `/llms-full.txt` is NOT checked (not in the spec). Redirects are followed by the platform fetcher; no redirect policy is owned by this rule. `crawl.llmsTxtLinkCap` is optional; default applied at the call site (50). No wall-clock limit beyond the fetcher's own per-request timeout/retry/hop policy and the cap (same accepted bound as the existing 200-link external check).
- Categories stay `ai-search` until #60 lands; then the rule is registered under `agents` (Understanding) with `specs` (llmstxt.org, maturity `proposal`) and `gateDefault:false`.

## Intent open questions — checklist
- [ ] Q1 → carried: confirmed assumption (not checked; follow-up).
- [ ] Q2 → answered in PLAN.md "Phase 3 / config".
- [ ] Q3 → answered in PLAN.md "Phase 1 / evidence adapter" (platform follows; adapter maps failures).
