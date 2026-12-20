/**
 * @lumen-seo/audit — public types (PLAN.md "Key audit-owned types").
 *
 * Core-compatible by construction: report/payload types come from
 * `@lumen-seo/core` (A12 — additive optional fields already shipped there);
 * the stringly-typed unions (`StopReason`, `SkipReason`) are declared HERE and
 * stored as `string` in core's payload models to avoid a reverse dependency.
 */
import { LumenError } from '@lumen-seo/core';
import type { AuditRule, ChallengeDetection, CrawlBudgets, Fetcher, Issue, Severity } from '@lumen-seo/core';
import type { AiPageSignals } from './rules/ai-signals.js';
import type { TdmrepEvidence } from './tdmrep.js';
import type { CrawlerPrice, PaymentRequiredReason } from './crawl/x402.js';

/** Exactly one terminal state per run (A5). */
export type StopReason = 'completed' | 'aborted' | 'time_budget' | 'page_budget';

export const STOP_REASONS: readonly StopReason[] = ['completed', 'aborted', 'time_budget', 'page_budget'];

/**
 * Closed skip vocabulary (A4). Serialized ONLY as
 * `PageReport.skipped = { reason: SkipReason }` — an object with a reason
 * code, never a bare string.
 */
export type SkipReason =
  | 'robots_disallowed'
  | 'non_html'
  | 'oversized'
  | 'fetch_error'
  | 'rate_limited'
  | 'redirect_loop'
  | 'redirect_cap';

export const SKIP_REASONS: readonly SkipReason[] = [
  'robots_disallowed',
  'non_html',
  'oversized',
  'fetch_error',
  'rate_limited',
  'redirect_loop',
  'redirect_cap',
];

/** Per-page rule context (plan's `RuleContext`; `signal` inherited from core's `RuleOpts`). */
export interface RuleContext {
  depth: number;
  isSeed: boolean;
  signal?: AbortSignal;
  /** E1.6: crawl rules learn whether the run completed — orphan-page only fires when false. */
  incomplete?: boolean;
  /** E1.6: whole-site evidence gathered by run.ts (never fetched inside rules). */
  siteEvidence?: {
    sitemapUrls: readonly string[];
    seedUrl: string;
    externalOutcomes?: readonly { url: string; pageUrl: string; status: number | null; error?: string }[];
    externalCap?: number;
  };
}

/** Retained robots.txt evidence for site rules (E1.6 FR-2). Outcomes the gate can produce. */
export type RobotsEvidenceOutcome = 'ok' | 'absent' | 'bypassed';

export interface RobotsEvidence {
  readonly body: string | null;
  readonly outcome: RobotsEvidenceOutcome;
}

/** Retained sitemap evidence (bodies already capped by MAX_SITEMAP_BYTES). */
export type SitemapEvidenceOutcome = 'ok' | 'malformed' | 'fetch_failed' | 'oversized' | 'skipped';

export interface SitemapEvidence {
  readonly url: string;
  readonly body: string | null;
  readonly outcome: SitemapEvidenceOutcome;
}

/** Retained /llms.txt evidence (one bounded same-origin fetch, E1.7 FR-2; #57 extends the outcomes + records). */
export interface LlmsTxtEvidence {
  readonly body: string | null;
  readonly outcome: 'ok' | 'absent' | 'client_error' | 'rate_limited' | 'server_error' | 'redirect' | 'oversized' | 'fetch_failed' | 'skipped';
  /** #57: HTTP status of the evidence fetch (null when no response arrived). */
  readonly status: number | null;
  /** #57: response content-type (null when no response arrived). */
  readonly contentType: string | null;
  /** #57: final URL after the platform's redirect following (null when unfollowed/unknown). */
  readonly finalUrl: string | null;
  /**
   * #57 to-do 1: redirect target when the file was redirected — the final URL
   * the following fetcher landed on (single-hop Location equals it), or a
   * resolved http(s) Location header from a non-following fetcher. Additive.
   */
  readonly redirectLocation?: string;
  /** #57: body is a 2 MB prefix (oversized reads). */
  readonly truncated?: boolean;
  /** #57: thrown error class name (network/redirect/rate-limit failures). */
  readonly error?: string;
  /**
   * #57 Phase 3: outcomes for the checked llms.txt links (one entry per link
   * occurrence; a repeated URL shares its single probe outcome across lines).
   * Undefined = the link phase never ran (old callers) — the rule stays silent.
   */
  readonly linkChecks?: readonly LlmsLinkCheck[];
  /** #57 Phase 3: link occurrences the phase did not probe, with the reason. */
  readonly linksUnchecked?: readonly LlmsUncheckedLink[];
  /** #57 Phase 3: subpath `<prefix>/llms.txt` probes (absent subpaths included). */
  readonly subpaths?: readonly LlmsSubpath[];
}

