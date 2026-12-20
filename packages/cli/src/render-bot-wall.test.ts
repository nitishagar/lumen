/**
 * F58: per-token x URL bot-wall status table in real Markdown and HTML
 * output, rendered from structured rows (not the capped details.table string)
 * with format-specific escaping of hostile cell values.
 */
import { describe, expect, it } from 'vitest';
import type { Issue, SiteAuditReport } from '@lumen-seo/core';
import { runSiteAudit } from '@lumen-seo/audit';
import { FakeFetcher, makeTestDeps } from '@lumen-seo/audit/testing';
import { renderMarkdown } from './render/markdown.js';
import { renderHtml } from './render/html.js';

const reportWith = (issues: Issue[], siteIssues?: Issue[]): SiteAuditReport => ({
  id: 'test',
  startedAt: '2026-12-20T10:00:00Z',
  completedAt: '2026-12-20T10:00:05Z',
  pages: [
    { url: 'https://example.com/', status: 200, issues, score: 80, timingMs: 10, bytes: 100, robotsAllowed: true, depth: 0 },
  ],
  summary: {
    countsBySeverity: { error: 0, warning: issues.length, info: 0 },
    score: 80,
    pagesAudited: 1,
    pagesSkipped: 0,
    byRule: [],
  },
  incomplete: false,
  configSnapshot: { seed: 'https://example.com' },
  stopReason: 'completed',
  ...(siteIssues === undefined ? {} : { siteIssues }),
});

const details = (over: Record<string, unknown> = {}) => ({
  kind: 'ai-bot-wall',
  caveat: 'Caveat: identity caveat fixture.',
  table: 'SHOULD_NOT_BE_USED',
  tableRows: [
    {
      token: 'GPTBot',
      url: 'https://example.com/llms.txt',
      http: '402',
      size: '—',
      challenge: '—',
      payment: 'malformed payment details (malformed crawler-price (USD 0.01</td><script>alert(1)</script>|x))',
      robots: 'allows',
    },
  ],
  ...over,
});

const issueWith = (d: unknown): Issue => ({
  ruleId: 'ai-bot-wall',
  severity: 'info',
  message: 'fixture bot wall summary',
  evidence: { selector: 'bot-wall', details: d as Record<string, unknown> },
  url: 'https://example.com/',
  fixHint: 'fixture fix',
});

describe('bot-wall per-token x URL table rendering (F58)', () => {
  it('markdown renders the table from structured rows and escapes hostile cells', () => {
    const md = renderMarkdown(reportWith([issueWith(details())]));
    expect(md).toContain('### AI bot wall');
    expect(md).toContain('| Token | URL | HTTP | Size vs baseline | Challenge | 402 | Robots |');
    expect(md).toContain('| GPTBot | https&#58;//example.com/llms.txt | 402 |');
    expect(md).not.toContain('SHOULD_NOT_BE_USED');
    expect(md).not.toContain('</td><script>');
    expect(md).not.toContain('<script>');
    expect(md).toContain('&lt;/td&gt;&lt;script&gt;alert(1)&lt;/script&gt;\\|x');
  });

  it('html renders the table from structured rows and escapes every hostile cell', () => {
    const html = renderHtml(reportWith([issueWith(details())]));
    expect(html).toContain('<h2>AI bot wall</h2>');
    expect(html).toContain('<th>Token</th><th>URL</th><th>HTTP</th><th>Size vs baseline</th><th>Challenge</th><th>402</th><th>Robots</th>');
    expect(html).toContain('<td>GPTBot</td><td>https://example.com/llms.txt</td><td>402</td>');
    expect(html).not.toContain('SHOULD_NOT_BE_USED');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<td><script>');
    expect(html).toContain('&lt;/td&gt;&lt;script&gt;alert(1)&lt;/script&gt;|x');
  });

  it('markdown escapes a pre-existing backslash before a pipe so the cell cannot split', () => {
    const row = {
      token: 'GPTBot',
      url: 'https://example.com/',
      http: '403',
      size: '1.00',
      challenge: '—',
      payment: '\\|split',
      robots: 'allows',
    };
    const md = renderMarkdown(reportWith([issueWith(details({ tableRows: [row] }))]));
    expect(md).toContain('\\\\\\|split');
    expect(md).not.toContain(' \\|split');
  });

  it('renders all rows from structured rows even when the table exceeds 2000 characters', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      token: `Token${i}`,
      url: `https://example.com/${'p'.repeat(60)}/${i}`,
      http: '403',
      size: '0.10',
      challenge: '—',
      payment: '—',
      robots: 'allows',
    }));
    const md = renderMarkdown(reportWith([issueWith(details({ tableRows: many, table: 'x'.repeat(50) }))]));
    const html = renderHtml(reportWith([issueWith(details({ tableRows: many, table: 'x'.repeat(50) }))]));
    expect(md).toContain('| Token39 |');
    expect(html).toContain('<td>Token39</td>');
  });
});


