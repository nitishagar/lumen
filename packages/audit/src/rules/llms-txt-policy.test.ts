/**
 * #57 policy text (I8): lines expressing an AI-use policy are noted as not
 * machine-readable (with line numbers) and compared against the #55 robots
 * matrix — never turned into a recommendation.
 */
import { describe, expect, it } from 'vitest';
import { resolveAuditConfig } from '../config.js';
import type { LlmsTxtEvidence, SiteContext } from '../types.js';
import { llmsTxt } from './ai-search.js';
import { parseLlmsTxt } from './llms-txt-parse.js';

const MINIMAL = '# Name\n\n> Summary here.\n\n## Docs\n\n- [a](https://example.com/a)\n';

const llms = (o: Partial<LlmsTxtEvidence> & { outcome: LlmsTxtEvidence['outcome'] }): LlmsTxtEvidence => ({
  body: null,
  status: null,
  contentType: null,
  finalUrl: null,
  ...o,
});

const pctx = (evidence: LlmsTxtEvidence, robots: SiteContext['robots']): SiteContext => ({
  seed: { url: 'https://example.com/', status: 200 },
  robots,
  sitemaps: [],
  sitemapUrls: [],
  llmsTxt: evidence,
  config: resolveAuditConfig({}),
});

const rule = llmsTxt('info');
const ALLOW_ALL = 'User-agent: *\nAllow: /\n';
const BLOCK_ALL = 'User-agent: *\nDisallow: /\n';

describe('policyLines (#57 policy: parser)', () => {
  it('matches each policy phrase with its line number', () => {
    const parsed = parseLlmsTxt(
      ['# Name', '', 'Do not use the content for AI training.', '', 'AI crawlers may not scrape this site.', '', 'No training on these pages.', '', 'Please do not crawl.', ''].join('\n'),
    );
    expect(parsed.policyLines.map((p) => p.line)).toEqual([3, 5, 7, 9]);
  });

  it('is case-insensitive and ignores fenced code', () => {
    const parsed = parseLlmsTxt(
      ['# Name', '', '```', 'do not use for training', '```', '', 'DO NOT USE FOR TRAINING', ''].join('\n'),
    );
    expect(parsed.policyLines.map((p) => p.line)).toEqual([7]);
  });

  it('stays silent on ordinary prose', () => {
    expect(parseLlmsTxt(`${MINIMAL}\nTrain schedules and craving agents welcome.\n`).policyLines).toEqual([]);
  });
});

describe('llmsTxt policy judgment (#57 policy: rule)', () => {
  const POLICY_BODY = `${MINIMAL}\nAI crawlers may not use this content for training.\n`;

  it('notes the line and contradicts an allowing robots.txt', () => {
    const issues = rule.checkSite(pctx(llms({ outcome: 'ok', status: 200, contentType: 'text/markdown', body: POLICY_BODY }), { body: ALLOW_ALL, outcome: 'ok' }));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('line 9');
    expect(issues[0]!.message).toContain('not machine-readable');
    expect(issues[0]!.message).toContain('contradict');
    expect(issues[0]!.message).toContain('GPTBot');
    expect(issues[0]!.severity).toBe('info');
  });

  it('calls a blocking robots.txt consistent', () => {
    const issues = rule.checkSite(pctx(llms({ outcome: 'ok', status: 200, contentType: 'text/markdown', body: POLICY_BODY }), { body: BLOCK_ALL, outcome: 'ok' }));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('consistent');
  });

  it('skips the comparison when robots.txt is unavailable', () => {
    const issues = rule.checkSite(pctx(llms({ outcome: 'ok', status: 200, contentType: 'text/markdown', body: POLICY_BODY }), { body: null, outcome: 'absent' }));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('not machine-readable');
    expect(issues[0]!.message).toContain('cannot be compared');
  });

  it('stays silent without policy lines', () => {
    const issues = rule.checkSite(pctx(llms({ outcome: 'ok', status: 200, contentType: 'text/markdown', body: MINIMAL }), { body: ALLOW_ALL, outcome: 'ok' }));
    expect(issues).toEqual([]);
  });
});
