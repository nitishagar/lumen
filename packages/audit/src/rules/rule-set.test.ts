import { describe, expect, it } from 'vitest';
import { ConfigError } from '@lumen-seo/core';
import type { AuditRule } from '@lumen-seo/core';
import { resolveAuditConfig, EVIDENCE_CAP } from '../config.js';
import { runSiteAudit } from '../run.js';
import type { RuleContext } from '../types.js';
import { BUILT_IN_RULE_IDS, BUILT_IN_RULES, builtInRuleMetadata, computeIgnoredRuleIds, createRuleSet } from './rule-set.js';
import { FakeFetcher } from '../testing/fake-fetcher.js';
import type { FakeRoute } from '../testing/fake-fetcher.js';
import { makeTestDeps } from '../testing/deps.js';
import { makePage } from '../testing/page.js';

const ORIGIN = 'https://example.com';
const ROBOTS = 'https://example.com/robots.txt';

const html = (body: string, head = '<title>Ample page title length</title>'): string =>
  `<!doctype html><html lang="en"><head>${head}</head><body>${body}</body></html>`;

const noRobots: FakeRoute = { status: 404, contentType: 'text/plain', body: '' };

const site = (body: string, head?: string): Record<string, FakeRoute> => ({
  [ROBOTS]: noRobots,
  'https://example.com/sitemap.xml': noRobots,
  'https://example.com/': { status: 200, contentType: 'text/html', body: html(body, head) },
});

const ruleCtx: RuleContext = { depth: 0, isSeed: true };

