/**
 * #55 R4/R5: the Markdown and HTML renderers print the ai-crawler matrix table
 * (exact header, one row per token) with may-not-apply labels, IP-list URLs,
 * and the vendor sources footer.
 */
import { describe, expect, it } from 'vitest';
import type { AiCrawlerMatrixDetails } from '@lumen-seo/audit';
import { isAiCrawlerMatrixDetails } from '@lumen-seo/audit';
import type { AiPolicySourcesDetails } from '@lumen-seo/audit';
import { isAiPolicySourcesDetails } from '@lumen-seo/audit';
import type { Issue, SiteAuditReport } from '@lumen-seo/core';
import { renderHtml } from './render/html.js';
import { renderMarkdown } from './render/markdown.js';

const matrixDetails = (): AiCrawlerMatrixDetails => ({
  kind: 'ai-crawler-matrix',
  asOf: '2026-12-14',
  schemaVersion: 1,
  preference: 'unset',
  matrix: [
    { token: 'GPTBot', vendor: 'OpenAI', purpose: 'training', allowed: false, matchedGroup: 'own', line: 2, obeysRobots: 'yes' },
    { token: 'OAI-SearchBot', vendor: 'OpenAI', purpose: 'search', allowed: true, matchedGroup: 'star', line: 2, obeysRobots: 'yes' },
    { token: 'ChatGPT-User', vendor: 'OpenAI', purpose: 'user-fetch', allowed: true, matchedGroup: 'star', line: 2, obeysRobots: 'partial', note: 'robots.txt may not apply', ipListUrl: 'https://openai.com/chatgpt-user.json' },
  ],
  sources: [{ vendor: 'OpenAI', sourceUrl: 'https://developers.openai.com/api/docs/bots' }],
});

const reportWith = (issues: Issue[]): SiteAuditReport => ({
  id: 'test',
  startedAt: '2026-12-14T10:00:00Z',
  completedAt: '2026-12-14T10:00:05Z',
  pages: [
    { url: 'https://example.com/', status: 200, issues, score: 80, timingMs: 10, bytes: 100, robotsAllowed: true, depth: 0 },
  ],
  summary: {
    countsBySeverity: { error: 0, warning: 0, info: issues.length },
    score: 80,
    pagesAudited: 1,
    pagesSkipped: 0,
    byRule: [],
  },
  incomplete: false,
  configSnapshot: { seed: 'https://example.com' },
  stopReason: 'completed',
});

const matrixIssue = (): Issue => ({
  ruleId: 'ai-crawler-access',
  severity: 'info',
  message: 'AI-crawler matrix: fixture summary',
  evidence: { selector: 'robots.txt', details: matrixDetails() },
  url: 'https://example.com/',
  fixHint: 'fixture fix',
});

describe('ai-crawler matrix rendering (#55 R4/R5)', () => {
  it('R4 (markdown): exact header row plus one row per token', () => {
    const md = renderMarkdown(reportWith([matrixIssue()]));
    expect(isAiCrawlerMatrixDetails(matrixDetails())).toBe(true); // the fixture is guard-valid
    expect(md).toContain('| Token | Vendor | Purpose | Allowed | Matched group | Obeys robots.txt |');
    expect(md).toContain('| GPTBot | OpenAI | training | blocked | own | yes |');
    expect(md).toContain('| OAI-SearchBot | OpenAI | search | allowed | star | yes |');
  });

  it('R5 (markdown): may-not-apply label and IP-list URL on partial rows', () => {
    const md = renderMarkdown(reportWith([matrixIssue()]));
    expect(md).toContain('partial (robots.txt may not apply; IP list: https://openai.com/chatgpt-user.json)');
  });

  it('R4 (html): same table with header + one <tr> per token', () => {
    const html = renderHtml(reportWith([matrixIssue()]));
    const section = html.slice(html.indexOf('<h2>AI-crawler matrix</h2>'), html.indexOf('<footer>'));
    expect(section).toContain('<th>Token</th><th>Vendor</th><th>Purpose</th><th>Allowed</th><th>Matched group</th><th>Obeys robots.txt</th>');
    expect(section.match(/<tr>/g)).toHaveLength(4); // header + 3 token rows
    expect(section).toContain('<td>GPTBot</td><td>OpenAI</td><td>training</td><td>blocked</td>');
  });

  it('R5 (html): may-not-apply label, IP-list link, and the vendor sources footer', () => {
    const html = renderHtml(reportWith([matrixIssue()]));
    expect(html).toContain('partial — robots.txt may not apply (<a href="https://openai.com/chatgpt-user.json">IP list</a>)');
    expect(html).toContain('AI-crawler sources (as of 2026-12-14): <a href="https://developers.openai.com/api/docs/bots">OpenAI</a>.');
  });

  it('reports without matrix details render no matrix section', () => {
    const plain: Issue = { ...matrixIssue(), evidence: { selector: 'robots.txt' } };
    expect(renderMarkdown(reportWith([plain]))).not.toContain('AI-crawler matrix');
    expect(renderHtml(reportWith([plain]))).not.toContain('AI-crawler matrix');
    expect(renderHtml(reportWith([plain]))).not.toContain('AI-crawler sources');
  });
});