/** #57 Phase 3: one checked llms.txt link occurrence (HEAD, GET on 405 or for `.md`). */
export interface LlmsLinkCheck {
  readonly url: string;
  readonly line: number;
  /** Final status, or null when no response arrived (see `error`). */
  readonly status: number | null;
  readonly internal: boolean;
  /** Response content-type (GET-first `.md` probes only). */
  readonly contentType?: string | null;
  /** A `.md` target whose label or body start looks like HTML (GET-first probes). */
  readonly htmlLike?: boolean;
  /** Thrown error class name when no response arrived. */
  readonly error?: string;
}

/** #57 Phase 3: one unprobed llms.txt link occurrence. */
export interface LlmsUncheckedLink {
  readonly url: string;
  readonly line: number;
  /** cap = beyond `crawl.llmsTxtLinkCap`; cross-origin = needs `checkExternal`; aborted = the run stopped. */
  readonly reason: 'cap' | 'cross-origin' | 'aborted';
}

/** #57 Phase 3: one `<prefix>/llms.txt` probe — the full evidence, judged like the root. */
export interface LlmsSubpath {
  readonly prefix: string;
  readonly path: string;
  readonly evidence: LlmsTxtEvidence;
}

/**
 * Site-rule context (E1.6 FR-2): runs ONCE per audit against the retained
 * robots/sitemap evidence and the seed page's surviving fields. Rules report
 * `unknown` in the MESSAGE when evidence is missing — never a silent pass.
 */
export interface SiteContext {
  /** The seed URL + the fields that survive the crawl (no DOM). */
  readonly seed: { url: string; status: number | null };
  readonly robots: RobotsEvidence;
  readonly sitemaps: readonly SitemapEvidence[];
  /** Discovered sitemap URLs (capped by MAX_SITEMAP_URLS). */
  readonly sitemapUrls: readonly string[];
  readonly llmsTxt: LlmsTxtEvidence;
  readonly config: ResolvedAuditConfig;
  signal?: AbortSignal;
  /** #56: retained TDMRep evidence (absent on older callers — treat as skipped). */
  readonly tdmrep?: TdmrepEvidence;
  /** #56: seed-page AI signals (absent = seed not checked — never "absent"). */
  readonly seedSignals?: AiPageSignals;
  /**
   * #57 D2: explicit false when the seed is robots-disallowed (direct
   * `checkSite` callers only — `runSiteAudit` throws before site rules run,
   * so it never sets this). Undefined means allowed/unknown.
   */
  readonly seedRobotsAllowed?: boolean;
  /**
   * #59: Markdown probe evidence (absent on older callers — the rule
   * reports "not checked", never a pass).
   */
  readonly markdown?: MarkdownEvidence;
  /**
   * #58 stage 4: agent-probe evidence (absent when probing was not
   * requested — the rule stays silent, since unrequested).
   */
  readonly botWall?: BotWallEvidence;
}

/** #59: one Markdown probe outcome (negotiation, alternate/guess, cache). */
export interface MarkdownProbe {
  readonly url: string;
  /** Final status, or null when no response arrived (see `error`). */
  readonly status: number | null;
  readonly contentType: string | null;
  /** Raw `Vary` header (null when absent). */
  readonly vary: string | null;
  /** Raw `x-markdown-tokens` header (Cloudflare; recorded, never judged). */
  readonly xMarkdownTokens: string | null;
  /** Final URL after the platform's redirect following (null when unfollowed/unknown). */
  readonly finalUrl: string | null;
  /** Response bytes read (capped). */
  readonly bytes: number;
  /** Words in the (possibly capped) body text. */
  readonly words: number;
  /** Body prefix for the HTML/Markdown sniff. */
  readonly start: string;
  /** The body exceeded the read cap (word counts are lower bounds). */
  readonly truncated: boolean;
  /** Thrown error class name when no response arrived. */
  readonly error?: string;
}