describe('rule-set configuration (I2)', () => {
  it('exposes unique built-in rule ids with metadata (registry-driven count)', () => {
    // Registry-driven (E1.6 grew the pack): uniqueness + id-shape are the invariant.
    expect(new Set(BUILT_IN_RULE_IDS).size).toBe(BUILT_IN_RULE_IDS.length);
    for (const id of BUILT_IN_RULE_IDS) expect(id).toMatch(/^[a-z0-9-]+$/);
    const meta = builtInRuleMetadata();
    expect(new Set(meta.map((m) => m.id)).size).toBe(meta.length);
    expect(meta.find((m) => m.id === 'title-missing')).toEqual({ id: 'title-missing', defaultSeverity: 'error', categories: ['meta'] });
    expect(meta.find((m) => m.id === 'hreflang-present')).toEqual({ id: 'hreflang-present', defaultSeverity: 'info', categories: ['meta'] });
    expect(meta.find((m) => m.id === 'duplicate-content')).toEqual({ id: 'duplicate-content', defaultSeverity: 'warning', categories: ['content'] });
  });

  it('rules: severity override applied from config', async () => {
    const fetcher = new FakeFetcher(site('<h1>a</h1><h1>b</h1>'));
    const report = await runSiteAudit(
      new URL(ORIGIN),
      { severityOverrides: { 'h1-multiple': 'error' } },
      makeTestDeps(fetcher),
    );
    const issue = report.pages[0]?.issues.find((i) => i.ruleId === 'h1-multiple');
    expect(issue?.severity).toBe('error'); // default is info
    expect(report.summary.countsBySeverity.error).toBeGreaterThanOrEqual(1);
  });

  it('rules: unknown rule id in config errors listing available ids', () => {
    const resolved = resolveAuditConfig({ severityOverrides: { 'no-such-rule': 'warning' } });
    expect(() => createRuleSet(resolved)).toThrow(ConfigError);
    try {
      createRuleSet(resolved);
    } catch (e) {
      const message = (e as ConfigError).details.map((d) => d.message).join('; ');
      expect(message).toContain('no-such-rule');
      for (const id of ['title-missing', 'broken-internal-link', 'og-tags-missing']) expect(message).toContain(id);
    }
  });

  it('rules: threshold override applied (title length, description length end-to-end; latency via rule-set)', async () => {
    const fetcher = new FakeFetcher(site('', '<title>A perfectly normal title</title><meta name="description" content="d">'));
    const tight = await runSiteAudit(
      new URL(ORIGIN),
      { thresholds: { titleMinChars: 40, descriptionMaxChars: 5 } },
      makeTestDeps(fetcher),
    );
    const ids = tight.pages[0]?.issues.map((i) => i.ruleId) ?? [];
    expect(ids).toContain('title-length'); // 27 chars < overridden min 40
    expect(ids).toContain('description-length'); // 1 char < default min 50

    // Latency: the fake fetcher is instantaneous (timingMs 0), so a full run
    // can never fire the rule; the override path is asserted on the rule the
    // rule-set produced — deterministic and honest.
    const resolved = resolveAuditConfig({ thresholds: { latencyMs: 5 } });
    const latencyRule = createRuleSet(resolved).pageRules.find((r) => r.id === 'response-latency');
    expect(latencyRule).toBeDefined();
    const over = await latencyRule!.check(makePage('<html></html>', { timingMs: 6 }), ruleCtx);
    expect(over).toHaveLength(1);
    expect(over[0]?.message).toContain('threshold 5ms');
    const under = await latencyRule!.check(makePage('<html></html>', { timingMs: 5 }), ruleCtx);
    expect(under).toEqual([]);
  });

  it('rules: latency threshold uses measured crawl timing (step-clock advances inside the timed window)', async () => {
    // First response is a RAW 429 (non-retrying transport): audit's single
    // retry honors Retry-After: 1 via the injected step-clock DURING the
    // timed fetch, so measured timingMs is ~1000 — measured, not fabricated.
    const routes: Record<string, FakeRoute | readonly FakeRoute[]> = {
      ...site(''),
      'https://example.com/': [
        { status: 429, contentType: 'text/html', body: '', headers: { 'retry-after': '1' }, passStatus: true },
        { status: 200, contentType: 'text/html', body: html('') },
      ],
    };
    const slow = await runSiteAudit(
      new URL(ORIGIN),
      { thresholds: { latencyMs: 500 } },
      makeTestDeps(new FakeFetcher(routes)),
    );
    const issue = slow.pages[0]?.issues.find((i) => i.ruleId === 'response-latency');
    expect(issue?.message).toContain('1000ms'); // the Retry-After sleep is part of measured latency
    expect(issue?.message).toContain('threshold 500ms'); // the OVERRIDE is in effect

    // boundary: the default 1500ms threshold leaves the same ~1000ms fetch silent
    const fast = await runSiteAudit(new URL(ORIGIN), {}, makeTestDeps(new FakeFetcher(routes)));
    expect(fast.pages[0]?.issues.some((i) => i.ruleId === 'response-latency')).toBe(false);
  });

  it('rules: evidence capped at 10 per rule per page with overflow marker', async () => {
    const links = Array.from({ length: 25 }, (_, i) => `<a href="/gone-${i}">g${i}</a>`).join('');
    const routes: Record<string, FakeRoute> = site(links);
    for (let i = 0; i < 25; i++) {
      routes[`https://example.com/gone-${i}`] = { status: 404, contentType: 'text/html', body: html('') };
    }
    const fetcher = new FakeFetcher(routes);
    // budget must cover seed + all 25 targets, else fewer than 10 broken
    // links exist and the cap could never trigger
    const report = await runSiteAudit(new URL(ORIGIN), { crawl: { maxPages: 30 } }, makeTestDeps(fetcher));
    const seed = report.pages.find((p) => p.url === 'https://example.com/');
    const broken = seed?.issues.filter((i) => i.ruleId === 'broken-internal-link') ?? [];
    // 10 evidence issues + 1 overflow marker = 11 (cap is per rule per page)
    expect(broken).toHaveLength(EVIDENCE_CAP + 1);
    expect(broken.some((i) => i.message.startsWith('+'))).toBe(true);
  });

  it('rules: a throwing rule is isolated and recorded in summary.ruleErrors, run continues', async () => {
    const throwing: AuditRule = {
      id: 'throwing-plugin',
      severity: 'warning',
      categories: ['custom'],
      check() {
        throw new Error('rule blew up');
      },
    };
    const fetcher = new FakeFetcher(site('<h1>only one</h1>'));
    const report = await runSiteAudit(new URL(ORIGIN), { extraRules: [throwing] }, makeTestDeps(fetcher));
    expect(report.summary.ruleErrors).toEqual({ 'throwing-plugin': 1 });
    expect(report.incomplete).toBe(false);
    // no fabricated issue for the rule that never ran
    expect(report.pages[0]?.issues.some((i) => i.ruleId === 'throwing-plugin')).toBe(false);
    // other rules still produced their issues
    expect(report.pages[0]?.issues.length).toBeGreaterThan(0);
  });

  it('rules: plugin rule from core registry receives RuleContext', async () => {
    const seen: unknown[] = [];
    const probe: AuditRule = {
      id: 'ctx-probe',
      severity: 'info',
      categories: ['custom'],
      check(_page, o) {
        seen.push(o);
        return [];
      },
    };
    const fetcher = new FakeFetcher(site(''));
    await runSiteAudit(new URL(ORIGIN), { extraRules: [probe] }, makeTestDeps(fetcher));
    expect(seen).toHaveLength(1);
    const ctx = seen[0] as { depth?: number; isSeed?: boolean };
    expect(ctx.depth).toBe(0);
    expect(ctx.isSeed).toBe(true);
  });

  it('rules: severity override applies to plugin rules too', async () => {
    const probe: AuditRule = {
      id: 'ctx-probe',
      severity: 'info',
      categories: ['custom'],
      check() {
        return [{ ruleId: 'ctx-probe', severity: 'info', message: 'x', evidence: {} }];
      },
    };
    const fetcher = new FakeFetcher(site(''));
    const report = await runSiteAudit(
      new URL(ORIGIN),
      { extraRules: [probe], severityOverrides: { 'ctx-probe': 'error' } },
      makeTestDeps(fetcher),
    );
    const issue = report.pages[0]?.issues.find((i) => i.ruleId === 'ctx-probe');
    expect(issue?.severity).toBe('error');
  });

  it('#60: registry categories match the rule objects categories for every built-in', () => {
    const rs = createRuleSet(resolveAuditConfig({}));
    const objects = new Map<string, { categories: readonly string[]; gateDefault?: boolean }>([
      ...rs.pageRules.map((r) => [r.id, r] as const),
      ...rs.crawlRules.map((r) => [r.id, r] as const),
      ...rs.siteRules.map((r) => [r.id, r] as const),
    ]);
    expect(objects.size).toBe(BUILT_IN_RULES.length);
    for (const spec of BUILT_IN_RULES) {
      const obj = objects.get(spec.id);
      expect([...(obj?.categories ?? [])].sort(), `${spec.id} categories`).toEqual([...spec.categories].sort());
      // gateDefault agrees (absent = true on both sides).
      expect(obj?.gateDefault ?? true, `${spec.id} gateDefault`).toBe(spec.gateDefault ?? true);
    }
  });

  it('#60: computeIgnoredRuleIds lists gateDefault:false actives, [] on opt-in', () => {
    const rs = createRuleSet(resolveAuditConfig({}));
    const rules = [...rs.pageRules, ...rs.crawlRules, ...rs.siteRules];
    expect(computeIgnoredRuleIds(rules, false)).toEqual(['ai-bot-wall', 'llms-txt', 'ai-policy-consistency', 'markdown-negotiation']);
    expect(computeIgnoredRuleIds(rules, true)).toEqual([]);
    // --only runs still ignore the draft rule when it is active...
    const agents = createRuleSet(resolveAuditConfig({ only: ['agents'] }));
    expect(computeIgnoredRuleIds([...agents.pageRules, ...agents.crawlRules, ...agents.siteRules], false)).toEqual(['ai-bot-wall', 'llms-txt', 'ai-policy-consistency', 'markdown-negotiation']);
    // ...but not when it is filtered out.
    const one = createRuleSet(resolveAuditConfig({ only: ['title-missing'] }));
    expect(computeIgnoredRuleIds([...one.pageRules, ...one.crawlRules, ...one.siteRules], false)).toEqual([]);
    // plugins opt out via the SPI field; metadata-less plugins gate normally.
    const draftPlugin: AuditRule = { id: 'draft-plugin', severity: 'warning', categories: ['custom'], gateDefault: false, check: () => [] };
    const plainPlugin: AuditRule = { id: 'plain-plugin', severity: 'warning', categories: ['custom'], check: () => [] };
    const withPlugins = createRuleSet(resolveAuditConfig({ extraRules: [draftPlugin, plainPlugin] }));
    expect(computeIgnoredRuleIds([...withPlugins.pageRules, ...withPlugins.crawlRules, ...withPlugins.siteRules], false)).toEqual([
      'draft-plugin',
      'ai-bot-wall',
      'llms-txt',
      'ai-policy-consistency',
      'markdown-negotiation',
    ]);
    // a severity override opts a draft rule back into gating.
    expect(computeIgnoredRuleIds(rules, false, ['llms-txt', 'markdown-negotiation'])).toEqual(['ai-bot-wall', 'ai-policy-consistency']);
    expect(computeIgnoredRuleIds(rules, false, ['title-missing'])).toEqual(['ai-bot-wall', 'llms-txt', 'ai-policy-consistency', 'markdown-negotiation']);
  });

  it('#60: --only agents runs exactly the agent rules', () => {
    const rs = createRuleSet(resolveAuditConfig({ only: ['agents'] }));
    const ids = [...rs.pageRules, ...rs.crawlRules, ...rs.siteRules].map((r) => r.id).sort();
    expect(ids).toEqual(['ai-bot-wall', 'ai-crawler-access', 'ai-policy-consistency', 'content-in-raw-html', 'llms-txt', 'markdown-negotiation']);
    expect(rs.deprecatedCategoryUses).toEqual([]);
  });

  it('#60: --only ai-search runs the same rules and records the alias use', () => {
    const rs = createRuleSet(resolveAuditConfig({ only: ['ai-search'] }));
    const ids = [...rs.pageRules, ...rs.crawlRules, ...rs.siteRules].map((r) => r.id).sort();
    expect(ids).toEqual(['ai-bot-wall', 'ai-crawler-access', 'ai-policy-consistency', 'content-in-raw-html', 'llms-txt', 'markdown-negotiation']);
    expect(rs.deprecatedCategoryUses).toEqual(['ai-search']);
  });

  it('#60: unknown --only token error lists agents and the ai-search alias', () => {
    const resolved = resolveAuditConfig({ only: ['snake-oil'] });
    try {
      createRuleSet(resolved);
      expect.unreachable('should throw ConfigError');
    } catch (e) {
      const message = (e as ConfigError).details.map((d) => d.message).join('; ');
      expect(message).toContain('snake-oil');
      expect(message).toContain('agents');
      expect(message).toContain('ai-search');
    }
  });

  it('#60 AC4: no agent rule whose specs are ALL draft/convention/proposal gates by default', () => {
    // Derived invariant: check every agent rule, not a hardcoded id list.
    const nonGatingMaturities = new Set(['w3c-cg-draft', 'ietf-draft', 'vendor-convention', 'proposal']);
    const agents = builtInRuleMetadata().filter((m) => m.categories.includes('agents'));
    expect(agents.length).toBeGreaterThan(0);
    for (const m of agents) {
      const specs = m.specs ?? [];
      expect(specs.length, `${m.id} has specs`).toBeGreaterThan(0);
      const allNonGating = specs.every((s) => nonGatingMaturities.has(s.maturity));
      if (allNonGating) {
        expect(m.gateDefault, `${m.id} specs are all draft/convention/proposal → gateDefault must be false`).toBe(false);
      }
    }
    // The specific rule from #60 AC4: ai-policy-consistency rests only on drafts/conventions.
    const policy = agents.find((m) => m.id === 'ai-policy-consistency');
    expect(policy?.specs?.every((s) => nonGatingMaturities.has(s.maturity))).toBe(true);
    expect(policy?.gateDefault).toBe(false);
  });

  it('#60: every agent rule declares ≥1 spec with maturity + URL', () => {
    const meta = builtInRuleMetadata();
    const agents = meta.filter((m) => m.categories.includes('agents'));
    expect(agents.map((m) => m.id).sort()).toEqual(['ai-bot-wall', 'ai-crawler-access', 'ai-policy-consistency', 'content-in-raw-html', 'llms-txt', 'markdown-negotiation']);
    for (const m of agents) {
      expect(m.specs?.length ?? 0, m.id).toBeGreaterThanOrEqual(1);
      for (const s of m.specs ?? []) {
        expect(s.url.startsWith('https://'), `${m.id} spec url`).toBe(true);
        expect(s.maturity, `${m.id} spec maturity`).toMatch(/^(rfc|w3c-rec|w3c-cg-draft|ietf-draft|vendor-convention|proposal|non-standard)$/);
      }
      expect(m.agentGroup, m.id).toBeDefined();
      expect(m.gateDefault, m.id).toBeDefined();
    }
  });

  it('#60: a plugin rule without metadata loads; one declaring ai-search matches the alias', () => {
    const plain: AuditRule = {
      id: 'plain-plugin',
      severity: 'info',
      categories: ['custom'],
      check: () => [],
    };
    const legacy: AuditRule = {
      id: 'legacy-plugin',
      severity: 'info',
      categories: ['ai-search'],
      check: () => [],
    };
    const all = createRuleSet(resolveAuditConfig({ extraRules: [plain, legacy] }));
    expect(all.pageRules.some((r) => r.id === 'plain-plugin')).toBe(true);
    const agents = createRuleSet(resolveAuditConfig({ only: ['agents'], extraRules: [plain, legacy] }));
    expect(agents.pageRules.some((r) => r.id === 'plain-plugin')).toBe(false);
    expect(agents.pageRules.some((r) => r.id === 'legacy-plugin')).toBe(true);
    const alias = createRuleSet(resolveAuditConfig({ only: ['ai-search'], extraRules: [plain, legacy] }));
    expect(alias.pageRules.some((r) => r.id === 'legacy-plugin')).toBe(true);
  });

  it('rules: crawl-rule issues land on owning pages with url set', async () => {
    const fetcher = new FakeFetcher({
      ...site('<a href="/missing">m</a>'),
      'https://example.com/missing': { status: 404, contentType: 'text/html', body: html('') },
    });
    const report = await runSiteAudit(new URL(ORIGIN), {}, makeTestDeps(fetcher));
    const seed = report.pages.find((p) => p.url === 'https://example.com/');
    const broken = seed?.issues.find((i) => i.ruleId === 'broken-internal-link');
    expect(broken).toBeDefined();
    expect(broken?.url).toBe('https://example.com/');
    const target = report.pages.find((p) => p.url === 'https://example.com/missing');
    expect(target?.issues.some((i) => i.ruleId === 'broken-internal-link')).toBe(false);
    const group = report.summary.byRule?.find((g) => g.ruleId === 'broken-internal-link');
    expect(group).toBeDefined();
    expect(group?.affectedPages).toBe(1);
    expect(group?.sampleUrls).toEqual(['https://example.com/']);
  });
});
