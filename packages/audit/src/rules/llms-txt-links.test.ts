/**
 * #57 K-cases: bounded llms.txt link checks — collection (`collectLlmsLinks`
 * over `probeUrls`) and grouped judgment. Failing-first: `collectLlmsLinks`
 * does not exist yet, and the rule reports no link findings.
 */
import { describe, expect, it } from 'vitest';
import { resolveAuditConfig } from '../config.js';
import { RateLimiter } from '../crawl/rate-limiter.js';
import { collectLlmsLinks } from '../llms-evidence.js';
import { makeTestDeps } from '../testing/deps.js';
import { FakeFetcher } from '../testing/fake-fetcher.js';
import type { FakeRoute } from '../testing/fake-fetcher.js';
import { runSiteAudit } from '../run.js';
import type { LlmsLinkCheck, LlmsTxtEvidence, LlmsUncheckedLink, SiteContext } from '../types.js';
import { llmsTxt } from './ai-search.js';

const ORIGIN = 'https://example.com';
const SEED = new URL(ORIGIN);

/** Links land on lines 7.. (1-based): H1, blank, quote, blank, H2, blank, then items. */
const linkBody = (links: string[]): string =>
  ['# Name', '', '> A summary long enough to clear fifty characters easily.', '', '## Docs', '', ...links].join('\n') + '\n';

const linked = (i: number, host = ORIGIN): string => `- [p${i}](${host}/p${i})`;

const collect = (
  body: string,
  routes: Record<string, FakeRoute | readonly FakeRoute[]>,
  opts?: { cap?: number; checkExternal?: boolean; signal?: AbortSignal; finalUrl?: string | null },
) => {
  const fetcher = new FakeFetcher(routes);
  const deps = makeTestDeps(fetcher);
  const promise = collectLlmsLinks(body, {
    seed: SEED,
    finalUrl: opts?.finalUrl ?? null,
    cap: opts?.cap ?? 50,
    checkExternal: opts?.checkExternal ?? false,
    deps,
    limiter: new RateLimiter(deps, 0),
    signal: opts?.signal,
  });
  return { fetcher, promise };
};

const llms = (o: Partial<LlmsTxtEvidence> & { outcome: LlmsTxtEvidence['outcome'] }): LlmsTxtEvidence => ({
  body: null,
  status: null,
  contentType: null,
  finalUrl: null,
  ...o,
});

const kctx = (evidence: LlmsTxtEvidence): SiteContext => ({
  seed: { url: 'https://example.com/', status: 200 },
  robots: { body: 'User-agent: *\nAllow: /\n', outcome: 'ok' },
  sitemaps: [],
  sitemapUrls: [],
  llmsTxt: evidence,
  config: resolveAuditConfig({}),
});

const rule = llmsTxt('info');

const PASSING_TWO = linkBody(['- [a](https://example.com/a)', '- [b](https://example.com/b)']);

const check = (url: string, line: number, status: number | null, extra?: Partial<LlmsLinkCheck>): LlmsLinkCheck => ({
  url,
  line,
  status,
  internal: true,
  ...extra,
});

