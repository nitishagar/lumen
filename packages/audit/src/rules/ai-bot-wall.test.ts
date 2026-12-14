/**
 * #58 stage 4 phase 2: the `ai-bot-wall` site rule judges probe evidence.
 */
import { describe, expect, it } from 'vitest';
import { aiBotWall } from './ai-bot-wall.js';
import { BOT_WALL_CAVEAT } from '../bot-wall-evidence.js';
import { resolveAuditConfig } from '../config.js';
import type { BotWallEvidence, BotWallRow, SiteContext } from '../types.js';

const ORIGIN = 'https://example.com';
const SEED_KEY = `${ORIGIN}/`;
const ROBOTS_URL = `${ORIGIN}/robots.txt`;
const LLMS_URL = `${ORIGIN}/llms.txt`;

const ALLOWS_ALL = 'User-agent: *\nAllow: /\n';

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
const base = (url: string, over: Partial<BotWallRow> = {}): BotWallRow =>
  row({ token: 'baseline', url, ...over });

const ev = (over: Partial<BotWallEvidence> & { tokens: BotWallEvidence['tokens']; targets: string[] }): BotWallEvidence => ({
  status: 'ok',
  baselines: [],
  rows: [],
  caveat: BOT_WALL_CAVEAT,
  ...over,
});

const bctx = (botWall: BotWallEvidence | undefined, robotsBody = ALLOWS_ALL): SiteContext => ({
  seed: { url: SEED_KEY, status: 200 },
  robots: { body: robotsBody, outcome: 'ok' },
  sitemaps: [],
  sitemapUrls: [],
  llmsTxt: { body: null, outcome: 'skipped', status: null, contentType: null, finalUrl: null },
  ...(botWall === undefined ? {} : { botWall }),
  config: resolveAuditConfig({}),
});

const rule = aiBotWall('warning');

describe('ai-bot-wall wall warnings (I9)', () => {
  const walled = (status: number, over: Partial<BotWallRow> = {}) =>
    ev({
      tokens: [{ token: 'GPTBot', known: true }],
      targets: [SEED_KEY],
      baselines: [base(SEED_KEY)],
      rows: [row({ token: 'GPTBot', url: SEED_KEY, status, bytes: 40, sizeRatio: 0.4, ...over })],
    });

  it('warns when robots allows the token but the target answers 403', () => {
    const issues = rule.checkSite(bctx(walled(403)));
    const wall = issues.filter((i) => i.ruleId === 'ai-bot-wall' && i.severity === 'warning');
    expect(wall).toHaveLength(1);
    expect(wall[0]!.message).toContain('GPTBot');
    expect(wall[0]!.message).toContain(SEED_KEY);
    expect(wall[0]!.message).toContain('HTTP 403');
    expect(wall[0]!.message).toContain(BOT_WALL_CAVEAT);
    expect(wall[0]!.fixHint).toContain(BOT_WALL_CAVEAT);
    expect(wall[0]!.url).toBe(SEED_KEY);
  });

  it('warns on HTTP 429 and on challenge rows, naming the vendor', () => {
    const rate = rule.checkSite(bctx(walled(429)));
    expect(rate.find((i) => i.severity === 'warning')!.message).toContain('HTTP 429');
    const chall = rule.checkSite(
      bctx(walled(200, { challenge: { vendor: 'cloudflare', marker: 'just-a-moment', confidence: 'high' } })),
    );
    const w = chall.find((i) => i.severity === 'warning')!;
    expect(w.message).toContain('challenge');
    expect(w.message).toContain('cloudflare');
  });

  it('stays silent on the wall when robots disallows the token (a consistent wall)', () => {
    const issues = rule.checkSite(
      bctx(walled(403), 'User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nDisallow: /\n'),
    );
    expect(issues.filter((i) => i.severity === 'warning')).toHaveLength(0);
  });

  it('a robots.txt target blocked for an allowed token warns about robots.txt', () => {
    const issues = rule.checkSite(
      bctx(
        ev({
          tokens: [{ token: 'GPTBot', known: true }],
          targets: [ROBOTS_URL],
          baselines: [base(ROBOTS_URL)],
          rows: [row({ token: 'GPTBot', url: ROBOTS_URL, status: 403, bytes: 10, sizeRatio: 0.1 })],
        }),
      ),
    );
    const w = issues.find((i) => i.severity === 'warning')!;
    expect(w.message).toContain('robots.txt');
    expect(w.message).toContain('blocked');
  });
});

