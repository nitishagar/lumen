/**
 * F58 pre-PR coordinator review (review1) regressions:
 * baseline redirect resolution/cap, honest offsite redirects, URL/price
 * message budgeting (finding first, caveat last), fixHint advice, and
 * structured siteIssues rendering.
 */
import { describe, expect, it } from 'vitest';
import { RateLimiter } from './crawl/rate-limiter.js';
import {
  BOT_WALL_CAVEAT,
  BOT_WALL_NO_PROBE_CAVEAT,
  BOT_WALL_TARGET_NOT_PROBED_CAVEAT,
  collectBotWallEvidence,
} from './bot-wall-evidence.js';
import type { BotWallSamplePage, CollectBotWallOptions } from './bot-wall-evidence.js';
import { runSiteAudit } from './run.js';
import { makeTestDeps } from './testing/deps.js';
import { FakeFetcher } from './testing/fake-fetcher.js';
import type { FakeRoute } from './testing/fake-fetcher.js';

const ORIGIN = 'https://example.com';
const SEED = new URL(ORIGIN);
const SEED_KEY = `${ORIGIN}/`;
const ALLOW_ALL = 'User-agent: *\nAllow: /\n';
const HTML = '<!doctype html><html lang="en"><head><title>Example page title</title></head><body><p>hi</p></body></html>';
const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');

const pages = (...urls: string[]): BotWallSamplePage[] => urls.map((url) => ({ url, status: 200 as const }));

const collect = (
  inputPages: readonly BotWallSamplePage[],
  routes: Record<string, FakeRoute | readonly FakeRoute[]>,
  opts?: Partial<CollectBotWallOptions>,
) => {
  const fetcher = new FakeFetcher(routes);
  const deps = makeTestDeps(fetcher);
  const warnings: string[] = [];
  const promise = collectBotWallEvidence({
    seed: SEED,
    pages: inputPages,
    tokens: undefined,
    deps,
    limiter: new RateLimiter(deps, 0),
    signal: undefined,
    stop: 'completed',
    onWarning: (code: string) => warnings.push(code),
    ...opts,
  });
  return { fetcher, warnings, promise };
};

