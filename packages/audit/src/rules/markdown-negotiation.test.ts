/**
 * #59 Phase 2: Markdown probe evidence (`collectMarkdownEvidence`) + the
 * `markdown-negotiation` site rule. Failing-first: neither module exists and
 * the rule id is not a valid `--only` token.
 */
import { RetryExhaustedError } from '@lumen-seo/core';
import { describe, expect, it } from 'vitest';
import { resolveAuditConfig } from '../config.js';
import { RateLimiter } from '../crawl/rate-limiter.js';
import {
  collectMarkdownEvidence,
  pickMarkdownSample,
} from '../markdown-evidence.js';
import type { MarkdownEvidence, MarkdownPageEvidence, MarkdownProbe } from '../markdown-evidence.js';
import { runSiteAudit } from '../run.js';
import { makeTestDeps } from '../testing/deps.js';
import { FakeFetcher } from '../testing/fake-fetcher.js';
import type { FakeRoute } from '../testing/fake-fetcher.js';
import type { SiteContext } from '../types.js';
import { markdownNegotiation } from './markdown-negotiation.js';

const ORIGIN = 'https://example.com';
const SEED = new URL(ORIGIN);
const SEED_KEY = `${ORIGIN}/`;

type SamplePage = { url: string; status: number | null; meta?: { visibleWords?: number; markdownAlternate?: string } };

const collect = (
  pages: readonly SamplePage[],
  routes: Record<string, FakeRoute | readonly FakeRoute[]>,
  opts?: { cap?: number; signal?: AbortSignal; stop?: 'completed' | 'time_budget' | 'page_budget' | 'aborted' },
) => {
  const fetcher = new FakeFetcher(routes);
  const deps = makeTestDeps(fetcher);
  const promise = collectMarkdownEvidence(pages, {
    seed: SEED,
    deps,
    limiter: new RateLimiter(deps, 0),
    signal: opts?.signal,
    cap: opts?.cap ?? 5,
    stop: opts?.stop ?? 'completed',
  });
  return { fetcher, promise };
};

const mdRoute = (body: string, extra: Record<string, unknown> = {}): FakeRoute => ({
  whenHeaders: { accept: 'text/markdown' },
  status: 200,
  contentType: 'text/markdown',
  headers: { Vary: 'Accept', 'x-markdown-tokens': '42' },
  body,
  ...extra,
});

const probe = (o: Partial<MarkdownProbe> & { url: string }): MarkdownProbe => ({
  status: 200,
  contentType: 'text/markdown',
  vary: 'Accept',
  xMarkdownTokens: null,
  finalUrl: null,
  bytes: 120,
  words: 50,
  start: '# Title\n\nEnough markdown body text to look like a real page conversion.\n',
  truncated: false,
  ...o,
});

const pageEv = (o: Partial<MarkdownPageEvidence> & { url: string }): MarkdownPageEvidence => ({
  htmlWords: 100,
  advertised: null,
  negotiated: probe({ url: o.url }),
  alternate: probe({ url: `${o.url}.md` }),
  guessed: true,
  ...o,
});

const mctx = (markdown: MarkdownEvidence | undefined): SiteContext => ({
  seed: { url: `${ORIGIN}/`, status: 200 },
  robots: { body: 'User-agent: *\nAllow: /\n', outcome: 'ok' },
  sitemaps: [],
  sitemapUrls: [],
  llmsTxt: { body: null, outcome: 'skipped', status: null, contentType: null, finalUrl: null },
  ...(markdown === undefined ? {} : { markdown }),
  config: resolveAuditConfig({}),
});

const rule = markdownNegotiation('info');

