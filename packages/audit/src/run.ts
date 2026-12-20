/**
 * `runSiteAudit` — the single public engine entry point (I5): one polite,
 * bounded, cancellable crawl + rules + report. Both the `lumen audit` CLI and
 * the `lumen_audit_site` MCP tool call exactly this (P4's concern).
 *
 * Pipeline (plan Approach): gate (robots) → discover (sitemaps) → crawl loop
 * (worker pool) → crawl rules → assemble. Abort anywhere resolves with a
 * partial report (`stopReason: 'aborted'`, `incomplete: true`) — it never
 * rejects (I14). Robots refusal surfaces as typed errors with zero page
 * fetches (A2).
 *
 * Determinism (I10): clock, sleep, jitter, and the report-id random component
 * are injected via `deps`; identical inputs + deps produce byte-identical
 * reports.
 */
import { AbortedError } from '@lumen-seo/core';
import type { Issue, RobotsPolicy, SiteAuditReport } from '@lumen-seo/core';
import { resolveAuditConfig } from './config.js';
import { crawl } from './crawl/crawler.js';
import { normalizeKey } from './crawl/url-normalize.js';
import type { CrawlGate, CrawledPage } from './crawl/crawler.js';
import { builtInRuleMetadata, createRuleSet, helpUrlFor } from './rules/rule-set.js';
import type { AgentRuleRan } from './report/assemble.js';
import type { BotWallEvidence, LlmsSubpath, LlmsTxtEvidence, MarkdownEvidence, RobotsEvidence, RuleContext, SiteContext, SiteRule, SitemapEvidence } from './types.js';
import { AI_USER_AGENTS } from './data/ai-user-agents.js';
import { SCHEMA_REQUIRED_PROPS_VERSION } from './rules/integrity.js';
import { CHALLENGE_MARKERS_VERSION } from './crawl/challenge.js';
import { robotsGate } from './crawl/robots-policy.js';
import { RateLimiter } from './crawl/rate-limiter.js';
import { discoverSitemaps } from './crawl/sitemap.js';
import { collectLlmsLinksBatch, fetchLlmsTxt, pickSubpathPrefixes, probeUrls } from './llms-evidence.js';
import { collectMarkdownEvidence } from './markdown-evidence.js';
import { collectBotWallEvidence } from './bot-wall-evidence.js';
import { fetchTdmrep } from './tdmrep.js';
import type { TdmrepEvidence } from './tdmrep.js';
import { assembleReport } from './report/assemble.js';
import { sanitizeIssue } from './report/sanitize.js';
import type { AuditConfig, CrawlIndex, CrawlerDeps, CrawlRule, ResolvedAuditConfig } from './types.js';
import { LumenSeedDisallowedError } from './types.js';