describe('review1: baseline redirect resolution and the 54-request cap', () => {
  it('resolves a same-host baseline redirect then probes tokens against the resolved URL', async () => {
    const { fetcher, promise } = collect(pages(SEED_KEY), {
      [SEED_KEY]: { status: 301, headers: { location: '/en/' }, body: '' },
      [`${ORIGIN}/en/`]: [
        { whenProbe: 'GPTBot', status: 403, contentType: 'text/html', body: 'walled' },
        { status: 200, contentType: 'text/html', body: HTML },
      ],
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
    }, { tokens: ['GPTBot'] });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(ev.targets).toContain(`${ORIGIN}/en/`);
    expect(ev.targets).not.toContain(SEED_KEY);
    expect(ev.baselines.find((b) => b.url === `${ORIGIN}/en/`)?.status).toBe(200);
    const tokenRow = ev.rows.find((r) => r.token === 'GPTBot' && r.url === `${ORIGIN}/en/`)!;
    expect(tokenRow.status).toBe(403);
    expect(fetcher.log.some((c) => c.url === SEED_KEY)).toBe(true);
  });

  it('resolves an allowed http->https + apex->www baseline redirect', async () => {
    const httpSeed = new URL('http://example.com/');
    const httpKey = 'http://example.com/';
    const { fetcher, promise } = collect(pages(httpKey), {
      [httpKey]: { status: 301, headers: { location: 'https://www.example.com/' }, body: '' },
      'https://www.example.com/': [
        { whenProbe: 'GPTBot', status: 403, contentType: 'text/html', body: 'walled' },
        { status: 200, contentType: 'text/html', body: HTML },
      ],
      'http://example.com/robots.txt': { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      'http://example.com/llms.txt': { status: 404, body: '' },
    }, { seed: httpSeed, tokens: ['GPTBot'] });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(ev.rows.find((r) => r.token === 'GPTBot' && r.url === 'https://www.example.com/')?.status).toBe(403);
    expect(fetcher.log.some((c) => c.url === 'https://www.example.com/')).toBe(true);
  });

  it('with a redirect on every target and the default 8 tokens stays within 54 requests and resolves all targets', async () => {
    const input = pages(SEED_KEY, `${ORIGIN}/a`, `${ORIGIN}/b`, `${ORIGIN}/c`, `${ORIGIN}/d`);
    const originalTargets = [SEED_KEY, `${ORIGIN}/robots.txt`, `${ORIGIN}/llms.txt`, `${ORIGIN}/a`, `${ORIGIN}/b`];
    const routes: Record<string, FakeRoute | readonly FakeRoute[]> = {};
    originalTargets.forEach((target, i) => {
      routes[target] = { status: 301, headers: { location: `/resolved-${i}` }, body: '' };
      routes[`${ORIGIN}/resolved-${i}`] = { status: 200, contentType: 'text/plain', body: ALLOW_ALL };
    });
    const { fetcher, promise } = collect(input, routes);
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(fetcher.log.length).toBeLessThanOrEqual(54);
    expect(fetcher.log.length).toBe(50); // 5 targets: 5 redirects + 5 baselines + 40 token probes
    expect(ev.targets).toHaveLength(5);
    expect(ev.rows.filter((r) => r.skipped === undefined)).toHaveLength(40);
  });

  it('multi-hop redirects on every target never exceed 54 and leave trailing rows visibly skipped:cap', async () => {
    const input = pages(SEED_KEY, `${ORIGIN}/a`, `${ORIGIN}/b`, `${ORIGIN}/c`, `${ORIGIN}/d`);
    const originalTargets = [SEED_KEY, `${ORIGIN}/robots.txt`, `${ORIGIN}/llms.txt`, `${ORIGIN}/a`, `${ORIGIN}/b`];
    const routes: Record<string, FakeRoute | readonly FakeRoute[]> = {};
    originalTargets.forEach((target, i) => {
      routes[target] = { status: 302, headers: { location: `/t-${i}-1` }, body: '' };
      routes[`${ORIGIN}/t-${i}-1`] = { status: 302, headers: { location: `/t-${i}-2` }, body: '' };
      routes[`${ORIGIN}/t-${i}-2`] = { status: 302, headers: { location: `/t-${i}-3` }, body: '' };
      routes[`${ORIGIN}/t-${i}-3`] = { status: 200, contentType: 'text/plain', body: ALLOW_ALL };
    });
    const sixteen = ['GPTBot', ...Array.from({ length: 15 }, (_, i) => `ExtraBot${'x'.repeat(i + 1)}`)];
    const { fetcher, promise } = collect(input, routes, { tokens: sixteen });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(fetcher.log.length).toBeLessThanOrEqual(54);
    expect(fetcher.log.length).toBe(54);
    expect([...ev.baselines, ...ev.rows].some((r) => r.skipped === 'cap')).toBe(true);
  });

  it('an offsite baseline redirect is recorded honestly as not probed and the offsite host is never fetched', async () => {
    const fetcher = new FakeFetcher({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
      [SEED_KEY]: [
        { status: 200, contentType: 'text/html', body: HTML },
        { status: 301, headers: { location: 'https://elsewhere.example.com/en-us/landing/page' }, body: '' },
      ],
    });
    const report = await runSiteAudit(new URL(SEED_KEY), { probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
    const notice = issues.find((i) => i.message.includes('redirects elsewhere'))!;
    expect(notice).toBeDefined();
    expect(notice.message).toContain('was not probed');
    expect(notice.message.length).toBeLessThanOrEqual(300);
    expect(notice.message.endsWith(BOT_WALL_TARGET_NOT_PROBED_CAVEAT)).toBe(true);
    expect(notice.message).not.toContain(BOT_WALL_CAVEAT);
    expect(notice.message).not.toContain(BOT_WALL_NO_PROBE_CAVEAT);
    expect(fetcher.log.some((c) => c.url.startsWith('https://elsewhere.example.com/'))).toBe(false);
  });

  it('a redirect to a different port on the same hostname is not followed', async () => {
    const { fetcher, promise } = collect(pages(SEED_KEY), {
      [SEED_KEY]: { status: 301, headers: { location: 'https://example.com:8443/' }, body: '' },
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
    }, { tokens: ['GPTBot'] });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(ev.notices?.[0]).toMatchObject({ target: SEED_KEY, reason: 'redirect_elsewhere' });
    expect(fetcher.log.some((c) => c.url.includes(':8443'))).toBe(false);
  });

  it('a same-host seed redirect is followed in runSiteAudit so the /en/ 403 is found and no false baseline-block is reported', async () => {
    const fetcher = new FakeFetcher({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
      [SEED_KEY]: [
        { status: 200, contentType: 'text/html', body: HTML },
        { status: 301, headers: { location: '/en/' }, body: '' },
      ],
      [`${ORIGIN}/en/`]: [
        { whenProbe: 'GPTBot', status: 403, contentType: 'text/html', body: 'walled' },
        { status: 200, contentType: 'text/html', body: HTML },
      ],
    });
    const report = await runSiteAudit(new URL(SEED_KEY), { probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
    const wall = issues.find((i) => i.severity === 'warning')!;
    expect(wall.message).toContain('https://example.com/en/');
    expect(wall.message).toContain('HTTP 403');
    expect(issues.some((i) => i.message.includes("blocks lumen's normal requests as well"))).toBe(false);
  });

  it('baseline redirect hops are limiter-paced: turns equal every hop + baseline + token request', async () => {
    const routes: Record<string, FakeRoute | readonly FakeRoute[]> = {
      [SEED_KEY]: { status: 301, headers: { location: '/en/' }, body: '' },
      [`${ORIGIN}/en/`]: [
        { whenProbe: 'GPTBot', status: 403, contentType: 'text/html', body: 'walled' },
        { status: 200, contentType: 'text/html', body: HTML },
      ],
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
    };
    const fetcher = new FakeFetcher(routes);
    const deps = makeTestDeps(fetcher);
    let turns = 0;
    const limiter = { waitForTurn: async () => { turns += 1; } } as unknown as RateLimiter;
    const ev = await collectBotWallEvidence({
      seed: SEED,
      pages: pages(SEED_KEY),
      tokens: ['GPTBot'],
      deps,
      limiter,
      signal: undefined,
      stop: 'completed',
      onWarning: () => {},
    });
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(fetcher.log).toHaveLength(7); // seed hop + resolved baseline + token + robots(2) + llms(2)
    expect(turns).toBe(7);
  });

  it('rejects https->http downgrade and non-http redirect schemes without fetching the rejected target', async () => {
    for (const location of ['http://example.com/', 'ftp://example.com/']) {
      const { fetcher, promise } = collect(pages(SEED_KEY), {
        [SEED_KEY]: { status: 302, headers: { location }, body: '' },
        [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
        [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
      }, { tokens: ['GPTBot'] });
      const ev = await promise;
      expect(ev.status).toBe('ok');
      if (ev.status !== 'ok') return;
      expect(ev.notices?.[0]).toMatchObject({ target: SEED_KEY, reason: 'redirect_elsewhere', location });
      expect(fetcher.log.some((c) => c.url === location)).toBe(false);
      expect(fetcher.log.filter((c) => c.url === SEED_KEY)).toHaveLength(1);
    }
  });

  it('deduplicates two original targets resolving to the same URL without double-probing it', async () => {
    const { fetcher, promise } = collect(pages(SEED_KEY, `${ORIGIN}/a`), {
      [SEED_KEY]: { status: 301, headers: { location: '/en/' }, body: '' },
      [`${ORIGIN}/a`]: { status: 301, headers: { location: '/en/' }, body: '' },
      [`${ORIGIN}/en/`]: [
        { whenProbe: 'GPTBot', status: 403, contentType: 'text/html', body: 'walled' },
        { status: 200, contentType: 'text/html', body: HTML },
      ],
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
    }, { tokens: ['GPTBot'] });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(ev.targets.filter((u) => u === `${ORIGIN}/en/`)).toHaveLength(1);
    expect(ev.targets).toHaveLength(3); // /en/ + robots.txt + llms.txt
    expect(fetcher.log.filter((c) => c.url === `${ORIGIN}/en/` && c.init?.probeToken === 'GPTBot')).toHaveLength(1);
    expect(ev.rows.filter((r) => r.url === `${ORIGIN}/en/`)).toHaveLength(1);
  });

  it('a 4-hop baseline redirect chain exceeds the hop cap and is reported as not probed', async () => {
    const routes: Record<string, FakeRoute | readonly FakeRoute[]> = {
      [SEED_KEY]: { status: 302, headers: { location: '/h1' }, body: '' },
      [`${ORIGIN}/h1`]: { status: 302, headers: { location: '/h2' }, body: '' },
      [`${ORIGIN}/h2`]: { status: 302, headers: { location: '/h3' }, body: '' },
      [`${ORIGIN}/h3`]: { status: 302, headers: { location: '/h4' }, body: '' },
      [`${ORIGIN}/h4`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
    };
    const fetcher = new FakeFetcher(routes);
    const report = await runSiteAudit(new URL(SEED_KEY), { probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
    const notice = issues.find((i) => (i.evidence.details as { signal?: string } | undefined)?.signal === 'redirect-unprobed')!;
    expect(notice.evidence.details).toMatchObject({ reason: 'redirect_hop_cap' });
    expect(notice.message).toContain('was not probed');
    expect(notice.message.endsWith(BOT_WALL_TARGET_NOT_PROBED_CAVEAT)).toBe(true);
    expect(fetcher.log.some((c) => c.url.endsWith('/h4'))).toBe(false);
  });

  it('a baseline redirect loop is reported honestly as not probed', async () => {
    const routes: Record<string, FakeRoute | readonly FakeRoute[]> = {
      [SEED_KEY]: { status: 302, headers: { location: '/a' }, body: '' },
      [`${ORIGIN}/a`]: { status: 302, headers: { location: '/' }, body: '' },
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
    };
    const fetcher = new FakeFetcher(routes);
    const report = await runSiteAudit(new URL(SEED_KEY), { probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
    const notice = issues.find((i) => (i.evidence.details as { signal?: string } | undefined)?.signal === 'redirect-unprobed')!;
    expect(notice.evidence.details).toMatchObject({ reason: 'redirect_loop' });
    expect(notice.message).toContain('was not probed');
    expect(notice.message.endsWith(BOT_WALL_TARGET_NOT_PROBED_CAVEAT)).toBe(true);
    expect(fetcher.log.filter((c) => c.url === `${ORIGIN}/a`).length).toBeLessThanOrEqual(1);
  });

  it('judges robots for the resolved probe URL: disallowed /en/ suppresses the wall warning and table says blocks', async () => {
    const robots = 'User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nDisallow: /en/\n';
    const fetcher = new FakeFetcher({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: robots },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
      [SEED_KEY]: [
        { status: 200, contentType: 'text/html', body: HTML },
        { status: 301, headers: { location: '/en/' }, body: '' },
      ],
      [`${ORIGIN}/en/`]: [
        { whenProbe: 'GPTBot', status: 403, contentType: 'text/html', body: 'walled' },
        { status: 200, contentType: 'text/html', body: HTML },
      ],
    });
    const report = await runSiteAudit(new URL(SEED_KEY), { probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
    expect(issues.some((i) => i.severity === 'warning' && i.message.includes('robots allows'))).toBe(false);
    const summary = issues.find((i) => Array.isArray((i.evidence.details as { tableRows?: unknown } | undefined)?.tableRows))!;
    const rows = (summary.evidence.details as { tableRows: { token: string; url: string; robots: string }[] }).tableRows;
    const row = rows.find((r) => r.token === 'GPTBot' && r.url === `${ORIGIN}/en/`)!;
    expect(row.robots).toBe('blocks');
  });

});

describe('review1: price/URL message budgeting', () => {
  const longUrl = `${ORIGIN}/${'a'.repeat(230)}`; // 250 chars
  const assetA = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
  const assetB = '0x209693Bc6afc0C5328bA36FaF03C514EF312287C';

  it('keeps finding first and caveat last inside 300 chars with a 250-char URL and several x402 offers', async () => {
    const payload = {
      x402Version: 2,
      accepts: [
        { scheme: 'exact', network: 'eip155:84532', amount: '10000', asset: assetA, payTo: assetB, maxTimeoutSeconds: 60 },
        { scheme: 'upto', network: 'eip155:84532', amount: '2000', asset: assetB, payTo: assetA, maxTimeoutSeconds: 120 },
      ],
    };
    const fetcher = new FakeFetcher({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
      [longUrl]: [
        { whenProbe: 'GPTBot', status: 402, headers: { 'payment-required': b64(JSON.stringify(payload)) }, contentType: 'text/plain', body: 'pay' },
        { status: 200, contentType: 'text/html', body: HTML },
      ],
    });
    const report = await runSiteAudit(new URL(longUrl), { probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
    const info = issues.find((i) => i.severity === 'info' && i.message.includes('402'))!;
    expect(info.message.length).toBeLessThanOrEqual(300);
    expect(info.message.endsWith(BOT_WALL_CAVEAT)).toBe(true);
    expect(info.message).toContain('402');
    expect(info.message).toContain('amount 10000');
    expect(info.message).not.toMatch(/amount 10(?!0)/);
    expect(info.message).toContain(assetA);
    expect(info.message).toContain('eip155:84532');
    expect(info.message).toContain('…');
    expect(info.message).toContain('more offer');
    expect(info.message).not.toContain('payTo');
    expect(info.message).not.toContain('maxTimeoutSeconds');

    const summary = issues.find((i) => Array.isArray((i.evidence.details as { rows?: unknown } | undefined)?.rows))!;
    const row = (summary.evidence.details as {
      rows: { url: string; token: string; payment?: { x402?: { payTo?: string; maxTimeoutSeconds?: number }; x402Summaries?: string[] } }[];
    }).rows.find((r) => r.url === longUrl && r.token === 'GPTBot')!;
    expect(row.url).toBe(longUrl); // full URL survives in details
    expect(row.payment?.x402?.payTo).toBe(assetB);
    expect(row.payment?.x402?.maxTimeoutSeconds).toBe(60);
    expect(row.payment?.x402Summaries).toHaveLength(2);
    expect(row.payment?.x402Summaries?.[1]).toContain('asset 0x209693');
    const json = JSON.stringify(report);
    expect(json).toContain(assetB);
    expect(json).toContain('amount 2000');
  });

  it('the long-URL wall finding shortens the URL in the middle while both finding and caveat survive', async () => {
    const fetcher = new FakeFetcher({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
      [longUrl]: [
        { whenProbe: 'GPTBot', status: 403, contentType: 'text/html', body: 'walled' },
        { status: 200, contentType: 'text/html', body: HTML },
      ],
    });
    const report = await runSiteAudit(new URL(longUrl), { probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
    const wall = issues.find((i) => i.severity === 'warning')!;
    expect(wall.message.length).toBeLessThanOrEqual(300);
    expect(wall.message).toContain('HTTP 403');
    expect(wall.message.endsWith(BOT_WALL_CAVEAT)).toBe(true);
    expect(wall.message).toContain('…');
    expect(wall.message).not.toContain(longUrl);
  });
});


describe('review1b: payment message fit, offsite notice wording, zero-probe caveat', () => {
  const longUrl = `${ORIGIN}/${'a'.repeat(230)}`;
  const assetA = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
  const assetB = '0x209693Bc6afc0C5328bA36FaF03C514EF312287C';
  const payload = {
    x402Version: 2,
    accepts: [
      { scheme: 'exact', network: 'eip155:84532', amount: '10000', asset: assetA, payTo: assetB, maxTimeoutSeconds: 60 },
      { scheme: 'upto', network: 'eip155:84532', amount: '2000', asset: assetB, payTo: assetA, maxTimeoutSeconds: 120 },
    ],
  };

  it('the llms.txt paywalled warning budgets payment text without payTo/timeout truncation', async () => {
    const fetcher = new FakeFetcher({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: [
        {
          whenProbe: 'GPTBot',
          status: 402,
          headers: { 'crawler-price': 'USD 0.01', 'payment-required': b64(JSON.stringify(payload)) },
          contentType: 'text/plain',
          body: 'pay',
        },
        { status: 404, body: '' },
      ],
      [SEED_KEY]: { status: 200, contentType: 'text/html', body: HTML },
    });
    const report = await runSiteAudit(new URL(SEED_KEY), { probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
    const warn = issues.find((i) => i.severity === 'warning' && i.message.includes('paywalled'))!;
    expect(warn).toBeDefined();
    expect(warn.message.length).toBeLessThanOrEqual(300);
    expect(warn.message.endsWith(BOT_WALL_CAVEAT)).toBe(true);
    expect(warn.message).toContain('amount 10000');
    expect(warn.message).toContain(assetA);
    expect(warn.message).toContain('eip155:84532');
    expect(warn.message).not.toContain('payTo');
    expect(warn.message).not.toContain('maxTimeoutSeconds');
    expect(warn.fixHint).not.toContain('Caveat:');
  });

  it('a long-URL 402 with both crawler-price and several offers keeps a complete first offer for a long token name', async () => {
    const fetcher = new FakeFetcher({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
      [longUrl]: [
        {
          whenProbe: 'Perplexity-User',
          status: 402,
          headers: { 'crawler-price': 'USD 0.01', 'payment-required': b64(JSON.stringify(payload)) },
          contentType: 'text/plain',
          body: 'pay',
        },
        { status: 200, contentType: 'text/html', body: HTML },
      ],
    });
    const report = await runSiteAudit(new URL(longUrl), { probeAgents: { tokens: ['Perplexity-User'] } }, makeTestDeps(fetcher));
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
    const info = issues.find((i) => i.severity === 'info' && i.message.includes('402'))!;
    expect(info.message.length).toBeLessThanOrEqual(300);
    expect(info.message.endsWith(BOT_WALL_CAVEAT)).toBe(true);
    expect(info.message).toContain('amount 10000');
    expect(info.message).toContain(assetA);
    expect(info.message).toContain('eip155:84532');
    expect(info.message).toContain('exact');
    expect(info.message).not.toContain('payTo');
    expect(info.message).not.toContain('maxTimeoutSeconds');
  });

  it('a long offsite redirect notice keeps "was not probed" inside the message budget', async () => {
    const fetcher = new FakeFetcher({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
      [SEED_KEY]: [
        { status: 200, contentType: 'text/html', body: HTML },
        { status: 301, headers: { location: 'https://elsewhere.example.com/en-us/landing/page/that-is-quite-long/indeed' }, body: '' },
      ],
    });
    const report = await runSiteAudit(new URL(SEED_KEY), { probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
    const notice = issues.find((i) => i.message.includes('redirects elsewhere'))!;
    expect(notice.message.length).toBeLessThanOrEqual(300);
    expect(notice.message).toContain('redirects elsewhere');
    expect(notice.message).toContain('was not probed');
    expect(notice.message.endsWith(BOT_WALL_TARGET_NOT_PROBED_CAVEAT)).toBe(true);
    expect(notice.message).not.toContain(BOT_WALL_CAVEAT);
    expect(notice.message).not.toContain(BOT_WALL_NO_PROBE_CAVEAT);
  });

  it('when every baseline redirect is offsite (zero token probes) the summary caveat says no probe was sent', async () => {
    const fetcher = new FakeFetcher({
      [`${ORIGIN}/robots.txt`]: [
        { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
        { status: 301, headers: { location: 'https://other.example/robots.txt' }, body: '' },
      ],
      [`${ORIGIN}/llms.txt`]: [
        { status: 404, body: '' },
        { status: 301, headers: { location: 'https://other.example/llms.txt' }, body: '' },
      ],
      [SEED_KEY]: [
        { status: 200, contentType: 'text/html', body: HTML },
        { status: 301, headers: { location: 'https://other.example/' }, body: '' },
      ],
    });
    const report = await runSiteAudit(new URL(SEED_KEY), { probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
    const summary = issues.find((i) => Array.isArray((i.evidence.details as { rows?: unknown } | undefined)?.rows))!;
    expect(summary.message).toContain(BOT_WALL_NO_PROBE_CAVEAT);
    expect(summary.message).not.toContain(BOT_WALL_CAVEAT);
    expect((summary.evidence.details as { caveat?: string }).caveat).toBe(BOT_WALL_NO_PROBE_CAVEAT);
  });
});
