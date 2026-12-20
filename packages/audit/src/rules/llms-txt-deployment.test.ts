/**
 * #57 D-cases: the llms-txt judgment layer (rule over evidence), via direct
 * `checkSite` literals. D2's robots copy is direct-only: a disallowed seed
 * throws before site rules run, so no `audit()` harness can reach it.
 */
import { describe, expect, it } from 'vitest';
import { resolveAuditConfig } from '../config.js';
import type { LlmsTxtEvidence, SiteContext } from '../types.js';
import { llmsTxt } from './ai-search.js';

const MINIMAL = '# Name\n\n> Summary here.\n\n## Docs\n\n- [a](https://example.com/a)\n';
const V1SHAPED = '# Name\n\n- [a](https://example.com/a)\n- [b](https://example.com/b)\n';

const llms = (o: Partial<LlmsTxtEvidence> & { outcome: LlmsTxtEvidence['outcome'] }): LlmsTxtEvidence => ({
  body: null,
  status: null,
  contentType: null,
  finalUrl: null,
  ...o,
});

const dctx = (evidence: LlmsTxtEvidence, robotsBody = 'User-agent: *\nAllow: /\n'): SiteContext => ({
  seed: { url: 'https://example.com/', status: 200 },
  robots: { body: robotsBody, outcome: 'ok' },
  sitemaps: [],
  sitemapUrls: [],
  llmsTxt: evidence,
  config: resolveAuditConfig({}),
});

const rule = llmsTxt('info');
const messages = (ctx: SiteContext): string[] => rule.checkSite(ctx).map((i) => i.message);