describe('collectLlmsLinks (#57 K-cases: collection)', () => {
  it('K-cap-default: 60 links → 50 checked, 10 unchecked (cap)', async () => {
    const links = Array.from({ length: 60 }, (_, i) => linked(i));
    const routes = Object.fromEntries(links.map((_, i) => [`${ORIGIN}/p${i}`, { status: 200 }]));
    const { fetcher, promise } = collect(linkBody(links), routes);
    const { checked, unchecked } = await promise;
    expect(fetcher.log).toHaveLength(50);
    expect(checked).toHaveLength(50);
    expect(unchecked).toHaveLength(10);
    expect(unchecked.every((u) => u.reason === 'cap')).toBe(true);
    expect(unchecked.map((u) => u.url)).toEqual(Array.from({ length: 10 }, (_, i) => `${ORIGIN}/p${50 + i}`));
  });

  it('K-cap-config: crawl.llmsTxtLinkCap bounds the checks', async () => {
    const links = Array.from({ length: 8 }, (_, i) => linked(i));
    const routes = Object.fromEntries(links.map((_, i) => [`${ORIGIN}/p${i}`, { status: 200 }]));
    const { fetcher, promise } = collect(linkBody(links), routes, { cap: 5 });
    const { checked, unchecked } = await promise;
    expect(fetcher.log).toHaveLength(5);
    expect(checked).toHaveLength(5);
    expect(unchecked).toHaveLength(3);
  });

  it('K-external-off: cross-origin links are unchecked, never fetched', async () => {
    const { fetcher, promise } = collect(linkBody(['- [a](/a)', '- [b](https://other.test/b)']), {
      [`${ORIGIN}/a`]: { status: 200 },
      'https://other.test/b': { status: 200 },
    });
    const { checked, unchecked } = await promise;
    expect(fetcher.log.map((c) => c.url)).toEqual([`${ORIGIN}/a`]);
    expect(checked).toHaveLength(1);
    expect(unchecked).toEqual([{ url: 'https://other.test/b', line: 8, reason: 'cross-origin' }]);
  });

  it('K-external-on: checkExternal checks cross-origin links too', async () => {
    const { fetcher, promise } = collect(
      linkBody(['- [a](/a)', '- [b](https://other.test/b)']),
      { [`${ORIGIN}/a`]: { status: 200 }, 'https://other.test/b': { status: 200 } },
      { checkExternal: true },
    );
    const { checked, unchecked } = await promise;
    expect(fetcher.log).toHaveLength(2);
    expect(checked).toHaveLength(2);
    expect(unchecked).toEqual([]);
  });

  it('K-405: HEAD 405 falls back to GET', async () => {
    const { fetcher, promise } = collect(linkBody(['- [a](/a)']), {
      [`${ORIGIN}/a`]: [{ status: 405 }, { status: 200 }],
    });
    const { checked } = await promise;
    expect(checked[0]).toMatchObject({ url: `${ORIGIN}/a`, line: 7, status: 200 });
    expect(fetcher.log).toHaveLength(2);
    expect(fetcher.log.map((c) => (c.init?.method ?? 'GET').toUpperCase())).toEqual(['HEAD', 'GET']);
  });

  it('K-pacing-405: the fallback GET waits for a limiter turn (non-zero delay)', async () => {
    const time = { value: 0 };
    const fetcher = new FakeFetcher({ [`${ORIGIN}/a`]: [{ status: 405 }, { status: 200 }] }, () => time.value);
    const deps = makeTestDeps(fetcher, { time });
    const limiter = new RateLimiter(deps, 250);
    await collectLlmsLinks(linkBody(['- [a](/a)']), {
      seed: SEED,
      finalUrl: null,
      cap: 50,
      checkExternal: false,
      deps,
      limiter,
      signal: undefined,
    });
    expect(fetcher.log).toHaveLength(2);
    expect(fetcher.log.map((c) => (c.init?.method ?? 'GET').toUpperCase())).toEqual(['HEAD', 'GET']);
    expect(fetcher.log[1]!.at - fetcher.log[0]!.at).toBeGreaterThanOrEqual(250);
  });

  it('K-405-bound: 405 fallbacks stay within 2 requests per capped link target', async () => {
    const links = Array.from({ length: 5 }, (_, i) => linked(i));
    const routes = Object.fromEntries(links.map((_, i) => [`${ORIGIN}/p${i}`, [{ status: 405 }, { status: 200 }]]));
    const { fetcher, promise } = collect(linkBody(links), routes, { cap: 3 });
    const { checked } = await promise;
    expect(checked).toHaveLength(3);
    expect(fetcher.log).toHaveLength(6); // 3 unique targets x (HEAD + GET fallback)
    expect(fetcher.log.length).toBeLessThanOrEqual(2 * 3);
  });

  it('K-md: .md targets are GET directly and sniffed for HTML', async () => {
    const { fetcher, promise } = collect(linkBody(['- [g](/guide.md)', '- [p](/plain.md)']), {
      [`${ORIGIN}/guide.md`]: { status: 200, contentType: 'text/html', body: `<!doctype html><html><body>${'x'.repeat(100)}` },
      [`${ORIGIN}/plain.md`]: { status: 200, contentType: 'text/markdown', body: '# Plain\n\nSome markdown content here.\n' },
    });
    const { checked } = await promise;
    expect(fetcher.log.map((c) => (c.init?.method ?? 'GET').toUpperCase())).toEqual(['GET', 'GET']);
    expect(checked[0]).toMatchObject({ url: `${ORIGIN}/guide.md`, htmlLike: true });
    expect(checked[1]).toMatchObject({ url: `${ORIGIN}/plain.md`, htmlLike: false });
  });

  it('K-abort: an aborted signal probes nothing; all links unchecked (aborted)', async () => {
    const controller = new AbortController();
    controller.abort();
    const { fetcher, promise } = collect(linkBody(['- [a](/a)', '- [b](/b)']), {}, { signal: controller.signal });
    const { checked, unchecked } = await promise;
    expect(fetcher.log).toHaveLength(0);
    expect(checked).toEqual([]);
    expect(unchecked).toEqual([
      { url: `${ORIGIN}/a`, line: 7, reason: 'aborted' },
      { url: `${ORIGIN}/b`, line: 8, reason: 'aborted' },
    ]);
  });

  it('K-dedupe: a repeated URL is fetched once, reported on every line', async () => {
    const { fetcher, promise } = collect(linkBody(['- [a](/a)', '- [a again](/a)']), {
      [`${ORIGIN}/a`]: { status: 200 },
    });
    const { checked } = await promise;
    expect(fetcher.log).toHaveLength(1);
    expect(checked.map((c) => c.line)).toEqual([7, 8]);
  });

  it('K-base-url: relative links resolve against Base URL:, else finalUrl, else seed', async () => {
    const withBase = ['# Name', '', 'Base URL: https://example.com/docs', '', '## D', '', '- [g](guide)'].join('\n') + '\n';
    const r1 = collect(withBase, { [`${ORIGIN}/docs/guide`]: { status: 200 } });
    await r1.promise;
    expect(r1.fetcher.log.map((c) => c.url)).toEqual([`${ORIGIN}/docs/guide`]);
    const bare = linkBody(['- [g](guide)']);
    const r2 = collect(bare, { [`${ORIGIN}/guide`]: { status: 200 } });
    await r2.promise;
    expect(r2.fetcher.log.map((c) => c.url)).toEqual([`${ORIGIN}/guide`]);
    const r3 = collect(bare, { [`${ORIGIN}/docs/guide`]: { status: 200 } }, { finalUrl: `${ORIGIN}/docs/llms.txt` });
    await r3.promise;
    expect(r3.fetcher.log.map((c) => c.url)).toEqual([`${ORIGIN}/docs/guide`]);
  });
});

