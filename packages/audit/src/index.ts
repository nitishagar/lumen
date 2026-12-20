/**
 * @lumen-seo/audit — the crawl-and-judge engine (audit-engine aspect, P2).
 *
 * One public entry point — `runSiteAudit` — backs both the `lumen audit` CLI
 * command and the `lumen_audit_site` MCP tool. Node-only by design (cheerio);
 * never imported by the Worker bundle (I6).
 *
 * TSDoc contract note for P4 consumers: every string inside a
 * `SiteAuditReport` produced here is untrusted crawled text, stored inert
 * (control characters stripped, length-capped) — escape at render time.
 */
export const packageName = '@lumen-seo/audit';

export { runSiteAudit } from './run.js';

/** Rule-set configuration (I2): built-ins + plugins, override validation. */
export { BUILT_IN_RULE_IDS, builtInRuleMetadata, computeIgnoredRuleIds, createRuleSet, DEPRECATED_CATEGORY_ALIASES, helpUrlFor, RULES_REFERENCE_BASE } from './rules/rule-set.js';
export type { BuiltinRuleMetadata, BuiltinSpec } from './rules/rule-set.js';
export { compareIssues, groupIssues, rankedIssues, SEVERITY_ORDER } from './ranking.js';
export { fingerprintIssue } from './fingerprint.js';
export { buildBaseline, diffAgainstBaseline, diffReports } from './baseline.js';
export { resolveAuditConfig } from './config.js';
export type { BaselineDiff, BaselineEntry, BaselineFile } from './baseline.js';

/** ai-crawler-access structured evidence (#55) — the CLI renderers read this. */
export { isAiCrawlerMatrixDetails } from './rules/ai-search.js';
export type { AiCrawlerMatrixDetails, AiCrawlerMatrixRow } from './rules/ai-search.js';

/** ai-policy-consistency structured evidence (#56) — the CLI renderers read this. */
export { isAiPolicySourcesDetails } from './rules/ai-policy.js';
export type { AiPolicySourceRow, AiPolicySourcesDetails, PolicyMaturity } from './rules/ai-policy.js';

/** ai-bot-wall structured table evidence (#58 F58) — the CLI renderers read this. */
export { isAiBotWallDetails } from './rules/ai-bot-wall.js';
export type { AiBotWallDetails, AiBotWallTableRow } from './rules/ai-bot-wall.js';

/** Scorer (A7) and sanitizers (I13) — exported for P4 consumers and reuse. */
export { WEIGHT, scorePage, scoreReport } from './report/score.js';
export { sanitizeIssue, sanitizeJson, sanitizeText } from './report/sanitize.js';
export { reportIdFor } from './report/id.js';

export type {
  AuditConfig,
  AuditThresholds,
  CancellableDelay,
  CrawlIndex,
  CrawlIndexEntry,
  CrawlRule,
  CrawlerDeps,
  OutLink,
  ResolvedAuditConfig,
  ResolvedThresholds,
  RuleContext,
  SkipReason,
  StopReason,
} from './types.js';
export {
  DEFAULT_THRESHOLDS,
  LumenRobotsUnreachableError,
  LumenSeedDisallowedError,
  SKIP_REASONS,
  STOP_REASONS,
} from './types.js';