/** #59: one sampled page — negotiation probe + alternate-or-guess probe. */
export interface MarkdownPageEvidence {
  readonly url: string;
  /** Visible HTML words at crawl time (the truncation denominator). */
  readonly htmlWords: number;
  /** The advertised alternate URL, or null when the page advertises none. */
  readonly advertised: string | null;
  /** GET with `Accept: text/markdown`. */
  readonly negotiated: MarkdownProbe;
  /** GET of the advertised alternate, or of the one `.md` guess. */
  readonly alternate: MarkdownProbe;
  /** True when `alternate` is a `.md` guess rather than advertised. */
  readonly guessed: boolean;
}

/** #59: the seed cache-safety re-request (default `Accept`). */
export interface MarkdownCacheCheck {
  readonly status: number | null;
  readonly contentType: string | null;
  readonly error?: string;
}

/** #59: site-level Markdown evidence (sampled pages + seed cache check). */
export interface MarkdownEvidence {
  readonly outcome: 'ok' | 'not_checked';
  readonly pages: readonly MarkdownPageEvidence[];
  /** Null when the seed was not sampled (nothing to re-request). */
  readonly cacheCheck: MarkdownCacheCheck | null;
}

/** #58 stage 4: observed response headers kept per probe row (I6 subset). */
export interface BotWallHeaders {
  readonly retryAfter: string | null;
  readonly cfMitigated: string | null;
  readonly server: string | null;
}

/**
 * #58 F58: flattened x402 v2 details (report-only — never pays, I8).
 * Scalar fields only so every value survives the report sanitizer's depth-5
 * cap without raising the global cap; `offers` keeps every accept in one
 * compact string when the response offers more than one.
 */
export interface BotWallX402 {
  readonly ok: boolean;
  readonly reason?: PaymentRequiredReason;
  readonly version?: number;
  readonly scheme?: string;
  readonly network?: string;
  readonly amount?: string;
  readonly asset?: string;
  readonly payTo?: string;
  readonly maxTimeoutSeconds?: number;
  readonly acceptsCount?: number;
  readonly offers?: string;
}

/** #58 stage 4: decoded payment signals (report-only — never pays, I8). */
export interface BotWallPayment {
  readonly crawlerPrice?: CrawlerPrice;
  /** The raw header when present but malformed (reported, never thrown). */
  readonly crawlerPriceRaw?: string;
  readonly x402?: BotWallX402;
  /** F58 review1: compact per-offer message lines (scheme/network/amount/asset only; no payTo). */
  readonly x402Summaries?: readonly string[];
}

/** #58 stage 4: one probe/baseline response row (per token × target). */
export interface BotWallRow {
  /** The probe token, or 'baseline' for the normal-UA re-request. */
  readonly token: string;
  /** False for valid tokens absent from the #55 data file. */
  readonly known: boolean;
  readonly url: string;
  /** Null when the request failed or the row was skipped. */
  readonly status: number | null;
  /** Error name when `status` is null due to a failure (never a skip). */
  readonly error?: string;
  readonly skipped?: 'deadline' | 'rate_limited' | 'cap';
  readonly contentType: string | null;
  /** Prefix bytes read (≤ 64 KB) — see `truncated`. */
  readonly bytes: number;
  readonly truncated: boolean;
  /** min/max prefix bytes vs the baseline; null when both truncated (or no baseline). */
  readonly sizeRatio: number | null;
  readonly challenge?: ChallengeDetection;
  readonly payment?: BotWallPayment;
  /** Location header when the response was a 3xx (F58: unfollowed probe/baseline). */
  readonly location?: string | null;
  readonly headers: BotWallHeaders;
}

export type BotWallNotCheckedReason = 'aborted' | 'seed_failed' | 'no_targets' | 'no_tokens' | 'collect_failed';

/** F58 review1: targets whose baseline redirect was not followed (honest "not probed"). */
export interface BotWallTargetNotice {
  readonly target: string;
  readonly reason: 'redirect_elsewhere' | 'redirect_hop_cap' | 'redirect_loop';
  readonly status: number | null;
  readonly location: string | null;
}

