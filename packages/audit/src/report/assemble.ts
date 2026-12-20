/**
 * Report assembly (A6): the locked `SiteAuditReport` shape + audit's additive
 * fields (`stopReason`, summary extras). Every crawled-derived string passes
 * through I13 sanitization here; urls are serialized `URL` strings by the
 * crawler (normalized keys); the id is path-safe (I13).
 */
import type { AgentGroup, AgentGroupCounts, Issue, PageReport, Severity, SiteAuditReport, VendoredDataProvenance } from '@lumen-seo/core';
import { isBlockedHost } from '@lumen-seo/core';
import { AGENT_COVERAGE } from '../data/agent-coverage.js';
import { AI_USER_AGENTS } from '../data/ai-user-agents.js';
import { CHALLENGE_MARKERS_AS_OF, CHALLENGE_MARKERS_VERSION } from '../crawl/challenge.js';
import { SCHEMA_REQUIRED_PROPS_VERSION } from '../rules/integrity.js';
import { groupIssues } from '../ranking.js';
import { computeIgnoredRuleIds, helpUrlFor } from '../rules/rule-set.js';
import type { CrawledPage } from '../crawl/crawler.js';
import type { CrawlerDeps, ResolvedAuditConfig, StopReason } from '../types.js';
import { reportIdFor } from './id.js';
import { sanitizeIssue, sanitizeText } from './sanitize.js';
import { scorePage, scoreReport } from './score.js';

/** An agent rule that ran in this audit, with its group (#60). */
export interface AgentRuleRan {
  readonly id: string;
  readonly group: AgentGroup;
}

const AGENT_GROUPS: readonly AgentGroup[] = ['access', 'understanding', 'action', 'commerce'];

