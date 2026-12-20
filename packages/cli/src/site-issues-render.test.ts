/**
 * #59 AC5: zero-page site-rule findings (`report.siteIssues`) render additively
 * in human, Markdown, HTML and JSON without fabricating a page or changing
 * summary counts / scores / exit codes.
 */
import { describe, expect, it } from 'vitest';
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
});
