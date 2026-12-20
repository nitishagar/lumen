/**
 * #57 S-cases: subpath llms.txt probes — prefix picking (`pickSubpathPrefixes`)
 * and scoped judgment. Run wiring (probes fire per picked prefix) is proven by
 * the K-bound e2e; absent subpaths stay silent (issue #57: "if present").
 */
import { describe, expect, it } from 'vitest';
import { resolveAuditConfig } from '../config.js';
import { pickSubpathPrefixes } from '../llms-evidence.js';
import type { LlmsTxtEvidence, SiteContext } from '../types.js';
import { llmsTxt } from './ai-search.js';

const MINIMAL = '# Name\n\n> Summary here.\n\n## Docs\n\n- [a](https://example.com/a)\n';

const llms = (o: Partial<LlmsTxtEvidence> & { outcome: LlmsTxtEvidence['outcome'] }): LlmsTxtEvidence => ({
  body: null,
  status: null,
  contentType: null,
  finalUrl: null,
  ...o,
});

const sctx = (evidence: LlmsTxtEvidence): SiteContext => ({
  seed: { url: 'https://example.com/', status: 200 },
  robots: { body: 'User-agent: *\nAllow: /\n', outcome: 'ok' },
  sitemaps: [],
  sitemapUrls: [],
  llmsTxt: evidence,
  config: resolveAuditConfig({}),
});

/** A passing root file carrying subpath evidence. */
const withSubpaths = (subpaths: NonNullable<LlmsTxtEvidence['subpaths']>): LlmsTxtEvidence =>
  llms({ outcome: 'ok', status: 200, contentType: 'text/markdown', body: MINIMAL, subpaths });

const rule = llmsTxt('info');

describe('pickSubpathPrefixes (#57 S-cases: selection)', () => {
  it('S-pick-freq: top prefixes by 200-page frequency; leaves, root and errors excluded', () => {
    expect(pickSubpathPrefixes([
      { url: 'https://example.com/', status: 200 },
      { url: 'https://example.com/about', status: 200 },
      { url: 'https://example.com/docs/a', status: 200 },
      { url: 'https://example.com/docs/b', status: 200 },
      { url: 'https://example.com/blog/c', status: 200 },
      { url: 'https://example.com/docs/d', status: 404 },
    ])).toEqual(['docs', 'blog']);
  });

  it('S-pick-ties-alpha: frequency ties break alphabetically', () => {
    expect(pickSubpathPrefixes([
      { url: 'https://example.com/b/x', status: 200 },
      { url: 'https://example.com/a/y', status: 200 },
    ])).toEqual(['a', 'b']);
  });

  it('S-pick-cap3: at most three prefixes', () => {
    expect(pickSubpathPrefixes([
      { url: 'https://example.com/a/1', status: 200 },
      { url: 'https://example.com/b/1', status: 200 },
      { url: 'https://example.com/c/1', status: 200 },
      { url: 'https://example.com/d/1', status: 200 },
    ])).toEqual(['a', 'b', 'c']);
  });

  it('S-pick-segments: deep paths yield their first segment', () => {
    expect(pickSubpathPrefixes([{ url: 'https://example.com/a/b/c', status: 200 }])).toEqual(['a']);
  });
});

