/**
 * E1.6/E1.7 acceptance tests: the --only filter matrix, honest-unknown
 * fixtures the PRD demands, AI-matrix semantics, and UA provenance in the
 * report. FakeFetcher only — zero network.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { AuditRule } from '@lumen-seo/core';
import { runSiteAudit } from './run.js';
import { FakeFetcher } from './testing/fake-fetcher.js';
import type { FakeRoute } from './testing/fake-fetcher.js';
import { makeTestDeps } from './testing/deps.js';
import { LumenRobotsUnreachableError } from './types.js';
import { AI_USER_AGENTS } from './data/ai-user-agents.js';
import { isAiCrawlerMatrixDetails, MAY_NOT_APPLY_LABEL, wafNoteFor } from './rules/ai-search.js';
import { isAiPolicySourcesDetails } from './rules/ai-policy.js';
import { BUILT_IN_RULES } from './rules/rule-set.js';
import type { AiPolicySourcesDetails } from './rules/ai-policy.js';
import { CHALLENGE_MARKERS_AS_OF, CHALLENGE_MARKERS_VERSION } from './crawl/challenge.js';

const ORIGIN = 'https://example.com';

const page = (body: string, head = '<title>Ample page title length</title><meta name="description" content="An adequately long meta description for the page.">'): string =>
  `<!doctype html><html lang="en"><head>${head}</head><body><h1>H</h1>${body}</body></html>`;

const routes = (over: Record<string, FakeRoute> = {}): Record<string, FakeRoute> => ({
  [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: 'Sitemap: /s.xml\nUser-agent: *\n' },
  [`${ORIGIN}/s.xml`]: { status: 200, contentType: 'application/xml', body: '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc></url></urlset>' },
  [`${ORIGIN}/`]: { status: 200, contentType: 'text/html', body: page('') },
  ...over,
});

const audit = (over: Record<string, FakeRoute>, config: Parameters<typeof runSiteAudit>[1] = {}) =>
  runSiteAudit(new URL(ORIGIN), config, makeTestDeps(new FakeFetcher(routes(over))));

describe('--only filter (E1.7 FR-4)', () => {
  it('--only agents runs exactly the 5 agent rules (plus nothing else)', async () => {
    const report = await audit({}, { only: ['agents'] });
    const ruleIds = new Set(report.pages.flatMap((p) => p.issues).map((i) => i.ruleId));
    expect(ruleIds).toEqual(new Set(['ai-bot-wall', 'ai-crawler-access', 'llms-txt', 'content-in-raw-html', 'ai-policy-consistency', 'markdown-negotiation'].filter((id) => ruleIds.has(id))));
    expect(ruleIds.has('title-missing')).toBe(false);
    expect(ruleIds.size).toBeLessThanOrEqual(5);
    expect(ruleIds.size).toBeGreaterThan(0); // M18: the filter actually RAN rules
  });

  it('#60: --only ai-search is a deprecated alias for agents and warns', async () => {
    const report = await audit({}, { only: ['ai-search'] });
    const ruleIds = new Set(report.pages.flatMap((p) => p.issues).map((i) => i.ruleId));
    expect(ruleIds.size).toBeGreaterThan(0);
    for (const id of ruleIds) {
      expect(['ai-bot-wall', 'ai-crawler-access', 'llms-txt', 'content-in-raw-html', 'ai-policy-consistency', 'markdown-negotiation'], id).toContain(id);
    }
    expect(report.configSnapshot.discoveryWarnings as string[]).toContain('deprecated_category:ai-search');
  });

  it('--only with a rule id runs just that rule', async () => {
    const report = await audit({}, { only: ['ai-crawler-access'] });
    const ruleIds = new Set(report.pages.flatMap((p) => p.issues).map((i) => i.ruleId));
    expect(ruleIds).toEqual(new Set(['ai-crawler-access']));
  });

  it('#60: alias + canonical name together still run once and warn once', async () => {
    const report = await audit({}, { only: ['agents', 'ai-search'] });
    const ruleIds = new Set(report.pages.flatMap((p) => p.issues).map((i) => i.ruleId));
    expect(ruleIds.size).toBeGreaterThan(0);
    for (const id of ruleIds) {
      expect(['ai-bot-wall', 'ai-crawler-access', 'llms-txt', 'content-in-raw-html', 'ai-policy-consistency', 'markdown-negotiation'], id).toContain(id);
    }
    const warnings = report.configSnapshot.discoveryWarnings as string[];
    expect(warnings.filter((w) => w === 'deprecated_category:ai-search')).toHaveLength(1);
  });

  it('an unknown --only token is a loud ConfigError listing valid tokens', async () => {
    await expect(audit({}, { only: ['snake-oil'] })).rejects.toThrow(/snake-oil/);
    await expect(audit({}, { only: ['snake-oil'] })).rejects.toThrow(/agents/); // valid tokens listed
    await expect(audit({}, { only: ['snake-oil'] })).rejects.toThrow(/ai-search/); // incl. the deprecated alias
  });
});

describe('#60 report blocks (gate/agents/provenance)', () => {
  it('gate block ignores llms-txt by default, nothing on opt-in or severity override', async () => {
    const report = await audit({});
    expect(report.gate).toEqual({ ignoredRuleIds: ['ai-bot-wall', 'llms-txt', 'ai-policy-consistency', 'markdown-negotiation'], includeDraftSpecs: false });
    const optedIn = await audit({}, { gate: { includeDraftSpecs: true } });
    expect(optedIn.gate).toEqual({ ignoredRuleIds: [], includeDraftSpecs: true });
    const overridden = await audit({}, { severityOverrides: { 'ai-bot-wall': 'warning', 'llms-txt': 'warning', 'ai-policy-consistency': 'warning', 'markdown-negotiation': 'warning' } });
    expect(overridden.gate).toEqual({ ignoredRuleIds: [], includeDraftSpecs: false });
  });

  it('agents.groups counts passed/total/findings over the agent rules that ran', async () => {
    const report = await audit({}, { only: ['agents'] });
    expect(report.agents?.groups.access.total).toBe(4); // #58 stage 4 adds ai-bot-wall to access
    expect(report.agents?.groups.understanding.total).toBe(2); // #59 adds markdown-negotiation to understanding
    expect(report.agents?.groups.action).toEqual({ passed: 0, total: 0, findings: 0 });
    expect(report.agents?.groups.commerce).toEqual({ passed: 0, total: 0, findings: 0 });
    for (const g of Object.values(report.agents?.groups ?? {})) {
      expect(g.passed).toBeLessThanOrEqual(g.total);
    }
    // info-only agent findings never fail a group, but they count as findings.
    expect(report.agents?.groups.understanding.passed).toBe(2); // #59 adds markdown-negotiation (info-only)
    expect(report.agents?.groups.understanding.findings).toBeGreaterThan(0);
    const none = await audit({}, { only: ['title-missing'] });
    for (const g of Object.values(none.agents?.groups ?? {})) {
      expect(g).toEqual({ passed: 0, total: 0, findings: 0 });
    }
  });

  it('agents.coverage snapshots the data file (1/7 lighthouse, 4/15 cloudflare)', async () => {
    const report = await audit({});
    expect(report.agents?.coverage.lighthouse).toHaveLength(7);
    expect(report.agents?.coverage.cloudflare).toHaveLength(15);
    expect(report.agents?.coverage.lighthouse.filter((e) => e.status === 'covered')).toEqual([
      { check: 'llms-txt', status: 'covered', coveredBy: 'llms-txt' },
    ]);
    expect(report.agents?.coverage.cloudflare.filter((e) => e.status === 'covered')).toEqual([
      { check: 'Markdown for Agents', status: 'covered', coveredBy: 'markdown-negotiation' }, // #59
      { check: 'Content Signals', status: 'covered', coveredBy: 'ai-policy-consistency' }, // #56
      { check: 'AI bot rules in robots.txt', status: 'covered', coveredBy: 'ai-crawler-access' },
      { check: 'x402', status: 'covered', coveredBy: 'ai-bot-wall' }, // #58 stage 4
    ]);
  });

  it('a rule that errored counts in total but never passes its group', async () => {
    const throwing: AuditRule = {
      id: 'throwing-agent-plugin',
      severity: 'warning',
      categories: ['custom'],
      agentGroup: 'action',
      check() {
        throw new Error('agent rule blew up');
      },
    };
    const report = await audit({}, { extraRules: [throwing] });
    expect(report.summary.ruleErrors).toEqual({ 'throwing-agent-plugin': 1 });
    expect(report.agents?.groups.action).toEqual({ passed: 0, total: 1, findings: 0 });
  });

  it('provenance.vendoredData structures the legacy warning strings', async () => {
    const report = await audit({});
    expect(report.provenance?.vendoredData).toEqual([
      { name: 'ai-user-agents', version: '1', asOf: AI_USER_AGENTS.asOf, source: expect.any(String) },
      { name: 'bot-challenge-markers', version: CHALLENGE_MARKERS_VERSION, asOf: CHALLENGE_MARKERS_AS_OF, source: expect.any(String) },
      { name: 'schema-required-props', version: expect.any(String), asOf: expect.any(String), source: expect.any(String) },
    ]);
    // legacy warnings retained beside the block.
    const warnings = report.configSnapshot.discoveryWarnings as string[];
    expect(warnings.some((w) => w.startsWith('ai_user_agents_'))).toBe(true);
    expect(warnings.some((w) => w.startsWith('schema_required_props_version'))).toBe(true);
    expect(warnings).toContain(`bot_challenge_markers:${CHALLENGE_MARKERS_VERSION}`);
    // --only runs carry only the provenance of rules that ran.
    const filtered = await audit({}, { only: ['title-missing'] });
    expect(filtered.provenance?.vendoredData).toEqual([]);
    const botChallenge = await audit({}, { only: ['bot-challenge'] });
    expect(botChallenge.provenance?.vendoredData).toEqual([
      { name: 'bot-challenge-markers', version: CHALLENGE_MARKERS_VERSION, asOf: CHALLENGE_MARKERS_AS_OF, source: expect.any(String) },
    ]);
  });
});

describe('honest-unknown fixtures (E1.6 AC)', () => {
  it('canonical to an unfetched same-origin URL: info-grade unknown, never a pass or a wrong fail', async () => {
    const report = await audit({
      [`${ORIGIN}/`]: { status: 200, contentType: 'text/html', body: page('<link rel="canonical" href="/elsewhere">', '<title>Ample page title length</title><meta name="description" content="An adequately long meta description for the page."><link rel="canonical" href="https://example.com/elsewhere">') },
    });
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'canonical-target-invalid');
    const unknowns = issues.filter((i) => i.severity === 'info' && i.message.includes('not judged'));
    expect(unknowns.length).toBe(1);
    expect(unknowns[0]?.message).toContain('canonical target https://example.com/elsewhere');
  });

  it('sitemap-invalid: malformed retained sitemap fires; absent sitemap stays silent (a valid state)', async () => {
    const malformed = await audit({
      [`${ORIGIN}/s.xml`]: { status: 200, contentType: 'application/xml', body: '<this is not xml' },
    });
    expect(malformed.pages.flatMap((p) => p.issues).some((i) => i.ruleId === 'sitemap-invalid' && i.message.includes('malformed'))).toBe(true);

    const absent = await audit({
      [`${ORIGIN}/robots.txt`]: { status: 404, contentType: 'text/plain', body: '' },
      [`${ORIGIN}/s.xml`]: { status: 404, contentType: 'text/plain', body: '' },
    });
    expect(absent.pages.flatMap((p) => p.issues).some((i) => i.ruleId === 'sitemap-invalid')).toBe(false);
  });

  it('orphan-page fires only when the crawl completed', async () => {
    const withSitemap = {
      [`${ORIGIN}/orphan`]: { status: 200, contentType: 'text/html', body: page('lonely') },
      // the sitemap must LIST /orphan for it to be crawled and judged
      [`${ORIGIN}/s.xml`]: { status: 200, contentType: 'application/xml', body: '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/orphan</loc></url></urlset>' },
    };
    // complete run: the orphan IS detected (the seed links nowhere)
    const done = await audit(withSitemap);
    expect(done.pages.flatMap((p) => p.issues).some((i) => i.ruleId === 'orphan-page' && i.url === `${ORIGIN}/orphan`)).toBe(true);
    // time-budget run: aborted mid-crawl → no orphan claims
    const shortRoutes = routes(withSitemap);
    const report = await runSiteAudit(
      new URL(ORIGIN),
      { crawl: { maxDurationMs: 1, maxPages: 1 } },
      makeTestDeps(new FakeFetcher(shortRoutes)),
    );
    if (report.incomplete) {
      expect(report.pages.flatMap((p) => p.issues).some((i) => i.ruleId === 'orphan-page')).toBe(false);
    }
  });
});

describe('AI-crawler matrix (#55 R-cases)', () => {
  const robotsFixture = (name: string): string =>
    readFileSync(new URL(`./testing/fixtures/robots/${name}`, import.meta.url), 'utf8');
  const R1_BODY = 'User-agent: *\nAllow: /\n\nUser-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: GPTBot\nDisallow: /\n';
  // Fixtures that Disallow:/ via `*` must still Allow:/ the lumen crawler group,
  // or the audit gate refuses the seed before any rule runs (run.ts throws
  // LumenSeedDisallowedError). The lumen group touches no data-file token.
  const R6_BODY = 'User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nAllow: /\n\nUser-agent: lumen\nAllow: /\n';
  const R6_REVERSE_BODY = 'User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nDisallow: /\n';
  const BLOCK_ALL_BODY = 'User-agent: *\nDisallow: /\n\nUser-agent: lumen\nAllow: /\n';
  const matrixIssues = (report: Awaited<ReturnType<typeof audit>>) =>
    report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-crawler-access');

  it('R1: one search bot blocked (named) and one training bot blocked; preference unset; no advice', async () => {
    const report = await audit({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: R1_BODY },
    });
    const issues = matrixIssues(report);
    expect(issues).toHaveLength(1); // own-group blocks: no contradiction finding
    const matrix = issues[0];
    expect(matrix?.message).toContain('search 7/8 allowed (blocked: OAI-SearchBot)');
    expect(matrix?.message).toContain('training 6/7 allowed (blocked: GPTBot)');
    expect(matrix?.message).toContain('preference: unset');
    // The full matrix rides in structured evidence, not in evidence.snippet.
    expect(matrix?.evidence.snippet).toBeUndefined();
    expect(matrix?.evidence.details).toBeDefined();
    expect(matrix?.message.toLowerCase()).not.toMatch(/we recommend blocking|you should block training/);
  });

  it('R2: the summary line stays ≤240 chars for every matrix fixture', async () => {
    const bodies = [R1_BODY, R6_BODY, R6_REVERSE_BODY, BLOCK_ALL_BODY, robotsFixture('cloudflare-managed.txt')];
    for (const body of bodies) {
      const report = await audit({
        [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body },
      });
      for (const i of matrixIssues(report)) {
        expect(i.message.length, `${body.slice(0, 40)}…`).toBeLessThanOrEqual(240);
      }
    }
    const absent = await audit({
      [`${ORIGIN}/robots.txt`]: { status: 404, contentType: 'text/plain', body: '' },
    });
    for (const i of matrixIssues(absent)) {
      expect(i.message.length, 'absent').toBeLessThanOrEqual(240);
    }
  });

  it('R3: JSON details carry one row per data-file token with the full field set', async () => {
    const report = await audit({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: R1_BODY },
    });
    const details = matrixIssues(report)[0]?.evidence.details;
    expect(isAiCrawlerMatrixDetails(details)).toBe(true);
    if (!isAiCrawlerMatrixDetails(details)) return;
    expect(details.asOf).toBe(AI_USER_AGENTS.asOf);
    expect(details.schemaVersion).toBe(AI_USER_AGENTS.schemaVersion);
    expect(details.matrix).toHaveLength(AI_USER_AGENTS.entries.length);
    for (const row of details.matrix) {
      expect(row.token).toMatch(/^[A-Za-z_-]+$/);
      expect(typeof row.vendor).toBe('string');
      expect(typeof row.purpose).toBe('string');
      expect(typeof row.allowed).toBe('boolean');
      expect(typeof row.matchedGroup).toBe('string');
      expect('line' in row, `${row.token} has line`).toBe(true);
      expect(row.line === null || typeof row.line === 'number').toBe(true);
      expect(typeof row.obeysRobots).toBe('string');
    }
    expect(details.sources.length).toBeGreaterThan(0);
    for (const s of details.sources) {
      expect(s.sourceUrl.startsWith('https://')).toBe(true);
    }
  });

  it('R5 (JSON side): may-not-apply rows carry the label and the vendor IP list URL', async () => {
    const report = await audit({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: R1_BODY },
    });
    const details = matrixIssues(report)[0]?.evidence.details;
    expect(isAiCrawlerMatrixDetails(details)).toBe(true);
    if (!isAiCrawlerMatrixDetails(details)) return;
    const byToken = new Map(details.matrix.map((r) => [r.token, r]));
    for (const token of ['ChatGPT-User', 'Google-Agent', 'Perplexity-User', 'Amzn-User', 'meta-externalfetcher']) {
      expect(byToken.get(token)?.note, token).toBe(MAY_NOT_APPLY_LABEL);
    }
    expect(byToken.get('ChatGPT-User')?.ipListUrl).toBe('https://openai.com/chatgpt-user.json');
    expect(byToken.get('Perplexity-User')?.ipListUrl).toBe('https://www.perplexity.ai/perplexity-user.json');
  });

  it('review1: wafNoteFor covers future obeysRobots:no user-fetch entries too', () => {
    const no = wafNoteFor({ purpose: 'user-fetch', obeysRobots: 'no', ipListUrl: 'https://example.com/ip.json' });
    expect(no).toContain("robots.txt alone can't block these");
    expect(no).toContain("use a WAF with the vendor's IP list");
    expect(no).toContain('https://example.com/ip.json');
    const noWithoutUrl = wafNoteFor({ purpose: 'user-fetch', obeysRobots: 'no' });
    expect(noWithoutUrl).toContain('no vendor IP list URL documented');
    expect(wafNoteFor({ purpose: 'user-fetch', obeysRobots: 'yes' })).toBeUndefined();
    expect(wafNoteFor({ purpose: 'training', obeysRobots: 'no' })).toBeUndefined();
  });

  it('#55 to-do 4: user-triggered fetchers carry a neutral WAF/IP-list note with URL where known', async () => {
    const report = await audit({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: R1_BODY },
    });
    const details = matrixIssues(report)[0]?.evidence.details;
    expect(isAiCrawlerMatrixDetails(details)).toBe(true);
    if (!isAiCrawlerMatrixDetails(details)) return;
    const byToken = new Map(details.matrix.map((r) => [r.token, r]));
    // Only user-fetch tokens whose vendor says robots.txt may not apply (partial)
    // carry "robots.txt alone can't block these"; obeysRobots:yes rows stay consistent.
    const userFetchRows = details.matrix.filter((r) => r.purpose === 'user-fetch' && r.obeysRobots === 'partial');
    expect(userFetchRows.length).toBeGreaterThan(0);
    for (const row of userFetchRows) {
      expect(row.wafNote, `${row.token} wafNote`).toBeDefined();
      expect(row.wafNote, row.token).toContain("robots.txt alone can't block these");
      expect(row.wafNote, row.token).toContain("use a WAF with the vendor's IP list");
      if (row.ipListUrl !== undefined) expect(row.wafNote, row.token).toContain(row.ipListUrl);
      else expect(row.wafNote, row.token).toContain('no vendor IP list URL documented');
    }
    for (const row of details.matrix.filter((r) => r.purpose === 'user-fetch' && r.obeysRobots === 'yes')) {
      expect(row.wafNote, `${row.token} obeys robots.txt — no contradictory note`).toBeUndefined();
    }
    expect(byToken.get('ChatGPT-User')?.wafNote).toContain('https://openai.com/chatgpt-user.json');
    expect(byToken.get('Perplexity-User')?.wafNote).toContain('https://www.perplexity.ai/perplexity-user.json');
    expect(byToken.get('Google-Agent')?.wafNote).toContain('no vendor IP list URL documented');
    // Neutral wording: no policy recommendation.
    for (const row of userFetchRows) {
      expect(row.wafNote ?? '', row.token).not.toMatch(/(should|recommend(ed)?)\s+(block|allow|disallow)/i);
    }
  });

  it('R6: contradiction fires for star-blocked search + own-allowed training, not the reverse', async () => {
    const report = await audit({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: R6_BODY },
    });
    const issues = matrixIssues(report);
    expect(issues).toHaveLength(2);
    const contra = issues.find((i) => i.message.includes('blocked by the * group'));
    expect(contra?.severity).toBe('info');
    expect(contra?.message).toContain("OpenAI's search bot");
    expect(contra?.message).toContain('OAI-SearchBot');
    expect(contra?.message).toContain('GPTBot');
    expect(contra?.message).toContain('is allowed');

    const reverse = await audit({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: R6_REVERSE_BODY },
    });
    // Training blocked while search is allowed is common and deliberate: silent.
    expect(matrixIssues(reverse)).toHaveLength(1);
  });

  it('R8: bypassed → matrix unknown; absent → all-allowed rows; 5xx/429 → unreachable, no matrix', async () => {
    const bypassed = await audit({}, { respectRobots: false });
    const bypassedIssues = matrixIssues(bypassed);
    expect(bypassedIssues).toHaveLength(1);
    expect(bypassedIssues[0]?.message).toContain('matrix unknown');

    const absent = await audit({
      [`${ORIGIN}/robots.txt`]: { status: 404, contentType: 'text/plain', body: '' },
    });
    const absentIssues = matrixIssues(absent);
    expect(absentIssues).toHaveLength(1);
    expect(absentIssues[0]?.message).toContain('robots.txt absent');
    const details = absentIssues[0]?.evidence.details;
    expect(isAiCrawlerMatrixDetails(details)).toBe(true);
    if (!isAiCrawlerMatrixDetails(details)) return;
    expect(details.preference).toBe('unset');
    for (const row of details.matrix) {
      expect(row.allowed, row.token).toBe(true);
      expect(row.matchedGroup, row.token).toBe('none');
    }

    for (const status of [500, 503, 429]) {
      await expect(
        audit({ [`${ORIGIN}/robots.txt`]: { status, contentType: 'text/plain', body: 'nope' } }),
        `robots ${status}`,
      ).rejects.toThrow(LumenRobotsUnreachableError);
    }
  });

  it('R9: no message or fixHint in any matrix fixture recommends a training policy', async () => {
    const bodies = [R1_BODY, R6_BODY, R6_REVERSE_BODY, BLOCK_ALL_BODY, robotsFixture('cloudflare-managed.txt')];
    const texts: string[] = [];
    for (const body of bodies) {
      const report = await audit({
        [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body },
      });
      for (const i of matrixIssues(report)) {
        texts.push(i.message, i.fixHint ?? '');
      }
    }
    const absent = await audit({ [`${ORIGIN}/robots.txt`]: { status: 404, contentType: 'text/plain', body: '' } });
    for (const i of matrixIssues(absent)) texts.push(i.message, i.fixHint ?? '');
    expect(texts.length).toBeGreaterThan(5);
    for (const t of texts) {
      expect(t, t).not.toMatch(/(should|recommend(ed)?)\s+(block|allow|disallow)/i);
    }
  });

  it('R10: Cloudflare managed robots.txt — eight own-group blocks, search allowed via star, unset preference', async () => {
    const report = await audit({
      [`${ORIGIN}/robots.txt`]: { status: 200, contentType: 'text/plain', body: robotsFixture('cloudflare-managed.txt') },
    });
    const details = matrixIssues(report)[0]?.evidence.details;
    expect(isAiCrawlerMatrixDetails(details)).toBe(true);
    if (!isAiCrawlerMatrixDetails(details)) return;
    const byToken = new Map(details.matrix.map((r) => [r.token, r]));
    // The eight managed Disallow groups (the Content-signal line parses inertly).
    for (const token of ['Amazonbot', 'Applebot-Extended', 'Bytespider', 'CCBot', 'ClaudeBot', 'Google-Extended', 'GPTBot', 'meta-externalagent']) {
      expect(byToken.get(token)?.allowed, token).toBe(false);
      expect(byToken.get(token)?.matchedGroup, token).toBe('own');
    }
    for (const token of ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot']) {
      expect(byToken.get(token)?.allowed, token).toBe(true);
      expect(byToken.get(token)?.matchedGroup, token).toBe('star');
    }
    expect(details.preference).toBe('unset');
  });

  it('R7: data-file provenance (asOf + schema) is recorded in the report', async () => {
    const report = await audit({});
    const warnings = report.configSnapshot.discoveryWarnings as string[];
    expect(warnings.some((w) => w === `ai_user_agents_asOf:${AI_USER_AGENTS.asOf}`)).toBe(true);
    expect(warnings.some((w) => w === `ai_user_agents_schema:${AI_USER_AGENTS.schemaVersion}`)).toBe(true);
    expect(warnings.some((w) => w.startsWith('ai_crawler_uas_'))).toBe(false);
  });

  it('a hostile JSON-LD size bomb is bounded: the byte cap truncates with a notice, no hang', async () => {
    // 1.5 MB payload — under the 2 MB page cap so the JSON-LD parser RUNS.
    const bomb = `{"@context":"https://schema.org","@type":"Product","payload":"${'x'.repeat(1_500_000)}"}`;
    const started = Date.now();
    const report = await audit({
      [`${ORIGIN}/`]: { status: 200, contentType: 'text/html', body: page(`<script type="application/ld+json">${bomb}</script>`) },
    });
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'structured-data-invalid');
    expect(issues.some((i) => i.message.includes('byte cap'))).toBe(true);
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it('an unparseable JSON-LD block emits a parse-error issue, never a crash', async () => {
    const report = await audit({
      [`${ORIGIN}/`]: { status: 200, contentType: 'text/html', body: page('<script type="application/ld+json">{broken</script>') },
    });
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'structured-data-invalid');
    expect(issues.some((i) => i.message.includes('does not parse'))).toBe(true);
  });

  it('sitemap XML entity expansion is inert (cheerio does not resolve DTD entities)', async () => {
    const evil = '<?xml version="1.0"?><!DOCTYPE urlset [<!ENTITY a "AAAA"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/&b;</loc></url></urlset>';
    const report = await audit({
      [`${ORIGIN}/s.xml`]: { status: 200, contentType: 'application/xml', body: evil },
    });
    const sitemapIssues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'sitemap-invalid');
    expect(sitemapIssues.some((i) => i.message.includes('malformed'))).toBe(false); // parses without expansion
    // M18: the entity stays LITERAL (no billion-laughs-style expansion)
    expect(sitemapIssues.some((i) => i.message.includes('AAAA'))).toBe(false);
  });
});

describe('the opt-in external-link check (E1.6, reviewer I2 — engine level)', () => {
  const externalSite = (over: Record<string, FakeRoute> = {}): Record<string, FakeRoute> => ({
    [`${ORIGIN}/robots.txt`]: { status: 404, contentType: 'text/plain', body: '' },
    [`${ORIGIN}/`]: { status: 200, contentType: 'text/html', body: page('<a href="https://dead.example/x">d</a><a href="https://gone.example/y">g</a>') },
    ...over,
  });

  it('OFF by default: no external requests without crawl.checkExternal', async () => {
    const report = await audit(externalSite());
    expect(report.pages.flatMap((p) => p.issues).some((i) => i.ruleId === 'broken-external-link')).toBe(false);
  });

  it('HEAD issued; cap bounds the fetches; broken 404 flagged', async () => {
    const report = await audit(externalSite(), { crawl: { checkExternal: true, externalLinkCap: 1 } });
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'broken-external-link');
    // cap 1: exactly ONE external fetch happened → exactly one finding + the info header
    expect(issues.filter((i) => i.severity === 'info' && i.message.includes('checked 1 external links'))).toHaveLength(1);
    expect(issues.some((i) => i.message.includes('dead.example'))).toBe(true);
    expect(issues.some((i) => i.message.includes('gone.example'))).toBe(false); // capped before reaching it
  });

  it('GET fallback after HEAD 405; 5xx flagged; 200 silent', async () => {
    // FakeFetcher models the core contract: statuses >= 500 throw post-retry,
    // so the 5xx external host surfaces as a broken-link finding.
    const okSite = externalSite({
      'https://gone.example/y': { status: 500 },
    });
    const report = await runSiteAudit(
      new URL(ORIGIN),
      { crawl: { checkExternal: true } },
      makeTestDeps(new FakeFetcher(okSite)),
    );
    const issues = report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'broken-external-link');
    expect(issues.some((i) => i.message.includes('gone.example'))).toBe(true); // 5xx flagged
  });
});

describe('ai-policy-consistency (#56 C-cases)', () => {
  const robotsFixture = (name: string): string =>
    readFileSync(new URL(`./testing/fixtures/robots/${name}`, import.meta.url), 'utf8');
  const robotsRoute = (body: string): FakeRoute => ({ status: 200, contentType: 'text/plain', body });
  const tdmRoute = (body: string): FakeRoute => ({ status: 200, contentType: 'application/json', body });
  const seedRoute = (head: string, headers?: Record<string, string>): FakeRoute => ({
    status: 200, contentType: 'text/html', headers, body: page('', head),
  });
  const HEAD = '<title>Ample page title length</title><meta name="description" content="An adequately long meta description for the page.">';

  const C1_ROBOTS = 'User-agent: *\nAllow: /\nContent-Signal: ai-train=no\n';
  const C2_ROBOTS = 'User-agent: *\nAllow: /\nContent-Signal: ai-train=yes\n\nUser-agent: __usage_ai-training\nDisallow: /\n';
  const C3_ROBOTS = 'User-agent: *\nAllow: /\nContent-Usage: train-ai=n\n';
  const C3_DISALLOWED_ROBOTS = 'User-agent: *\nDisallow: /\nContent-Usage: train-ai=n\n\nUser-agent: lumen\nAllow: /\n';
  const C4_ROBOTS = 'User-agent: *\nContent-Signal: search=yes\nAllow: /\n\nUser-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: Claude-SearchBot\nDisallow: /\n\nUser-agent: PerplexityBot\nDisallow: /\n';
  const C5_HEAD = `${HEAD}<meta name="robots" content="noai">`;
  const C6_ROBOTS = 'User-agent: *\nAllow: /\n\nUser-agent: __usage_ai-training\nAllow: /\n';
  const C6_TDM = '[{"location":"/*","tdm-reservation":1}]';
  const C7_HEAD = `${HEAD}<meta name="Bingbot" content="ai-training:disallow">`;
  const C9_ROBOTS = 'User-agent: *\nAllow: /\n';
  const C10_ROBOTS = 'User-agent: *\nAllow: /\nContent-Signal: ai-train=no\n\nUser-agent: __usage_ai-training\nDisallow: /\n';
  const C10_HEAD = `${HEAD}<meta name="Bingbot" content="ai-training:disallow">`;
  const C10_TDM = '[{"location":"/*","tdm-reservation":1,"tdm-policy":"https://example.com/policy.json"}]';

  const POLICY_FIXTURES: { id: string; over: Record<string, FakeRoute> }[] = [
    { id: 'C1', over: { [`${ORIGIN}/robots.txt`]: robotsRoute(C1_ROBOTS) } },
    { id: 'C2', over: { [`${ORIGIN}/robots.txt`]: robotsRoute(C2_ROBOTS) } },
    { id: 'C3', over: { [`${ORIGIN}/robots.txt`]: robotsRoute(C3_ROBOTS) } },
    { id: 'C4', over: { [`${ORIGIN}/robots.txt`]: robotsRoute(C4_ROBOTS) } },
    { id: 'C5', over: { [`${ORIGIN}/robots.txt`]: robotsRoute(C9_ROBOTS), [`${ORIGIN}/`]: seedRoute(C5_HEAD) } },
    { id: 'C6', over: { [`${ORIGIN}/robots.txt`]: robotsRoute(C6_ROBOTS), [`${ORIGIN}/.well-known/tdmrep.json`]: tdmRoute(C6_TDM) } },
    { id: 'C7', over: { [`${ORIGIN}/robots.txt`]: robotsRoute(C6_ROBOTS), [`${ORIGIN}/`]: seedRoute(C7_HEAD) } },
    { id: 'C8', over: { [`${ORIGIN}/robots.txt`]: robotsRoute(robotsFixture('cloudflare-managed.txt')) } },
    { id: 'C9', over: { [`${ORIGIN}/robots.txt`]: robotsRoute(C9_ROBOTS) } },
    { id: 'C10', over: { [`${ORIGIN}/robots.txt`]: robotsRoute(C10_ROBOTS), [`${ORIGIN}/`]: seedRoute(C10_HEAD), [`${ORIGIN}/.well-known/tdmrep.json`]: tdmRoute(C10_TDM) } },
    { id: 'T4-rule', over: { [`${ORIGIN}/robots.txt`]: robotsRoute(C9_ROBOTS), [`${ORIGIN}/.well-known/tdmrep.json`]: tdmRoute('[{"location":') } },
  ];

  const policyIssues = (report: Awaited<ReturnType<typeof audit>>) =>
    report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'ai-policy-consistency');
  const sourcesOf = (report: Awaited<ReturnType<typeof audit>>): AiPolicySourcesDetails => {
    const details = policyIssues(report).map((i) => i.evidence.details).find(isAiPolicySourcesDetails);
    if (details === undefined) throw new Error('no ai-policy sources table in report');
    return details;
  };
  const rowBySource = (report: Awaited<ReturnType<typeof audit>>, source: string) =>
    sourcesOf(report).sources.find((r) => r.source === source)!;

  it('C1: signal no + training allowed + no shared group → info', async () => {
    const report = await audit(POLICY_FIXTURES[0]!.over);
    const issues = policyIssues(report);
    expect(issues).toHaveLength(2);
    expect(issues[0]!.message).toBe('AI usage signals: 1 source found, 1 conflict');
    expect(issues[1]!.severity).toBe('info');
    expect(issues[1]!.message).toContain('sets no shared training preference');
  });

  it('C2: signal yes vs shared Disallow → warning, with line numbers', async () => {
    const report = await audit(POLICY_FIXTURES[1]!.over);
    const issues = policyIssues(report);
    const contra = issues.filter((i) => i.severity === 'warning');
    expect(contra).toHaveLength(1);
    expect(contra[0]!.message).toContain('opposes it');
    expect(rowBySource(report, 'shared training token (__usage_ai-training)').line).toBe(6);
    expect(rowBySource(report, 'Content-Signal').line).toBe(3);
  });

  it('C3: usage n without the shared token → info; P14: no trigger on disallowed paths', async () => {
    const report = await audit(POLICY_FIXTURES[2]!.over);
    const issues = policyIssues(report);
    expect(issues).toHaveLength(2);
    expect(issues[1]!.severity).toBe('info');
    expect(issues[1]!.message).toContain('sets no shared training preference');
    const disallowed = await audit({ [`${ORIGIN}/robots.txt`]: robotsRoute(C3_DISALLOWED_ROBOTS) });
    expect(policyIssues(disallowed).filter((i) => i.message.includes('train-ai=n'))).toEqual([]);
  });

  it('C4: signal search=yes + the three AI search bots blocked → warning', async () => {
    const report = await audit(POLICY_FIXTURES[3]!.over);
    const contra = policyIssues(report).filter((i) => i.severity === 'warning');
    expect(contra).toHaveLength(1);
    expect(contra[0]!.message).toContain('AI search bots are blocked');
  });

  it('C5: noai meta → info naming the alternatives as options', async () => {
    const report = await audit(POLICY_FIXTURES[4]!.over);
    const issues = policyIssues(report);
    expect(issues).toHaveLength(2);
    expect(issues[1]!.severity).toBe('info');
    expect(issues[1]!.message).toContain('no vendor documents honoring');
    expect(issues[1]!.message).toContain('__usage_ai-training');
    expect(issues[1]!.message).toContain("Bing's ai-training page tag");
    expect(issues[1]!.message).toContain('noarchive');
  });

  it('C6: TDM reservation vs shared Allow → warning', async () => {
    const report = await audit(POLICY_FIXTURES[5]!.over);
    const contra = policyIssues(report).filter((i) => i.severity === 'warning');
    expect(contra).toHaveLength(1);
    expect(contra[0]!.message).toContain('TDMRep reserves the seed path');
    expect(rowBySource(report, 'TDMRep (file)').train).toBe('reserved (1)');
  });

  it('C7: Bing disallow tag vs shared Allow → warning', async () => {
    const report = await audit(POLICY_FIXTURES[6]!.over);
    const contra = policyIssues(report).filter((i) => i.severity === 'warning');
    expect(contra).toHaveLength(1);
    expect(contra[0]!.message).toContain("Bing's page tag disallows training");
  });

  it('C8: Cloudflare managed fixture → signal row + eight blocked bots, info only', async () => {
    const report = await audit(POLICY_FIXTURES[7]!.over);
    const issues = policyIssues(report);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('info');
    const signal = rowBySource(report, 'Content-Signal');
    expect(signal.train).toBe('no');
    expect(signal.search).toBe('yes');
    expect(signal.raw).toContain('use=reference (experimental)');
    const robots = rowBySource(report, 'robots.txt groups');
    for (const token of ['Amazonbot', 'Applebot-Extended', 'Bytespider', 'CCBot', 'ClaudeBot', 'Google-Extended', 'GPTBot', 'meta-externalagent']) {
      expect(robots.raw, token).toContain(token);
    }
  });

  it('C9: nothing present → one info; every row says not present', async () => {
    const report = await audit(POLICY_FIXTURES[8]!.over);
    const issues = policyIssues(report);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toBe('no AI usage preferences found');
    const sources = sourcesOf(report).sources;
    expect(sources).toHaveLength(10);
    for (const row of sources) {
      for (const cell of [row.train, row.search, row.grounding]) {
        expect(['not present', '—'], `${row.source} cell`).toContain(cell);
      }
    }
  });

  it('C10: all sources agree → zero warnings', async () => {
    const report = await audit(POLICY_FIXTURES[9]!.over);
    const issues = policyIssues(report);
    expect(issues.filter((i) => i.severity === 'warning' || i.severity === 'error')).toEqual([]);
    expect(rowBySource(report, 'Content-Signal').train).toBe('no');
    expect(rowBySource(report, 'shared training token (__usage_ai-training)').train).toContain('oppose');
    expect(rowBySource(report, 'Bing page tags').train).toBe('disallow');
    expect(rowBySource(report, 'TDMRep (file)').train).toBe('reserved (1)');
  });

  it('T4 at rule level: malformed tdmrep.json → one info finding', async () => {
    const report = await audit(POLICY_FIXTURES[10]!.over);
    const issues = policyIssues(report);
    expect(issues.map((i) => i.message)).toContain('/.well-known/tdmrep.json is malformed and states no reservation');
    expect(rowBySource(report, 'TDMRep (file)').train).toBe('malformed');
  });

  it('C-table: exactly one issue carries details.sources per audit', async () => {
    for (const fixture of POLICY_FIXTURES) {
      const report = await audit(fixture.over);
      const withSources = policyIssues(report).filter((i) => isAiPolicySourcesDetails(i.evidence.details));
      expect(withSources, fixture.id).toHaveLength(1);
    }
  });

  it('C-table: rows carry the full shape with fixed-vocabulary maturity', async () => {
    for (const fixture of POLICY_FIXTURES) {
      const report = await audit(fixture.over);
      for (const row of sourcesOf(report).sources) {
        expect(typeof row.source, fixture.id).toBe('string');
        expect(['site', 'page (seed)'], fixture.id).toContain(row.scope);
        for (const cell of [row.train, row.search, row.grounding, row.raw]) {
          expect(typeof cell, `${fixture.id} ${row.source}`).toBe('string');
        }
        expect(['IETF draft', 'vendor convention', 'W3C CG report', 'non-standard'], `${fixture.id} ${row.source}`).toContain(row.maturity);
        expect(typeof row.honoredBy, `${fixture.id} ${row.source}`).toBe('string');
      }
    }
  });

  it('C-table: summary lines stay ≤240 chars', async () => {
    for (const fixture of POLICY_FIXTURES) {
      const report = await audit(fixture.over);
      for (const i of policyIssues(report)) {
        expect(i.message.length, `${fixture.id} ${i.message.slice(0, 40)}`).toBeLessThanOrEqual(240);
      }
    }
  });

  it('T-fetch gating: tdmrep.json is fetched only when ai-policy-consistency runs', async () => {
    const tdmUrl = `${ORIGIN}/.well-known/tdmrep.json`;
    const gated = new FakeFetcher(routes({ [`${ORIGIN}/robots.txt`]: robotsRoute(C9_ROBOTS) }));
    await runSiteAudit(new URL(ORIGIN), { only: ['title-missing'] }, makeTestDeps(gated));
    expect(gated.countFor(tdmUrl)).toBe(0);
    const full = new FakeFetcher(routes({ [`${ORIGIN}/robots.txt`]: robotsRoute(C9_ROBOTS) }));
    await runSiteAudit(new URL(ORIGIN), {}, makeTestDeps(full));
    expect(full.countFor(tdmUrl)).toBe(1);
  });

  it('#56 to-do 5: malformed Content-Usage header and Bing meta/header values produce a finding', async () => {
    const report = await audit({
      [`${ORIGIN}/robots.txt`]: robotsRoute(C9_ROBOTS),
      [`${ORIGIN}/`]: seedRoute(
        `${HEAD}<meta name="Bingbot" content="ai-training:maybe">`,
        { 'Content-Usage': 'train-ai=maybe', 'X-Robots-Tag': 'Bingbot: ai-grounding:maybe' },
      ),
    });
    const issues = policyIssues(report);
    const malformed = issues.filter((i) => /malformed/i.test(i.message));
    expect(malformed.length, issues.map((i) => i.message).join(' | ')).toBeGreaterThan(0);
    expect(malformed.every((i) => i.severity === 'info')).toBe(true);
    const text = malformed.map((i) => i.message).join(' | ');
    expect(text).toContain('Content-Usage');
    expect(text).toContain('train-ai');
    expect(text).toContain('ai-training');
    expect(text).toContain('ai-grounding');
    expect(text).toContain('maybe');
    expect(rowBySource(report, 'Content-Usage (header)').train).toBe('unknown');
  });

  it('review1: a normal Bingbot noindex/nocache page produces no malformed finding', async () => {
    const report = await audit({
      [`${ORIGIN}/robots.txt`]: robotsRoute(C9_ROBOTS),
      [`${ORIGIN}/`]: seedRoute(`${HEAD}<meta name="bingbot" content="noindex, nocache">`),
    });
    const issues = policyIssues(report);
    expect(issues.some((i) => /malformed/i.test(i.message)), issues.map((i) => i.message).join(' | ')).toBe(false);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toBe('no AI usage preferences found');
  });

  it('C11: no message or fixHint recommends a training/search policy', async () => {
    const re = /(should|recommend(ed)?)\s+(block|allow|disallow)/i;
    for (const fixture of POLICY_FIXTURES) {
      const report = await audit(fixture.over);
      for (const i of policyIssues(report)) {
        expect(i.message, `${fixture.id} message`).not.toMatch(re);
        expect(i.fixHint ?? '', `${fixture.id} fixHint`).not.toMatch(re);
      }
    }
  });
});

describe('llms-txt deployment e2e (#57 Phase 2)', () => {
  const MINIMAL = '# Name\n\n> Summary here.\n\n## Docs\n\n- [a](https://example.com/a)\n';
  const llmsRoute = (body: string, contentType = 'text/markdown'): FakeRoute => ({ status: 200, contentType, body });
  const llmsIssues = (report: Awaited<ReturnType<typeof audit>>) =>
    report.pages.flatMap((p) => p.issues).filter((i) => i.ruleId === 'llms-txt');

  it('HTML catch-all served as HTML', async () => {
    const report = await audit(
      { [`${ORIGIN}/llms.txt`]: llmsRoute(`<!doctype html><html><body>${'x'.repeat(100)}`, 'text/html') },
      { only: ['llms-txt'] },
    );
    const issues = llmsIssues(report);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('served as HTML');
  });

  it('5xx → temporarily unavailable', async () => {
    const report = await audit({ [`${ORIGIN}/llms.txt`]: { status: 500, passStatus: true } }, { only: ['llms-txt'] });
    expect(llmsIssues(report)[0]!.message).toContain('temporarily unavailable (HTTP 500)');
  });

  it('429 → rate limited', async () => {
    const report = await audit({ [`${ORIGIN}/llms.txt`]: { status: 429, passStatus: true } }, { only: ['llms-txt'] });
    expect(llmsIssues(report)[0]!.message).toContain('rate limited (HTTP 429)');
  });

  it('404 → absent', async () => {
    const report = await audit({}, { only: ['llms-txt'] });
    expect(llmsIssues(report)[0]!.message).toContain('absent (HTTP 404)');
  });

  it('minimal valid file → pass, no issue', async () => {
    // #57 Phase 3: the same-origin link is now checked — route it 200 so the
    // file (not the link phase) is what passes here.
    const report = await audit(
      { [`${ORIGIN}/llms.txt`]: llmsRoute(MINIMAL), [`${ORIGIN}/a`]: { status: 200 } },
      { only: ['llms-txt'] },
    );
    expect(llmsIssues(report)).toEqual([]);
  });

  it('H2 in preamble reports its line', async () => {
    const report = await audit(
      {
        [`${ORIGIN}/llms.txt`]: llmsRoute(`## S\n\n- [a](https://example.com/a)\n${'pad '.repeat(20)}`),
        [`${ORIGIN}/a`]: { status: 200 },
      },
      { only: ['llms-txt'] },
    );
    const issues = llmsIssues(report);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('line 1');
  });
});

describe('bot-challenge crawl reporting (#58 stage 2)', () => {
  const challengeFixture = (name: string): string =>
    readFileSync(new URL(`./testing/fixtures/challenge/${name}`, import.meta.url), 'utf8');
  // Site rules still attribute to the seed row; the allow-list governs PAGE rules only.
  const pageRuleIds = new Set(BUILT_IN_RULES.filter((r) => r.kind === 'page').map((r) => r.id));
  const SAFE = new Set(['bot-challenge', 'status-error', 'response-latency']);
  const pageIds = (report: Awaited<ReturnType<typeof audit>>): string[] =>
    report.pages[0]!.issues.map((i) => i.ruleId).filter((id) => pageRuleIds.has(id));

  it('a 403 challenge seed yields bot-challenge and only safe-rule page issues', async () => {
    const report = await audit({
      [`${ORIGIN}/`]: {
        status: 403,
        contentType: 'text/html',
        body: challengeFixture('cloudflare-just-a-moment.html'),
      },
    });
    const ids = pageIds(report);
    expect(ids).toContain('bot-challenge');
    expect(ids.every((id) => SAFE.has(id))).toBe(true);
    expect(ids).not.toContain('thin-content');
  });

  it('a 200 challenge body likewise yields bot-challenge without thin-content', async () => {
    const report = await audit({
      [`${ORIGIN}/`]: { status: 200, contentType: 'text/html', body: challengeFixture('challenge-200.html') },
    });
    const ids = pageIds(report);
    expect(ids).toContain('bot-challenge');
    expect(ids.every((id) => SAFE.has(id))).toBe(true);
    expect(ids).not.toContain('thin-content');
    expect(ids).not.toContain('status-error'); // 200: nothing broken about the status itself
  });

  it('guard: a normal thin page still yields thin-content and no bot-challenge', async () => {
    const report = await audit({
      [`${ORIGIN}/`]: { status: 200, contentType: 'text/html', body: page('<p>tiny</p>') },
    });
    const ids = pageIds(report);
    expect(ids).toContain('thin-content');
    expect(ids).not.toContain('bot-challenge');
  });
});
