/**
 * #56 H-cases: seed-page AI signal extraction, via `makePage(html, {headers})`.
 */
import { describe, expect, it } from 'vitest';
import { crawl } from '../crawl/crawler.js';
import { resolveAuditConfig } from '../config.js';
import { FakeFetcher } from '../testing/fake-fetcher.js';
import { makeTestDeps } from '../testing/deps.js';
import { makePage } from '../testing/page.js';
import { extractAiSignals } from './ai-signals.js';

const signalsOf = (html: string, headers?: Record<string, string>) => {
  const page = makePage(html, headers === undefined ? {} : { headers });
  return extractAiSignals(page.headers, page.dom);
};

const HTML = '<html><head><title>t</title></head><body></body></html>';

describe('extractAiSignals (#56 H-cases)', () => {
  it('H1: X-Robots-Tag Bingbot ai-training:disallow', () => {
    const s = signalsOf(HTML, { 'X-Robots-Tag': 'Bingbot: ai-training:disallow' });
    expect(s.bingHeader).toEqual({ training: 'disallow' });
  });

  it('H2: joined X-Robots-Tag — global noarchive + Bing grounding disallowextended', () => {
    const s = signalsOf(HTML, { 'X-Robots-Tag': 'noarchive, Bingbot: ai-grounding:disallowextended' });
    expect(s.xRobotsTokens).toEqual(['noarchive']);
    expect(s.bingHeader).toEqual({ grounding: 'disallowextended' });
  });

  it('H3: Bingbot meta carries training + grounding', () => {
    const s = signalsOf('<html><head><meta name="Bingbot" content="ai-training:disallow, ai-grounding:allow"></head><body></body></html>');
    expect(s.bingMeta).toEqual({ training: 'disallow', grounding: 'allow' });
  });

  it('H4: robots meta noai/noimageai recorded', () => {
    const s = signalsOf('<html><head><meta name="robots" content="noai, noimageai"></head><body></body></html>');
    expect(s.robotsMetaTokens).toEqual(['noai', 'noimageai']);
  });

  it('H5: Content-Usage response header parses to prefs', () => {
    const s = signalsOf(HTML, { 'Content-Usage': 'train-ai=n' });
    expect(s.contentUsage).toEqual({ 'train-ai': 'n' });
    expect(s.contentUsageRaw).toBe('train-ai=n');
  });

  it('H6: tdm-reservation header 1; meta 2 is invalid (unset)', () => {
    const h = signalsOf(HTML, { 'tdm-reservation': '1' });
    expect(h.tdmHeader).toBe(1);
    const m = signalsOf('<html><head><meta name="tdm-reservation" content="2"></head><body></body></html>');
    expect(m.tdmMeta).toBe('invalid');
  });

  it('H7: JSON-LD isAccessibleForFree false and "False" both read as not free', () => {
    const b = signalsOf('<html><head><script type="application/ld+json">{"@context":"https://schema.org","isAccessibleForFree":false}</script></head><body></body></html>');
    expect(b.isAccessibleForFree).toBe(false);
    const s = signalsOf('<html><head><script type="application/ld+json">{"@context":"https://schema.org","isAccessibleForFree":"False"}</script></head><body></body></html>');
    expect(s.isAccessibleForFree).toBe(false);
    const none = signalsOf(HTML);
    expect(none.isAccessibleForFree).toBeUndefined();
  });

  it('H8: robots meta noarchive recorded', () => {
    const s = signalsOf('<html><head><meta name="robots" content="noarchive"></head><body></body></html>');
    expect(s.robotsMetaTokens).toEqual(['noarchive']);
  });

  it('H-capture: the crawler retains aiSignals on the seed page only', async () => {
    const seedHtml =
      '<html><head><meta name="Bingbot" content="ai-training:disallow"><title>Seed page title here</title></head><body><a href="/a">a</a></body></html>';
    const fetcher = new FakeFetcher({
      'https://example.com/': { status: 200, contentType: 'text/html', headers: { 'X-Robots-Tag': 'noarchive' }, body: seedHtml },
      'https://example.com/a': {
        status: 200,
        contentType: 'text/html',
        headers: { 'X-Robots-Tag': 'Bingbot: ai-training:allow' },
        body: '<html><head><meta name="robots" content="noai"><title>Other page title here</title></head><body></body></html>',
      },
    });
    const result = await crawl({ seed: new URL('https://example.com/'), config: resolveAuditConfig({}), deps: makeTestDeps(fetcher), rules: [] });
    const seed = result.pages.find((p) => p.url === 'https://example.com/');
    const other = result.pages.find((p) => p.url === 'https://example.com/a');
    expect(seed?.meta?.aiSignals?.bingMeta).toEqual({ training: 'disallow' });
    expect(seed?.meta?.aiSignals?.xRobotsTokens).toEqual(['noarchive']);
    expect(other?.meta?.aiSignals).toBeUndefined();
  });

  it('H-robust: hostile headers/meta never throw, other agents ignored', () => {
    const s = signalsOf(
      '<html><head><meta name="robots" content=",,,"><script type="application/ld+json">[{oops}</script><meta name="tdm-reservation" content=""></head><body></body></html>',
      { 'X-Robots-Tag': 'Googlebot: noindex, :, Bingbot: ai-training:maybe', 'tdm-reservation': 'yes', 'Content-Usage': '' },
    );
    expect(s.xRobotsTokens).toEqual([]);
    expect(s.bingHeader).toEqual({});
    expect(s.tdmHeader).toBe('invalid');
    expect(s.contentUsage).toEqual({});
  });
});