export const runSiteAudit = async (
  seed: URL,
  config: AuditConfig = {},
  deps: CrawlerDeps,
  signal?: AbortSignal,
): Promise<SiteAuditReport> => {
  const resolved = resolveAuditConfig(config);
  const warnings: string[] = [];
  const onWarning = (code: string): void => {
    warnings.push(code);
  };
  const limiter = new RateLimiter(deps, resolved.crawl.perHostMinDelayMs);

  if (signal?.aborted) return emptyAbortedReport(resolved, seed, deps, warnings); // zero requests

  // Rule-set construction VALIDATES severity overrides AND the --only filter —
  // do it before any network activity so a bad token errors with zero fetches (M17).
  const ruleSet = createRuleSet(resolved);

  // 1. Gate — robots.txt, conservative on failure (A2). `respectRobots: false`
  //    skips the gate but never the rate limiter or budgets.
  let policy: RobotsPolicy = Object.freeze({ isAllowed: () => true, sitemaps: Object.freeze([]) });
  let probeSitemap = true;
  // Retained evidence for site rules (E1.6 FR-2): the gate's raw robots body
  // and outcome; 'bypassed' is the respectRobots:false shape (no body).
  let robotsEvidence: RobotsEvidence = { body: null, outcome: 'bypassed' };
  if (resolved.respectRobots) {
    let gate: Awaited<ReturnType<typeof robotsGate>>;
    try {
      gate = await robotsGate(seed, deps, signal);
    } catch (e) {
      if (e instanceof AbortedError || signal?.aborted === true) {
        return emptyAbortedReport(resolved, seed, deps, warnings);
      }
      throw e;
    }
    policy = gate.policy;
    if (policy.crawlDelay !== undefined) limiter.setCrawlDelay(policy.crawlDelay); // RFC 9309 seconds
    probeSitemap = gate.probeSitemap;
    robotsEvidence = gate.evidence;
    if (!policy.isAllowed(seed)) throw new LumenSeedDisallowedError(seed.href);
  }

  // 2. Discover — robots `Sitemap:` sources (≤ MAX_SITEMAP_SOURCES) or the
  //    /sitemap.xml probe; same-origin http(s) only; discovery failures warn
  //    and fall back to link discovery.
  let discovered: URL[] = [];
  let sitemapEvidence: SitemapEvidence[] = [];
  const sources = probeSitemap ? [] : [...policy.sitemaps]; // source cap applied inside discovery
  try {
    const discovery = await discoverSitemaps({ seed, sources, deps, limiter, signal, onWarning });
    discovered = discovery.urls;
    sitemapEvidence = discovery.evidence;
  } catch (e) {
    if (!(e instanceof AbortedError) && signal?.aborted !== true) throw e;
    discovered = [];
  }

  // 3. Crawl — worker pool behind the robots+politeness gate, running the
  //    per-page rule set (built-ins + plugin rules with effective severities).
  const crawlGate: CrawlGate = {
    isAllowed: (url) => (resolved.respectRobots ? policy.isAllowed(url) : true),
    waitForTurn: (url, sig, deadlineMs) => limiter.waitForTurn(url.host, sig, deadlineMs),
  };
  const result = await crawl({
    seed,
    config: resolved,
    deps,
    rules: ruleSet.pageRules,
    signal,
    gate: crawlGate,
    discovered,
    onWarning,
  });

  // 4. Finalize — crawl-level rules (broken-internal-link, redirect-chain)
  //    place their issues on OWNING pages via Issue.url (I3).
  const ruleErrors = { ...result.ruleErrors };
  // E1.6: the opt-in external-link check fetches HERE (run.ts owns the limiter
  // and deps — rules never fetch): one HEAD per unique external link, GET on
  // 405, per-host paced, capped. Outcomes ride into the rule context.
  let externalOutcomes: { url: string; pageUrl: string; status: number | null; error?: string }[] | undefined;
  if (resolved.crawl.checkExternal === true) {
    externalOutcomes = await fetchExternalLinks(result, resolved.crawl.externalLinkCap ?? 200, deps, limiter, signal);
    if (signal?.aborted === true) warnings.push('external_link_check_aborted');
  }
  applyCrawlRuleIssues(result.pages, result.index, ruleSet.crawlRules, ruleErrors, signal, result.stop !== 'completed', {
    sitemapUrls: discovered.map((u) => u.href),
    seedUrl: seed.href,
    ...(externalOutcomes === undefined ? {} : { externalOutcomes }),
    ...(resolved.crawl.checkExternal === true ? { externalCap: resolved.crawl.externalLinkCap ?? 200 } : {}),
  });

  // 4b. Site rules (E1.6 FR-2) — once per audit against the retained
  // evidence; issues attribute to the SEED page's row (FR-3: scoring
  // semantics unchanged). Fetch-needing evidence (llms.txt) is collected
  // HERE, next to the limiter/deps the rules never see.
  let llmsTxtEvidence: LlmsTxtEvidence = { body: null, outcome: 'skipped', status: null, contentType: null, finalUrl: null };
  if (siteRulesWanted(ruleSet, 'llms-txt')) {
    let rootEvidence = await fetchLlmsTxt(seed, deps, limiter, signal);
    // #57 Phase 3 (I7): subpath probes, independent of the root outcome.
    const prefixes = pickSubpathPrefixes(result.pages);
    const subpaths: LlmsSubpath[] = [];
    for (const prefix of prefixes) {
      if (signal?.aborted === true) break;
      const path = `/${prefix}/llms.txt`;
      subpaths.push({ prefix, path, evidence: await fetchLlmsTxt(seed, deps, limiter, signal, path) });
    }
    // #57 Phase 3 (I6/I7): one bounded link phase runs on every fetched body
    // (root + present subpath files: ok / redirect / oversized prefix) with
    // ONE shared cap of unique targets across all documents.
    const docs: { body: string; finalUrl: string | null }[] = [];
    const docOwner: ({ kind: 'root' } | { kind: 'subpath'; index: number })[] = [];
    if (rootEvidence.body !== null) {
      docs.push({ body: rootEvidence.body, finalUrl: rootEvidence.finalUrl });
      docOwner.push({ kind: 'root' });
    }
    subpaths.forEach((sub, index) => {
      if (sub.evidence.body !== null) {
        docs.push({ body: sub.evidence.body, finalUrl: sub.evidence.finalUrl });
        docOwner.push({ kind: 'subpath', index });
      }
    });
    if (docs.length > 0) {
      const results = await collectLlmsLinksBatch(docs, {
        seed,
        cap: resolved.crawl.llmsTxtLinkCap ?? 50,
        checkExternal: resolved.crawl.checkExternal === true,
        deps,
        limiter,
        signal,
      });
      results.forEach((result, di) => {
        const owner = docOwner[di]!;
        if (owner.kind === 'root') {
          rootEvidence = { ...rootEvidence, linkChecks: result.checked, linksUnchecked: result.unchecked };
        } else {
          const sub = subpaths[owner.index]!;
          subpaths[owner.index] = {
            ...sub,
            evidence: { ...sub.evidence, linkChecks: result.checked, linksUnchecked: result.unchecked },
          };
        }
      });
    }
    llmsTxtEvidence = { ...rootEvidence, ...(prefixes.length > 0 ? { subpaths } : {}) };
    if (signal?.aborted === true) {
      warnings.push('llms_txt_check_aborted');
    }
  }
  // #56: TDMRep evidence is fetched only when the policy rule runs.
  let tdmrepEvidence: TdmrepEvidence = { outcome: 'skipped' };
  if (siteRulesWanted(ruleSet, 'ai-policy-consistency')) {
    tdmrepEvidence = await fetchTdmrep(seed, deps, limiter, signal);
    if (tdmrepEvidence.outcome === 'fetch_failed' && signal?.aborted === true) {
      warnings.push('tdmrep_check_aborted');
    }
  }
  // #59: Markdown probes run only when the rule runs (skipped otherwise).
  let markdownEvidence: MarkdownEvidence | undefined;
  if (siteRulesWanted(ruleSet, 'markdown-negotiation')) {
    markdownEvidence = await collectMarkdownEvidence(result.pages, {
      seed,
      deps,
      limiter,
      signal,
      cap: resolved.crawl.markdownProbeCap ?? 5,
      stop: result.stop,
    });
    if (markdownEvidence.outcome === 'not_checked' && signal?.aborted === true) {
      warnings.push('markdown_check_aborted');
    }
  }
  // #58 stage 4: agent probes run only on explicit request, only when the
  // rule runs (--only-filtered runs spend zero probe requests), and never
  // on an aborted crawl (page/time-budget crawls still have pages to probe).
  let botWallEvidence: BotWallEvidence | undefined;
  if (resolved.probeAgents !== undefined && siteRulesWanted(ruleSet, 'ai-bot-wall') && result.stop !== 'aborted') {
    botWallEvidence = await collectBotWallEvidence({
      seed,
      pages: result.pages,
      tokens: resolved.probeAgents.tokens,
      deps,
      limiter,
      signal,
      stop: result.stop,
      onWarning: (code) => warnings.push(code),
    });
  }
  // #60: deprecated `--only` category aliases are recorded in the report.
  for (const alias of ruleSet.deprecatedCategoryUses) {
    warnings.push(`deprecated_category:${alias}`);
  }
  // E1.6 AC: the vendored required-props table version rides in the report.
  if (ruleSet.siteRules.length >= 0 && 'structured-data-required-props' in ruleSet.effectiveSeverity) {
    warnings.push(`schema_required_props_version:${SCHEMA_REQUIRED_PROPS_VERSION}`);
  }
  // #58 stage 2: the challenge-markers table version rides in the report
  // when the rule runs (same conditional pattern as above).
  if ('bot-challenge' in ruleSet.effectiveSeverity) {
    warnings.push(`bot_challenge_markers:${CHALLENGE_MARKERS_VERSION}`);
  }
  // #55 (I9): the versioned data file's provenance rides in the report.
  if (ruleSet.siteRules.some((r) => r.id === 'ai-crawler-access')) {
    warnings.push(`ai_user_agents_asOf:${AI_USER_AGENTS.asOf}`);
    warnings.push(`ai_user_agents_schema:${AI_USER_AGENTS.schemaVersion}`);
  }
  const siteIssues = runSiteRules(ruleSet.siteRules, {
    seed: { url: seed.href, status: seedRowStatus(result.pages, seed) },
    robots: robotsEvidence,
    sitemaps: sitemapEvidence,
    sitemapUrls: discovered.map((u) => u.href),
    llmsTxt: llmsTxtEvidence,
    config: resolved,
    signal,
    tdmrep: tdmrepEvidence,
    // #56: the seed page's retained AI signals (undefined = seed not checked).
    seedSignals: result.pages.find((p) => p.url === normalizeKey(seed))?.meta?.aiSignals,
    // #59: Markdown probe evidence (undefined = rule not selected).
    ...(markdownEvidence === undefined ? {} : { markdown: markdownEvidence }),
    // #58 stage 4: agent-probe evidence (undefined = not requested / not selected).
    ...(botWallEvidence === undefined ? {} : { botWall: botWallEvidence }),
  }, ruleErrors, warnings);
  const unattributedSiteIssues = attributeSiteIssues(result.pages, siteIssues, seed, warnings);

  // #60: agent groups come from the registry for built-ins, from the SPI
  // field for plugins; gate defaults are read off the active rule objects.
  const builtinGroups = new Map(
    builtInRuleMetadata()
      .filter((m) => m.agentGroup !== undefined)
      .map((m) => [m.id, m.agentGroup] as const),
  );
  const activeRules = [...ruleSet.pageRules, ...ruleSet.crawlRules, ...ruleSet.siteRules];
  const agentRulesRan: AgentRuleRan[] = [];
  for (const r of activeRules) {
    const group = builtinGroups.get(r.id) ?? (r as { agentGroup?: AgentRuleRan['group'] }).agentGroup;
    if (group !== undefined) agentRulesRan.push({ id: r.id, group });
  }
  const report = assembleReport(
    result.pages,
    result.stop,
    result.startedAtMs,
    result.completedAtMs,
    ruleErrors,
    resolved,
    seed,
    deps,
    warnings,
    ruleSet.effectiveSeverity,
    agentRulesRan,
    activeRules,
  );
  if (unattributedSiteIssues.length === 0) return report;
  // #59 AC5: zero-page runs (e.g. maxDurationMs: 1) have no page row to own
  // site-rule findings — keep them visible in the additive top-level
  // `siteIssues` field (sanitized + docs-anchored like page issues) without
  // fabricating a page or affecting scores/exit codes.
  const siteIssuesForReport = unattributedSiteIssues.map((issue) => {
    const anchor = helpUrlFor(issue.ruleId);
    const { helpUrl: _pluginHelpUrl, ...rest } = issue;
    return sanitizeIssue({ ...rest, ...(anchor !== undefined ? { helpUrl: anchor } : {}) });
  });
  return { ...report, siteIssues: siteIssuesForReport };
};

