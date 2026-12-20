/**
 * #58 stage 4 phase 1: probe evidence collection. Direct collector tests
 * plus runSiteAudit wiring tests (probe gating, log partition).
 */
import { describe, expect, it, vi } from 'vitest';
import { TimeoutError, createFetcher } from '@lumen-seo/core';
import type { Fetcher } from '@lumen-seo/core';
import { RateLimiter } from './crawl/rate-limiter.js';
import {
  BOT_WALL_CAVEAT,
  DEFAULT_PROBE_TOKENS,
  PROBE_REQUEST_CAP,
  collectBotWallEvidence,
  pickTemplatePages,
} from './bot-wall-evidence.js';
import type { BotWallSamplePage, CollectBotWallOptions } from './bot-wall-evidence.js';
import { AI_USER_AGENTS } from './data/ai-user-agents.js';
import { runSiteAudit } from './run.js';
import { makeTestDeps } from './testing/deps.js';
import { FakeFetcher } from './testing/fake-fetcher.js';
import type { FakeRoute } from './testing/fake-fetcher.js';

const ORIGIN = 'https://example.com';
const SEED = new URL(ORIGIN);
const SEED_KEY = `${ORIGIN}/`;

const pages = (...urls: string[]): BotWallSamplePage[] =>
  urls.map((url) => ({ url, status: 200 as const }));

const collect = (
  inputPages: readonly BotWallSamplePage[],
  routes: Record<string, FakeRoute | readonly FakeRoute[]>,
  opts?: Partial<CollectBotWallOptions> & { time?: { value: number } },
) => {
  const fetcher = new FakeFetcher(routes);
  const deps = makeTestDeps(fetcher, opts?.time === undefined ? {} : { time: opts.time });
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
  return { fetcher, deps, warnings, promise };
};

const htmlRoute = (body: string): FakeRoute => ({ status: 200, contentType: 'text/html', body });

describe('pickTemplatePages', () => {
  it('takes ≤3 distinct-first-segment 200 pages in URL order, never the seed', () => {
    const got = pickTemplatePages(
      pages(`${ORIGIN}/`, `${ORIGIN}/b/2`, `${ORIGIN}/a/1`, `${ORIGIN}/a/9`, `${ORIGIN}/b/1`, `${ORIGIN}/c`),
      SEED_KEY,
    );
    expect(got).toEqual([`${ORIGIN}/a/1`, `${ORIGIN}/b/1`, `${ORIGIN}/c`]);
  });

  it('skips non-200 pages', () => {
    const got = pickTemplatePages(
      [
        { url: SEED_KEY, status: 200 },
        { url: `${ORIGIN}/gone`, status: 404 },
        { url: `${ORIGIN}/ok`, status: 200 },
      ],
      SEED_KEY,
    );
    expect(got).toEqual([`${ORIGIN}/ok`]);
  });
});

describe('DEFAULT_PROBE_TOKENS', () => {
  it('is the 8 issue-named tokens, all present in the #55 data file', () => {
    expect([...DEFAULT_PROBE_TOKENS]).toEqual([
      'GPTBot',
      'OAI-SearchBot',
      'ChatGPT-User',
      'ClaudeBot',
      'Claude-User',
      'PerplexityBot',
      'Perplexity-User',
      'Google-Agent',
    ]);
    const known = new Set(AI_USER_AGENTS.entries.map((e) => e.token));
    for (const t of DEFAULT_PROBE_TOKENS) expect(known.has(t), t).toBe(true);
  });
});