/** #58 stage 4: agent-probe evidence for the `ai-bot-wall` site rule. */
export interface BotWallEvidence {
  readonly status: 'ok' | 'not_checked';
  readonly reason?: BotWallNotCheckedReason;
  readonly tokens: readonly { token: string; known: boolean }[];
  readonly targets: readonly string[];
  readonly baselines: readonly BotWallRow[];
  readonly rows: readonly BotWallRow[];
  /** Targets whose baseline redirect was not followed and were honestly not probed. */
  readonly notices?: readonly BotWallTargetNotice[];
  /** The I5 identity caveat, appended to every finding and the table. */
  readonly caveat: string;
}

/** The third rule kind (E1.6 FR-2): once per audit, against the whole-site evidence. */
export interface SiteRule {
  readonly id: string;
  readonly severity: Severity;
  readonly categories: readonly string[];
  /** Whether findings gate CI by default (absent = true; #60). */
  readonly gateDefault?: boolean;
  /** Each issue MUST carry `url` = the seed page (FR-3 scoring attribution). */
  checkSite(ctx: SiteContext): Issue[];
}

/** One audited/hit page in the crawl index (input to crawl-level rules). */
export interface CrawlIndexEntry {
  /** Requested URL (normalized, fragment-stripped). */
  url: string;
  status: number;
  depth: number;
  /** Known redirect hops: `0` when the final URL equals the requested URL. */
  hops: number;
  finalUrl: string;
  /**
   * sha256 hex over the UTF-8 bytes of the exact capped body text (Stage 4).
   * Absent for skipped/oversize/non-html pages — unhashed pages are unknown
   * to hash rules by construction, never compared.
   */
  bodyHash?: string;
  /** E1.6: the two meta signals integrity rules need, extracted at record time
   *  (the DOM does not survive the crawl). Absent for skipped pages. */
  meta?: {
    noindex?: boolean;
    canonicalHref?: string;
    /** E1.6 hreflang-reciprocity: retained per-page hreflang pairs. */
    hreflang?: readonly { lang: string; href: string }[];
    /** #56: seed-page AI signals (seed HTML pages only). */
    aiSignals?: AiPageSignals;
    /** #59: visible words (every HTML page) + advertised Markdown alternate. */
    visibleWords?: number;
    markdownAlternate?: string;
  };
}

/** A discovered out-link, kept for crawl-level rules (never judged unless fetched). */
export interface OutLink {
  /** Raw `href` as written in the document. */
  href: string;
  /** Resolved absolute URL (raw `href` when unresolvable/exotic scheme). */
  url: string;
  internal: boolean;
}

/** Link/status index populated during the crawl; consumed by `CrawlRule`s. */
export interface CrawlIndex {
  pages: readonly CrawlIndexEntry[];
  /** Keyed by normalized page URL. */
  outLinks: ReadonlyMap<string, readonly OutLink[]>;
  /** Observed outcome for a normalized URL — `undefined` when never fetched (I3: never judged). */
  statusOf(url: string): { status: number; finalUrl: string } | undefined;
  /** Observed body hash for a normalized URL — `undefined` when never fetched or unhashed. */
  bodyHashOf(url: string): { status: number; finalUrl: string; bodyHash: string } | undefined;
  /** E1.6 C2: retained meta signals (noindex/canonical) — `undefined` when never fetched or absent. */
  metaOf?(url: string): {
    noindex?: boolean;
    canonicalHref?: string;
    hreflang?: readonly { lang: string; href: string }[];
    aiSignals?: AiPageSignals;
  } | undefined;
}

/** Audit-local extension of core's per-page `AuditRule` SPI for crawl-level rules. */
export interface CrawlRule {
  readonly id: string;
  readonly severity: Severity;
  readonly categories: readonly string[];
  /** Whether findings gate CI by default (absent = true; #60). */
  readonly gateDefault?: boolean;
  /** Returns issues across pages; each issue MUST carry `url` (the owning page). */
  checkCrawl(index: CrawlIndex, o: RuleContext): Issue[];
}

/** Cancellable sleep — the single time seam for every wait in the crawler (I10). */
export type CancellableDelay = Promise<void> & { cancel(): void };

/**
 * Everything non-deterministic is injected (I10): transport (core Fetcher,
 * I12/I17), clock, sleep, jitter, and the report-id random component.
 */
