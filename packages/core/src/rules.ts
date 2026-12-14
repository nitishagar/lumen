/**
 * The locked `AuditRule` SPI (ARCHITECTURE.md). Audit (P2) implements rules
 * against `PageContext`; plugin rules (SC-8) satisfy the same shape.
 */
import type { Issue, PageContext } from './page.js';
import { isSeverity } from './severity.js';
import type { Severity } from './severity.js';

export interface RuleOpts {
  signal?: AbortSignal;
}

/** Maturity of a spec a rule implements (#60 I2). */
export type SpecMaturity = 'rfc' | 'w3c-rec' | 'w3c-cg-draft' | 'ietf-draft' | 'vendor-convention' | 'proposal' | 'non-standard';

/** One spec a rule implements: what, where defined, which version, how mature. */
export interface RuleSpecRef {
  readonly name: string;
  readonly url: string;
  readonly version: string;
  readonly maturity: SpecMaturity;
  readonly asOf: string;
}

/** External rubrics a rule maps to (names match the agent-coverage data file). */
export interface RuleMaps {
  readonly lighthouse?: readonly string[];
  readonly cloudflare?: readonly string[];
}

/** The four agent-readiness groups (#60). */
export type AgentGroup = 'access' | 'understanding' | 'action' | 'commerce';

export interface AuditRule {
  readonly id: string;
  readonly severity: Severity;
  readonly categories: string[];
  check(page: PageContext, o: RuleOpts): Promise<Issue[]> | Issue[];
  /** Agent group membership (#60; absent = not an agent rule). */
  readonly agentGroup?: AgentGroup;
  /** Specs the rule implements (built-in agent rules must declare ≥1). */
  readonly specs?: readonly RuleSpecRef[];
  /** External rubric mappings. */
  readonly maps?: RuleMaps;
  /** Whether findings gate CI by default (absent = true). */
  readonly gateDefault?: boolean;
}

/** Minimal runtime shape check used by the Node-only plugin loader (SC-8). */
export const looksLikeAuditRule = (v: unknown): v is AuditRule => {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    isSeverity(r.severity) &&
    Array.isArray(r.categories) &&
    r.categories.every((c) => typeof c === 'string') &&
    typeof r.check === 'function'
  );
};