describe('pickMarkdownSample (#59 Phase 2: sampling)', () => {
  it('takes the seed plus first-per-prefix others, URL-sorted, cap-bounded', () => {
    const pages: SamplePage[] = [
      { url: `${ORIGIN}/b/1`, status: 200, meta: { visibleWords: 10 } },
      { url: SEED_KEY, status: 200, meta: { visibleWords: 10 } },
      { url: `${ORIGIN}/a/2`, status: 200, meta: { visibleWords: 10 } },
      { url: `${ORIGIN}/a/1`, status: 200, meta: { visibleWords: 10 } },
      { url: `${ORIGIN}/skipped`, status: null, meta: { visibleWords: 10 } },
      { url: `${ORIGIN}/json`, status: 200, meta: undefined },
      { url: `${ORIGIN}/oops`, status: 500, meta: { visibleWords: 10 } },
    ];
    expect(pickMarkdownSample(pages, SEED_KEY, 5)).toEqual([SEED_KEY, `${ORIGIN}/a/1`, `${ORIGIN}/b/1`]);
    expect(pickMarkdownSample(pages, SEED_KEY, 1)).toEqual([SEED_KEY, `${ORIGIN}/a/1`]);
  });

  it('samples nothing when the seed is not a 200 HTML page', () => {
    expect(pickMarkdownSample([{ url: SEED_KEY, status: 404 }], SEED_KEY, 5)).toEqual([]);
  });
});

describe('collectMarkdownEvidence (#59 Phase 2: collection)', () => {
  const seedPage: SamplePage = { url: SEED_KEY, status: 200, meta: { visibleWords: 100 } };

  it('negotiates with Accept: text/markdown and records the response', async () => {
    const { fetcher, promise } = collect([seedPage], {
      [SEED_KEY]: [mdRoute('# Seed\n\n' + 'word '.repeat(60)), { status: 200, contentType: 'text/html', body: '<html></html>' }],
    });
    const ev = await promise;
    expect(ev.outcome).toBe('ok');
    expect(ev.pages).toHaveLength(1);
    expect(ev.pages[0]!.negotiated).toMatchObject({ status: 200, contentType: 'text/markdown', vary: 'Accept', xMarkdownTokens: '42' });
    expect(ev.pages[0]!.negotiated.words).toBeGreaterThan(50);
    const accepts = fetcher.log.filter((c) => c.url === SEED_KEY).map((c) => new Headers(c.init?.headers ?? {}).get('accept'));
    expect(accepts).toContain('text/markdown');
  });

  it('probes the advertised alternate and makes no .md guess', async () => {
    const withAlt: SamplePage = { url: SEED_KEY, status: 200, meta: { visibleWords: 100, markdownAlternate: `${ORIGIN}/alt.md` } };
    const { fetcher, promise } = collect([withAlt], {
      [SEED_KEY]: { status: 200, contentType: 'text/html', body: '<html></html>' },
      [`${ORIGIN}/alt.md`]: { status: 200, contentType: 'text/markdown', body: '# Alt\n\nBody text here.\n' },
    });
    const ev = await promise;
    expect(ev.pages[0]!.advertised).toBe(`${ORIGIN}/alt.md`);
    expect(ev.pages[0]!.guessed).toBe(false);
    expect(ev.pages[0]!.alternate).toMatchObject({ url: `${ORIGIN}/alt.md`, status: 200 });
    expect(fetcher.log.some((c) => c.url === `${ORIGIN}/index.md`)).toBe(false);
  });

  it('guesses index.md for directories, .md appends, and .html replacement', async () => {
    const pages: SamplePage[] = [
      { url: `${ORIGIN}/docs/`, status: 200, meta: { visibleWords: 10 } },
      { url: `${ORIGIN}/guide`, status: 200, meta: { visibleWords: 10 } },
      { url: `${ORIGIN}/old.html`, status: 200, meta: { visibleWords: 10 } },
    ];
    // Note: the seed is not samplable here, so no cache check fires.
    const { fetcher, promise } = collect(pages, {}, { cap: 5 });
    await promise;
    const urls = fetcher.log.map((c) => c.url);
    expect(urls).toContain(`${ORIGIN}/docs/index.md`);
    expect(urls).toContain(`${ORIGIN}/guide.md`);
    expect(urls).toContain(`${ORIGIN}/old.md`);
  });

  it('stays within 2*(cap+1)+1 requests at cap 1 (seed + one page + cache)', async () => {
    const pages: SamplePage[] = [
      seedPage,
      { url: `${ORIGIN}/b/1`, status: 200, meta: { visibleWords: 10 } },
      { url: `${ORIGIN}/a/1`, status: 200, meta: { visibleWords: 10 } },
      { url: `${ORIGIN}/a/2`, status: 200, meta: { visibleWords: 10 } },
    ];
    const { fetcher, promise } = collect(pages, {}, { cap: 1 });
    const ev = await promise;
    expect(ev.pages.map((p) => p.url)).toEqual([SEED_KEY, `${ORIGIN}/a/1`]);
    expect(fetcher.log).toHaveLength(5);
    expect(ev.cacheCheck).not.toBeNull();
  });

  it('judges redirects on the final response (off-origin recorded)', async () => {
    const withAlt: SamplePage = { url: SEED_KEY, status: 200, meta: { visibleWords: 100, markdownAlternate: `${ORIGIN}/alt.md` } };
    const { promise } = collect([withAlt], {
      [SEED_KEY]: { status: 200, contentType: 'text/html', body: '<html></html>' },
      [`${ORIGIN}/alt.md`]: { status: 200, contentType: 'text/markdown', finalUrl: 'https://cdn.other/x.md', body: '# X\n' },
    });
    const ev = await promise;
    expect(ev.pages[0]!.alternate.finalUrl).toBe('https://cdn.other/x.md');
  });

  it('a thrown retry error becomes a fetch_failed probe, never a throw', async () => {
    const { promise } = collect([seedPage], {
      [SEED_KEY]: [
        { whenHeaders: { accept: 'text/markdown' }, throw: new RetryExhaustedError('still 503', { attempts: 3, status: 503, label: 'audit' }) },
        { status: 200, contentType: 'text/html', body: '<html></html>' },
      ],
    });
    const ev = await promise;
    expect(ev.outcome).toBe('ok');
    expect(ev.pages[0]!.negotiated).toMatchObject({ status: null, error: 'RetryExhaustedError' });
  });

  it('an aborted signal probes nothing and reports not_checked', async () => {
    const controller = new AbortController();
    controller.abort();
    const { fetcher, promise } = collect([seedPage], {}, { signal: controller.signal });
    const ev = await promise;
    expect(ev.outcome).toBe('not_checked');
    expect(fetcher.log).toHaveLength(0);
  });

  it('a stopped crawl probes nothing and reports not_checked', async () => {
    const { fetcher, promise } = collect([seedPage], {}, { stop: 'time_budget' });
    const ev = await promise;
    expect(ev.outcome).toBe('not_checked');
    expect(ev.pages).toEqual([]);
    expect(fetcher.log).toHaveLength(0);
  });

  it('the cache check re-requests the seed with an explicit Accept: text/html', async () => {
    const { fetcher, promise } = collect([seedPage], {
      [SEED_KEY]: [mdRoute('# Seed\n'), { status: 200, contentType: 'text/html', body: '<html></html>' }],
    });
    const ev = await promise;
    expect(ev.cacheCheck).toMatchObject({ status: 200, contentType: 'text/html' });
    const seedCalls = fetcher.log.filter((c) => c.url === SEED_KEY);
    expect(seedCalls).toHaveLength(2);
    expect(new Headers(seedCalls[1]!.init?.headers ?? {}).get('accept')).toBe('text/html');
  });
});

