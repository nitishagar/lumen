/**
 * #58 review2: one Markdown neutraliser for all site-derived text in the
 * Markdown renderer (tables, per-group findings, site-level findings,
 * baseline URLs) plus human --verbose bot-wall table with 402 price.
 */
import { describe, expect, it } from 'vitest';
import { load } from 'cheerio';
import { markdownToHtml } from 'satteri';
import type { Issue, SiteAuditReport } from '@lumen-seo/core';
import { renderMarkdown } from './render/markdown.js';
import { humanSummary } from './cmd/audit.js';

const HOSTILE = 'USD 0.01</td><script>alert(1)</script>|`code`[link](https://evil.example)*em*_em2_~strike~![img](https://evil.example/i.png) https://evil.example/bare';

const details = () => ({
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
      payment: HOSTILE,
      robots: 'allows',
    },
  ],
});

const issue = (ruleId: string, message: string, d?: Record<string, unknown>): Issue => ({
  ruleId,
  severity: 'warning',
  message,
  evidence: { selector: 'bot-wall', ...(d === undefined ? {} : { details: d }) },
  url: 'https://example.com/',
  fixHint: `fix ${message}`,
});

const agents = {
  groups: {
    access: { passed: 0, total: 1, findings: 1 },
    understanding: { passed: 0, total: 0, findings: 0 },
    action: { passed: 0, total: 0, findings: 0 },
    commerce: { passed: 0, total: 0, findings: 0 },
  },
  coverage: { lighthouse: [], cloudflare: [] },
};

const report = (over: Partial<SiteAuditReport> = {}): SiteAuditReport => ({
  id: 'test',
  startedAt: '2026-12-20T10:00:00Z',
  completedAt: '2026-12-20T10:00:05Z',
  pages: [
    {
      url: 'https://example.com/',
      status: 200,
      title: `<script>alert(1)</script> ${HOSTILE}`,
      issues: [issue('ai-bot-wall', HOSTILE, details())],
      score: 80,
      timingMs: 10,
      bytes: 100,
      robotsAllowed: true,
      depth: 0,
    },
  ],
  summary: {
    countsBySeverity: { error: 0, warning: 1, info: 0 },
    score: 80,
    pagesAudited: 1,
    pagesSkipped: 0,
    byRule: [
      {
        ruleId: 'ai-bot-wall',
        severity: 'warning',
        affectedPages: 1,
        sampleUrls: ['https://example.com/'],
        fixHint: HOSTILE,
        helpUrl: 'https://nitishagar.github.io/lumen/docs/rules-reference/#ai-bot-wall',
      },
    ],
  },
  incomplete: false,
  configSnapshot: { seed: 'https://example.com' },
  stopReason: 'completed',
  agents,
  ...over,
});

describe('review2/review3: Markdown renderer neutralises hostile site-derived text everywhere', () => {
  it('parsed GFM output has no deceptive links, images, HTML, or site-derived code/emphasis formatting', () => {
    const siteIssue = issue('markdown-negotiation', HOSTILE);
    const md = renderMarkdown(report({ siteIssues: [siteIssue] }));
    const { html } = markdownToHtml(md, { features: { gfm: true, smartPunctuation: false } });
    const $ = load(html);
    expect($('script').length).toBe(0);
    expect($('img').length).toBe(0);
    expect($('em').length).toBe(0);
    expect($('del').length).toBe(0);
    for (const el of $('code, strong').toArray()) {
      expect($(el).text()).not.toContain('code');
      expect($(el).text()).not.toContain('em');
    }
    // Bare URLs/emails with their true destination are acceptable; deceptive
    // link text is not. Lumen-built docs links are exempt and still work.
    const docsLink = $('a[href="https://nitishagar.github.io/lumen/docs/rules-reference/#ai-bot-wall"]');
    expect(docsLink.length).toBeGreaterThan(0);
    for (const el of $('a').toArray()) {
      const href = $(el).attr('href') ?? '';
      if (href.startsWith('https://nitishagar.github.io/lumen/')) continue;
      const visible = $(el).text().trim();
      const ok =
        visible === href ||
        visible === href.replace(/^mailto:/, '') ||
        href === `http://${visible}` ||
        href === `https://${visible}`;
      expect(ok, `deceptive link "${visible}" -> "${href}"`).toBe(true);
    }
    expect($('body').text()).toContain('USD 0.01');
    expect(md).toContain('### AI bot wall');
    expect(md).toContain('### Site-level findings');
    expect(md).toContain('#### Access');
  });
});

describe('review2: human --verbose prints the bot-wall table with 402 price', () => {
  const detailsRows = () => ({
    ...details(),
    tableRows: [
      {
        token: 'GPTBot',
        url: 'https://example.com/llms.txt',
        http: '402',
        size: '—',
        challenge: '—',
        payment: 'USD 0.01 x402 exact on eip155:84532 amount 10000 asset 0x036CbD53842c5426634e7929541eC2318f3dCF7e',
        robots: 'allows',
      },
    ],
  });
  const rep = () => report({ pages: [
    {
      url: 'https://example.com/',
      status: 200,
      issues: [issue('ai-bot-wall', 'fixture summary', detailsRows())],
      score: 80,
      timingMs: 10,
      bytes: 100,
      robotsAllowed: true,
      depth: 0,
    },
  ] });

  it('prints the per-token table and 402 price only under --verbose', () => {
    const plain = humanSummary(rep(), 'error');
    expect(plain).not.toContain('AI bot wall:');
    const verbose = humanSummary(rep(), 'error', { verbose: true });
    expect(verbose).toContain('AI bot wall:');
    expect(verbose).toContain('token | url | http');
    expect(verbose).toContain('GPTBot');
    expect(verbose).toContain('https://example.com/llms.txt');
    expect(verbose).toContain('USD 0.01');
    expect(verbose).toContain('amount 10000');
    expect(verbose).toContain('0x036CbD53842c5426634e7929541eC2318f3dCF7e');
  });
});