describe('bot-wall table end-to-end from a hostile crawler-price header (F58)', () => {
  it('runSiteAudit -> sanitizer -> markdown/html escapes hostile header values', async () => {
    const ORIGIN = 'https://example.com';
    const hostile = 'USD 0.01</td><script>alert(1)</script>|x';
    const html = '<!doctype html><html lang="en"><head><title>Example page title</title></head><body><p>hi</p></body></html>';
    const fetcher = new FakeFetcher({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: 'User-agent: *\nAllow: /\n' },
      [`${ORIGIN}/llms.txt`]: [
        { whenProbe: 'GPTBot', status: 402, headers: { 'crawler-price': hostile }, contentType: 'text/plain', body: 'pay' },
        { status: 404, body: '' },
      ],
      [`${ORIGIN}/`]: { status: 200, contentType: 'text/html', body: html },
    });
    const report = await runSiteAudit(new URL(ORIGIN), { probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const md = renderMarkdown(report);
    const rendered = renderHtml(report);
    expect(md).toContain('| GPTBot |');
    expect(md).not.toContain('<script>');
    expect(md).toContain('&lt;/td&gt;&lt;script&gt;alert(1)&lt;/script&gt;\\|x');
    expect(rendered).toContain('<td>GPTBot</td>');
    expect(rendered).not.toContain('<script>');
    expect(rendered).toContain('&lt;/td&gt;&lt;script&gt;alert(1)&lt;/script&gt;|x');
  });
});


describe('review1: siteIssues table + per-group Markdown escaping', () => {
  it('renders the bot-wall table when the summary issue lives in top-level siteIssues', () => {
    const issue = issueWith(details());
    const zeroPage: SiteAuditReport = {
      ...reportWith([], [issue]),
      pages: [],
    };
    const md = renderMarkdown(zeroPage);
    const html = renderHtml(zeroPage);
    expect(md).toContain('### AI bot wall');
    expect(md).toContain('| GPTBot | https&#58;//example.com/llms.txt | 402 |');
    expect(html).toContain('<h2>AI bot wall</h2>');
    expect(html).toContain('<td>GPTBot</td>');
  });

  it('escapes hostile crawler-price/Location text in the #64 per-group Markdown findings as well as HTML', () => {
    const hostile = 'USD 0.02</td><script>alert(1)</script>|x';
    const issue: Issue = {
      ruleId: 'ai-bot-wall',
      severity: 'info',
      message: `https://example.com/llms.txt answers GPTBot with 402: malformed crawler-price (${hostile})`,
      evidence: { selector: 'bot-wall' },
      url: 'https://example.com/',
      fixHint: 'advice',
    };
    const agents = {
      groups: {
        access: { passed: 0, total: 1, findings: 1 },
        understanding: { passed: 0, total: 0, findings: 0 },
        action: { passed: 0, total: 0, findings: 0 },
        commerce: { passed: 0, total: 0, findings: 0 },
      },
      coverage: { lighthouse: [], cloudflare: [] },
    };
    const rep: SiteAuditReport = { ...reportWith([issue]), agents };
    const md = renderMarkdown(rep);
    const html = renderHtml(rep);
    expect(md).not.toContain('<script>');
    expect(md).toContain('&lt;/td&gt;&lt;script&gt;alert(1)&lt;/script&gt;\\|x');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;/td&gt;&lt;script&gt;alert(1)&lt;/script&gt;|x');
  });
});