/** Abort during gate/discovery: a zero-page partial report, honestly labeled (I14). */
const emptyAbortedReport = (
  resolved: ResolvedAuditConfig,
  seed: URL,
  deps: CrawlerDeps,
  warnings: string[],
): SiteAuditReport => assembleReport([], 'aborted', deps.now(), deps.now(), {}, resolved, seed, deps, warnings, {});

/**
 * The opt-in external-link check (E1.6): one HEAD per unique external link
 * (GET on 405), per-host paced through the SAME limiter, capped. Outcomes
 * only — the judgment lives in the rule. Politeness is why this is opt-in.
 * #57 Phase 3: the probing loop is the shared `probeUrls` helper (behavior
 * identical — outcomes stay prefix-aligned with targets, so `pageUrl` zips).
 */
const fetchExternalLinks = async (
  result: { pages: readonly CrawledPage[] },
  cap: number,
  deps: CrawlerDeps,
  limiter: RateLimiter,
  signal: AbortSignal | undefined,
): Promise<{ url: string; pageUrl: string; status: number | null; error?: string }[]> => {
  const seen = new Set<string>();
  const targets: { url: string; pageUrl: string }[] = [];
  for (const page of result.pages) {
    for (const link of page.outLinks) {
      if (link.internal) continue;
      const key = normalizeKey(new URL(link.url, page.url));
      if (seen.has(key) || seen.size >= cap) continue;
      seen.add(key);
      targets.push({ url: key, pageUrl: page.url });
    }
  }
  const outcomes = await probeUrls(targets, { deps, limiter, signal });
  return outcomes.map((o, i) => ({
    url: o.url,
    pageUrl: targets[i]!.pageUrl,
    status: o.status,
    ...(o.error === undefined ? {} : { error: o.error }),
  }));
};

