/**
 * #59 AC5: zero-page site-rule findings (`report.siteIssues`) render additively
 * in human, Markdown, HTML and JSON without fabricating a page or changing
 * summary counts / scores / exit codes.
 */
import { describe, expect, it } from 'vitest';
import type { AiCrawlerMatrixDetails, AiPolicySourcesDetails } from '@lumen-seo/audit';
import type { Issue, SiteAuditReport } from '@lumen-seo/core';
import { humanSummary } from './cmd/audit.js';
import { renderMarkdown } from './render/markdown.js';
import { renderHtml } from './render/html.js';

const finding = (message = 'Markdown support not checked (the crawl did not complete or the run stopped early).'): Issue => ({
  ruleId: 'markdown-negotiation',
  severity: 'info',
  message,
  evidence: { selector: 'markdown' },
  url: 'https://example.com/',
  fixHint: 're-run the audit to completion to check Markdown support',
});

const zeroPageReport = (siteIssues?: Issue[]): SiteAuditReport => ({
  id: 'test',
  startedAt: '2026-12-20T10:00:00Z',
  completedAt: '2026-12-20T10:00:01Z',
  pages: [],
  summary: {
    countsBySeverity: { error: 0, warning: 0, info: 0 },
    score: 0,
    pagesAudited: 0,
    pagesSkipped: 0,
    byRule: [],
  },
  incomplete: true,
  configSnapshot: { seed: 'https://example.com/' },
  stopReason: 'time_budget',
  ...(siteIssues === undefined ? {} : { siteIssues }),
});

describe('siteIssues rendering (#59 AC5)', () => {
  it('human output shows the seed and the site finding', () => {
    const out = humanSummary(zeroPageReport([finding()]), 'error');
    expect(out).toContain('audit: https://example.com/');
    expect(out).toContain('site findings');
    expect(out).toContain('markdown-negotiation');
    expect(out).toContain('not checked');
    expect(out).toContain('re-run the audit');
  });

  it('markdown output adds a site findings section and escapes pipes', () => {
    const hostile = finding('not checked | with a pipe');
    const md = renderMarkdown(zeroPageReport([hostile]));
    expect(md).toContain('### Site-level findings');
    expect(md).toContain('| severity | rule | finding | fix |');
    expect(md).toContain('markdown-negotiation');
    expect(md).toContain('not checked \\| with a pipe');
  });

  it('html output adds a site findings section and escapes hostile text', () => {
    const html = renderHtml(zeroPageReport([finding('not checked <script>alert(1)</script>')]));
    expect(html).toContain('<h2>Site-level findings</h2>');
    expect(html).toContain('markdown-negotiation');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('No page-rule findings.');
    expect(html).not.toContain('<p>No findings.</p>');
  });

  it('reports without siteIssues render no site findings section', () => {
    const report = zeroPageReport();
    expect(renderMarkdown(report)).not.toContain('### Site-level findings');
    expect(renderHtml(report)).not.toContain('<h2>Site-level findings</h2>');
    expect(humanSummary(report, 'error')).not.toContain('site findings');
  });

  it('json keeps the additive top-level field without touching summary counts', () => {
    const doc = JSON.parse(JSON.stringify(zeroPageReport([finding()]))) as SiteAuditReport;
    expect(doc.pages).toEqual([]);
    expect(doc.siteIssues).toHaveLength(1);
    expect(doc.summary.countsBySeverity).toEqual({ error: 0, warning: 0, info: 0 });
    expect(doc.summary.score).toBe(0);
  });

  it('rebased: zero-page agent siteIssues feed per-group sections, policy summary and verbose matrix', () => {
    const matrixDetails: AiCrawlerMatrixDetails = {
      kind: 'ai-crawler-matrix',
      asOf: '2026-12-14',
      schemaVersion: 1,
      preference: 'unset',
      matrix: [
        { token: 'GPTBot', vendor: 'OpenAI', purpose: 'training', allowed: true, matchedGroup: 'none', line: null, obeysRobots: 'yes' },
      ],
      sources: [],
    };
    const policyDetails: AiPolicySourcesDetails = {
      kind: 'ai-policy-sources',
      sources: [
        { source: 'Content-Signal', scope: 'site', train: 'no', search: 'yes', grounding: 'no preference', raw: '*: search=yes, ai-train=no (line 2)', line: 2, maturity: 'vendor convention', honoredBy: 'none documented' },
      ],
    };
    const siteIssues: Issue[] = [
      {
        ruleId: 'ai-crawler-access',
        severity: 'info',
        message: 'AI-crawler matrix: zero-page run summary',
        evidence: { selector: 'robots.txt', details: matrixDetails },
        url: 'https://example.com/',
        fixHint: 'fixture fix',
      },
      {
        ruleId: 'ai-policy-consistency',
        severity: 'info',
        message: 'AI usage signals: 2 sources found, 0 conflicts',
        evidence: { selector: 'ai-usage-signals', details: policyDetails },
        url: 'https://example.com/',
        fixHint: 'read the sources table to see what each signal states',
      },
    ];
    const report: SiteAuditReport = {
      ...zeroPageReport(siteIssues),
      agents: {
        groups: {
          access: { passed: 0, total: 2, findings: 0 },
          understanding: { passed: 0, total: 1, findings: 0 },
          action: { passed: 0, total: 0, findings: 0 },
          commerce: { passed: 0, total: 0, findings: 0 },
        },
        coverage: { lighthouse: [], cloudflare: [] },
      },
    };

    const plain = humanSummary(report, 'error');
    expect(plain.split('\n').filter((l) => l === '  AI usage signals: 2 sources found, 0 conflicts')).toHaveLength(1);
    expect(plain).not.toContain('GPTBot');
    const verbose = humanSummary(report, 'error', { verbose: true });
    expect(verbose).toContain('AI-crawler matrix:');
    expect(verbose).toContain('GPTBot');

    const md = renderMarkdown(report);
    const accessMd = md.slice(md.indexOf('#### Access'), md.indexOf('#### Understanding'));
    expect(accessMd).toContain('ai-policy-consistency');
    expect(accessMd).toContain('AI usage signals: 2 sources found, 0 conflicts');
    expect(accessMd).toContain('[vendor-convention, ietf-draft, w3c-cg-draft]');
    expect(accessMd).not.toContain('No findings.');
    expect(md).toContain('### AI-crawler matrix');
    expect(md).toContain('### AI usage signals');
    expect(md).toContain('### Site-level findings');

    const html = renderHtml(report);
    const accessHtml = html.slice(html.indexOf('<h3>Access</h3>'), html.indexOf('<h3>Understanding</h3>'));
    expect(accessHtml).toContain('ai-policy-consistency');
    expect(accessHtml).not.toContain('No findings.');
    expect(html).toContain('<h2>AI-crawler matrix</h2>');
    expect(html).toContain('<h2>AI usage signals</h2>');
    expect(html).toContain('<h2>Site-level findings</h2>');
  });
});
