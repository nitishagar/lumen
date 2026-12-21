# Changelog

All notable changes to lumen are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[SemVer](https://semver.org/).

## [Unreleased]

### Added

- **AI bot-wall probe rule (#58 stage 4)**: the new `agents`/`access`
  site rule `ai-bot-wall` judges the stage-3 probe evidence. With
  `--probe-agents` (up to 16 tokens), the seed, robots.txt, llms.txt and up
  to 2 same-origin template pages (max 5 targets) are re-requested once per AI bot user-agent plus a plain-UA
  baseline (max 54 probe requests, paced, 120 s phase budget); the rule
  warns when a robots-allowed bot is walled in practice (HTTP 403/429,
  vendor challenge, or a decoded paywall signal — `PAYMENT-REQUIRED` /
  `crawler-price`, report-only, never pays), reports byte-identical
  degraded copies, and covers the Cloudflare "x402" rubric check.
  Findings are single-sample observations — every message carries an
  identity caveat (a wall may be a WAF/CDN treating the prober, not the
  declared bot). Warnings never fail CI by default despite the `warning`
  severity: the opt-in is `gate.includeDraftSpecs` (the same flag
  #60's draft-spec rules use, even though this rule's specs are not
  drafts).
- **Agent-probe launch flags (#58 stage 3)**: `lumen audit --probe-agents
  [--probe-tokens a,b,c]` threads an explicit probe request to the engine as
  `AuditConfig.probeAgents`. Launch-flag-only by construction: no config key,
  env var, or MCP argument exists, and the stdio/remote MCP, the Worker, and
  config files are each pinned by a refusal test. Tokens are validated
  (crawler product tokens, max 16, deduped); misuse exits 2 before any
  network. No probe logic yet — stage 4 judges the observations.
- **Bot-challenge observation (#58 stage 2)**: the core fetcher gains an
  explicit per-call `observeStatus` opt-in (single attempt — 429/5xx return
  intact, network errors surface classified; default retry-then-throw
  unchanged), plus pure versioned detectors for vendor challenge pages
  (Cloudflare, Akamai, PerimeterX, HUMAN, DataDome, hCaptcha, reCAPTCHA —
  table version rides in the report) and x402 v2 `PAYMENT-REQUIRED` /
  `crawler-price` decoding (report-only, never pays). The normal crawl now
  reports challenge bodies via the new `technical` page rule `bot-challenge`
  (warning) and runs only the safe-rule allow-list there, so a challenge is
  never scored as thin content.
- **Markdown negotiation rule (#59)**: the new `agents`/`understanding`
  site rule `markdown-negotiation` probes `Accept: text/markdown`
  negotiation plus the advertised Markdown alternate (or one `.md` guess)
  on the seed and up to `crawl.markdownProbeCap` spread pages (default 5),
  paced and bounded at `2 * (cap + 1) + 1` requests. It warns on a missing
  `Vary: Accept`, broken advertised alternates, Markdown truncated under
  30% of visible words, and cache-unsafe seeds; absent support is one info
  finding with setup guidance. Crawl-time capture adds per-page
  `meta.visibleWords` and `meta.markdownAlternate` (RFC 8288 `Link` header
  parsing included). Covers the Cloudflare "Markdown for Agents" rubric
  check; findings never gate without `gate.includeDraftSpecs`.

- **llms.txt v2.1 + Lighthouse parity (#57)**: the `agents`/`understanding`
  site rule `llms-txt` now judges `/llms.txt` against llmstxt.org v2.1 (pure
  line parser with 1-based lines for H1/H2-in-preamble, double H1, bad
  `Base URL:`, bad link syntax and empty sections; `## Optional` is an info
  note), reports Lighthouse's `llms-txt` verdict as
  `lighthouse: <verdict> (<reason>)` in `evidence.snippet`, warns on the two
  common broken deployments (HTML catch-all, robots.txt copy) and notes
  unexpected content-types. Same-origin links are HEAD-checked immediately
  after a limiter turn (including the GET fallback after a HEAD 405) within
  one shared `crawl.llmsTxtLinkCap` budget (default 50 unique targets across
  the root and subpath files; each target can cost up to 2 caller-level
  requests, so the whole rule is bounded at 1 root + ≤3 subpath file probes +
  ≤2 × cap link requests at the caller level — the core fetcher may still
  retry and follow up to 5 redirect hops per request; cross-origin links need
  `crawl.checkExternal`), `.md` targets must not return HTML, the top 3
  subpath `<prefix>/llms.txt` files get the same checks (including link
  checks in that shared budget) and are reported as covering their prefix,
  redirects are followed like Lighthouse and the redirect target is recorded
  in `redirectLocation` and reported as an info note, and AI-use policy lines
  are noted as not machine-readable against the robots matrix. The disclaimer
  is now evidence-based (Ahrefs 97%-no-requests figure, Google Search non-use,
  Lighthouse coverage).

- **AI policy consistency rule (#56)**: new `agents`/`access` site rule
  `ai-policy-consistency` tabulates all ten AI usage signals (robots groups,
  the `__usage_ai-training` token, Content-Signal, robots + header
  Content-Usage, Bing tags, file + page TDMRep, page tokens, JSON-LD
  `isAccessibleForFree`) with maturity and honored-by per source, rendered as
  a table in `--format md|html`. Clear contradictions are warnings; missing
  counterparts and malformed values are info. The rule never recommends a
  policy. `robots-invalid` now accepts and syntax-validates `Content-Signal`,
  `Content-Usage`, `License` and `Agentmap` instead of flagging them unknown;
  `run.ts` fetches `/.well-known/tdmrep.json` once per audit (rules never
  fetch). New docs page "AI usage signals", and the Cloudflare "Content
  Signals" coverage check is now covered.

- **AI user-agent data file (#55)**: `ai-crawler-access` now reads a versioned,
  frozen data file (34 vendor-documented tokens plus the shared
  `__usage_ai-training` training-preference signal) with per-token purpose,
  robots.txt obedience, documented fallbacks (Applebot and Google-CloudVertexBot
  follow Googlebot groups), and vendor source URLs. The rule reports a short
  summary plus the full matrix as structured evidence (`evidence.details`,
  new optional field), rendered as a table in `--format md|html`; the HTML
  footer lists the vendor sources. A contradiction finding (info) fires when a
  vendor's search bot is blocked by the `*` group while its training bot is
  explicitly allowed. Provenance warnings are now `ai_user_agents_asOf:<date>`
  and `ai_user_agents_schema:<n>` (replacing `ai_crawler_uas_*`).

### Changed

- **Site visual theme refresh**: the landing, docs, `/try` and 404 pages now
  match the applair.in house theme — 16px root, 1120px landing width, global
  heading scale/weights, translucent sticky nav with a pill CTA, hero radial
  glow, pill primary/ghost buttons, border-underlined links, and updated
  card, code, table, footer and 404 shapes. Lumen's content, wordmark, URLs,
  `/lumen` and root (`SITE_BASE=/`) builds, light theme + toggle, and existing
  contrast/a11y gates are unchanged; a new theme gate pins the contract. Docs
  code blocks render compact clean rows, prose text no longer runs into inline
  tags, the landing headline gets a theme-safe gradient accent, docs h2
  dividers use half the surrounding space, and `/try` reads its health note once.
- **Worker deploys moved to Cloudflare Workers Builds**: the token-based
  GitHub Actions deploy workflow is removed; pushes to `main` deploy
  `lumen-mcp` through the Git-connected Workers Builds project (repo-root
  install, `npm run build:worker -w @lumen-seo/mcp`, workspace-pinned Wrangler
  deploy, watch paths for the mcp/providers/core workspaces plus the lockfile
  and root config, `NODE_VERSION=22`). `docs/release.md` documents the exact
  settings; `LUMEN_PSI_KEY` and `LUMEN_CRUX_KEY` are persistent Worker secrets
  set once by the owner, and `GOOGLE_API_KEY` no longer has a workflow reader.

- **Agent findings that never gate by default (#55, #56, #60)**: `ai-policy-consistency`
  now declares `gateDefault: false` because every spec it implements is an IETF
  draft, W3C CG draft or vendor convention — its findings inform but never fail
  the CI gate unless `gate.includeDraftSpecs` or a `severityOverrides` entry opts
  in (the same opt-in as `llms-txt`, `markdown-negotiation` and `ai-bot-wall`).
  `report.gate.ignoredRuleIds` and the human gate line now name it. The
  `ai-crawler-access` matrix adds a neutral WAF/IP-list note for user-triggered
  fetchers (JSON `wafNote`, Markdown/HTML notes) and renders the full matrix in
  human output under `--verbose`. Human output prints the one-line
  `ai-policy-consistency` summary (`AI usage signals: N sources found, M
  conflicts`). Malformed `Content-Usage` response headers and malformed Bing
  header/meta values now produce an info finding instead of being dropped.
  `provenance.vendoredData` also carries `bot-challenge-markers` beside the
  legacy `bot_challenge_markers:<version>` warning. Markdown/HTML agent output
  gains a section per group with its findings and spec maturity labels; docs
  expose agent metadata and maturity/no-single-score explanations, and the
  coverage counts are derived from the data file.

### Deprecated

- `AI_CRAWLER_UAS` (`@lumen-seo/audit` rule module) is deprecated in favour of
  the versioned data file; its `training`/`retrieval` arrays still hold the
  same 10 tokens for one release.

### Added

- **Agent-readiness category (#60)**: the `ai-search` category is now `agents`
  (the old name still works as a deprecated `--only` alias for one release,
  with a stderr note and a `deprecated_category:ai-search` report warning).
  Agent rules declare their group (`access`/`understanding`/`action`/`commerce`),
  the specs they implement (with maturity), external rubric mappings, and
  whether they gate CI — visible in `lumen config show` and the MCP rules
  catalogue. Rules that never gate by default (today: `llms-txt`,
  `ai-policy-consistency`, `markdown-negotiation` and the opt-in
  `ai-bot-wall`) report findings but never fail CI unless you opt in with
  `gate.includeDraftSpecs` in `lumen.config.json`; reports carry
  `gate`/`groups`/`coverage` blocks, and the new docs page covers the
  Lighthouse/Cloudflare rubrics.

### Fixed

- **Zero-page site-rule findings dropped (#59 AC5)**: a crawl that exhausts
  its budget before auditing any page (e.g. `crawl.maxDurationMs: 1`) used to
  leave only the `site_rule_issues_dropped_no_pages` warning, hiding the site
  rules' honest "not checked" findings. Reports now carry an additive
  top-level `siteIssues` array for unattributed site-rule findings, rendered
  in human, Markdown and HTML output; no page row is invented and scores,
  summary aggregates and exit codes are unchanged (the old warning is kept).
- **llms.txt 405 fallback pacing + subpath link checks (#57)**: the GET
  fallback after a HEAD 405 now waits for a limiter turn instead of firing
  immediately, and subpath `<prefix>/llms.txt` files share one
  `crawl.llmsTxtLinkCap` budget with the root file (link request bounds are
  documented as up to 2 requests per unique target). Redirect targets are
  recorded in `redirectLocation` and shown as an info note.
- **AI bot-wall probe gaps (#58)**: probe and baseline requests use an
  additive `followRedirects: false` fetch option (3xx returned unfollowed with
  `Location` recorded) so token redirects are observed without fetching their
  target; baseline redirects are instead resolved hop by hop within the same
  host / http→https / apex↔www scope, paced and counted against the 54-request
  cap (up to 2 template pages keeps 5 targets so the default 8 tokens leave
  headroom, and trailing rows skip visibly as `skipped:cap` if still needed),
  while offsite/hop-cap baseline redirects are reported honestly as not probed.
  The 5 s per-probe timeout covers the body read and is capped by the
  remaining 120 s phase budget plus limiter wait; same baseline/token redirects
  (query ignored) are never a block; when the normal UA receives the same block
  the rule reports that nothing bot-specific can be concluded instead of blaming
  the token; a token connection reset/timeout while the baseline succeeds is a
  possible-block warning (local/config errors excluded); unavailable robots.txt
  bodies are reported as unknown, never “robots allows”; x402 402 findings
  report scheme, network, amount and asset with a depth-safe flattened JSON
  shape surviving the sanitizer cap, keeping payTo/timeout in details/table;
  every `ai-bot-wall` finding carries its finding first and truthful identity
  caveat last inside the 300-char stored-message cap (long URLs shortened in the
  middle, price values never cut; `fixHint` carries unbundled advice) including
  not-requested/not-checked findings; seed URLs with a `#fragment` match the
  normalized key; Markdown/HTML reports render the per-token × URL table from
  structured rows (including top-level `siteIssues`) with format-specific
  escaping, and #64's per-group Markdown findings plus all site-derived
  Markdown cells now neutralise HTML, pipes, newlines, backticks, brackets,
  images, emphasis and bare-URL autolinks (including the stored `details.table`
  string); `--format human --verbose` prints the per-token bot-wall table with
  payment details, the summary counts planned and deadline-skipped targets,
  and overlong malformed `crawler-price` values shorten instead of cutting the
  paywall conclusion.
- **Normal-crawl 429/5xx challenges (#58 AC6)**: the core fetcher now
  attaches an additive, 64 KiB-capped, non-enumerable final-response snapshot
  (status, headers of interest, body prefix) to `RetryExhaustedError` and
  `RetryAfterCapError` without changing retry counts, pacing, thrown types or
  error messages; `fetchPage` runs the versioned challenge detector on that
  snapshot so a 429/5xx challenge on the seed or an inner page keeps its
  `rate_limited`/`fetch_error` skip and also gets the `bot-challenge` finding
  (ordinary 429/503 bodies without markers do not). The snapshot never enters
  logs, reports or messages.
- **Baseline + Markdown follow-ups (#58 review3)**: `diffAgainstBaseline` now
  counts findings on skipped pages (e.g. `bot-challenge` on a skipped 429/5xx)
  as new/existing so `--baseline --fail-threshold warning` gates consistently,
  while a stored entry on a skipped page with no current finding stays unknown,
  never fixed; Markdown site-derived text keeps bare URLs/emails readable
  (their visible text still matches the destination) while links with differing
  visible text, images, HTML, code and emphasis remain inert; `details.table`
  escapes the static caveat so `<token>` shows; and 64-character probe tokens
  are shortened in paywall messages when needed while details keep them full.
- **`--only` ignored on the real CLI path (#60)**: the Node composition
  dropped the scope's `only` tokens, so `--only` silently audited everything
  (even a bogus token reached the network). Unknown tokens now exit 2 before
  any request, and `--only agents` runs exactly the agent rules.

## [0.3.0] — 2026-09-30

### Added

- **Trends and shareable reports (E2.3)**: `lumen history audit|rank` (first-class:
  `--domain`, `--since`, `--limit` applied after --since, `--format json|csv`) with
  `lumen history prune` and `history.maxGenerations` config (default 2 — the old
  `rank --history` alias still works, prints a deprecation note); `audit --format
  html` renders ONE self-contained report file (inline CSS, no scripts/external
  requests, attributions footer); a scheduled-monitoring recipe in the CI docs.
- **Plugin ecosystem (E2.4)**: `@lumen-seo/audit/testing` is a supported export
  (fake fetcher, deterministic deps, page factory); a plugin authoring guide
  (docs/plugins); the optional `@lumen-seo/plugin-render` package (Playwright peer
  dependency, rendered evidence labeled `renderer: "rendered"`).
- **Gateway hardening (E2.5)**: optional `WORKER_AUTH_TOKEN` bearer auth
  (constant-time compare; preflight and /healthz exempt) and
  `WORKER_ALLOWED_ORIGINS` CORS allowlist (Vary: Origin).
- Hygiene: redactUrl covers more secret params + userinfo; all third-party
  Actions SHA-pinned; a weekly live gray-endpoint canary (opens an issue on
  drift); the swarm suite now gates at 100% (`npm run test:swarm`).

- **Rule pack v2 (E1.6) — 16 new rules (24 → 36 built-in rules)**: integrity rules
  (structured-data, canonical targets, sitemaps, robots, hreflang reciprocity,
  orphans, meta-refresh, security headers, twitter cards, thin content,
  opt-in external-link check) plus a third rule kind `site` (runs once per
  audit against retained robots/sitemap evidence). The plugin SPI gains the
  same `site` kind additively.
- **AI-search readiness pack (E1.7)**: `ai-crawler-access` robots matrix for a
  vendored, dated AI user-agent list (never advises a training policy),
  `llms-txt` (unproven-impact disclaimer included), `content-in-raw-html`
  heuristic, and `lumen audit --only <category|ruleId,…>`.
- `--update-baseline` now exits 0 after the write (the adopt flow's first
  command no longer fails on existing findings).

- **Google Search Console provider (E2.1)**: first-party clicks/impressions/positions
  via `lumen performance <site>` (service-account JSON PATH in
  `LUMEN_GSC_CREDENTIALS`, contents never logged), `lumen audit --with-gsc`
  traffic annotations on rule groups, and GSC-preferred `rank` (labeled
  first-party; the SERP fallback stays labeled best-effort).
- **Bing Webmaster keywords (E2.2)**: exact volumes via `LUMEN_BING_KEY`,
  labeled `scope: bing-only` — the first real volume number lumen shows.
- **`lumen indexnow submit` (E2.2)**: lumen's first write action — dry run by
  default, `--yes` to send, key file verified at `/<key>.txt` on every host
  first. CLI-only (never an MCP tool).


- **Two new audit rules (part of the 40 built-in rules this release ships)**: `hreflang-present`
  (info) and `duplicate-content` (warning, sha256 body-hash grouping)
  ([#37](https://github.com/nitishagar/lumen/pull/37)).
- **Audit history**: kind-aware JSONL history store with
  `AuditHistoryEntry` (score, pages audited, `incomplete` + `stopReason`,
  severity counts) alongside the existing rank history
  ([#37](https://github.com/nitishagar/lumen/pull/37)).
- **`lumen rank --history` gains `--kind rank|audit` and
  `--format json|csv`** — CSV cells are formula-neutralized so spreadsheets
  never execute history rows ([#37](https://github.com/nitishagar/lumen/pull/37)).
- **Offline eval gate + red-team swarm** (dev-only, not shipped in runtime):
  14 evalite cases with a 100-score threshold, a 15-adversary swarm harness
  (report-only in CI), and a live LLM-judge gate that stays skipped unless
  deliberately enabled ([#37](https://github.com/nitishagar/lumen/pull/37)).
- **Distribution artifacts**: `server.json` for the MCP Registry
  (`io.github.nitishagar/lumen`), a `lumen.mcpb` desktop-extension bundle
  (built and attached to GitHub Releases by the release workflow), and a
  Claude Code plugin (`.claude-plugin/marketplace.json` + `plugin-lumen/`
  with the `seo-check` skill) — env-var *names* only, never key values.
- **`lumen mcp --print` gains three targets**: `mcpb`, `registry`, and
  `claude-plugin`, kept anti-drift-tested against the shipped artifact files.
- **Weekly link-integrity check** (`scripts/ci/link-check.mjs` +
  scheduled workflow): every absolute URL in the READMEs, `SECURITY.md`, and
  locked-names must resolve — scheduled/release-only, never in the per-PR
  offline gate.
- **Release-drift gate**: CI now fails when README/docs rule-count prose
  disagrees with the shipped rule registry; the release workflow asserts the
  published npm version equals the tag.

### Changed

- PR template gains a CHANGELOG `[Unreleased]` checkbox; this file keeps a
  maintained `[Unreleased]` section from now on.

## [0.2.1] — 2026-09-04

### Fixed

- **Published packages now ship compiled JavaScript** (`tsc` → `dist/` JS +
  `.d.ts`) instead of TypeScript sources. Node ≥ 22.18 refuses type-stripped
  `.ts` files under `node_modules` in every lane, which made the 0.2.0
  registry artifacts crash on install (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`)
  even though workspace/CI runs were green — they never cross the
  `node_modules` boundary. The release pipeline now compiles each workspace
  before publishing and repoints `exports` at `dist/`; the `lumen` bin runs
  the compiled entry with plain `node` (no flags), keeping the TypeScript
  lane for workspace/dev runs. 0.2.0 on npm is deprecated — use 0.2.1.
- **Publish script failure classification**: a bare 403 from `npm publish` is
  now a hard error instead of an "idempotent duplicate" — npm also answers
  403 for auth-policy failures (e.g. the 2FA/granular-token requirement),
  which previously masqueraded as success and masked the real publish blocker.

## [0.2.0] — 2026-09-03

First public, on-npm release.

### Fixed

- CI identity gate exempts the pinned dependabot co-author trailer
  ([#23](https://github.com/nitishagar/lumen/pull/23)); site terminal
  rendering, figure scale, and inline spacing corrections
  ([#24](https://github.com/nitishagar/lumen/pull/24)).
- **Packaging & launch readiness**: canonical Apache-2.0 LICENSE
  layout (fixes GitHub license detection), `SECURITY.md` now points at the
  `lumen` advisory URL and `@lumen-seo/*` package names (was the pre-rename
  `seolite` slug), root workspace renamed `seolite` → `lumen`.
- Per-package `files` allowlists and `engines` (`>=22.7`) on all published
  packages; per-package READMEs for `core`, `audit`, `cli`, `mcp`.
- README rewritten for the first public release: quickstart, MCP onboarding
  snippet, npm badge, TypeScript-source packaging note.
- `docs/screenshots/README.md` no longer lists the uncommitted
  `lumen-docs-quickstart-dark.png`.

### Added

- `CHANGELOG.md` (this file), issue templates (bug / feature), pull-request
  template, and `docs/release.md` (npm publish runbook).

### Changed

- Dependency bumps via Dependabot (`@types/node`, `actions/checkout`,
  `actions/setup-node`).

## [0.1.0] — 2026-08-30

First tagged cut. Monorepo scaffold through working end-to-end system.

### Added

- **CI gates** — commit-identity + Apache-LICENSE gate, workflow lint, ESLint,
  typecheck, scoped workspace tests ([#1](https://github.com/nitishagar/lumen/pull/1)).
- **Product renamed to lumen**; packages moved to the `@lumen-seo` scope with
  the `lumen` bin ([#9](https://github.com/nitishagar/lumen/pull/9),
  [#10](https://github.com/nitishagar/lumen/pull/10)).
- **`@lumen-seo/core`** — payload models, config loader (`failThreshold`),
  registries, hardened Fetcher (SSRF/timeout/backoff), robots, Node surface
  ([#11](https://github.com/nitishagar/lumen/pull/11)).
- **`@lumen-seo/providers`** — seven built-in data providers with GCRA pacing,
  BYOK env handling, provenance ([#13](https://github.com/nitishagar/lumen/pull/13)).
- **`@lumen-seo/audit`** — 18 built-in rules, severity scoring, report
  assembly ([#14](https://github.com/nitishagar/lumen/pull/14)).
- **`@lumen-seo/site`** — docs site with consolidated content gates
  ([#15](https://github.com/nitishagar/lumen/pull/15)).
- **CI deploys** — GitHub Pages, Cloudflare Worker, tag-driven release,
  `validate` meta-gate ([#18](https://github.com/nitishagar/lumen/pull/18)).
- **`@lumen-seo/cli` + `@lumen-seo/mcp`** — real audit + provider wiring at
  the ports seam; stdio MCP launcher ([#17](https://github.com/nitishagar/lumen/pull/17)).
- **Hardening** — integration fixes (site prerender, worker deploy config,
  scoped CI) and red-team round 1 (credential leaks, budget enforcement, gate
  activation) ([#20](https://github.com/nitishagar/lumen/pull/20),
  [#21](https://github.com/nitishagar/lumen/pull/21)).
- **Visual e2e screenshots** — live site vs design reference
  ([#22](https://github.com/nitishagar/lumen/pull/22)).

[Unreleased]: https://github.com/nitishagar/lumen/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/nitishagar/lumen/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/nitishagar/lumen/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/nitishagar/lumen/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/nitishagar/lumen/releases/tag/v0.1.0
