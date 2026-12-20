/**
 * #58 coordinator review2 regressions: normal-crawl 429/5xx challenges,
 * long malformed crawler-price wording, planned/skipped target summary,
 * and details.table Markdown neutralisation.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createFetcher } from '@lumen-seo/core';
import { runSiteAudit } from './run.js';
import { fetchPage } from './crawl/fetch-page.js';
import { aiBotWall } from './rules/ai-bot-wall.js';
import { BOT_WALL_CAVEAT } from './bot-wall-evidence.js';
import { resolveAuditConfig } from './config.js';
import { makeTestDeps } from './testing/deps.js';
import { FakeFetcher } from './testing/fake-fetcher.js';
import type { FakeRoute } from './testing/fake-fetcher.js';
import type { BotWallEvidence, BotWallRow, SiteContext } from './types.js';

const ORIGIN = 'https://example.com';
const SEED = `${ORIGIN}/`;
const ALLOW_ALL = 'User-agent: *\nAllow: /\n';
const HTML = '<!doctype html><html lang="en"><head><title>Example page title</title></head><body><a href="/inner">inner</a></body></html>';
const challenge = readFileSync(new URL('./testing/fixtures/challenge/cloudflare-just-a-moment.html', import.meta.url), 'utf8');

const audit = async (routes: Record<string, FakeRoute | readonly FakeRoute[]>) => {
  const fetcher = new FakeFetcher({
    [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
    [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
    ...routes,
  });
  return await runSiteAudit(new URL(SEED), { only: ['bot-challenge'] }, makeTestDeps(fetcher));
};

describe('review2: 429/5xx normal-crawl challenge reporting (AC6 full)', () => {
  it.each([429, 503] as const)(
    'seed %i challenge body keeps its skip reason and also yields bot-challenge',
    async (status) => {
      const body = `${challenge}\nMETA_SECRET_${status}`;
      const report = await audit({ [SEED]: { status, contentType: 'text/html', headers: { 'retry-after': '0' }, body } });
      const seed = report.pages.find((p) => p.url === SEED)!;
      expect(seed.skipped).toEqual({ reason: status === 429 ? 'rate_limited' : 'fetch_error' });
      expect(seed.issues.some((i) => i.ruleId === 'bot-challenge')).toBe(true);
      expect(JSON.stringify(report)).not.toContain(`META_SECRET_${status}`);
    },
  );

  it.each([429, 503] as const)(
    'inner-page %i challenge body keeps its skip reason and also yields bot-challenge',
    async (status) => {
      const report = await audit({
        [SEED]: { status: 200, contentType: 'text/html', body: HTML },
        [`${ORIGIN}/inner`]: { status, contentType: 'text/html', headers: { 'retry-after': '0' }, body: challenge },
      });
      const inner = report.pages.find((p) => p.url === `${ORIGIN}/inner`)!;
      expect(inner).toBeDefined();
      expect(inner.skipped).toEqual({ reason: status === 429 ? 'rate_limited' : 'fetch_error' });
      expect(inner.issues.some((i) => i.ruleId === 'bot-challenge')).toBe(true);
    },
  );

  it.each([429, 503] as const)('ordinary %i without challenge markers yields no bot-challenge', async (status) => {
    const report = await audit({
      [SEED]: { status, contentType: 'text/html', headers: { 'retry-after': '0' }, body: '<html><body>Service busy, try again later.</body></html>' },
    });
    const seed = report.pages.find((p) => p.url === SEED)!;
    expect(seed.skipped).toBeDefined();
    expect(seed.issues.some((i) => i.ruleId === 'bot-challenge')).toBe(false);
  });

  it('RetryAfterCapError final response snapshot also drives challenge detection in fetchPage', async () => {
    const fetcher = createFetcher({
      delegate: async (url) => {
        if (url.pathname === '/robots.txt') return new Response(ALLOW_ALL, { status: 200, headers: { 'content-type': 'text/plain' } });
        return new Response(challenge, {
          status: 429,
          headers: { 'retry-after': '3600', 'cf-mitigated': 'challenge', 'content-type': 'text/html' },
        });
      },
      sleep: async () => {},
    });
    const deps = makeTestDeps(fetcher);
    const outcome = await fetchPage(new URL(SEED), deps);
    expect(outcome.skip).toBe('rate_limited');
    expect(outcome.challenge).toMatchObject({ vendor: 'cloudflare' });
  });
});

describe('review2: long malformed crawler-price keeps the paywall conclusion', () => {
  it('shortens the hostile value instead of cutting "though robots allows it"', async () => {
    const hostile = `USD $${'9'.repeat(600)}</td><script>alert(1)</script>|\`x\`[m](https://evil.example)`;
    const fetcher = new FakeFetcher({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: [
        { whenProbe: 'GPTBot', status: 402, headers: { 'crawler-price': hostile }, contentType: 'text/plain', body: 'pay' },
        { status: 404, body: '' },
      ],
      [SEED]: { status: 200, contentType: 'text/html', body: HTML },
    });
    const report = await runSiteAudit(new URL(SEED), { only: ['ai-bot-wall'], probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
    const warn = issues.find((i) => i.severity === 'warning' && i.message.includes('paywalled'))!;
    expect(warn.message).toContain('though robots allows it');
    expect(warn.message).toContain('Caveat:');
    expect(warn.message.length).toBeLessThanOrEqual(300);
    expect(warn.message.endsWith(BOT_WALL_CAVEAT)).toBe(true);
  });

  it('details.table neutralises hostile markdown characters as well', async () => {
    const hostile = 'USD $</td><script>alert(1)</script>|`x`[m](https://evil.example)*em*_e_~s~';
    const fetcher = new FakeFetcher({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: [
        { whenProbe: 'GPTBot', status: 402, headers: { 'crawler-price': hostile }, contentType: 'text/plain', body: 'pay' },
        { status: 404, body: '' },
      ],
      [SEED]: { status: 200, contentType: 'text/html', body: HTML },
    });
    const report = await runSiteAudit(new URL(SEED), { only: ['ai-bot-wall'], probeAgents: { tokens: ['GPTBot'] } }, makeTestDeps(fetcher));
    const summary = report.pages
      .flatMap((p) => p.issues)
      .find((i) => i.ruleId === 'ai-bot-wall' && typeof (i.evidence.details as { table?: unknown } | undefined)?.table === 'string')!;
    const table = (summary.evidence.details as { table: string }).table;
    expect(table).not.toContain('<script>');
    expect(table).not.toContain('[m](https://evil.example)');
    expect(table).not.toContain('`x`');
    expect(table).not.toContain('*em*');
    expect(table).toContain('&lt;token&gt;');
    expect(table).not.toContain('<token>');
  });
});

describe('review2: summary counts planned targets and says how many were skipped', () => {
  const row = (over: Partial<BotWallRow> & { token: string; url: string }): BotWallRow => ({
    known: true,
    status: 200,
    contentType: 'text/html',
    bytes: 100,
    truncated: false,
    sizeRatio: 1,
    headers: { retryAfter: null, cfMitigated: null, server: null },
    ...over,
  });
  const base = (url: string, over: Partial<BotWallRow> = {}): BotWallRow => row({ token: 'baseline', url, ...over });

  it('counts deadline-skipped planned targets in the summary phrase', () => {
    const robots = `${ORIGIN}/robots.txt`;
    const ev: BotWallEvidence = {
      status: 'ok',
      tokens: [{ token: 'GPTBot', known: true }],
      targets: [SEED],
      baselines: [base(SEED), base(robots, { status: null, skipped: 'deadline' })],
      rows: [
        row({ token: 'GPTBot', url: SEED, status: 403, bytes: 40, sizeRatio: 0.4 }),
        row({ token: 'GPTBot', url: robots, status: null, skipped: 'deadline', contentType: null, bytes: 0, sizeRatio: null }),
      ],
      caveat: BOT_WALL_CAVEAT,
    };
    const ctx: SiteContext = {
      seed: { url: SEED, status: 200 },
      robots: { body: ALLOW_ALL, outcome: 'ok' },
      sitemaps: [],
      sitemapUrls: [],
      llmsTxt: { body: null, outcome: 'skipped', status: null, contentType: null, finalUrl: null },
      botWall: ev,
      config: resolveAuditConfig({}),
    };
    const issues = aiBotWall('warning').checkSite(ctx);
    const summary = issues.find((i) => typeof (i.evidence.details as { table?: unknown } | undefined)?.table === 'string')!;
    expect(summary.message).toContain('1 tokens × 2 targets (1 skipped)');
  });
});