/** Whether any site rule that needs llms.txt evidence is enabled (avoids a pointless fetch). */
/** #56: per-evidence predicate — fetch a site evidence file only when its rule runs. */
const siteRulesWanted = (ruleSet: { siteRules: readonly { id: string }[] }, id: string): boolean =>
  ruleSet.siteRules.some((r) => r.id === id);

/** Run site rules with per-rule isolation (a throw counts into ruleErrors, run continues). */
const runSiteRules = (
  siteRules: readonly SiteRule[],
  ctx: SiteContext,
  ruleErrors: Record<string, number>,
  warnings: string[],
): Issue[] => {
  const issues: Issue[] = [];
  for (const rule of siteRules) {
    try {
      for (const issue of rule.checkSite(ctx)) issues.push(issue);
    } catch {
      ruleErrors[rule.id] = (ruleErrors[rule.id] ?? 0) + 1;
      warnings.push(`site_rule_failed:${rule.id}`);
    }
  }
  return issues;
};

/**
 * FR-3 attribution: the seed row owns site issues; fallback = first audited
 * page; none -> a discovery warning (never silently dropped from the report:
 * the returned issues ride in the additive top-level `siteIssues` field).
 */
const attributeSiteIssues = (pages: readonly CrawledPage[], issues: readonly Issue[], seed: URL, warnings: string[]): Issue[] => {
  if (issues.length === 0) return [];
  const target =
    pages.find((p) => p.url === normalizeKey(seed)) ??
    pages.find((p) => p.skipped === undefined) ??
    pages[0];
  if (target === undefined) {
    warnings.push('site_rule_issues_dropped_no_pages');
    return [...issues];
  }
  for (const issue of issues) {
    const list = target.issues as Issue[];
    list.push({ ...issue, url: target.url });
  }
  return [];
};

