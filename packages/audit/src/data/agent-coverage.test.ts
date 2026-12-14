/**
 * #60 I7: the coverage data file stays well-formed and its totals are pinned,
 * so a step that covers a check without flipping its entry fails loudly.
 */
import { describe, expect, it } from 'vitest';
import { AGENT_COVERAGE } from './agent-coverage.js';
import type { CoverageEntry } from './agent-coverage.js';

const totals = (entries: readonly CoverageEntry[]): { covered: number; total: number } => ({
  covered: entries.filter((e) => e.status === 'covered').length,
  total: entries.length,
});

describe('agent-coverage data file (#60)', () => {
  it('totals: lighthouse 1/7, cloudflare 2/15 (flip entries as later steps land)', () => {
    expect(totals(AGENT_COVERAGE.lighthouse)).toEqual({ covered: 1, total: 7 });
    expect(totals(AGENT_COVERAGE.cloudflare)).toEqual({ covered: 2, total: 15 });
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
    const { builtInRuleMetadata } = await import('../rules/rule-set.js');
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
});
