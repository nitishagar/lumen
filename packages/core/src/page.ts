/**
 * Page-level payload models — `PageContext`, `Issue`, `PageReport`,
 * `SiteAuditReport`. Required fields per ARCHITECTURE.md; `PageReport` is the
 * P1-defined gap the architecture delegates here. Optional additive fields
 * (`Issue.url`, `PageReport.depth/skipped/redirectChain`,
 * `SiteAuditReport.stopReason`, summary extras) are the audit-engine A12
 * contract deltas — stringly-typed unions (`stopReason`, skip reasons) are
 * declared by audit and stored as `string` here to avoid a reverse dependency.
 */
import type { CheerioAPI } from 'cheerio'; // type-only import (BA-12): no cheerio in core's runtime graph
import type { Metric } from './provenance.js';
import type { AgentGroup } from './rules.js';
import type { Severity } from './severity.js';

/**
 * A detected bot challenge (#58 stage 2, I7). Defined in core because core
 * cannot import audit; the audit detector returns this shape.
 */
export interface ChallengeDetection {
  vendor: string;
  marker: string;
  confidence: 'high' | 'medium';
}

/** `PageContext{url, status, headers, dom (cheerio load), bytes, timingMs, robotsAllowed}` */
export interface PageContext {
  url: URL;
  status: number;
  headers: Headers;
  dom: CheerioAPI;
  bytes: number;
  timingMs: number;
  robotsAllowed: boolean;
  /** Set when the served body is a bot challenge — content was not audited (#58 stage 2). */
  challenge?: ChallengeDetection;
}

/** `Issue.evidence{selector?, snippet?, details?}` — observed evidence only (I3). */
export interface IssueEvidence {
  selector?: string;
  snippet?: string;
  /** Optional rule-defined structured evidence (plain JSON, e.g. the ai-crawler-access matrix). */
  details?: Record<string, unknown>;
}

/** `Issue{ruleId, severity, message, evidence{selector?,snippet?}, fixHint?}` + additive `url?`/`helpUrl?` (A12, E1.2). */
export interface Issue {
  ruleId: string;
  severity: Severity;
  message: string;
  evidence: IssueEvidence;
  fixHint?: string;
  /** Owning/source page URL for crawl-level issues attributed to a page (A12); set on EVERY issue since E1.2. */
  url?: string;
  /** Engine-controlled stable docs anchor (`…/docs/rules-reference/#<ruleId>`) — built-ins only, never page-derived (E1.2 FR-3). */
  helpUrl?: string;
}

/** One grouped-by-rule entry of `summary.byRule` (E1.2 FR-2 — replaces the counts map, 0.x breaking per D2). */
export interface ByRuleGroup {
  ruleId: string;
  /** Highest severity present in the group. */
  severity: Severity;
  /** Distinct issue URLs affected, including skipped pages that carry a finding (skipped pages with no findings never count). */
  affectedPages: number;
  /** Up to 3 sample URLs, sorted. */
  sampleUrls: string[];
  fixHint?: string;
  helpUrl?: string;
}

/**
 * `PageReport` (P1-defined): one crawled page in a `SiteAuditReport`.
 * `status`/`timingMs`/`bytes` are `null` for pages skipped before fetch
 * (e.g. robots-disallowed) — never zero-filled (I3).
 */
export interface PageReport {
  url: string;
  status: number | null;
  title?: string;
  issues: Issue[];
  /** Site audit page score; `null` when not computable (I3). */
  score: number | null;
  /** Page-level metric wrappers, keyed by metric name (I3). */
  metrics?: Record<string, Metric<number>>;
  timingMs: number | null;
  bytes: number | null;
  robotsAllowed: boolean;
  /** Crawl depth of this page (0 = seed). Additive (A12). */
  depth?: number;
  /** Skip marker — always `{ reason }`, never a bare string. Reason vocabulary is audit-owned (A4/A12). */
  skipped?: { reason: string };
  /** Ordered redirect hops followed before this page's final URL. Additive (A12). */
  redirectChain?: string[];
}

/** `SiteAuditReport.summary{countsBySeverity, score}` + audit-owned additive counts (A12). */
export interface SiteAuditReportSummary {
  countsBySeverity: Record<Severity, number>;
  score: number | null;
  pagesAudited?: number;
  pagesSkipped?: number;
  /** Grouped-by-rule findings, ranked (severity → affectedPages desc → ruleId) — E1.2 FR-1/FR-2 (0.x breaking per D2). */
  byRule?: readonly ByRuleGroup[];
  /** RuleId → count of per-rule/per-page execution failures (isolated, run continued). */
  ruleErrors?: Record<string, number>;
}

/** `SiteAuditReport{id, startedAt, completedAt, pages, summary, incomplete, configSnapshot}` + additive extras. */
export interface SiteAuditReport {
  id: string;
  /** ISO-8601. */
  startedAt: string;
  /** ISO-8601. */
  completedAt: string;
  pages: PageReport[];
  summary: SiteAuditReportSummary;
  incomplete: boolean;
  /** Resolved-config snapshot; contains env-var NAMES only, never values (I16). */
  configSnapshot: Record<string, unknown>;
  /** `'completed' | 'aborted' | 'time_budget' | 'page_budget'` — declared by audit, `string` here (A12). */
  stopReason?: string;
  /** #60 CI-gate block — which rules' findings never fail; absent on pre-#60 reports (= nothing ignored). */
  gate?: ReportGate;
  /** #60 agent-readiness block (groups + external coverage); absent on pre-#60 reports. */
  agents?: ReportAgents;
  /** #60 structured provenance for vendored data files; legacy warning strings retained one release. */
  provenance?: ReportProvenance;
  /**
   * #59 AC5: site-rule findings with no crawled page row to attribute to
   * (e.g. a zero-page time-budget stop). Additive: page scores, summary
   * aggregates and CI gate counts stay page-derived; absent when empty.
   */
  siteIssues?: Issue[];
}

/** CI-gate block: findings from `ignoredRuleIds` inform but never fail (#60). */
export interface ReportGate {
  ignoredRuleIds: string[];
  includeDraftSpecs: boolean;
}

/** Passed/total/findings over the agent rules that ran in one group (#60). */
export interface AgentGroupCounts {
  passed: number;
  total: number;
  findings: number;
}

/** Agent-readiness block: per-group counts + external-rubric coverage snapshot (#60). */
export interface ReportAgents {
  groups: Record<AgentGroup, AgentGroupCounts>;
  coverage: ReportCoverage;
}

/** One vendored data file's provenance (#60 I5). */
export interface VendoredDataProvenance {
  name: string;
  version: string;
  asOf: string;
  source: string;
}

/** Structured provenance for vendored data files (#60 I5). */
export interface ReportProvenance {
  vendoredData: VendoredDataProvenance[];
}

/** One external rubric check's lumen coverage (#60 I7). */
export interface ReportCoverageEntry {
  check: string;
  status: 'covered' | 'not yet';
  coveredBy?: string;
  note?: string;
}

/** External-rubric coverage snapshot (#60 I7). */
export interface ReportCoverage {
  lighthouse: ReportCoverageEntry[];
  cloudflare: ReportCoverageEntry[];
}