/** The seed's surviving status for SiteContext (null when never fetched). */
const seedRowStatus = (pages: readonly CrawledPage[], seed: URL): number | null =>
  pages.find((p) => p.url === normalizeKey(seed))?.status ?? null;

/**
 * Finalize (I3/I14): run the crawl-level rules against the index and place
 * each issue on its OWNING page (`Issue.url`). A throwing crawl rule is
 * isolated per rule into `ruleErrors` — no fabricated issue, run continues.
 * Issues without `url` are dropped (a crawl-rule issue is never attributed to
 * the wrong page). Exported for direct isolation testing with stub rules.
 */
export const applyCrawlRuleIssues = (
  pages: readonly CrawledPage[],
  index: CrawlIndex,
  crawlRules: readonly CrawlRule[],
  ruleErrors: Record<string, number>,
  signal?: AbortSignal,
  incomplete = false,
  siteEvidence?: RuleContext['siteEvidence'],
): void => {
  const byPage = new Map<string, Issue[]>();
  for (const rule of crawlRules) {
    try {
      const found = rule.checkCrawl(index, { depth: 0, isSeed: true, signal, incomplete, siteEvidence });
      for (const issue of found) {
        if (issue.url === undefined) continue;
        const list = byPage.get(issue.url) ?? [];
        list.push(issue);
        byPage.set(issue.url, list);
      }
    } catch {
      ruleErrors[rule.id] = (ruleErrors[rule.id] ?? 0) + 1;
    }
  }
  for (const page of pages) {
    const extra = byPage.get(page.url);
    if (extra !== undefined) page.issues.push(...extra);
  }
};