describe('agent groups rendering (#60 I8)', () => {
  const agents = {
    groups: {
      access: { passed: 1, total: 2, findings: 3 },
      understanding: { passed: 1, total: 1, findings: 1 },
      action: { passed: 0, total: 0, findings: 0 },
      commerce: { passed: 0, total: 0, findings: 0 },
    },
    coverage: { lighthouse: [], cloudflare: [] },
  };

  it('markdown: Agents table with passed/total and spec maturity labels', () => {
    const md = renderMarkdown({ ...reportWith([matrixIssue()]), agents });
    expect(md).toContain('| Group | Passed | Specs |');
    expect(md).toContain('| access | 1/2 | RFC 9309 [rfc], Cloudflare Pay Per Crawl (crawler-price) [vendor-convention], x402 [vendor-convention], lumen heuristic: content in raw HTML [non-standard], RFC 9309 [rfc], draft-kelley-aipref-training-preference-signal [ietf-draft], Cloudflare Content Signals [vendor-convention], draft-ietf-aipref-vocab [ietf-draft], draft-ietf-aipref-attach [ietf-draft], TDMRep [w3c-cg-draft], Bing page-level AI controls [vendor-convention] |');
    expect(md).toContain('| understanding | 1/1 | llms.txt [proposal], Cloudflare Markdown for Agents [vendor-convention], llms.txt Markdown copies [proposal] |');
    expect(md).toContain('| action | – | – |');
  });

  it('html: Agents table with the same rows', () => {
    const html = renderHtml({ ...reportWith([matrixIssue()]), agents });
    const section = html.slice(html.indexOf('<h2>Agents</h2>'), html.indexOf('<h2>AI-crawler matrix</h2>'));
    expect(section).toContain('<th>Group</th><th>Passed</th><th>Specs</th>');
    expect(section.match(/<tr>/g)).toHaveLength(5); // header + 4 groups
    expect(section).toContain('<td>access</td><td>1/2</td>');
    expect(section).toContain('llms.txt [proposal]');
  });

  it('reports without an agents block render no Agents section', () => {
    expect(renderMarkdown(reportWith([matrixIssue()]))).not.toContain('### Agents');
    expect(renderHtml(reportWith([matrixIssue()]))).not.toContain('<h2>Agents</h2>');
  });
});

describe('AI usage-sources table rendering (#56 table checks)', () => {
  const sourcesDetails = (): AiPolicySourcesDetails => ({
    kind: 'ai-policy-sources',
    sources: [
      { source: 'Content-Signal', scope: 'site', train: 'no', search: 'yes', grounding: 'no preference', raw: '*: search=yes, ai-train=no (line 2)', line: 2, maturity: 'vendor convention', honoredBy: 'none documented' },
      { source: 'Bing page tags', scope: 'page (seed)', train: 'disallow', search: '—', grounding: 'not present', raw: 'meta ai-training:disallow', maturity: 'vendor convention', honoredBy: 'Bing' },
    ],
  });
  const policyIssue = (): Issue => ({
    ruleId: 'ai-policy-consistency',
    severity: 'info',
    message: 'AI usage signals: 2 sources found, 0 conflicts',
    evidence: { selector: 'ai-usage-signals', details: sourcesDetails() },
    url: 'https://example.com/',
    fixHint: 'fixture fix',
  });

  it('markdown: exact header plus one row per source', () => {
    const md = renderMarkdown(reportWith([policyIssue()]));
    expect(isAiPolicySourcesDetails(sourcesDetails())).toBe(true); // the fixture is guard-valid
    expect(md).toContain('| Source | Scope | Training | Search | Grounding | Maturity | Honored by |');
    expect(md).toContain('| Content-Signal | site | no | yes | no preference | vendor convention | none documented |');
    expect(md).toContain('| Bing page tags | page (seed) | disallow | — | not present | vendor convention | Bing |');
  });

  it('html: same table with header + one <tr> per source', () => {
    const html = renderHtml(reportWith([policyIssue()]));
    const section = html.slice(html.indexOf('<h2>AI usage signals</h2>'), html.indexOf('<footer>'));
    expect(section).toContain('<th>Source</th><th>Scope</th><th>Training</th><th>Search</th><th>Grounding</th><th>Maturity</th><th>Honored by</th>');
    expect(section.match(/<tr>/g)).toHaveLength(3); // header + 2 source rows
    expect(section).toContain('<td>Content-Signal</td><td>site</td><td>no</td><td>yes</td>');
  });

  it('reports without policy details render no usage-signals section', () => {
    const plain: Issue = { ...policyIssue(), evidence: { selector: 'ai-usage-signals' } };
    expect(renderMarkdown(reportWith([plain]))).not.toContain('AI usage signals');
    expect(renderHtml(reportWith([plain]))).not.toContain('AI usage signals');
  });
});