describe('ai-bot-wall 402 findings (I8/I9)', () => {
  const paid = (over: Partial<BotWallRow> = {}) =>
    ev({
      tokens: [{ token: 'GPTBot', known: true }],
      targets: [LLMS_URL],
      baselines: [base(LLMS_URL, { status: 404, bytes: 0 })],
      rows: [
        row({
          token: 'GPTBot',
          url: LLMS_URL,
          status: 402,
          bytes: 20,
          sizeRatio: null,
          payment: {
            crawlerPrice: { currency: 'USD', amount: '0.01' },
            x402: {
              ok: true,
              value: {
                x402Version: 2,
                accepts: [{ scheme: 'exact', network: 'base', amount: '5', asset: '0xA', payTo: '0xB', maxTimeoutSeconds: 30 }],
              },
            },
          },
          ...over,
        }),
      ],
    });

  it('infos a 402 with its price and scheme, and warns the llms.txt paywall', () => {
    const issues = rule.checkSite(bctx(paid()));
    const info = issues.find((i) => i.severity === 'info' && i.message.includes('402'))!;
    expect(info.message).toContain('USD 0.01');
    expect(info.message).toContain('exact');
    expect(info.message).toContain(BOT_WALL_CAVEAT);
    const warn = issues.find((i) => i.severity === 'warning')!;
    expect(warn.message).toContain('llms.txt');
    expect(warn.message).toContain('paywalled');
  });

  it('reports malformed payment details as malformed, and bare 402s as detail-less', () => {
    const malformed = rule.checkSite(
      bctx(paid({ payment: { crawlerPriceRaw: 'free-ish', x402: { ok: false, reason: 'invalid_json' } } })),
    );
    expect(malformed.find((i) => i.message.includes('402'))!.message).toContain('malformed');
    const bare = rule.checkSite(bctx(paid({ payment: undefined })));
    expect(bare.find((i) => i.message.includes('402'))!.message).toContain('no payment details');
  });
});

describe('ai-bot-wall identical info (I9)', () => {
  const twin = (token: string) => row({ token, url: SEED_KEY, status: 200, bytes: 100, sizeRatio: 1 });
  const identicalEv = () =>
    ev({
      tokens: [
        { token: 'GPTBot', known: true },
        { token: 'ClaudeBot', known: true },
      ],
      targets: [SEED_KEY],
      baselines: [base(SEED_KEY)],
      rows: [twin('GPTBot'), twin('ClaudeBot')],
    });

  it('infos identical treatment for all tokens on a target', () => {
    const issues = rule.checkSite(bctx(identicalEv()));
    const info = issues.find((i) => i.severity === 'info' && i.message.includes('identical'))!;
    expect(info.message).toContain('all 2 tokens');
    expect(info.message).toContain(SEED_KEY);
    expect(info.message).toContain(BOT_WALL_CAVEAT);
    expect(issues.filter((i) => i.severity === 'warning')).toHaveLength(0);
  });

  it('no identical info when any token differs, fails, or skips', () => {
    const hasIdenticalInfo = (issues: { message: string }[]): boolean =>
      issues.some((i) => i.message.startsWith('identical for all'));
    const differs = identicalEv();
    (differs.rows as BotWallRow[])[1] = { ...differs.rows[1]!, status: 403, bytes: 10 };
    expect(hasIdenticalInfo(rule.checkSite(bctx(differs)))).toBe(false);
    const failed = identicalEv();
    (failed.rows as BotWallRow[])[1] = { ...failed.rows[1]!, status: null, error: 'TimeoutError' };
    expect(hasIdenticalInfo(rule.checkSite(bctx(failed)))).toBe(false);
    const skipped = identicalEv();
    (skipped.rows as BotWallRow[])[1] = { ...skipped.rows[1]!, status: null, skipped: 'deadline' as const };
    expect(hasIdenticalInfo(rule.checkSite(bctx(skipped)))).toBe(false);
  });
});

describe('ai-bot-wall not_checked (absent + all five reasons)', () => {
  it.each([
    ['aborted', 'aborted'],
    ['seed_failed', 'seed'],
    ['no_targets', 'targets'],
    ['no_tokens', 'tokens'],
    ['collect_failed', 'collection failed'],
  ] as const)('reason %s reports one not-checked info without a caveat', (reason, phrase) => {
    const issues = rule.checkSite(
      bctx({ status: 'not_checked', reason, tokens: [], targets: [], baselines: [], rows: [], caveat: BOT_WALL_CAVEAT }),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('info');
    expect(issues[0]!.message).toContain('not checked');
    expect(issues[0]!.message).toContain(phrase);
    expect(issues[0]!.message).not.toContain('probe=<token>');
  });

  it('absent evidence (probing not requested) reports not-checked, never a pass', () => {
    const issues = rule.checkSite(bctx(undefined));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('info');
    expect(issues[0]!.message).toContain('--probe-agents');
  });
});

describe('ai-bot-wall table and metadata (I2/I5)', () => {
  it('the summary finding carries the per-token table plus the caveat', () => {
    const issues = rule.checkSite(
      bctx(
        ev({
          tokens: [{ token: 'GPTBot', known: true }],
          targets: [SEED_KEY],
          baselines: [base(SEED_KEY)],
          rows: [row({ token: 'GPTBot', url: SEED_KEY, status: 403, bytes: 40, sizeRatio: 0.4 })],
        }),
      ),
    );
    const summary = issues.find((i) => typeof (i.evidence.details as { table?: unknown } | undefined)?.table === 'string')!;
    const table = (summary.evidence.details as { table: string }).table;
    expect(table).toContain('| Token | URL |');
    expect(table).toContain('GPTBot');
    expect(table).toContain(SEED_KEY);
    expect(table).toContain('403');
    expect(table).toContain(BOT_WALL_CAVEAT);
    expect(summary.message).toContain('1 tokens × 1 targets');
  });

  it('the rule object declares the agents category and gateDefault false', () => {
    expect(rule.categories).toContain('agents');
    expect(rule.gateDefault).toBe(false);
    expect(rule.id).toBe('ai-bot-wall');
  });
});
