/**
 * #58 review3: 64-character probe token still keeps the paywall conclusion
 * (token shortened only in the message; details keep it in full).
 */
import { describe, expect, it } from 'vitest';
import { runSiteAudit } from './run.js';
import { BOT_WALL_CAVEAT } from './bot-wall-evidence.js';
import { makeTestDeps } from './testing/deps.js';
import { FakeFetcher } from './testing/fake-fetcher.js';
import type { FakeRoute } from './testing/fake-fetcher.js';

const ORIGIN = 'https://example.com';
const SEED = `${ORIGIN}/`;
const ALLOW_ALL = 'User-agent: *\nAllow: /\n';
const HTML = '<!doctype html><html lang="en"><head><title>Example page title</title></head><body><p>hi</p></body></html>';

describe('review3: 64-character token paywall message', () => {
  it('shortens the token in the message when needed while details keep it in full', async () => {
    const token = 'T'.repeat(64);
    const hostile = `USD $${'9'.repeat(300)}</td><script>alert(1)</script>`;
    const routes: Record<string, FakeRoute | readonly FakeRoute[]> = {
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: ALLOW_ALL },
      [`${ORIGIN}/llms.txt`]: [
        { whenProbe: token, status: 402, headers: { 'crawler-price': hostile }, contentType: 'text/plain', body: 'pay' },
        { status: 404, body: '' },
      ],
      [SEED]: { status: 200, contentType: 'text/html', body: HTML },
    };
    const fetcher = new FakeFetcher(routes);
    const report = await runSiteAudit(
      new URL(SEED),
      { only: ['ai-bot-wall'], probeAgents: { tokens: [token] } },
      makeTestDeps(fetcher),
    );
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-bot-wall');
    const warn = issues.find((i) => i.severity === 'warning' && i.message.includes('paywalled'))!;
    expect(warn).toBeDefined();
    expect(warn.message.length).toBeLessThanOrEqual(300);
    expect(warn.message).toContain('though robots allows it');
    expect(warn.message.endsWith(BOT_WALL_CAVEAT)).toBe(true);
    expect(warn.message).not.toContain(token); // shortened in the message
    expect(warn.message).toContain('…');
    const summary = issues.find((i) => Array.isArray((i.evidence.details as { rows?: unknown } | undefined)?.rows))!;
    const details = summary.evidence.details as {
      rows: { token: string; url: string }[];
      tableRows: { token: string }[];
    };
    expect(details.rows.some((r) => r.token === token && r.url === `${ORIGIN}/llms.txt`)).toBe(true);
    expect(details.tableRows.some((r) => r.token === token)).toBe(true);
  });
});
