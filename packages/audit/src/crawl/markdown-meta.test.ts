/**
 * #59 Phase 1: crawl-time Markdown signals — `meta.visibleWords` (every HTML
 * page) and `meta.markdownAlternate` (`<link>` tag wins over the `Link`
 * header). Failing-first: neither field exists.
 */
import { describe, expect, it } from 'vitest';
import { resolveAuditConfig } from '../config.js';
import { makeTestDeps } from '../testing/deps.js';
import { FakeFetcher } from '../testing/fake-fetcher.js';
import { crawl } from './crawler.js';

const ORIGIN = 'https://example.com';

const html = (head: string, body = '<h1>Hello</h1> <p>one two three</p> <script>var x = 1;</script>'): string =>
  `<!doctype html><html lang="en"><head><title>T</title>${head}</head><body>${body}</body></html>`;

const crawlPages = async (routes: Record<string, { status?: number; contentType?: string; body?: string; headers?: Record<string, string> }>) => {
  const result = await crawl({
    seed: new URL(ORIGIN),
    config: resolveAuditConfig({}),
    deps: makeTestDeps(new FakeFetcher(routes)),
    rules: [],
  });
  return new Map(result.pages.map((p) => [p.url, p]));
};

describe('crawl markdown signals (#59 Phase 1)', () => {
  it('captures the link-tag alternate, resolved against the page URL', async () => {
    const pages = await crawlPages({
      [`${ORIGIN}/`]: { status: 200, contentType: 'text/html', body: html('<link rel="alternate" type="text/markdown" href="index.md">') },
    });
    expect(pages.get(`${ORIGIN}/`)?.meta?.markdownAlternate).toBe(`${ORIGIN}/index.md`);
  });

  it('captures the Link-header alternate when the tag is absent', async () => {
    const pages = await crawlPages({
      [`${ORIGIN}/`]: {
        status: 200,
        contentType: 'text/html',
        headers: { Link: '</alt.md>; rel="alternate"; type="text/markdown"' },
        body: html(''),
      },
    });
    expect(pages.get(`${ORIGIN}/`)?.meta?.markdownAlternate).toBe(`${ORIGIN}/alt.md`);
  });

  it('prefers the link tag over the Link header', async () => {
    const pages = await crawlPages({
      [`${ORIGIN}/`]: {
        status: 200,
        contentType: 'text/html',
        headers: { Link: '</header.md>; rel="alternate"; type="text/markdown"' },
        body: html('<link rel="alternate" type="text/markdown" href="/tag.md">'),
      },
    });
    expect(pages.get(`${ORIGIN}/`)?.meta?.markdownAlternate).toBe(`${ORIGIN}/tag.md`);
  });

  it('leaves markdownAlternate undefined with no signals, but keeps visibleWords', async () => {
    const pages = await crawlPages({
      [`${ORIGIN}/`]: { status: 200, contentType: 'text/html', body: html('') },
    });
    const meta = pages.get(`${ORIGIN}/`)?.meta;
    expect(meta?.markdownAlternate).toBeUndefined();
    expect(meta?.visibleWords).toBe(4); // Hello one two three (script excluded)
  });

  it('non-HTML pages carry no markdown meta', async () => {
    const pages = await crawlPages({
      [`${ORIGIN}/`]: { status: 200, contentType: 'application/json', body: '{"a":1}' },
    });
    expect(pages.get(`${ORIGIN}/`)?.meta).toBeUndefined();
  });

  it('aiSignals stay seed-only after the metaOf change (#56 guard)', async () => {
    const pages = await crawlPages({
      [`${ORIGIN}/`]: {
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><head><title>T</title></head><body><a href="/a">x</a><p>seed words here</p></body></html>`,
      },
      [`${ORIGIN}/a`]: { status: 200, contentType: 'text/html', body: html('') },
    });
    expect(pages.get(`${ORIGIN}/`)?.meta?.aiSignals).toBeDefined();
    expect(pages.get(`${ORIGIN}/a`)?.meta?.aiSignals).toBeUndefined();
    expect(pages.get(`${ORIGIN}/a`)?.meta?.visibleWords).toBe(4);
  });
});