describe('collectBotWallEvidence targets and tokens (I4/I13)', () => {
  it('targets are the seed, /robots.txt, /llms.txt plus ≤2 template pages (review1 hop headroom)', async () => {
    const { promise } = collect(pages(SEED_KEY, `${ORIGIN}/a`, `${ORIGIN}/b`, `${ORIGIN}/c`, `${ORIGIN}/d`), {
      [SEED_KEY]: htmlRoute('seed'),
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: 'User-agent: *\nAllow: /\n' },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
      [`${ORIGIN}/a`]: htmlRoute('a'),
      [`${ORIGIN}/b`]: htmlRoute('b'),
      [`${ORIGIN}/c`]: htmlRoute('c'),
      [`${ORIGIN}/d`]: htmlRoute('d'),
    }, { tokens: ['GPTBot'] });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(ev.targets).toEqual([
      SEED_KEY,
      `${ORIGIN}/robots.txt`,
      `${ORIGIN}/llms.txt`,
      `${ORIGIN}/a`,
      `${ORIGIN}/b`,
    ]);
    expect(ev.tokens).toEqual([{ token: 'GPTBot', known: true }]);
    expect(ev.caveat).toBe(BOT_WALL_CAVEAT);
  });

  it('8 default tokens × 5 targets costs 45 requests (no truncation; 9 requests left for redirect hops)', async () => {
    const { fetcher, warnings, promise } = collect(pages(SEED_KEY, `${ORIGIN}/a`, `${ORIGIN}/b`, `${ORIGIN}/c`), {
      [SEED_KEY]: htmlRoute('seed'),
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: 'x' },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
      [`${ORIGIN}/a`]: htmlRoute('a'),
      [`${ORIGIN}/b`]: htmlRoute('b'),
      [`${ORIGIN}/c`]: htmlRoute('c'),
    });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    expect(fetcher.log).toHaveLength(45);
    expect(warnings).toEqual([]);
    expect(PROBE_REQUEST_CAP).toBe(54);
  });

  it('a 20-token list truncates to the cap with a warning', async () => {
    const tokens = [...DEFAULT_PROBE_TOKENS, ...Array.from({ length: 12 }, (_, i) => `ExtraBot${'x'.repeat(i + 1)}`)];
    const { fetcher, warnings, promise } = collect(pages(SEED_KEY, `${ORIGIN}/a`, `${ORIGIN}/b`, `${ORIGIN}/c`), {
      [SEED_KEY]: htmlRoute('seed'),
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: 'x' },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
      [`${ORIGIN}/a`]: htmlRoute('a'),
      [`${ORIGIN}/b`]: htmlRoute('b'),
      [`${ORIGIN}/c`]: htmlRoute('c'),
    }, { tokens });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(ev.tokens).toHaveLength(9);
    expect(fetcher.log.length).toBeLessThanOrEqual(54);
    expect(warnings).toEqual(['bot_wall_probe_truncated:11']);
  });

  it('duplicates dedupe in order; unknown-but-valid tokens are allowed with known:false', async () => {
    const { promise } = collect(pages(SEED_KEY), {
      [SEED_KEY]: htmlRoute('seed'),
      [`${ORIGIN}/robots.txt`]: { status: 404, body: '' },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
    }, { tokens: ['GPTBot', 'MysteryBot', 'GPTBot'] });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(ev.tokens).toEqual([
      { token: 'GPTBot', known: true },
      { token: 'MysteryBot', known: false },
    ]);
    expect(ev.rows.every((r) => (r.token === 'MysteryBot' ? r.known === false : r.known === true))).toBe(true);
  });

  it('an empty token list yields not_checked/no_tokens with zero requests', async () => {
    const { fetcher, promise } = collect(pages(SEED_KEY), {}, { tokens: [] });
    const ev = await promise;
    expect(ev).toMatchObject({ status: 'not_checked', reason: 'no_tokens' });
    expect(fetcher.log).toHaveLength(0);
  });
});