describe('llmsTxt judgment (#57 D-cases)', () => {
  it('D1: HTML catch-all → served-as-HTML info', () => {
    const msgs = messages(dctx(llms({ outcome: 'ok', status: 200, contentType: 'text/html', body: `<!doctype html><html><body>${'x'.repeat(100)}` })));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('served as HTML');
  });

  it('D2: robots-disallowed seed + robots mentions llms.txt → intent-unclear info', () => {
    const ctx = { ...dctx(llms({ outcome: 'ok', status: 200, body: MINIMAL })), seedRobotsAllowed: false as const };
    const ctx2 = { ...ctx, robots: { body: 'User-agent: *\nDisallow: /llms.txt\n', outcome: 'ok' as const } };
    const msgs = messages(ctx2);
    expect(msgs.some((m) => m.includes('blocked by robots.txt'))).toBe(true);
    expect(msgs.some((m) => m.includes('intent is unclear'))).toBe(true);
  });

  it('D3: 5xx → temporarily-unavailable info', () => {
    const msgs = messages(dctx(llms({ outcome: 'server_error', status: 500 })));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('temporarily unavailable (HTTP 500)');
  });

  it('D4: 429 → rate-limited info; cap error names the cap', () => {
    const plain = messages(dctx(llms({ outcome: 'rate_limited', status: 429 })));
    expect(plain[0]).toContain('rate limited (HTTP 429)');
    const capped = messages(dctx(llms({ outcome: 'rate_limited', status: 429, error: 'RetryAfterCapError' })));
    expect(capped[0]).toContain('Retry-After exceeds cap');
  });

  it('D5: minimal valid file → pass, no issue', () => {
    expect(messages(dctx(llms({ outcome: 'ok', status: 200, body: MINIMAL, contentType: 'text/markdown' })))).toEqual([]);
  });

  it('D6: missing H1 → fail-shape info with v2 reasons', () => {
    const msgs = messages(dctx(llms({ outcome: 'ok', status: 200, body: `## S\n\n- [a](https://example.com/a)\n${'pad '.repeat(20)}` })));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('missing H1');
    expect(msgs[0]).toContain('line 1');
  });

  it('D7: v1-shaped file → fail-shape with v1 note + migration pointer', () => {
    const issues = rule.checkSite(dctx(llms({ outcome: 'ok', status: 200, body: V1SHAPED })));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('v1-shaped');
    expect(issues[0]!.fixHint).toContain('## sections');
  });

  it('D8: oversized + failing prefix → indeterminate info', () => {
    const msgs = messages(dctx(llms({ outcome: 'oversized', status: 200, body: 'tiny', truncated: true })));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('indeterminate');
  });

  it('D-absent/client/failed: honest-unknown states report, never pass', () => {
    expect(messages(dctx(llms({ outcome: 'absent', status: 404 })))[0]).toContain('absent (HTTP 404)');
    expect(messages(dctx(llms({ outcome: 'client_error', status: 403 })))[0]).toContain('HTTP 403');
    expect(messages(dctx(llms({ outcome: 'fetch_failed', error: 'RedirectError' })))[0]).toContain('could not be fetched (RedirectError)');
  });

  it('D-not-checked: skipped / aborted → no verdict', () => {
    expect(messages(dctx(llms({ outcome: 'skipped' })))[0]).toContain('not checked');
    expect(messages(dctx(llms({ outcome: 'fetch_failed', error: 'AbortedError' })))[0]).toContain('not checked');
  });

  it('D-optional: ## Optional yields an info note issue', () => {
    const msgs = messages(dctx(llms({ outcome: 'ok', status: 200, body: `${MINIMAL}\n## Optional\n\n- [o](https://example.com/o)\n` })));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('Optional');
  });

  it('D-severity: broken deployments warn; everything else stays info (never error)', () => {
    // HTML catch-all and robots.txt copy warn (issue #57 §4); all other
    // outcomes thread the rule severity (info here), never escalating further.
    const warningBodies = [
      llms({ outcome: 'ok', status: 200, contentType: 'text/html', body: `<html>${'x'.repeat(100)}` }),
      llms({ outcome: 'ok', status: 200, contentType: 'text/plain', body: 'User-agent: *\nDisallow: /private\n' }),
    ];
    for (const evidence of warningBodies) {
      const issues = rule.checkSite(dctx(evidence));
      expect(issues.length).toBeGreaterThan(0);
      for (const issue of issues) expect(issue.severity).toBe('warning');
    }
    const infoBodies = [
      llms({ outcome: 'server_error', status: 500 }),
      llms({ outcome: 'rate_limited', status: 429 }),
      llms({ outcome: 'ok', status: 200, body: 'tiny' }),
      llms({ outcome: 'fetch_failed', error: 'RedirectError' }),
      llms({ outcome: 'absent', status: 404 }),
      llms({ outcome: 'ok', status: 200, contentType: 'application/json', body: MINIMAL }),
    ];
    for (const evidence of infoBodies) {
      for (const issue of rule.checkSite(dctx(evidence))) {
        expect(issue.severity).toBe('info');
      }
    }
  });

  it('D9: robots.txt-shaped body → warning naming robots.txt', () => {
    const issues = rule.checkSite(dctx(llms({ outcome: 'ok', status: 200, contentType: 'text/plain', body: 'User-agent: *\nDisallow: /private\nAllow: /public\n' })));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('warning');
    expect(issues[0]!.message).toContain('robots.txt');
    expect(issues[0]!.fixHint!.trim().length).toBeGreaterThan(0);
  });

  it('D10: unexpected content-type → info note; the shape is still judged', () => {
    const typedPass = rule.checkSite(dctx(llms({ outcome: 'ok', status: 200, contentType: 'application/json', body: MINIMAL })));
    expect(typedPass).toHaveLength(1);
    expect(typedPass[0]!.severity).toBe('info');
    expect(typedPass[0]!.message).toContain('served as application/json');
    const typedFail = rule.checkSite(dctx(llms({ outcome: 'ok', status: 200, contentType: 'application/json', body: 'tiny' })));
    expect(typedFail).toHaveLength(2);
    expect(typedFail.some((i) => i.message.includes('served as application/json'))).toBe(true);
    expect(typedFail.some((i) => i.message.includes('fails the shape check'))).toBe(true);
  });

  it('D-snippet: the Lighthouse verdict rides evidence.snippet', () => {
    const snippetOf = (evidence: LlmsTxtEvidence): string | undefined =>
      rule.checkSite(dctx(evidence))[0]?.evidence.snippet;
    expect(snippetOf(llms({ outcome: 'absent', status: 404 }))).toBe('lighthouse: not-applicable (status 404)');
    expect(snippetOf(llms({ outcome: 'server_error', status: 500 }))).toBe('lighthouse: fail (status 500)');
    expect(snippetOf(llms({ outcome: 'ok', status: 200, contentType: 'text/html', body: `<!doctype html><html><body>${'x'.repeat(100)}` }))).toBe('lighthouse: fail (HTML document)');
    expect(snippetOf(llms({ outcome: 'ok', status: 200, body: 'tiny' }))).toBe('lighthouse: fail (missing H1; missing markdown link; too short (<50 chars))');
    expect(snippetOf(llms({ outcome: 'skipped' }))).toBeUndefined();
  });

  it('D-redirect-note: a redirected file reports the redirect target as info', () => {
    const issues = rule.checkSite(dctx(llms({
      outcome: 'ok',
      status: 200,
      contentType: 'text/markdown',
      body: MINIMAL,
      finalUrl: 'https://example.com/docs/llms.txt',
      redirectLocation: 'https://example.com/docs/llms.txt',
    })));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('info');
    expect(issues[0]!.message).toContain('https://example.com/docs/llms.txt');
    expect(issues[0]!.message.toLowerCase()).toContain('redirect');
  });

  it('D-redirect-note-pinned-info: rule override does not escalate the redirect note', () => {
    const warned = llmsTxt('warning');
    const issues = warned.checkSite(dctx(llms({
      outcome: 'ok',
      status: 200,
      contentType: 'text/markdown',
      body: MINIMAL,
      redirectLocation: 'https://example.com/docs/llms.txt',
    })));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('info');
  });

  it('D-disclaimer: evidence-based, three facts, no ranking claim', () => {
    const msg = messages(dctx(llms({ outcome: 'absent', status: 404 })))[0]!;
    expect(msg).toContain('Google Search does not use it');
    expect(msg).toContain('97%');
    expect(msg).toContain('Lighthouse');
    expect(msg).toContain('Absent is fine');
    expect(msg).not.toContain('ranking');
  });

  it('D-valid-short: a valid short file reports info fail: too short', () => {
    const body = '# Titles\n- [a](https://example.com/a)\n';
    expect(body.length).toBeLessThan(50);
    const issues = rule.checkSite(dctx(llms({ outcome: 'ok', status: 200, contentType: 'text/markdown', body })));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('info');
    expect(issues[0]!.message).toContain('too short');
    expect(issues[0]!.evidence.snippet).toBe('lighthouse: fail (too short (<50 chars))');
  });

  it('D-escalation-clamp: an overridden warning stays warning (never error)', () => {
    const warned = llmsTxt('warning');
    const issues = warned.checkSite(dctx(llms({ outcome: 'ok', status: 200, contentType: 'text/html', body: `<html>${'x'.repeat(100)}` })));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('warning');
  });
});
