/**
 * #58 review3: findings on skipped pages (e.g. bot-challenge on a skipped
 * 429/503) are real current findings for baseline new/existing, while a
 * stored entry on a skipped page with no current finding stays unknown.
 */
import { describe, expect, it } from 'vitest';
import type { Issue, PageReport, SiteAuditReport } from '@lumen-seo/core';
import { buildBaseline, diffAgainstBaseline } from './baseline.js';

const ORIGIN = 'https://example.com';
const SEED = `${ORIGIN}/`;
const INNER = `${ORIGIN}/inner`;

const issue = (url: string): Issue => ({
  ruleId: 'bot-challenge',
  severity: 'warning',
  message: 'page served a bot challenge to lumen (cloudflare); content was not audited',
  evidence: { selector: 'challenge', details: { vendor: 'cloudflare', marker: 'just-a-moment', confidence: 'high' } },
  url,
  fixHint: 'fixture fix',
});
const page = (url: string, skipped: boolean, issues: Issue[]): PageReport => ({
  url,
  status: null,
  issues,
  score: null,
  timingMs: 10,
  bytes: null,
  robotsAllowed: true,
  depth: url === SEED ? 0 : 1,
  ...(skipped ? { skipped: { reason: url === INNER ? 'fetch_error' : 'rate_limited' } } : {}),
});
const report = (pages: PageReport[]): SiteAuditReport => ({
  id: 'test',
  startedAt: '2026-12-20T10:00:00Z',
  completedAt: '2026-12-20T10:00:01Z',
  pages,
  summary: { countsBySeverity: { error: 0, warning: 0, info: 0 }, score: 100 },
  incomplete: false,
  configSnapshot: { seed: SEED },
  stopReason: 'completed',
});

describe.each([
  ['seed', SEED],
  ['inner', INNER],
] as const)('review3 baseline diff on a skipped challenged %s page', (_label, url) => {
  it('existing: the finding present on a skipped page counts as existing, not unknown', () => {
    const baseline = buildBaseline(report([page(url, true, [issue(url)])]), 't');
    const diff = diffAgainstBaseline(report([page(url, true, [issue(url)])]), baseline);
    expect(diff.existingCount).toBe(1);
    expect(diff.newIssues).toEqual([]);
    expect(diff.fixed).toEqual([]);
    expect(diff.unknown).toEqual([]);
  });

  it('new: a finding appearing on a skipped page is new and gates', () => {
    const baseline = buildBaseline(report([page(url, true, [])]), 't');
    const diff = diffAgainstBaseline(report([page(url, true, [issue(url)])]), baseline);
    expect(diff.newIssues.map((i) => i.ruleId)).toEqual(['bot-challenge']);
    expect(diff.existingCount).toBe(0);
    expect(diff.unknown).toEqual([]);
  });

  it('unknown: a stored entry on a skipped page with no current finding is unknown, not fixed', () => {
    const baseline = buildBaseline(report([page(url, true, [issue(url)])]), 't');
    const diff = diffAgainstBaseline(report([page(url, true, [])]), baseline);
    expect(diff.unknown).toHaveLength(1);
    expect(diff.unknown[0]?.url).toBe(url);
    expect(diff.fixed).toEqual([]);
    expect(diff.existingCount).toBe(0);
    expect(diff.newIssues).toEqual([]);
  });
});