describe('collectBotWallEvidence isolation and bounds (I4/I6/I12)', () => {
  it('a hung token costs one attempt; the row records the error and others survive', async () => {
    const err = new TimeoutError('https://example.com/', 5000, 'audit');
    const { fetcher, promise } = collect(pages(SEED_KEY), {
      [SEED_KEY]: [{ whenProbe: 'GPTBot', throw: err }, htmlRoute('seed')],
      [`${ORIGIN}/robots.txt`]: htmlRoute('robots'),
      [`${ORIGIN}/llms.txt`]: htmlRoute('llms'),
    }, {
      tokens: ['GPTBot'],
    });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(ev.rows.find((r) => r.url === SEED_KEY)).toMatchObject({ status: null, error: 'TimeoutError' });
    expect(ev.rows.filter((r) => r.status === 200).length).toBeGreaterThan(0);
    expect(fetcher.log.filter((c) => c.url === SEED_KEY)).toHaveLength(2); // baseline + one probe attempt
  });

  it('three consecutive 429s skip the remaining rows of that host', async () => {
    const r429: FakeRoute = { status: 429, contentType: 'text/html', body: 'slow down', passStatus: true };
    const { fetcher, promise } = collect(pages(SEED_KEY, `${ORIGIN}/a`), {
      [SEED_KEY]: r429,
      [`${ORIGIN}/robots.txt`]: r429,
      [`${ORIGIN}/llms.txt`]: r429,
      [`${ORIGIN}/a`]: r429,
    }, { tokens: ['GPTBot'] });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    const all = [...ev.baselines, ...ev.rows];
    const executed = all.filter((r) => r.skipped === undefined);
    const skipped = all.filter((r) => r.skipped !== undefined);
    expect(executed).toHaveLength(3);
    expect(executed.every((r) => r.status === 429)).toBe(true);
    expect(skipped.length).toBeGreaterThan(0);
    expect(skipped.every((r) => r.status === null && r.skipped === 'rate_limited')).toBe(true);
    expect(fetcher.log).toHaveLength(3);
  });

  it('the 429 streak resets on a non-429 response', async () => {
    const r429: FakeRoute = { status: 429, contentType: 'text/html', body: 'slow', passStatus: true };
    const { promise } = collect(pages(SEED_KEY), {
      // Request order per target: baseline, then tokens. Seed target serves
      // 429,429,200,429,429 across its 5 requests: never 3 consecutive.
      [SEED_KEY]: [r429, r429, htmlRoute('recovered'), r429, r429],
      [`${ORIGIN}/robots.txt`]: htmlRoute('robots'),
      [`${ORIGIN}/llms.txt`]: htmlRoute('llms'),
    }, { tokens: ['T1', 'T2', 'T3', 'T4'] });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    const seedRows = [...ev.baselines, ...ev.rows].filter((r) => r.url === SEED_KEY);
    expect(seedRows.map((r) => r.status)).toEqual([429, 429, 200, 429, 429]);
    expect(seedRows.every((r) => r.skipped === undefined)).toBe(true);
  });

  it('a reached phase deadline marks the remaining rows skipped:deadline', async () => {
    // now() jumps 24 s per collector call (top check + post-wait check):
    // start + 2 requests fit, the rest do not.
    let calls = 0;
    const fetcher = new FakeFetcher({
      [SEED_KEY]: htmlRoute('seed'),
      [`${ORIGIN}/robots.txt`]: htmlRoute('robots'),
      [`${ORIGIN}/llms.txt`]: htmlRoute('llms'),
    });
    const deps = makeTestDeps(fetcher);
    const jumpingDeps = { ...deps, now: () => (calls += 1) * 24_000 };
    const promise = collectBotWallEvidence({
      seed: SEED,
      pages: pages(SEED_KEY),
      tokens: ['GPTBot', 'ClaudeBot'],
      deps: jumpingDeps,
      limiter: new RateLimiter(deps, 0),
      signal: undefined,
      stop: 'completed',
      onWarning: () => {},
    });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    const all = [...ev.baselines, ...ev.rows];
    expect(all.filter((r) => r.skipped === undefined).length).toBe(2);
    expect(all.filter((r) => r.skipped === 'deadline').length).toBe(all.length - 2);
    expect(fetcher.log.length).toBe(2);
  });

  it('abort stops the phase mid-flight with not_checked/aborted', async () => {
    const controller = new AbortController();
    const fetcher = new FakeFetcher({
      [SEED_KEY]: htmlRoute('seed'),
      [`${ORIGIN}/robots.txt`]: htmlRoute('robots'),
      [`${ORIGIN}/llms.txt`]: htmlRoute('llms'),
    });
    const deps = makeTestDeps(fetcher);
    const origFetch = fetcher.fetch.bind(fetcher);
    let n = 0;
    fetcher.fetch = (async (url: URL, init?: RequestInit) => {
      n += 1;
      if (n === 2) controller.abort();
      return origFetch(url, init);
    }) as typeof fetcher.fetch;
    const ev = await collectBotWallEvidence({
      seed: SEED,
      pages: pages(SEED_KEY),
      tokens: ['GPTBot'],
      deps,
      limiter: new RateLimiter(deps, 0),
      signal: controller.signal,
      stop: 'completed',
      onWarning: () => {},
    });
    expect(ev).toMatchObject({ status: 'not_checked', reason: 'aborted' });
  });

  it('an aborted crawl yields not_checked without requests; page_budget still probes', async () => {
    const a = collect(pages(SEED_KEY), { [SEED_KEY]: htmlRoute('seed') }, { stop: 'aborted' });
    const aborted = await a.promise;
    expect(aborted).toMatchObject({ status: 'not_checked', reason: 'aborted' });
    expect(a.fetcher.log).toHaveLength(0);
    const b = collect(pages(SEED_KEY), {
      [SEED_KEY]: htmlRoute('seed'),
      [`${ORIGIN}/robots.txt`]: htmlRoute('robots'),
      [`${ORIGIN}/llms.txt`]: htmlRoute('llms'),
    }, { stop: 'page_budget', tokens: ['GPTBot'] });
    expect((await b.promise).status).toBe('ok');
    expect(b.fetcher.log.length).toBeGreaterThan(0);
  });

  it('a limiter failure warns bot_wall_collect_failed and yields not_checked (never a throw)', async () => {
    const fetcher = new FakeFetcher({ [SEED_KEY]: htmlRoute('seed') });
    const deps = makeTestDeps(fetcher);
    const warnings: string[] = [];
    const brokenLimiter = { waitForTurn: async () => { throw new Error('limiter boom'); } } as unknown as RateLimiter;
    const ev = await collectBotWallEvidence({
      seed: SEED,
      pages: pages(SEED_KEY),
      tokens: ['GPTBot'],
      deps,
      limiter: brokenLimiter,
      signal: undefined,
      stop: 'completed',
      onWarning: (code: string) => warnings.push(code),
    });
    expect(ev).toMatchObject({ status: 'not_checked', reason: 'collect_failed' });
    expect(warnings).toEqual(['bot_wall_collect_failed']);
    expect(fetcher.log).toHaveLength(0);
  });

  it('a missing seed yields not_checked/seed_failed with zero requests', async () => {
    const { fetcher, promise } = collect(pages(`${ORIGIN}/a`), {}, { tokens: ['GPTBot'] });
    const ev = await promise;
    expect(ev).toMatchObject({ status: 'not_checked', reason: 'seed_failed' });
    expect(fetcher.log).toHaveLength(0);
  });
});

