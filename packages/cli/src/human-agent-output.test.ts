/**
 * Human summary agent readouts:
 * - #55 to-do 4: full ai-crawler matrix under --verbose (plus WAF/IP-list note)
 * - #56 to-do 6: one-line ai-policy-consistency summary (≤240 chars)
 */
import { describe, expect, it } from 'vitest';
import type { AiCrawlerMatrixDetails, AiPolicySourcesDetails } from '@lumen-seo/audit';
import type { Issue, SiteAuditReport } from '@lumen-seo/core';
import { humanSummary } from './cmd/audit.js';

const ORIGIN = 'https://example.com/';

const matrixDetails = (): AiCrawlerMatrixDetails => ({
  kind: 'ai-crawler-matrix',
  asOf: '2026-12-14',
  schemaVersion: 1,
  preference: 'unset',
  matrix: [
    { token: 'GPTBot', vendor: 'OpenAI', purpose: 'training', allowed: false, matchedGroup: 'own', line: 2, obeysRobots: 'yes' },
    { token: 'OAI-SearchBot', vendor: 'OpenAI', purpose: 'search', allowed: true, matchedGroup: 'star', line: 2, obeysRobots: 'yes' },
    {
      token: 'ChatGPT-User',
      vendor: 'OpenAI',
      purpose: 'user-fetch',
      allowed: true,
      matchedGroup: 'star',
      line: 2,
      obeysRobots: 'partial',
      note: 'robots.txt may not apply',
      ipListUrl: 'https://openai.com/chatgpt-user.json',
      wafNote: "robots.txt alone can't block these; if you need to enforce a policy, use a WAF with the vendor's IP list (https://openai.com/chatgpt-user.json)",
    },
  ],
  sources: [{ vendor: 'OpenAI', sourceUrl: 'https://developers.openai.com/api/docs/bots' }],
});

const sourcesDetails = (): AiPolicySourcesDetails => ({
  kind: 'ai-policy-sources',
  sources: [
    { source: 'Content-Signal', scope: 'site', train: 'no', search: 'yes', grounding: 'no preference', raw: '*: search=yes, ai-train=no (line 2)', line: 2, maturity: 'vendor convention', honoredBy: 'none documented' },
  ],
});

const matrixIssue = (): Issue => ({
  ruleId: 'ai-crawler-access',
  severity: 'info',
  message: 'AI-crawler matrix: fixture summary',
  evidence: { selector: 'robots.txt', details: matrixDetails() },
  url: ORIGIN,
  fixHint: 'fixture fix',
});

const policyIssue = (message: string): Issue => ({
  ruleId: 'ai-policy-consistency',
  severity: 'info',
  message,
  evidence: { selector: 'ai-usage-signals', details: sourcesDetails() },
  url: ORIGIN,
  fixHint: 'read the sources table to see what each signal states',
});

const reportWith = (issues: Issue[]): SiteAuditReport => ({
  id: 'fixture',
  startedAt: '2026-12-14T10:00:00Z',
  completedAt: '2026-12-14T10:00:05Z',
  pages: [
    { url: ORIGIN, status: 200, issues, score: 100, timingMs: 10, bytes: 100, robotsAllowed: true, depth: 0 },
  ],
  summary: {
    countsBySeverity: { error: 0, warning: 0, info: issues.length },
    score: 100,
    pagesAudited: 1,
    pagesSkipped: 0,
    byRule: [
      {
        ruleId: 'ai-crawler-access',
        severity: 'info',
        affectedPages: 1,
        sampleUrls: [ORIGIN],
        fixHint: 'fixture fix',
      },
      {
        ruleId: 'ai-policy-consistency',
        severity: 'info',
        affectedPages: 1,
        sampleUrls: [ORIGIN],
        fixHint: 'read the sources table to see what each signal states',
      },
    ],
  },
  incomplete: false,
  configSnapshot: { seed: ORIGIN },
  stopReason: 'completed',
});

describe('human agent output (#55 to-do 4, #56 to-do 6)', () => {
  it('#56: prints the ai-policy one-line summary in default and verbose human output, once and ≤240 chars', () => {
    const message = 'AI usage signals: 2 sources found, 1 conflict';
    const report = reportWith([matrixIssue(), policyIssue(message)]);
    for (const verbose of [false, true]) {
      const out = humanSummary(report, 'warning', { verbose });
      const lines = out.split('\n').filter((l) => l.includes(message));
      expect(lines, `verbose=${String(verbose)}`).toHaveLength(1);
      expect(lines[0]!.length).toBeLessThanOrEqual(240);
    }
    const none = humanSummary(reportWith([policyIssue('no AI usage preferences found')]), 'warning');
    expect(none).toContain('no AI usage preferences found');
  });

  it('review1: picks the AI usage signals summary issue, not a contradiction, when contradictions are present', () => {
    const contradiction: Issue = {
      ruleId: 'ai-policy-consistency',
      severity: 'warning',
      message: 'Content-Signal welcomes training (ai-train=yes) but the shared training preference opposes it (Disallow: /)',
      evidence: { selector: 'robots.txt' },
      url: ORIGIN,
      fixHint: 'state the same training preference in both places so automated readers see one answer',
    };
    const summary = policyIssue('AI usage signals: 2 sources found, 1 conflict');
    for (const verbose of [false, true]) {
      const out = humanSummary(reportWith([contradiction, summary]), 'warning', { verbose });
      const lines = out.split('\n').filter((l) => l.includes('AI usage signals: 2 sources found, 1 conflict'));
      expect(lines, `verbose=${String(verbose)}`).toHaveLength(1);
      expect(out, `verbose=${String(verbose)}`).not.toContain('Content-Signal welcomes training');
    }
  });

  it('#55: shows the full crawler matrix only under --verbose, with WAF note and IP-list URL', () => {
    const report = reportWith([matrixIssue()]);
    const plain = humanSummary(report, 'warning');
    expect(plain).not.toContain('GPTBot');
    expect(plain).not.toContain('AI-crawler matrix');

    const verbose = humanSummary(report, 'warning', { verbose: true });
    expect(verbose).toContain('AI-crawler matrix');
    expect(verbose).toContain('GPTBot');
    expect(verbose).toContain('OAI-SearchBot');
    expect(verbose).toContain('ChatGPT-User');
    expect(verbose).toContain("robots.txt alone can't block these");
    expect(verbose).toContain('https://openai.com/chatgpt-user.json');
  });
});
