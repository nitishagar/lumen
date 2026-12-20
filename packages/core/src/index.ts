/**
 * @lumen-seo/core — main entry (Workers-safe: no Node built-ins; the Node-only
 * surface lives behind the `@lumen-seo/core/node` subpath).
 *
 * Payload models with exactly the ARCHITECTURE-required fields, provenance
 * helpers, config loader, severity gate, provider/rule registries, the
 * SSRF-guarded Fetcher, and the robots.txt policy.
 */
export type { Severity } from './severity.js';
export { SEVERITIES, isSeverity } from './severity.js';
export type {
  AuthorityKind,
  AuthoritySignal,
  CruxMetric,
  CruxRecord,
  HistogramBin,
  KeywordIdea,
  PageSpeedField,
  PageSpeedMetrics,
  PageSpeedReport,
  PageSpeedScores,
  SerpResult,
} from './payloads.js';
export type {
  AgentGroupCounts,
  ByRuleGroup,
  ChallengeDetection,
  Issue,
  IssueEvidence,
  PageContext,
  PageReport,
  ReportAgents,
  ReportCoverage,
  ReportCoverageEntry,
  ReportGate,
  ReportProvenance,
  SiteAuditReport,
  SiteAuditReportSummary,
  VendoredDataProvenance,
} from './page.js';
export type { CrawlBudgets } from './budgets.js';
export { DEFAULT_BUDGETS, MAX_PAGES_CEILING } from './budgets.js';
export type {
  AnyProvider,
  AuthorityOpts,
  AuthorityProvider,
  CruxOpts,
  CruxProvider,
  IdeasOpts,
  KeywordProvider,
  PageSpeedOpts,
  PageSpeedProvider,
  ProviderBoundary,
  SearchOpts,
  SerpProvider,
  SearchPerformanceOpts,
  SearchPerformanceProvider,
  SearchPerformanceReport,
  SearchPerformanceRow,
} from './providers.js';
export { PROVIDER_BOUNDARIES, isProviderBoundary } from './providers.js';
export type { Metric, Provenance, ProvenanceKind } from './provenance.js';
export { mkMetric, mkSource, PROVENANCE_KINDS } from './provenance.js';
export type { AgentGroup, AuditRule, RuleMaps, RuleOpts, RuleSpecRef, SpecMaturity } from './rules.js';
export { looksLikeAuditRule } from './rules.js';
export type { AuditHistoryEntry, HistoryEntry, HistoryKind, HistoryListQuery, HistoryStore, RankHistoryEntry } from './history.js';
export { isRankEntry } from './history.js';
export type { ConfigErrorDetail } from './errors.js';
export type {
  ConfigFileReader,
  FailThreshold,
  ResolvedConfig,
  TopLevelKey,
} from './config.js';
export {
  DEFAULT_CONFIG,
  FAIL_THRESHOLDS,
  VALID_TOP_LEVEL_KEYS,
  loadConfig,
} from './config.js';
export type { ExitCode } from './gate.js';
export {
  EXIT,
  countIssuesAtOrAbove,
  countIssuesBySeverity,
  meetsThreshold,
  severityRank,
} from './gate.js';
export type { ProviderRegistry, RuleRegistry } from './registry.js';
export { createProviderRegistry, createRuleRegistry } from './registry.js';
export type { RedirectErrorReason, RetryExhaustedOptions } from './errors.js';
export {
  AbortedError,
  ConfigError,
  LumenError,
  RedirectError,
  RetryAfterCapError,
  RetryExhaustedError,
  SsrfBlockedError,
  TimeoutError,
  UnsupportedSchemeError,
} from './errors.js';
export type { FetchCallInit, FetchTransport, Fetcher, FetcherOptions } from './fetcher.js';
export { createFetcher, RETRY_AFTER_CAP_MS } from './fetcher.js';
export type { FinalResponseSnapshot } from './final-response-snapshot.js';
export {
  attachFinalResponseSnapshot,
  captureFinalResponseSnapshot,
  FINAL_RESPONSE_SNAPSHOT_BODY_CAP,
  getFinalResponseSnapshot,
} from './final-response-snapshot.js';
export { isAllowedScheme, isBlockedHost, isBlockedIpAddress, isBlockedTarget, isIpLiteral } from './ssrf.js';
export type { SsrfPolicy } from './private-scope.js';
export { createPrivateScopePolicy, isLoopbackHostname, seedIsPrivate } from './private-scope.js';
export { UA_VERSION, USER_AGENT, buildProbeUserAgent, isProbeToken } from './ua.js';
export type { LoadRobotsOptions, RobotsPolicy } from './robots.js';
export { loadRobots } from './robots.js';
export { robotsMatrix } from './robots.js';
export type { RobotsMatrixRow } from './robots.js';
export { SHARED_TRAINING_TOKEN, robotsMatrixDetailed } from './robots.js';
export type { RobotsMatchedGroup, RobotsMatrixDetailedRow, RobotsMatrixToken, TrainingPreference } from './robots.js';
export { combineUsagePrefs, effectiveContentUsage, parseContentUsageValue, parseRobotsExtensions, parseStructuredDictionary } from './robots-ext.js';
export type {
  ContentSignalKey,
  ContentSignalUnknown,
  ContentSignalValue,
  ContentUsageCategory,
  ContentUsageLineResult,
  ContentUsageValue,
  RobotsExtensionFileEntry,
  RobotsExtensionGroup,
  RobotsExtensionNote,
  RobotsExtensions,
  StructuredMember,
  UsagePrefs,
} from './robots-ext.js';
export const packageName = '@lumen-seo/core';