describe('collectBotWallEvidence row content (I6/I7/I8)', () => {
  const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');

  it('token rows carry challenge, payment, headers subset and size ratio; baselines carry no probeToken', async () => {
    const x402 = { x402Version: 2, accepts: [{ scheme: 'exact', network: 'base', amount: '5', asset: '0xA', payTo: '0xB', maxTimeoutSeconds: 30 }] };
    const { fetcher, promise } = collect(pages(SEED_KEY), {
      [SEED_KEY]: [
        {
          whenProbe: 'GPTBot',
          status: 403,
          contentType: 'text/html',
          headers: { 'cf-mitigated': 'challenge', server: 'cloudflare' },
          body: '<html><head><title>Just a moment...</title></head><body>challenge</body></html>',
        },
        htmlRoute(`<html><body>${'open '.repeat(200)}</body></html>`),
      ],
      [`${ORIGIN}/robots.txt`]: [
        {
          whenProbe: 'GPTBot',
          status: 402,
          contentType: 'text/html',
          headers: { 'crawler-price': 'USD 0.01', 'payment-required': b64(JSON.stringify(x402)) },
          body: 'pay up',
        },
        { status: 200, contentType: 'text/plain', body: 'User-agent: *\nAllow: /\n' },
      ],
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
    }, { tokens: ['GPTBot'] });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    const seedRow = ev.rows.find((r) => r.url === SEED_KEY)!;
    expect(seedRow.challenge).toMatchObject({ vendor: 'cloudflare' });
    expect(seedRow.headers).toMatchObject({ cfMitigated: 'challenge', server: 'cloudflare' });
    expect(seedRow.contentType).toContain('text/html');
    expect(seedRow.sizeRatio).not.toBeNull();
    expect(seedRow.sizeRatio!).toBeLessThan(1);
    expect(seedRow.truncated).toBe(false);
    const payRow = ev.rows.find((r) => r.url === `${ORIGIN}/robots.txt`)!;
    expect(payRow.status).toBe(402);
    expect(payRow.payment?.crawlerPrice).toEqual({ currency: 'USD', amount: '0.01' });
    expect(payRow.payment?.x402).toMatchObject({ ok: true });
    // Baselines re-request with the normal UA: no probeToken on those calls.
    const baselines = fetcher.log.filter((c) => c.init?.probeToken === undefined);
    const probes = fetcher.log.filter((c) => c.init?.probeToken !== undefined);
    expect(baselines.length).toBe(ev.targets.length);
    expect(probes.length).toBe(ev.rows.length);
    expect(new Set(probes.map((c) => c.init?.probeToken))).toEqual(new Set(['GPTBot']));
  });

  it('a 503 row throws nothing; a 10 MB body yields a 64 KB prefix', async () => {
    const { promise } = collect(pages(SEED_KEY), {
      [SEED_KEY]: [
        { whenProbe: 'GPTBot', status: 503, contentType: 'text/html', body: 'try later', passStatus: true },
        htmlRoute('seed'),
      ],
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: 'x' },
      [`${ORIGIN}/llms.txt`]: [
        { whenProbe: 'GPTBot', status: 200, contentType: 'text/html', body: 'z'.repeat(10_000_000) },
        { status: 404, body: '' },
      ],
    }, { tokens: ['GPTBot'] });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(ev.rows.find((r) => r.url === SEED_KEY)).toMatchObject({ status: 503 });
    const big = ev.rows.find((r) => r.url === `${ORIGIN}/llms.txt`)!;
    expect(big.bytes).toBe(65536);
    expect(big.truncated).toBe(true);
  });

  it('sizeRatio is null when both sides truncate at the cap', async () => {
    const { promise } = collect(pages(SEED_KEY), {
      [SEED_KEY]: { status: 200, contentType: 'text/html', body: 'y'.repeat(100_000) },
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: 'x' },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
    }, { tokens: ['GPTBot'] });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    const seedRow = ev.rows.find((r) => r.url === SEED_KEY)!;
    const seedBase = ev.baselines.find((r) => r.url === SEED_KEY)!;
    expect(seedRow.truncated).toBe(true);
    expect(seedBase.truncated).toBe(true);
    expect(seedRow.sizeRatio).toBeNull();
  });
});