describe('llmsTxt subpath judgment (#57 S-cases: rule)', () => {
  it('S-judge-covers: a present clean subpath reports covers <prefix>', () => {
    const issues = rule.checkSite(sctx(withSubpaths([
      { prefix: 'docs', path: '/docs/llms.txt', evidence: llms({ outcome: 'ok', status: 200, contentType: 'text/markdown', body: MINIMAL }) },
    ])));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('covers /docs/');
    expect(issues[0]!.severity).toBe('info');
    expect(issues[0]!.evidence.snippet).toContain('lighthouse: pass');
  });

  it('S-judge-problems: subpath shape problems are scoped to the prefix', () => {
    const issues = rule.checkSite(sctx(withSubpaths([
      { prefix: 'docs', path: '/docs/llms.txt', evidence: llms({ outcome: 'ok', status: 200, body: `## S\n\n- [a](https://example.com/a)\n${'pad '.repeat(20)}` }) },
    ])));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('covers /docs/');
    expect(issues[0]!.message).toContain('missing H1');
  });

  it('S-judge-absent-silent: a missing subpath is not a finding', () => {
    const issues = rule.checkSite(sctx(withSubpaths([
      { prefix: 'blog', path: '/blog/llms.txt', evidence: llms({ outcome: 'absent', status: 404 }) },
    ])));
    expect(issues).toEqual([]);
  });

  it('S-judge-unknown: an errored subpath reports unknown coverage', () => {
    const issues = rule.checkSite(sctx(withSubpaths([
      { prefix: 'docs', path: '/docs/llms.txt', evidence: llms({ outcome: 'server_error', status: 500 }) },
    ])));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('/docs/');
    expect(issues[0]!.message).toContain('unknown');
  });

  it('S-judge-subpath-policy: subpath policy lines are noted like the root', () => {
    const issues = rule.checkSite(sctx(withSubpaths([
      { prefix: 'docs', path: '/docs/llms.txt', evidence: llms({ outcome: 'ok', status: 200, contentType: 'text/markdown', body: `${MINIMAL}\nAI crawlers may not use this content for training.\n` }) },
    ])));
    expect(issues).toHaveLength(2);
    expect(issues.some((i) => i.message.includes('covers /docs/'))).toBe(true);
    expect(issues.some((i) => i.message.includes('not machine-readable') && i.message.includes('/docs/llms.txt'))).toBe(true);
  });

  it('S-judge-redirect-note: a redirected subpath reports the redirect target as info', () => {
    const issues = rule.checkSite(sctx(withSubpaths([
      { prefix: 'docs', path: '/docs/llms.txt', evidence: llms({
        outcome: 'ok',
        status: 200,
        contentType: 'text/markdown',
        body: MINIMAL,
        redirectLocation: 'https://example.com/docs/latest/llms.txt',
      }) },
    ])));
    expect(issues).toHaveLength(2); // covers + redirect note
    const note = issues.find((i) => i.message.includes('https://example.com/docs/latest/llms.txt'));
    expect(note).toBeDefined();
    expect(note!.severity).toBe('info');
  });

  it('S-judge-broken-links: subpath link checks report broken and .md-HTML targets', () => {
    const issues = rule.checkSite(sctx(withSubpaths([
      { prefix: 'docs', path: '/docs/llms.txt', evidence: llms({
        outcome: 'ok',
        status: 200,
        contentType: 'text/markdown',
        body: MINIMAL,
        linkChecks: [
          { url: 'https://example.com/docs/missing', line: 7, status: 404, internal: true },
          { url: 'https://example.com/docs/guide.md', line: 8, status: 200, internal: true, contentType: 'text/html', htmlLike: true },
        ],
      }) },
    ])));
    const broken = issues.find((i) => i.message.includes('broken link'));
    expect(broken).toBeDefined();
    expect(broken!.message).toContain('/docs/llms.txt');
    expect(broken!.message).toContain('line 7');
    expect(broken!.message).toContain('404');
    const mdHtml = issues.find((i) => i.message.includes('.md'));
    expect(mdHtml).toBeDefined();
    expect(mdHtml!.message).toContain('/docs/llms.txt');
    expect(mdHtml!.message).toContain('HTML');
  });

  it('S-judge-html-warning: an HTML subpath is a scoped warning', () => {
    const issues = rule.checkSite(sctx(withSubpaths([
      { prefix: 'docs', path: '/docs/llms.txt', evidence: llms({ outcome: 'ok', status: 200, contentType: 'text/html', body: `<!doctype html><html><body>${'x'.repeat(100)}` }) },
    ])));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('warning');
    expect(issues[0]!.message).toContain('served as HTML');
    expect(issues[0]!.message).toContain('/docs/');
  });
});
