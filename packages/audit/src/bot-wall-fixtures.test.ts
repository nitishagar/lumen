/**
 * #58 F58: separate end-to-end FakeFetcher fixture scenarios for the five
 * wall/payment shapes, plus stored-report regression checks (caveat survives
 * truncation, x402 fields survive the sanitizer depth cap).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runSiteAudit } from './run.js';
import { makeTestDeps } from './testing/deps.js';
import { FakeFetcher } from './testing/fake-fetcher.js';
import type { FakeRoute } from './testing/fake-fetcher.js';
import { BOT_WALL_CAVEAT } from './bot-wall-evidence.js';

const ORIGIN = 'https://example.com';
const SEED = `${ORIGIN}/`;
const ALLOW_ALL = 'User-agent: *\nAllow: /\n';
const HTML = '<!doctype html><html><head><title>Example page title</title></head><body><p>hi</p></body></html>';
const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');

const run = async (routes: Record<string, FakeRoute | readonly FakeRoute[]>, seedUrl = SEED, tokens = ['GPTBot']) => {
  const fetcher = new FakeFetcher(routes);
  const report = await runSiteAudit(new URL(seedUrl), { probeAgents: { tokens } }, makeTestDeps(fetcher));
  const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
  return { report, fetcher, issues };
};

const baseRoutes = (over: Record<string, FakeRoute | readonly FakeRoute[]> = {}) => ({
  [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
  [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
  [SEED]: { status: 200, contentType: 'text/html', body: HTML },
  ...over,
});

describe('F58 end-to-end FakeFetcher fixtures', () => {
  const challenge = readFileSync(new URL('./testing/fixtures/challenge/cloudflare-just-a-moment.html', import.meta.url), 'utf8');

  it('Cloudflare challenge for the token produces the challenge warning', async () => {
    const { issues } = await run(
      baseRoutes({
        [SEED]: [
          { whenProbe: 'GPTBot', status: 403, contentType: 'text/html', headers: { 'cf-mitigated': 'challenge' }, body: challenge },
          { status: 200, contentType: 'text/html', body: HTML },
        ],
      }),
    );
    const w = issues.find((i) => i.severity === 'warning')!;
    expect(w).toBeDefined();
    expect(w.message).toContain('GPTBot');
    expect(w.message).toContain('cloudflare');
    expect(w.message).toContain('challenge');
    expect(w.message).toContain(BOT_WALL_CAVEAT);
  });

  it('plain 403 for the token produces an HTTP 403 warning', async () => {
    const { issues } = await run(
      baseRoutes({
        [SEED]: [
          { whenProbe: 'GPTBot', status: 403, contentType: 'text/html', body: 'Forbidden' },
          { status: 200, contentType: 'text/html', body: HTML },
        ],
      }),
    );
    const w = issues.find((i) => i.severity === 'warning')!;
    expect(w.message).toContain('HTTP 403');
    expect(w.message).toContain(BOT_WALL_CAVEAT);
  });

  it('429 with Retry-After for the token produces the rate-limit warning', async () => {
    const { issues } = await run(
      baseRoutes({
        [SEED]: [
          { whenProbe: 'GPTBot', status: 429, passStatus: true, headers: { 'retry-after': '30' }, contentType: 'text/html', body: 'slow down' },
          { status: 200, contentType: 'text/html', body: HTML },
        ],
      }),
    );
    const w = issues.find((i) => i.severity === 'warning')!;
    expect(w.message).toContain('HTTP 429');
    expect(w.message).toContain('Retry-After');
    expect(w.message).toContain('30');
  });

  it('Cloudflare 402 with crawler-price reports the price and the llms.txt paywall warning', async () => {
    const { issues } = await run(
      baseRoutes({
        [`${ORIGIN}/llms.txt`]: [
          { whenProbe: 'GPTBot', status: 402, headers: { 'crawler-price': 'USD 0.01' }, contentType: 'text/plain', body: 'pay' },
          { status: 404, body: '' },
        ],
      }),
    );
    const info = issues.find((i) => i.severity === 'info' && i.message.includes('402'))!;
    expect(info.message).toContain('USD 0.01');
    const warning = issues.find((i) => i.severity === 'warning' && i.message.includes('llms.txt'))!;
    expect(warning.message).toContain('paywalled');
    expect(warning.message).toContain('USD 0.01');
  });

  it('x402 402 reports scheme, network, amount and asset in the finding text and survives stored JSON', async () => {
    const payload = {
      x402Version: 2,
      accepts: [{ scheme: 'exact', network: 'base-sepolia', amount: '50000', asset: '0xUSDC', payTo: '0xPayTo', maxTimeoutSeconds: 30 }],
    };
    const { report, issues } = await run(
      baseRoutes({
        [`${ORIGIN}/llms.txt`]: [
          { whenProbe: 'GPTBot', status: 402, headers: { 'payment-required': b64(JSON.stringify(payload)) }, contentType: 'text/plain', body: 'pay' },
          { status: 404, body: '' },
        ],
      }),
    );
    const info = issues.find((i) => i.severity === 'info' && i.message.includes('402'))!;
    expect(info.message).toContain('exact');
    expect(info.message).toContain('base-sepolia');
    expect(info.message).toContain('50000');
    expect(info.message).toContain('0xUSDC');

    const summaryIssue = issues.find((i) => {
      const d = i.evidence.details as { rows?: { url: string; token: string }[] } | undefined;
      return Array.isArray(d?.rows);
    })!;
    const rows = (summaryIssue.evidence.details as { rows: { url: string; token: string; payment?: { x402?: Record<string, unknown> } }[] }).rows;
    const row = rows.find((r) => r.url === `${ORIGIN}/llms.txt` && r.token === 'GPTBot')!;
    expect(row.payment?.x402).toMatchObject({
      ok: true,
      scheme: 'exact',
      network: 'base-sepolia',
      amount: '50000',
      asset: '0xUSDC',
    });
    expect(JSON.stringify(report)).toContain('base-sepolia');
  });
});

describe('F58 stored report caveat with a very long URL', () => {
  it('caveat survives the 300-character sanitizeText cap on every ai-bot-wall finding', async () => {
    const longUrl = `${ORIGIN}/${'a'.repeat(420)}`;
    const { report, issues } = await run(
      {
        [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
        [`${ORIGIN}/llms.txt`]: { status: 404, body: '' },
        [longUrl]: [
          { whenProbe: 'GPTBot', status: 403, contentType: 'text/html', body: 'walled' },
          { status: 200, contentType: 'text/html', body: HTML },
        ],
      },
      longUrl,
    );
    expect(issues.length).toBeGreaterThan(0);
    for (const i of issues) expect(i.message).toContain(BOT_WALL_CAVEAT);
    expect(report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall').every((i) => i.message.length <= 300)).toBe(true);
  });
});