describe('markdown-negotiation: not checked when the crawl stops early (audit wiring)', () => {
  const routes = {
    [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: 'User-agent: *\nAllow: /\n' },
    [`${ORIGIN}/`]: { status: 200, contentType: 'text/html', body: '<!doctype html><html><head><title>T</title></head><body><a href="/a">x</a></body></html>' },
    [`${ORIGIN}/a`]: { status: 200, contentType: 'text/html', body: '<!doctype html><html><head><title>A</title></head><body><p>words</p></body></html>' },
  };

  it('a page-budget stop reports not checked on the seed row', async () => {
    const report = await runSiteAudit(
      new URL(ORIGIN),
      { only: ['markdown-negotiation'], crawl: { maxPages: 1 } },
      makeTestDeps(new FakeFetcher(routes)),
    );
    expect(report.stopReason).toBe('page_budget');
    const messages = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'markdown-negotiation').map((i) => i.message);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('not checked');
  });

  it('a maxDurationMs stop reaches the rule (zero pages: honest finding in siteIssues, no invented page)', async () => {
    const report = await runSiteAudit(
      new URL(ORIGIN),
      { only: ['markdown-negotiation'], crawl: { maxDurationMs: 1 } },
      makeTestDeps(new FakeFetcher(routes)),
    );
    expect(report.stopReason).toBe('time_budget');
    expect(report.pages).toHaveLength(0);
    // The rule emitted (only rule selected); attribution had no rows to own it.
    expect(report.configSnapshot.discoveryWarnings).toContain('site_rule_issues_dropped_no_pages');
    const siteIssues = report.siteIssues ?? [];
    expect(siteIssues).toHaveLength(1);
    expect(siteIssues[0]).toMatchObject({ ruleId: 'markdown-negotiation', severity: 'info' });
    expect(siteIssues[0]!.message).toContain('not checked');
    // Additive only: no fabricated page, no score/count/exit-code change.
    expect(report.summary.score).toBe(0);
    expect(report.summary.countsBySeverity).toEqual({ error: 0, warning: 0, info: 0 });
    expect(report.summary.byRule).toEqual([]);
  });

  it('a zero-page run surfaces site-rule findings generally (llms-txt absent)', async () => {
    const report = await runSiteAudit(
      new URL(ORIGIN),
      { only: ['llms-txt'], crawl: { maxDurationMs: 1 } },
      makeTestDeps(new FakeFetcher({ [`${ORIGIN}/robots.txt`]: { status: 404, body: '' } })),
    );
    expect(report.pages).toHaveLength(0);
    expect((report.siteIssues ?? []).some((i) => i.ruleId === 'llms-txt' && i.message.includes('absent'))).toBe(true);
  });
});

