/**
 * Agent-readiness rubric coverage (#60 I7): which external checks a lumen
 * agent rule covers, and which are still `not yet`. Workers-safe: a frozen
 * TS object, no imports, no I/O. Later v0.4 steps flip entries to `covered`
 * (with their rule id) as they land; the totals test pins the counts, so a
 * step that covers a check without flipping its entry fails loudly.
 *
 * Sources (read 2026-12-14):
 * - Lighthouse agentic audits: core/config/agentic-browsing-config.js
 *   (agent-accessibility-tree, webmcp-form-coverage, webmcp-registered-tools,
 *   webmcp-schema-validity, cumulative-layout-shift, llms-txt, ard-schema).
 * - Cloudflare checks: the agent-readiness blog post (Discoverability,
 *   Content, Bot Access Control, Capabilities groups; the commerce checks do
 *   not count towards the vendor's own score and are listed for completeness).
 */
export type CoverageStatus = 'covered' | 'not yet';

export interface CoverageEntry {
  readonly check: string;
  readonly status: CoverageStatus;
  /** Covering lumen rule id (present exactly when status is `covered`). */
  readonly coveredBy?: string;
  /** Only when a planned v0.4 issue covers it later. */
  readonly note?: string;
}

export interface AgentCoverageData {
  readonly lighthouse: readonly CoverageEntry[];
  readonly cloudflare: readonly CoverageEntry[];
}

const entry = (check: string, coveredBy?: string, note?: string): CoverageEntry =>
  Object.freeze({
    check,
    status: coveredBy === undefined ? 'not yet' : 'covered',
    ...(coveredBy === undefined ? {} : { coveredBy }),
    ...(note === undefined ? {} : { note }),
  }) as CoverageEntry;

export const AGENT_COVERAGE: AgentCoverageData = Object.freeze({
  lighthouse: Object.freeze([
    entry('agent-accessibility-tree'),
    entry('webmcp-form-coverage'),
    entry('webmcp-registered-tools'),
    entry('webmcp-schema-validity'),
    entry('cumulative-layout-shift'),
    entry('llms-txt', 'llms-txt'),
    entry('ard-schema'),
  ]),
  cloudflare: Object.freeze([
    entry('robots.txt'),
    entry('sitemap.xml'),
    entry('Link Headers (RFC 8288)'),
    entry('Markdown for Agents', 'markdown-negotiation'),
    entry('Content Signals', 'ai-policy-consistency'),
    entry('AI bot rules in robots.txt', 'ai-crawler-access'),
    entry('Web Bot Auth'),
    entry('Agent Skills'),
    entry('API Catalog (RFC 9727)'),
    entry('OAuth server discovery (RFC 8414, RFC 9728)'),
    entry('MCP Server Card'),
    entry('WebMCP'),
    entry('x402', 'ai-bot-wall'),
    entry('Universal Commerce Protocol'),
    entry('Agentic Commerce Protocol'),
  ]),
});