export const assembleReport = (
  pages: readonly CrawledPage[],
  stop: StopReason,
  startedAtMs: number,
  completedAtMs: number,
  ruleErrors: Record<string, number>,
  resolved: ResolvedAuditConfig,
  seed: URL,
  deps: CrawlerDeps,
  warnings: string[],
  ruleSeverities: Readonly<Record<string, Severity>>,
  agentRulesRan: readonly AgentRuleRan[] = [],
  activeGateDefaults: readonly { readonly id: string; readonly gateDefault?: boolean }[] = [],
): SiteAuditReport => {
  const pageReports: PageReport[] = pages.map((p) => ({
    url: p.url,
    status: p.status,
    ...(p.title !== undefined ? { title: sanitizeText(p.title) } : {}),
    issues: p.issues.map((i) => {
      const anchor = helpUrlFor(i.ruleId); // built-ins only — a plugin's own
      // helpUrl is page/plugin-derived text and must NOT ride into reports.
      const { helpUrl: _pluginHelpUrl, ...rest } = i;
      return sanitizeIssue({
        ...rest,
        // E1.2 FR-3: every issue carries its owning page URL and the stable
        // docs anchor (engine-controlled; plugin rules get no anchor).
        url: i.url ?? p.url,
        ...(anchor !== undefined ? { helpUrl: anchor } : {}),
      });
    }),
    score: p.skipped !== undefined ? null : scorePage(p.issues),
    timingMs: p.timingMs,
    bytes: p.bytes,
    robotsAllowed: p.robotsAllowed,
    depth: p.depth,
    ...(p.skipped !== undefined ? { skipped: p.skipped } : {}),
    ...(p.redirectChain !== undefined ? { redirectChain: p.redirectChain } : {}),
  }));

  const audited = pageReports.filter((p) => p.skipped === undefined);

  const countsBySeverity: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
  const allIssues: Issue[] = [];
  for (const page of pageReports) {
    for (const issue of page.issues) {
      countsBySeverity[issue.severity] += 1;
      allIssues.push(issue);
    }
  }
  // E1.2 FR-2: `summary.byRule` is the ranked group array (0.x breaking per D2 —
  // the counts map it replaces is derivable from the groups).
  const byRule = groupIssues(allIssues);

  const startedAt = new Date(startedAtMs).toISOString();
  // #60: the CI-gate block — ignored ids recomputed from the active rules so
  // the block is always consistent with the run's own rule set. A rule listed
  // in severityOverrides is explicitly opted back into gating.
  const ignoredRuleIds = [
    ...computeIgnoredRuleIds(activeGateDefaults, resolved.gate.includeDraftSpecs, Object.keys(resolved.severityOverrides)),
  ];
  // #60: per-group counts over the agent rules that ran. A rule passes when it
  // emitted no finding of severity ≥ warning; a rule that errored counts in
  // total but never passes. findings counts every issue from the group's rules.
  const unpassedRuleIds = new Set([
    ...allIssues.filter((i) => i.severity === 'error' || i.severity === 'warning').map((i) => i.ruleId),
    ...Object.keys(ruleErrors),
  ]);
  const findingsByRule = new Map<string, number>();
  for (const issue of allIssues) findingsByRule.set(issue.ruleId, (findingsByRule.get(issue.ruleId) ?? 0) + 1);
  const groups = Object.fromEntries(
    AGENT_GROUPS.map((group) => {
      const ran = agentRulesRan.filter((r) => r.group === group);
      const passed = ran.filter((r) => !unpassedRuleIds.has(r.id)).length;
      const findings = ran.reduce((n, r) => n + (findingsByRule.get(r.id) ?? 0), 0);
      const counts: AgentGroupCounts = { passed, total: ran.length, findings };
      return [group, counts];
    }),
  ) as Record<AgentGroup, AgentGroupCounts>;
  // #60 I5: structured provenance beside the legacy warning strings, under the
  // same per-rule conditions as those warnings.
  const activeIds = new Set(activeGateDefaults.map((r) => r.id));
  const vendoredData: VendoredDataProvenance[] = [
    ...(activeIds.has('ai-crawler-access')
      ? [{ name: 'ai-user-agents', version: String(AI_USER_AGENTS.schemaVersion), asOf: AI_USER_AGENTS.asOf, source: 'vendored (per-token vendor URLs in ai-crawler-access details)' }]
      : []),
    ...(activeIds.has('bot-challenge')
      ? [{ name: 'bot-challenge-markers', version: CHALLENGE_MARKERS_VERSION, asOf: CHALLENGE_MARKERS_AS_OF, source: 'packages/audit/src/crawl/challenge.ts (vendored vendor challenge markers)' }]
      : []),
    ...(activeIds.has('structured-data-required-props')
      ? [{ name: 'schema-required-props', version: SCHEMA_REQUIRED_PROPS_VERSION, asOf: '2026-09-28', source: 'https://schema.org/ (lumen-curated table)' }]
      : []),
  ];
  return {
    id: reportIdFor(seed.host, startedAt, deps.randomId()),
    startedAt,
    completedAt: new Date(completedAtMs).toISOString(),
    pages: pageReports,
    summary: {
      countsBySeverity,
      score: scoreReport(pageReports),
      pagesAudited: audited.length,
      pagesSkipped: pageReports.length - audited.length,
      byRule,
      ...(Object.keys(ruleErrors).length > 0 ? { ruleErrors } : {}),
    },
    incomplete: stop !== 'completed',
    configSnapshot: {
      seed: seed.href,
      target: { scope: resolved.targetScope ?? (isBlockedHost(seed.hostname) ? 'private' : 'public') },
      crawl: { ...resolved.crawl },
      respectRobots: resolved.respectRobots,
      renderer: 'static', // A10 — honesty label: no JS rendering
      thresholds: { ...resolved.thresholds },
      maxBodyBytes: resolved.maxBodyBytes,
      rules: { ...ruleSeverities },
      discoveryWarnings: warnings,
    },
    stopReason: stop,
    gate: { ignoredRuleIds, includeDraftSpecs: resolved.gate.includeDraftSpecs },
    agents: {
      groups,
      coverage: {
        lighthouse: AGENT_COVERAGE.lighthouse.map((e) => ({ ...e })),
        cloudflare: AGENT_COVERAGE.cloudflare.map((e) => ({ ...e })),
      },
    },
    provenance: { vendoredData },
  };
};