describe('llmsTxt link judgment (#57 K-cases: rule)', () => {
  it('K-judge-broken: broken links are grouped with lines in one finding', () => {
    const issues = rule.checkSite(
      kctx(llms({ outcome: 'ok', status: 200, contentType: 'text/markdown', body: PASSING_TWO, linkChecks: [
        check(`${ORIGIN}/a`, 7, 404),
        check(`${ORIGIN}/b`, 8, 500, { internal: false }),
      ] })),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('line 7');
    expect(issues[0]!.message).toContain('line 8');
    expect(issues[0]!.message).toContain('404');
    expect(issues[0]!.message).toContain('500');
    expect(issues[0]!.severity).toBe('info');
    expect(issues[0]!.fixHint!.trim().length).toBeGreaterThan(0);
  });

  it('K-judge-md-html: a .md target returning HTML is its own finding', () => {
    const issues = rule.checkSite(
      kctx(llms({ outcome: 'ok', status: 200, contentType: 'text/markdown', body: PASSING_TWO, linkChecks: [
        check(`${ORIGIN}/g.md`, 7, 200, { htmlLike: true, contentType: 'text/html' }),
      ] })),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('.md');
    expect(issues[0]!.message).toContain('HTML');
  });

  it('K-judge-unchecked: unchecked links name the cap and cross-origin reasons', () => {
    const cap: LlmsUncheckedLink = { url: `${ORIGIN}/p1`, line: 9, reason: 'cap' };
    const x: LlmsUncheckedLink = { url: 'https://other.test/b', line: 10, reason: 'cross-origin' };
    const issues = rule.checkSite(
      kctx(llms({ outcome: 'ok', status: 200, contentType: 'text/markdown', body: PASSING_TWO, linkChecks: [], linksUnchecked: [cap, cap, x] })),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('unchecked');
    expect(issues[0]!.message).toContain('cap');
    expect(issues[0]!.message).toContain('cross-origin');
  });

  it('K-judge-ok-silent: all links fine → no link findings', () => {
    const issues = rule.checkSite(
      kctx(llms({ outcome: 'ok', status: 200, contentType: 'text/markdown', body: PASSING_TWO, linkChecks: [
        check(`${ORIGIN}/a`, 7, 200),
        check(`${ORIGIN}/b`, 8, 200),
      ], linksUnchecked: [] })),
    );
    expect(issues).toEqual([]);
  });
});

describe('llms-txt link bound e2e (#57 Phase 3)', () => {
  const page = (inner: string): string =>
    `<!doctype html><html lang="en"><head><title>Ample page title length</title><meta name="description" content="An adequately long meta description for the page."></head><body><h1>H</h1>${inner}</body></html>`;
  const siteRoutes = (rootBody: string, docsBody: string): Record<string, FakeRoute> => ({
    [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: 'Sitemap: /s.xml\nUser-agent: *\n' },
    [`${ORIGIN}/s.xml`]: { status: 200, contentType: 'application/xml', body: '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc></url></urlset>' },
    [`${ORIGIN}/`]: { status: 200, contentType: 'text/html', body: page('<a href="/docs/a">d</a><a href="/blog/b">b</a>') },
    [`${ORIGIN}/docs/a`]: { status: 200, contentType: 'text/html', body: page('') },
    [`${ORIGIN}/blog/b`]: { status: 200, contentType: 'text/html', body: page('') },
    [`${ORIGIN}/llms.txt`]: { status: 200, contentType: 'text/markdown', body: rootBody },
    [`${ORIGIN}/docs/llms.txt`]: { status: 200, contentType: 'text/markdown', body: docsBody },
  });

  it('K-bound: 1 root + ≤3 subpaths + shared cap; root-saturated subpath links stay unchecked', async () => {
    const links = Array.from({ length: 8 }, (_, i) => linked(i));
    const fetcher = new FakeFetcher({
      ...siteRoutes(linkBody(links), linkBody(['- [x](/docs/x)'])),
      ...Object.fromEntries(links.map((_, i) => [`${ORIGIN}/p${i}`, { status: 200 }])),
      [`${ORIGIN}/docs/x`]: { status: 200 },
    });
    const report = await runSiteAudit(new URL(ORIGIN), { only: ['llms-txt'], crawl: { llmsTxtLinkCap: 5 } }, makeTestDeps(fetcher));
    const llmsUrls = fetcher.log.map((c) => c.url).filter((u) => u.endsWith('/llms.txt'));
    expect(llmsUrls.filter((u) => u === `${ORIGIN}/llms.txt`)).toHaveLength(1);
    expect(llmsUrls).toContain(`${ORIGIN}/docs/llms.txt`);
    expect(llmsUrls).toContain(`${ORIGIN}/blog/llms.txt`);
    const linkUrls = fetcher.log.map((c) => c.url).filter((u) => /\/p\d+$/.test(u));
    expect(linkUrls).toHaveLength(5);
    // Shared budget saturated by root links: the subpath link is unchecked (cap), never fetched.
    expect(fetcher.log.some((c) => c.url === `${ORIGIN}/docs/x`)).toBe(false);
    const messages = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'llms-txt').map((i) => i.message);
    expect(messages.some((m) => m.includes('covers /docs/'))).toBe(true);
    expect(messages.some((m) => m.includes('/docs/llms.txt') && m.includes('unchecked'))).toBe(true);
  });

  it('K-shared-budget: subpath links use the one shared link budget', async () => {
    const rootLinks = ['- [r0](/r0)', '- [r1](/r1)'];
    const docsLinks = ['- [d0](/docs/d0)', '- [d1](/docs/d1)', '- [d2](/docs/d2)'];
    const fetcher = new FakeFetcher({
      ...siteRoutes(linkBody(rootLinks), linkBody(docsLinks)),
      [`${ORIGIN}/r0`]: { status: 200 },
      [`${ORIGIN}/r1`]: { status: 200 },
      [`${ORIGIN}/docs/d0`]: { status: 200 },
      [`${ORIGIN}/docs/d1`]: { status: 200 },
      [`${ORIGIN}/docs/d2`]: { status: 200 },
    });
    const report = await runSiteAudit(new URL(ORIGIN), { only: ['llms-txt'], crawl: { llmsTxtLinkCap: 5 } }, makeTestDeps(fetcher));
    const linkCalls = fetcher.log.map((c) => c.url).filter((u) => /\/(r\d|docs\/d\d)$/.test(u));
    expect(new Set(linkCalls)).toHaveLength(5);
    expect(linkCalls.length).toBeLessThanOrEqual(2 * 5);
    expect(fetcher.log.some((c) => c.url === `${ORIGIN}/docs/d2`)).toBe(true);
    expect(fetcher.log.length).toBeLessThanOrEqual(1 + 3 + 2 * 5);
    const messages = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'llms-txt').map((i) => i.message);
    expect(messages.some((m) => m.includes('covers /docs/'))).toBe(true);
    expect(messages.some((m) => m.includes('unchecked'))).toBe(false);
  });
});