export interface CrawlerDeps {
  fetcher: Fetcher;
  now(): number;
  delay(ms: number, signal?: AbortSignal): CancellableDelay;
  jitter(): number;
  randomId(): string;
}

/** Rule threshold overrides (audit-owned knobs; defaults per plan defaults table). */
export interface AuditThresholds {
  titleMinChars?: number;
  titleMaxChars?: number;
  descriptionMinChars?: number;
  descriptionMaxChars?: number;
  latencyMs?: number;
  /** E1.6: thin-content floor (visible words); the threshold used is in the issue message. */
  thinContentMinWords?: number;
}

export interface ResolvedThresholds {
  titleMinChars: number;
  titleMaxChars: number;
  descriptionMinChars: number;
  descriptionMaxChars: number;
  latencyMs: number;
  thinContentMinWords: number;
}

export const DEFAULT_THRESHOLDS: ResolvedThresholds = Object.freeze({
  thinContentMinWords: 200,
  titleMinChars: 15,
  titleMaxChars: 65,
  descriptionMinChars: 50,
  descriptionMaxChars: 165,
  latencyMs: 1_500,
});

/**
 * Audit-owned configuration. Core-owned crawl budgets (R3) are plumbed through
 * `crawl` on top of core's `DEFAULT_BUDGETS` (`maxPages` hard-clamped at
 * core's `MAX_PAGES_CEILING`); severity overrides use core's flat
 * `Record<ruleId, Severity>` shape and are validated by core's rule registry.
 */
export interface AuditConfig {
  crawl?: Partial<CrawlBudgets>;
  /** E1.1 FR-5: the production origin a private/loopback preview represents —
   *  scheme-context for context-dependent rules (insecure-http). */
  canonicalOrigin?: string;
  /** E1.1 FR-4: honest report label. Absent → derived from the seed's host. */
  targetScope?: 'private' | 'public';
  /** E1.7 FR-4: run ONLY these categories/rule ids (--only). Validated at rule-set creation. */
  only?: readonly string[];
  /**
   * #58 stage 3: explicit agent-probe request. Set ONLY from the
   * `--probe-agents` CLI launch flag (via `RunnerScope`) — no config key,
   * no env var, no MCP argument exists. Absent tokens ⇒ stage 4 resolves
   * the default set from the #55 data file.
   */
  probeAgents?: { tokens?: string[] };
  /** Default `true`. Skips the robots gate — NEVER the rate limiter or budgets (A2). */
  respectRobots?: boolean;
  severityOverrides?: Readonly<Record<string, Severity>>;
  thresholds?: AuditThresholds;
  /** Response body cap in bytes (default 2 MiB). */
  maxBodyBytes?: number;
  /** Additional plugin rules (e.g. from core's `loadPluginRules`) merged after the built-ins. */
  extraRules?: readonly AuditRule[];
  /** #60 CI-gate options (default: draft-spec findings inform but never fail). */
  gate?: { includeDraftSpecs?: boolean };
}

export interface ResolvedAuditConfig {
  crawl: CrawlBudgets;
  canonicalOrigin?: URL;
  targetScope?: 'private' | 'public';
  only?: readonly string[];
  probeAgents?: { tokens?: string[] };
  respectRobots: boolean;
  severityOverrides: Readonly<Record<string, Severity>>;
  thresholds: ResolvedThresholds;
  maxBodyBytes: number;
  extraRules: readonly AuditRule[];
  gate: { includeDraftSpecs: boolean };
}

/** robots.txt could not be fetched conservatively — refuse to crawl (A2, zero page fetches). */
export class LumenRobotsUnreachableError extends LumenError {
  readonly site: string;

  constructor(site: string) {
    super(
      `robots.txt for ${site} is unreachable (5xx/network/timeout after fetcher retries, or 429 persisted after retry) — refusing to crawl (conservative, RFC 9309)`,
      'audit',
    );
    this.site = site;
  }
}

/** The seed URL itself is disallowed by robots.txt — refuse to crawl (A2, zero page fetches). */
export class LumenSeedDisallowedError extends LumenError {
  readonly seed: string;

  constructor(seed: string) {
    super(`seed URL ${seed} is disallowed by robots.txt — refusing to crawl`, 'audit');
    this.seed = seed;
  }
}