describe('probe wiring through runSiteAudit (I1/I3/I11)', () => {
  const routes = (over: Record<string, FakeRoute | readonly FakeRoute[]> = {}): Record<string, FakeRoute | readonly FakeRoute[]> => ({
    [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: 'User-agent: *\nAllow: /\n' },
    [`${ORIGIN}/`]: { status: 200, contentType: 'text/html', body: '<!doctype html><html><head><title>T</title></head><body><p>hi</p></body></html>' },
    ...over,
  });

  it('--only excluding ai-bot-wall spends zero probe requests', async () => {
    const fetcher = new FakeFetcher(routes());
    await runSiteAudit(new URL(ORIGIN), { only: ['title-missing'], probeAgents: {} }, makeTestDeps(fetcher));
    expect(fetcher.log.filter((c) => c.init?.probeToken !== undefined)).toHaveLength(0);
  });

  it('with probeAgents unset, the log carries zero probeToken entries', async () => {
    const fetcher = new FakeFetcher(routes());
    await runSiteAudit(new URL(ORIGIN), {}, makeTestDeps(fetcher));
    expect(fetcher.log.filter((c) => c.init?.probeToken !== undefined)).toHaveLength(0);
  });

  it('with probing on, only collector requests carry probeToken', async () => {
    const fetcher = new FakeFetcher(routes({
      [`${ORIGIN}/`]: [
        { whenProbe: 'GPTBot', status: 403, contentType: 'text/html', body: 'walled' },
        { status: 200, contentType: 'text/html', body: '<!doctype html><html><head><title>T</title></head><body><p>hi</p></body></html>' },
      ],
    }));
    const report = await runSiteAudit(new URL(ORIGIN), { probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const probed = fetcher.log.filter((c) => c.init?.probeToken !== undefined);
    // 3 targets (seed, robots, llms — no template pages crawled) × 1 token.
    expect(probed).toHaveLength(3);
    // Every probeToken request hits a probe target (seed, robots, llms, or a crawled page).
    const pageUrls = new Set(report.pages.map((p) => p.url));
    for (const c of probed) {
      const ok = c.url === SEED_KEY || c.url === `${ORIGIN}/robots.txt` || c.url === `${ORIGIN}/llms.txt` || pageUrls.has(c.url);
      expect(ok, c.url).toBe(true);
    }
  });
});


describe('collectBotWallEvidence gap regressions (cap, fragment, body timeout)', () => {
  it('a seed with a #fragment matches the normalized crawled seed key and probes normally', async () => {
    const { fetcher, promise } = collect(pages(SEED_KEY), {
      [SEED_KEY]: htmlRoute('seed'),
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: 'User-agent: *\nAllow: /\n' },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
    }, { seed: new URL(`${ORIGIN}/#frag`), tokens: ['GPTBot'] });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(ev.targets[0]).toBe(SEED_KEY);
    expect(fetcher.log.some((c) => c.init?.probeToken === 'GPTBot')).toBe(true);
  });

  it('a token-only redirect is observed unfollowed: one transport call per planned request, Location recorded, cap <= 54', async () => {
    let calls = 0;
    let movedRequests = 0;
    const delegate = async (url: URL, init?: RequestInit): Promise<Response> => {
      calls += 1;
      const path = url.pathname;
      if (path === '/moved') {
        movedRequests += 1;
        return new Response('should not be fetched', { status: 200 });
      }
      const ua = new Headers(init?.headers).get('user-agent') ?? '';
      if (ua.includes('probe=')) {
        return new Response('', { status: 302, headers: { location: '/moved' } });
      }
      if (path === '/llms.txt') return new Response('', { status: 404 });
      return new Response('ok', { status: 200 });
    };
    const fetcher = createFetcher({ delegate });
    const deps = makeTestDeps(fetcher);
    let turns = 0;
    const limiter = { waitForTurn: async () => { turns += 1; } } as unknown as RateLimiter;
    const ev = await collectBotWallEvidence({
      seed: SEED,
      pages: pages(SEED_KEY, `${ORIGIN}/a`, `${ORIGIN}/b`, `${ORIGIN}/c`, `${ORIGIN}/d`),
      tokens: undefined,
      deps,
      limiter,
      signal: undefined,
      stop: 'completed',
      onWarning: () => {},
    });
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    expect(calls).toBe(45); // 5 targets × (8 tokens + baseline); tokens never follow /moved
    expect(calls).toBeLessThanOrEqual(54);
    expect(turns).toBe(45);
    expect(movedRequests).toBe(0);
    const seedRow = ev.rows.find((r) => r.url === SEED_KEY)!;
    expect(seedRow.status).toBe(302);
    expect(seedRow.location).toBe('/moved');
  });

  it('the 5 s timeout covers a slow-drip body read and records TimeoutError rows', async () => {
    vi.useFakeTimers();
    try {
      const enc = new TextEncoder();
      const hangingBody = (): Response =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(enc.encode('<html>partial'));
            },
          }),
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      const fetcher: Fetcher = { fetch: async () => hangingBody() };
      const deps = makeTestDeps(fetcher);
      const promise = collectBotWallEvidence({
        seed: SEED,
        pages: pages(SEED_KEY),
        tokens: ['GPTBot'],
        deps,
        limiter: new RateLimiter(deps, 0),
        signal: undefined,
        stop: 'completed',
        onWarning: () => {},
      });
      await vi.advanceTimersByTimeAsync(60_000);
      const ev = await promise;
      expect(ev.status).toBe('ok');
      if (ev.status !== 'ok') return;
      const all = [...ev.baselines, ...ev.rows];
      expect(all.length).toBeGreaterThan(0);
      expect(all.every((r) => r.status === null && r.error === 'TimeoutError')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a slow-drip body cannot hold the phase past its deadline: request timeout is capped by remaining budget', async () => {
    vi.useFakeTimers();
    try {
      const hangingBody = (): Response =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('x'));
            },
          }),
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      const fetcher: Fetcher = { fetch: async () => hangingBody() };
      const base = makeTestDeps(fetcher);
      // startMs=0; loop check and post-limiter check=119_900 (100 ms left);
      // the 100 ms request budget cuts the body read short (deadline skip);
      // the next loop check=120_100 -> the rest are deadline-skipped.
      let nowCalls = 0;
      const deps = {
        ...base,
        now: () => {
          nowCalls += 1;
          if (nowCalls === 1) return 0;
          if (nowCalls <= 3) return 119_900;
          return 120_100;
        },
      };
      const limiter = { waitForTurn: async () => {} } as unknown as RateLimiter;
      const promise = collectBotWallEvidence({
        seed: SEED,
        pages: pages(SEED_KEY),
        tokens: ['GPTBot'],
        deps,
        limiter,
        signal: undefined,
        stop: 'completed',
        onWarning: () => {},
      });
      await vi.advanceTimersByTimeAsync(250);
      const ev = await promise;
      expect(ev.status).toBe('ok');
      if (ev.status !== 'ok') return;
      const all = [...ev.baselines, ...ev.rows];
      expect(all.every((r) => r.skipped === 'deadline')).toBe(true); // budget-cut slow body is not a timeout/wall claim
    } finally {
      vi.useRealTimers();
    }
  });

  it('a limiter wait that crosses the phase deadline starts no request and marks all rows deadline', async () => {
    let clock = 0;
    let seenDeadline: number | undefined;
    const fetcher: Fetcher = {
      fetch: async () => {
        throw new Error('should not fetch past deadline');
      },
    };
    const base = makeTestDeps(fetcher);
    const deps = { ...base, now: () => clock };
    const limiter = {
      waitForTurn: async (_host: string, _signal?: AbortSignal, deadlineMs?: number) => {
        seenDeadline = deadlineMs;
        clock = 125_000;
      },
    } as unknown as RateLimiter;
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
    expect(seenDeadline).toBe(120_000);
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    const all = [...ev.baselines, ...ev.rows];
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((r) => r.skipped === 'deadline')).toBe(true);
  });
});

