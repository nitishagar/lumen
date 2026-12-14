/**
 * #56 P17 (+ P4/P5/P6/P15 through the rule): `robots-invalid` accepts the
 * four AI-policy extensions with valid values, flags malformed ones, and
 * still flags `Foo: bar`. SiteContext is built the same way `siteBattery()`
 * does in `fixhint-gate.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { resolveAuditConfig } from '../config.js';
import type { SiteContext } from '../types.js';
import { robotsInvalid } from './site.js';

const ctxWith = (robotsBody: string): SiteContext => ({
  seed: { url: 'https://example.com/', status: 200 },
  robots: { body: robotsBody, outcome: 'ok' },
  sitemaps: [],
  sitemapUrls: [],
  llmsTxt: { body: null, outcome: 'skipped', status: null, contentType: null, finalUrl: null },
  config: resolveAuditConfig({}),
});

const rule = robotsInvalid('warning');

describe('robots-invalid AI extensions (#56)', () => {
  it('P17: valid Content-Signal/Content-Usage/License/Agentmap yield no unknown-directive', () => {
    const issues = rule.checkSite(
      ctxWith(
        'User-agent: *\nAllow: /\nContent-Signal: search=yes, ai-train=no\nContent-Usage: /blog/ train-ai=n\nLicense: https://example.com/license.xml\nAgentmap: /agentmap.json',
      ),
    );
    expect(issues.filter((i) => i.message.includes('unknown directive'))).toEqual([]);
    expect(issues).toEqual([]);
  });

  it('P4 via rule: bad Content-Signal value is a robots-invalid finding', () => {
    const issues = rule.checkSite(ctxWith('User-agent: *\nContent-Signal: ai-train=maybe'));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toBe('robots.txt line 2: bad value for ai-train: "maybe" (expected yes or no)');
    expect(issues[0]!.fixHint).toContain('Content-Signal');
  });

  it('P5 via rule: Content-Signal outside any group is a finding', () => {
    const issues = rule.checkSite(ctxWith('Content-Signal: ai-train=no\nUser-agent: *\nAllow: /'));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('Content-Signal outside a user-agent group');
  });

  it('P6 via rule: repeated Content-Signal key is a finding', () => {
    const issues = rule.checkSite(ctxWith('User-agent: *\nContent-Signal: ai-train=no, ai-train=yes'));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toMatch(/repeated/);
  });

  it('P15 via rule: non-URL License is a finding; valid License is silent', () => {
    const bad = rule.checkSite(ctxWith('User-agent: *\nAllow: /\nLicense: not a url'));
    expect(bad).toHaveLength(1);
    expect(bad[0]!.message).toContain('License is not a URL');
    const good = rule.checkSite(ctxWith('User-agent: *\nAllow: /\nLicense: https://example.com/license.xml'));
    expect(good).toEqual([]);
  });

  it('P17-retained: Foo: bar still yields unknown directive', () => {
    const issues = rule.checkSite(ctxWith('User-agent: *\nFoo: bar\n'));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('unknown directive "foo"');
  });

  it('P-style notes stay silent: use=reference and style deviations are not robots-invalid findings', () => {
    const issues = rule.checkSite(
      ctxWith('User-agent: *\nContent-Signal: search=yes, use=reference\nContent-Usage: train-ai=yes\nContent-Usage: train-genai=n'),
    );
    expect(issues).toEqual([]);
  });
});