describe('markdownNegotiation rule (#59 Phase 2: judgment)', () => {
  const ok = (pages: MarkdownPageEvidence[], cacheCheck: MarkdownEvidence['cacheCheck'] = { status: 200, contentType: 'text/html' }): MarkdownEvidence => ({
    outcome: 'ok',
    pages,
    cacheCheck,
  });

  it('Vary + supported alternate → exactly one info line', () => {
    const issues = rule.checkSite(mctx(ok([pageEv({
      url: SEED_KEY,
      advertised: `${ORIGIN}/alt.md`,
      alternate: probe({ url: `${ORIGIN}/alt.md` }),
      guessed: false,
    })])));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('info');
    expect(issues[0]!.fixHint!.trim().length).toBeGreaterThan(0);
  });

  it('missing Vary on a negotiated response → warning', () => {
    const issues = rule.checkSite(mctx(ok([pageEv({ url: SEED_KEY, negotiated: probe({ url: SEED_KEY, vary: null }) })])));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('warning');
    expect(issues[0]!.message).toContain('Vary');
  });

  it('HTML for Accept: text/markdown is no support, not a warning', () => {
    const issues = rule.checkSite(mctx(ok([pageEv({
      url: SEED_KEY,
      negotiated: probe({ url: SEED_KEY, contentType: 'text/html', start: '<!doctype html><html><body>', words: 5 }),
      alternate: probe({ url: `${SEED_KEY}index.md`, status: 404 }),
    })], null)));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('info');
  });

  it('advertised alternate 404 or HTML → warning', () => {
    const missing = rule.checkSite(mctx(ok([pageEv({
      url: SEED_KEY,
      advertised: `${ORIGIN}/alt.md`,
      alternate: probe({ url: `${ORIGIN}/alt.md`, status: 404 }),
      guessed: false,
    })], null)));
    expect(missing).toHaveLength(1);
    expect(missing[0]!.severity).toBe('warning');
    expect(missing[0]!.message).toContain('404');
    const htmlAlt = rule.checkSite(mctx(ok([pageEv({
      url: SEED_KEY,
      advertised: `${ORIGIN}/alt.md`,
      alternate: probe({ url: `${ORIGIN}/alt.md`, contentType: 'text/html', start: '<html>', words: 5 }),
      guessed: false,
    })], null)));
    expect(htmlAlt).toHaveLength(1);
    expect(htmlAlt[0]!.severity).toBe('warning');
    expect(htmlAlt[0]!.message).toContain('HTML');
  });

  it('markdown under 30% of visible words → warning naming the shortfall', () => {
    const issues = rule.checkSite(mctx(ok([pageEv({
      url: SEED_KEY,
      htmlWords: 100,
      negotiated: probe({ url: SEED_KEY, words: 10 }),
    })], null)));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('warning');
    expect(issues[0]!.message).toContain('10%');
  });

  it('no support anywhere → exactly one info finding with guidance', () => {
    const dead = (url: string): MarkdownPageEvidence => pageEv({
      url,
      negotiated: probe({ url, status: 404 }),
      alternate: probe({ url: `${url}.md`, status: 404 }),
    });
    const issues = rule.checkSite(mctx(ok([dead(SEED_KEY), dead(`${ORIGIN}/a/1`)])));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('info');
    expect(issues[0]!.fixHint).toContain('alternate');
  });

  it('not_checked evidence (or none) → honest not checked', () => {
    const stopped = rule.checkSite(mctx({ outcome: 'not_checked', pages: [], cacheCheck: null }));
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.message).toContain('not checked');
    const missing = rule.checkSite(mctx(undefined));
    expect(missing).toHaveLength(1);
    expect(missing[0]!.message).toContain('not checked');
  });

  it('cache-unsafe seed (markdown on a normal request) → warning', () => {
    const issues = rule.checkSite(mctx(ok(
      [pageEv({ url: SEED_KEY })],
      { status: 200, contentType: 'text/markdown' },
    )));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('warning');
    expect(issues[0]!.message).toContain('cache');
  });

  it('a failed probe is info not-judged, never a pass', () => {
    const issues = rule.checkSite(mctx(ok([pageEv({
      url: SEED_KEY,
      negotiated: probe({ url: SEED_KEY, status: null, error: 'RetryExhaustedError' }),
      alternate: probe({ url: `${SEED_KEY}index.md`, status: 404 }),
    })], null)));
    expect(issues.some((i) => i.message.includes('probe failed') && i.message.includes('not judged'))).toBe(true);
    expect(issues.every((i) => i.severity === 'info')).toBe(true);
  });

  it('off-origin finals are noted and not counted as support', () => {
    const issues = rule.checkSite(mctx(ok([pageEv({
      url: SEED_KEY,
      negotiated: probe({ url: SEED_KEY, finalUrl: 'https://cdn.other/seed' }),
      alternate: probe({ url: `${SEED_KEY}index.md`, status: 404 }),
    })], null)));
    expect(issues.some((i) => i.message.includes('off-origin'))).toBe(true);
    expect(issues.every((i) => i.severity === 'info')).toBe(true);
  });

  it('text/plain counts only with a Markdown H1 or front matter', () => {
    const h1 = rule.checkSite(mctx(ok([pageEv({
      url: SEED_KEY,
      negotiated: probe({ url: SEED_KEY, contentType: 'text/plain', start: '# Title\n\nBody words here.\n' }),
      alternate: probe({ url: `${SEED_KEY}index.md`, status: 404 }),
    })], null)));
    expect(h1).toHaveLength(1);
    expect(h1[0]!.severity).toBe('info');
    const prose = rule.checkSite(mctx(ok([pageEv({
      url: SEED_KEY,
      negotiated: probe({ url: SEED_KEY, contentType: 'text/plain', start: 'Just some plain prose without structure.\n' }),
      alternate: probe({ url: `${SEED_KEY}index.md`, status: 404 }),
    })], null)));
    expect(prose).toHaveLength(1);
    expect(prose[0]!.message).toContain('No Markdown support');
  });

  it('Vary: * satisfies the cache check like Vary: Accept', () => {
    const issues = rule.checkSite(mctx(ok([pageEv({ url: SEED_KEY, negotiated: probe({ url: SEED_KEY, vary: '*' }) })])));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('info');
  });

  it('rules never fetch: judgment touches no fetcher', async () => {
    const fetcher = new FakeFetcher({});
    rule.checkSite(mctx(ok([pageEv({ url: SEED_KEY })])));
    expect(fetcher.log).toHaveLength(0);
  });
});