describe('probe wiring with seed fragments through runSiteAudit', () => {
  it('a seed URL with #frag probes and never reports seed_failed', async () => {
    const fetcher = new FakeFetcher({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: 'User-agent: *\nAllow: /\n' },
      [`${ORIGIN}/`]: [
        { whenProbe: 'GPTBot', status: 403, contentType: 'text/html', body: 'walled' },
        { status: 200, contentType: 'text/html', body: '<!doctype html><html><head><title>T</title></head><body><p>hi</p></body></html>' },
      ],
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
    });
    const report = await runSiteAudit(new URL(`${ORIGIN}/#frag`), { probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const msgs = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall').map((i) => i.message);
    expect(msgs.some((m) => m.includes('seed page was not crawled'))).toBe(false);
    expect(fetcher.log.some((c) => c.init?.probeToken === 'GPTBot')).toBe(true);
  });
});


describe('collectBotWallEvidence F58 edge records', () => {
  it('a non-3xx response Location header is not stored as a redirect location', async () => {
    const { promise } = collect(pages(SEED_KEY), {
      [SEED_KEY]: { status: 200, contentType: 'text/html', headers: { location: '/elsewhere' }, body: 'ok' },
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: 'x' },
      [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
    }, { tokens: ['GPTBot'] });
    const ev = await promise;
    expect(ev.status).toBe('ok');
    if (ev.status !== 'ok') return;
    const seedRow = ev.rows.find((r) => r.url === SEED_KEY)!;
    expect(seedRow.location).toBeUndefined();
  });
});
