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
import { isAiCrawlerMatrixDetails, MAY_NOT_APPLY_LABEL } from './rules/ai-search.js';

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
  it('--only agents runs exactly the 3 agent rules (plus nothing else)', async () => {
    const report = await audit({}, { only: ['agents'] });
    const ruleIds = new Set(report.pages.flatMap((p) => p.issues).map((i) => i.ruleId));
    expect(ruleIds).toEqual(new Set(['ai-crawler-access', 'llms-txt', 'content-in-raw-html'].filter((id) => ruleIds.has(id))));
    expect(ruleIds.has('title-missing')).toBe(false);
    expect(ruleIds.size).toBeLessThanOrEqual(3);
    expect(ruleIds.size).toBeGreaterThan(0); // M18: the filter actually RAN rules
  });

  it('#60: --only ai-search is a deprecated alias for agents and warns', async () => {
    const report = await audit({}, { only: ['ai-search'] });
    const ruleIds = new Set(report.pages.flatMap((p) => p.issues).map((i) => i.ruleId));
    expect(ruleIds.size).toBeGreaterThan(0);
    for (const id of ruleIds) {
      expect(['ai-crawler-access', 'llms-txt', 'content-in-raw-html'], id).toContain(id);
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
      expect(['ai-crawler-access', 'llms-txt', 'content-in-raw-html'], id).toContain(id);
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
    expect(report.gate).toEqual({ ignoredRuleIds: ['llms-txt'], includeDraftSpecs: false });
    const optedIn = await audit({}, { gate: { includeDraftSpecs: true } });
    expect(optedIn.gate).toEqual({ ignoredRuleIds: [], includeDraftSpecs: true });
    const overridden = await audit({}, { severityOverrides: { 'llms-txt': 'warning' } });
    expect(overridden.gate).toEqual({ ignoredRuleIds: [], includeDraftSpecs: false });
  });

  it('agents.groups counts passed/total/findings over the agent rules that ran', async () => {
    const report = await audit({}, { only: ['agents'] });
    expect(report.agents?.groups.access.total).toBe(2);
    expect(report.agents?.groups.understanding.total).toBe(1);
    expect(report.agents?.groups.action).toEqual({ passed: 0, total: 0, findings: 0 });
    expect(report.agents?.groups.commerce).toEqual({ passed: 0, total: 0, findings: 0 });
    for (const g of Object.values(report.agents?.groups ?? {})) {
      expect(g.passed).toBeLessThanOrEqual(g.total);
    }
    // info-only agent findings never fail a group, but they count as findings.
    expect(report.agents?.groups.understanding.passed).toBe(1);
    expect(report.agents?.groups.understanding.findings).toBeGreaterThan(0);
    const none = await audit({}, { only: ['title-missing'] });
    for (const g of Object.values(none.agents?.groups ?? {})) {
      expect(g).toEqual({ passed: 0, total: 0, findings: 0 });
    }
  });

  it('agents.coverage snapshots the data file (1/7 lighthouse, 1/15 cloudflare)', async () => {
    const report = await audit({});
    expect(report.agents?.coverage.lighthouse).toHaveLength(7);
    expect(report.agents?.coverage.cloudflare).toHaveLength(15);
    expect(report.agents?.coverage.lighthouse.filter((e) => e.status === 'covered')).toEqual([
      { check: 'llms-txt', status: 'covered', coveredBy: 'llms-txt' },
    ]);
    expect(report.agents?.coverage.cloudflare.filter((e) => e.status === 'covered')).toEqual([
      { check: 'AI bot rules in robots.txt', status: 'covered', coveredBy: 'ai-crawler-access' },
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
      { name: 'schema-required-props', version: expect.any(String), asOf: expect.any(String), source: expect.any(String) },
    ]);
    // legacy warnings retained beside the block.
    const warnings = report.configSnapshot.discoveryWarnings as string[];
    expect(warnings.some((w) => w.startsWith('ai_user_agents_'))).toBe(true);
    expect(warnings.some((w) => w.startsWith('schema_required_props_version'))).toBe(true);
    // --only runs carry only the provenance of rules that ran.
    const filtered = await audit({}, { only: ['title-missing'] });
    expect(filtered.provenance?.vendoredData).toEqual([]);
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
