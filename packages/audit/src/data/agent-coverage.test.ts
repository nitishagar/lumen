/**
 * #60 I7: the coverage data file stays well-formed and its totals are pinned,
 * so a step that covers a check without flipping its entry fails loudly.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AGENT_COVERAGE } from './agent-coverage.js';
import type { CoverageEntry } from './agent-coverage.js';
import { builtInRuleMetadata } from '../rules/rule-set.js';

const readSiteDoc = (name: string): string =>
  readFileSync(new URL(`../../../../site/src/pages/docs/${name}`, import.meta.url), 'utf8');

const totals = (entries: readonly CoverageEntry[]): { covered: number; total: number } => ({
  covered: entries.filter((e) => e.status === 'covered').length,
  total: entries.length,
});

describe('agent-coverage data file (#60)', () => {
  it('totals: lighthouse 1/7, cloudflare 4/15 (flip entries as later steps land)', () => {
    expect(totals(AGENT_COVERAGE.lighthouse)).toEqual({ covered: 1, total: 7 });
    expect(totals(AGENT_COVERAGE.cloudflare)).toEqual({ covered: 4, total: 15 });
  });

  it('covered entries name their rule; not-yet entries name none', () => {
    for (const e of [...AGENT_COVERAGE.lighthouse, ...AGENT_COVERAGE.cloudflare]) {
      expect(e.check.length, 'check name').toBeGreaterThan(0);
      if (e.status === 'covered') {
        expect(e.coveredBy, `${e.check} coveredBy`).toMatch(/^[a-z0-9-]+$/);
      } else {
        expect(e.coveredBy, `${e.check} coveredBy`).toBeUndefined();
      }
    }
  });

  it('rule maps entries name coverage checks (no drift between maps and coverage)', async () => {
    const lighthouse = new Set(AGENT_COVERAGE.lighthouse.map((e) => e.check));
    const cloudflare = new Set(AGENT_COVERAGE.cloudflare.map((e) => e.check));
    for (const m of builtInRuleMetadata()) {
      for (const name of m.maps?.lighthouse ?? []) {
        expect(lighthouse.has(name), `${m.id} lighthouse map ${name}`).toBe(true);
      }
      for (const name of m.maps?.cloudflare ?? []) {
        expect(cloudflare.has(name), `${m.id} cloudflare map ${name}`).toBe(true);
      }
    }
  });

  it('#60 AC6: agent-coverage docs page mirrors the data file and derives its coverage counts', () => {
    const src = readSiteDoc('agent-coverage.astro');
    const parsePageEntries = (name: string): CoverageEntry[] => {
      const start = src.indexOf(`const ${name} = [`);
      expect(start, `${name} array found`).toBeGreaterThanOrEqual(0);
      const end = src.indexOf('];', start);
      const block = src.slice(start, end);
      const entries: CoverageEntry[] = [];
      for (const m of block.matchAll(/\{\s*check:\s*'([^']*)',\s*status:\s*'([^']*)',\s*by:\s*'([^']*)'\s*\}/g)) {
        const by = m[3]!;
        entries.push({
          check: m[1]!,
          status: m[2]! as CoverageEntry['status'],
          ...(by === '' ? {} : { coveredBy: by }),
        });
      }
      return entries;
    };
    expect(parsePageEntries('lighthouse')).toEqual(AGENT_COVERAGE.lighthouse.map((e) => ({ ...e })));
    expect(parsePageEntries('cloudflare')).toEqual(AGENT_COVERAGE.cloudflare.map((e) => ({ ...e })));
    // Counts are derived in the page template — no stale hand-typed `N/M` literals.
    expect(src).not.toMatch(/\b\d+\/\d+\s+(?:Lighthouse|Cloudflare)\b/);
    expect(src).toContain('lighthouse.filter(');
    expect(src).toContain('cloudflare.filter(');
  });

  it('#60 AC6: the docs gate paragraph names every gateDefault:false built-in rule', () => {
    const src = readSiteDoc('agent-coverage.astro');
    const start = src.indexOf('<h2 id="gate">');
    const end = src.indexOf('<h2 id="coverage">');
    expect(start).toBeGreaterThanOrEqual(0);
    const gate = src.slice(start, end);
    const nonGating = builtInRuleMetadata().filter((m) => m.gateDefault === false).map((m) => m.id);
    expect(nonGating.length).toBeGreaterThan(0);
    for (const id of nonGating) expect(gate, `${id} missing from gate paragraph`).toContain(id);
  });

  it('#60 to-do 2: rules-reference page exposes agent group, specs/maturity, maps and gateDefault', () => {
    const lines = readSiteDoc('rules-reference.astro').split('\n');
    const agents = builtInRuleMetadata().filter((m) => m.agentGroup !== undefined);
    expect(agents.length).toBeGreaterThan(0);
    for (const m of agents) {
      const line = lines.find((l) => l.includes(`id: '${m.id}'`));
      expect(line, `${m.id} row`).toBeDefined();
      expect(line, `${m.id} agentGroup`).toContain(`agentGroup: '${m.agentGroup}'`);
      for (const spec of m.specs ?? []) {
        expect(line, `${m.id} spec ${spec.name}`).toContain(spec.name);
        expect(line, `${m.id} maturity ${spec.maturity}`).toContain(spec.maturity);
      }
      for (const mapped of [...(m.maps?.lighthouse ?? []), ...(m.maps?.cloudflare ?? [])]) {
        expect(line, `${m.id} map ${mapped}`).toContain(mapped);
      }
      expect(line, `${m.id} gateDefault`).toContain(`gateDefault: ${m.gateDefault ?? true}`);
    }
  });

  it('#60 to-do 7: Agent readiness page explains every maturity label and why there is no single score', () => {
    const src = readSiteDoc('agent-coverage.astro');
    const start = src.indexOf('<h2 id="maturity">');
    const end = src.indexOf('<h2 id="no-single-score">');
    expect(start).toBeGreaterThanOrEqual(0);
    const maturitySection = src.slice(start, end);
    for (const maturity of ['rfc', 'w3c-rec', 'w3c-cg-draft', 'ietf-draft', 'vendor-convention', 'proposal', 'non-standard']) {
      expect(maturitySection, `maturity label ${maturity} explained in its section`).toContain(`<code>${maturity}</code>`);
      expect(maturitySection, `maturity label ${maturity} has a meaning cell`).toMatch(new RegExp(`<code>${maturity}</code></td><td>[^<]+</td>`));
    }
    const scoreSection = src.slice(end, src.indexOf('<h2 id="probe-vs-scan">'));
    expect(scoreSection).toMatch(/no single score/i);
    expect(scoreSection.toLowerCase()).toContain('passed/total');
  });

  it('#60 AC4: Agent readiness rules table reflects gateDefault:false for ai-policy-consistency', () => {
    const src = readSiteDoc('agent-coverage.astro');
    const row = src.split('\n').find((l) => l.includes("id: 'ai-policy-consistency'"));
    expect(row).toBeDefined();
    expect(row).not.toMatch(/gates: 'yes'/);
  });
});
