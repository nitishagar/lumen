/**
 * Site rule `ai-policy-consistency` (#56): reads every place a site states
 * AI usage preferences (robots groups, the shared training token, Content
 * Signals, AIPREF Content-Usage, Bing tags, TDMRep, page tokens, JSON-LD),
 * reports them side-by-side in ONE sources table, and flags contradictions.
 * Descriptive only — it never recommends a policy (C11).
 */
import type { Issue, Severity } from '@lumen-seo/core';
import {
  SHARED_TRAINING_TOKEN,
  effectiveContentUsage,
  parseRobotsExtensions,
  robotsMatrixDetailed,
} from '@lumen-seo/core';
import type { RobotsExtensionGroup, RobotsMatrixDetailedRow } from '@lumen-seo/core';
import { AI_USER_AGENTS } from '../data/ai-user-agents.js';
import type { SiteContext, SiteRule } from '../types.js';
import type { AiPageSignals } from './ai-signals.js';
import { effectiveTdmReservation, tdmrepFor } from '../tdmrep.js';
import type { TdmrepEntry } from '../tdmrep.js';

export type PolicyMaturity = 'IETF draft' | 'vendor convention' | 'W3C CG report' | 'non-standard';

export type AiPolicySourceRow = {
  source: string;
  scope: 'site' | 'page (seed)';
  train: string;
  search: string;
  grounding: string;
  raw: string;
  line?: number;
  maturity: PolicyMaturity;
  honoredBy: string;
};

export type AiPolicySourcesDetails = {
  kind: 'ai-policy-sources';
  sources: AiPolicySourceRow[];
};

/** Renderer guard: is this `evidence.details` an ai-policy sources table? */
export const isAiPolicySourcesDetails = (value: unknown): value is AiPolicySourcesDetails => {
  if (typeof value !== 'object' || value === null) return false;
  const d = value as Record<string, unknown>;
  return (
    d.kind === 'ai-policy-sources' &&
    Array.isArray(d.sources) &&
    (d.sources as unknown[]).every((r) => typeof r === 'object' && r !== null && typeof (r as Record<string, unknown>).source === 'string')
  );
};

const NOT_PRESENT = 'not present';
const NOT_CHECKED = 'not checked';
const NO_PREF = 'no preference';
const NA = '—';
const UNKNOWN_ROBOTS = 'unknown (robots evidence unavailable)';

const AI_SEARCH_TOKENS = ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot'] as const;

interface BuiltRow {
  row: AiPolicySourceRow;
  found: boolean;
}

const seedPathOf = (seedUrl: string): string => {
  try {
    return new URL(seedUrl).pathname || '/';
  } catch {
    return '/';
  }
};

/** Blocked data-file tokens per AI dimension (the shared token is its own row). */
const blockedByDimension = (matrix: readonly RobotsMatrixDetailedRow[]): { train: string[]; search: string[]; grounding: string[]; other: string[] } => {
  const purposeOf = new Map(AI_USER_AGENTS.entries.map((e) => [e.token, e.purpose]));
  const out = { train: [] as string[], search: [] as string[], grounding: [] as string[], other: [] as string[] };
  for (const row of matrix) {
    if (row.token === SHARED_TRAINING_TOKEN || row.allowed) continue;
    const purpose = purposeOf.get(row.token);
    if (purpose === 'training') out.train.push(row.token);
    else if (purpose === 'search') out.search.push(row.token);
    else if (purpose === 'user-fetch') out.grounding.push(row.token);
    else out.other.push(row.token);
  }
  return out;
};

const robotsRow = (matrix: readonly RobotsMatrixDetailedRow[], robotsUnknown: boolean): BuiltRow => {
  if (robotsUnknown) {
    return {
      row: {
        source: 'robots.txt groups', scope: 'site', train: UNKNOWN_ROBOTS, search: UNKNOWN_ROBOTS, grounding: UNKNOWN_ROBOTS,
        raw: 'robots.txt was not judged this run', maturity: 'vendor convention', honoredBy: 'varies by bot (see AI-crawler matrix)',
      },
      found: false,
    };
  }
  const blocked = blockedByDimension(matrix);
  const anyBlocked = blocked.train.length + blocked.search.length + blocked.grounding.length + blocked.other.length > 0;
  if (!anyBlocked) {
    return {
      row: {
        source: 'robots.txt groups', scope: 'site', train: NOT_PRESENT, search: NOT_PRESENT, grounding: NOT_PRESENT,
        raw: `no AI bot blocked (${matrix.length} tokens checked)`, maturity: 'vendor convention', honoredBy: 'varies by bot (see AI-crawler matrix)',
      },
      found: false,
    };
  }
  const cell = (names: readonly string[]): string => (names.length === 0 ? 'all allowed' : `blocked: ${names.join(', ')}`);
  const lineOf = new Map(matrix.map((r) => [r.token, r.line]));
  const allBlocked = [...blocked.train, ...blocked.search, ...blocked.grounding, ...blocked.other];
  return {
    row: {
      source: 'robots.txt groups', scope: 'site', train: cell(blocked.train), search: cell(blocked.search), grounding: cell(blocked.grounding),
      raw: `blocked: ${allBlocked.map((t) => (lineOf.get(t) === undefined ? t : `${t} (line ${lineOf.get(t)})`)).join(', ')}`,
      maturity: 'vendor convention', honoredBy: 'varies by bot (see AI-crawler matrix)',
    },
    found: true,
  };
};

const sharedRow = (
  matrix: readonly RobotsMatrixDetailedRow[],
  robotsUnknown: boolean,
): BuiltRow => {
  const base = { source: 'shared training token (__usage_ai-training)', scope: 'site' as const, search: NA, grounding: NA, maturity: 'IETF draft' as const, honoredBy: 'none documented' };
  if (robotsUnknown) {
    return { row: { ...base, train: UNKNOWN_ROBOTS, raw: 'robots.txt was not judged this run' }, found: false };
  }
  const shared = matrix.find((r) => r.token === SHARED_TRAINING_TOKEN);
  if (shared === undefined || shared.matchedGroup === 'none') {
    return { row: { ...base, train: NOT_PRESENT, raw: 'no __usage_ai-training group in robots.txt' }, found: false };
  }
  if (shared.preference === 'oppose') {
    return {
      row: { ...base, train: 'oppose (Disallow: /)', raw: `own group${shared.line === undefined ? '' : `, deciding rule at line ${shared.line}`}`, ...(shared.line === undefined ? {} : { line: shared.line }) },
      found: true,
    };
  }
  if (shared.preference === 'support') {
    return {
      row: { ...base, train: 'support (Allow: /)', raw: `own group${shared.line === undefined ? '' : `, deciding rule at line ${shared.line}`}`, ...(shared.line === undefined ? {} : { line: shared.line }) },
      found: true,
    };
  }
  return { row: { ...base, train: 'no preference stated', raw: 'own group states no preference for this path' }, found: false };
};

const groupLabel = (group: RobotsExtensionGroup): string => group.agents.join(', ') || '*';

const signalRow = (groups: readonly RobotsExtensionGroup[], robotsUnknown: boolean, infoNotes: readonly string[]): BuiltRow => {
  const base = { source: 'Content-Signal', scope: 'site' as const, maturity: 'vendor convention' as const, honoredBy: 'none documented' };
  if (robotsUnknown) {
    return { row: { ...base, train: UNKNOWN_ROBOTS, search: UNKNOWN_ROBOTS, grounding: UNKNOWN_ROBOTS, raw: 'robots.txt was not judged this run' }, found: false };
  }
  const withSignal = groups.filter((g) => Object.keys(g.contentSignals.prefs).length > 0 || g.contentSignals.unknown.length > 0);
  if (withSignal.length === 0) {
    return { row: { ...base, train: NOT_PRESENT, search: NOT_PRESENT, grounding: NOT_PRESENT, raw: 'no Content-Signal line in robots.txt' }, found: false };
  }
  const prefs: Record<string, string> = {};
  const segments: string[] = [];
  let firstLine: number | undefined;
  for (const g of withSignal) {
    const sig = g.contentSignals;
    firstLine ??= sig.lines[0];
    for (const [k, v] of Object.entries(sig.prefs)) prefs[k] ??= v;
    const parts = [
      ...Object.entries(sig.prefs).map(([k, v]) => `${k}=${v}`),
      ...sig.unknown.map((u) => `${u.key}=${u.value} (${u.label})`),
    ];
    segments.push(`${groupLabel(g)}: ${parts.join(', ')} (line ${sig.lines[0]})`);
  }
  const cell = (key: string): string => prefs[key] ?? NO_PREF;
  const raw = infoNotes.length === 0 ? segments.join('; ') : `${segments.join('; ')}; notes: ${infoNotes.join('; ')}`;
  return {
    row: { ...base, train: cell('ai-train'), search: cell('search'), grounding: cell('ai-input'), raw, ...(firstLine === undefined ? {} : { line: firstLine }) },
    found: true,
  };
};

const usageRobotsRow = (groups: readonly RobotsExtensionGroup[], robotsUnknown: boolean, infoNotes: readonly string[]): BuiltRow => {
  const base = { source: 'Content-Usage (robots.txt)', scope: 'site' as const, grounding: NA, maturity: 'IETF draft' as const, honoredBy: 'none documented' };
  if (robotsUnknown) {
    return { row: { ...base, train: UNKNOWN_ROBOTS, search: UNKNOWN_ROBOTS, raw: 'robots.txt was not judged this run' }, found: false };
  }
  const statements = groups.flatMap((g) => g.contentUsage.map((u) => ({ group: groupLabel(g), ...u })));
  if (statements.length === 0) {
    return { row: { ...base, train: NOT_PRESENT, search: NOT_PRESENT, raw: 'no Content-Usage line in robots.txt' }, found: false };
  }
  const cell = (cat: 'train-ai' | 'search'): string => {
    const hits = statements.filter((s) => s.prefs[cat] !== undefined);
    if (hits.length === 0) return NO_PREF;
    return hits.map((s) => `${s.prefs[cat]}${s.path === null ? '' : ` (${s.path})`}`).join('; ');
  };
  const rawParts = statements.map((s) => {
    const prefs = Object.entries(s.prefs).map(([k, v]) => `${k}=${v}`).join(', ');
    return `${s.group}: ${s.path === null ? '' : `${s.path} `}${prefs} (line ${s.line})`;
  });
  const raw = infoNotes.length === 0 ? rawParts.join('; ') : `${rawParts.join('; ')}; notes: ${infoNotes.join('; ')}`;
  return {
    row: { ...base, train: cell('train-ai'), search: cell('search'), raw, line: statements[0]!.line },
    found: true,
  };
};

const usageHeaderRow = (signals: AiPageSignals | undefined): BuiltRow => {
  const base = { source: 'Content-Usage (header)', scope: 'page (seed)' as const, grounding: NA, maturity: 'IETF draft' as const, honoredBy: 'none documented' };
  if (signals === undefined) {
    return { row: { ...base, train: NOT_CHECKED, search: NOT_CHECKED, raw: 'seed page not checked' }, found: false };
  }
  const prefs = signals.contentUsage;
  const problems = (signals.signalProblems ?? []).filter((p) => p.source === 'Content-Usage header').map((p) => p.message);
  if (prefs === undefined || Object.keys(prefs).length === 0) {
    if (signals.contentUsageRaw !== undefined && problems.length > 0) {
      return {
        row: {
          ...base,
          train: 'malformed (treated as no preference)',
          search: 'malformed (treated as no preference)',
          raw: `${signals.contentUsageRaw}; notes: ${problems.join('; ')}`,
        },
        found: false,
      };
    }
    return { row: { ...base, train: NOT_PRESENT, search: NOT_PRESENT, raw: 'no Content-Usage header on the seed page' }, found: false };
  }
  const raw = signals.contentUsageRaw ?? '';
  return {
    row: {
      ...base,
      train: prefs['train-ai'] ?? NO_PREF,
      search: prefs.search ?? NO_PREF,
      raw: problems.length === 0 ? raw : `${raw}; notes: ${problems.join('; ')}`,
    },
    found: true,
  };
};

const bingRow = (signals: AiPageSignals | undefined): BuiltRow => {
  const base = { source: 'Bing page tags', scope: 'page (seed)' as const, search: NA, maturity: 'vendor convention' as const, honoredBy: 'Bing' };
  if (signals === undefined) {
    return { row: { ...base, train: NOT_CHECKED, grounding: NOT_CHECKED, raw: 'seed page not checked' }, found: false };
  }
  const header = signals.bingHeader;
  const meta = signals.bingMeta;
  const problems = (signals.signalProblems ?? []).filter((p) => p.source.startsWith('Bingbot')).map((p) => `${p.source}: ${p.message}`);
  const trainParts = [header?.training, meta?.training].filter((v): v is 'allow' | 'disallow' => v !== undefined);
  const groundingParts = [header?.grounding, meta?.grounding].filter((v): v is 'allow' | 'disallow' | 'disallowextended' => v !== undefined);
  if (trainParts.length === 0 && groundingParts.length === 0) {
    if (problems.length > 0) {
      const trainBad = problems.some((p) => p.includes('ai-training'));
      const groundingBad = problems.some((p) => p.includes('ai-grounding'));
      return {
        row: {
          ...base,
          train: trainBad ? 'malformed (ignored)' : NOT_PRESENT,
          grounding: groundingBad ? 'malformed (ignored)' : NOT_PRESENT,
          raw: problems.join('; '),
        },
        found: false,
      };
    }
    return { row: { ...base, train: NOT_PRESENT, grounding: NOT_PRESENT, raw: 'no Bing ai-training/ai-grounding tag on the seed page' }, found: false };
  }
  const cell = (parts: readonly string[], headerValue: string | undefined, metaValue: string | undefined): string => {
    if (parts.length === 0) return NO_PREF;
    if (headerValue !== undefined && metaValue !== undefined && headerValue !== metaValue) return `header: ${headerValue}; meta: ${metaValue}`;
    return parts[0]!;
  };
  const rawParts: string[] = [];
  if (header?.training !== undefined) rawParts.push(`header ai-training:${header.training}`);
  if (meta?.training !== undefined) rawParts.push(`meta ai-training:${meta.training}`);
  if (header?.grounding !== undefined) rawParts.push(`header ai-grounding:${header.grounding}`);
  if (meta?.grounding !== undefined) rawParts.push(`meta ai-grounding:${meta.grounding}`);
  return {
    row: {
      ...base,
      train: cell(trainParts, header?.training, meta?.training),
      grounding: cell(groundingParts, header?.grounding, meta?.grounding),
      raw: problems.length === 0 ? rawParts.join('; ') : `${rawParts.join('; ')}; ${problems.join('; ')}`,
    },
    found: true,
  };
};

const tdmTrainCell = (reservation: 0 | 1): string => (reservation === 1 ? 'reserved (1)' : 'not reserved (0)');

const tdmFileRow = (
  ctx: SiteContext,
  seedPath: string,
  pageStatesSomething: boolean,
  pageEffective: 0 | 1 | undefined,
): BuiltRow => {
  const base = { source: 'TDMRep (file)', scope: 'site' as const, search: NA, grounding: NA, maturity: 'W3C CG report' as const, honoredBy: 'none documented' };
  const tdmrep = ctx.tdmrep;
  if (tdmrep === undefined) {
    return { row: { ...base, train: NOT_CHECKED, raw: 'tdmrep.json not checked this run' }, found: false };
  }
  if (tdmrep.outcome === 'absent' || tdmrep.outcome === 'skipped') {
    return { row: { ...base, train: NOT_PRESENT, raw: 'no /.well-known/tdmrep.json' }, found: false };
  }
  if (tdmrep.outcome === 'malformed') {
    return { row: { ...base, train: 'malformed', raw: '/.well-known/tdmrep.json is not a JSON array' }, found: false };
  }
  if (tdmrep.outcome === 'fetch_failed') {
    return { row: { ...base, train: 'unknown (fetch failed)', raw: '/.well-known/tdmrep.json could not be fetched this run' }, found: false };
  }
  const entries = tdmrep.entries ?? [];
  const match = tdmrepFor(entries, seedPath);
  const errors = entries.filter((e) => e.error !== undefined).map((e) => e.error!);
  if (match === undefined || match.reservation === 'unset') {
    const raw = errors.length === 0 ? 'no entry matches the seed path' : `no usable entry for the seed path; ${errors.join('; ')}`;
    return { row: { ...base, train: 'no statement for this path', raw }, found: false };
  }
  const rawParts = [`${match.location} → ${match.reservation}${match.policy === undefined ? '' : ` (policy: ${match.policy})`}`];
  if (errors.length > 0) rawParts.push(errors.join('; '));
  if (pageStatesSomething && pageEffective !== undefined && pageEffective !== match.reservation) {
    rawParts.push(`effective with page tags: ${pageEffective}`);
  }
  return { row: { ...base, train: tdmTrainCell(match.reservation), raw: rawParts.join('; ') }, found: true };
};

const tdmPageRow = (signals: AiPageSignals | undefined): { built: BuiltRow; statesSomething: boolean; effective: 0 | 1 | undefined } => {
  const base = { source: 'TDMRep (page tags)', scope: 'page (seed)' as const, search: NA, grounding: NA, maturity: 'W3C CG report' as const, honoredBy: 'none documented' };
  if (signals === undefined) {
    return {
      built: { row: { ...base, train: NOT_CHECKED, raw: 'seed page not checked' }, found: false },
      statesSomething: false, effective: undefined,
    };
  }
  const headerValid = signals.tdmHeader === 0 || signals.tdmHeader === 1 ? signals.tdmHeader : undefined;
  const metaValid = signals.tdmMeta === 0 || signals.tdmMeta === 1 ? signals.tdmMeta : undefined;
  const effective = effectiveTdmReservation(undefined, headerValid, metaValid);
  const rawParts: string[] = [];
  if (signals.tdmHeader !== undefined) rawParts.push(`header tdm-reservation: ${signals.tdmHeader}`);
  if (signals.tdmPolicyHeader !== undefined) rawParts.push(`header tdm-policy: ${signals.tdmPolicyHeader}`);
  if (signals.tdmMeta !== undefined) rawParts.push(`meta tdm-reservation: ${signals.tdmMeta}`);
  if (signals.tdmPolicyMeta !== undefined) rawParts.push(`meta tdm-policy: ${signals.tdmPolicyMeta}`);
  if (effective === undefined) {
    const invalid = signals.tdmHeader === 'invalid' || signals.tdmMeta === 'invalid';
    return {
      built: {
        row: { ...base, train: invalid ? 'invalid (treated as unset)' : NOT_PRESENT, raw: rawParts.join('; ') || 'no tdm-reservation on the seed page' },
        found: false,
      },
      statesSomething: false, effective: undefined,
    };
  }
  return {
    built: { row: { ...base, train: tdmTrainCell(effective), raw: rawParts.join('; ') }, found: true },
    statesSomething: true, effective,
  };
};

const AI_PAGE_TOKENS: ReadonlySet<string> = new Set(['noai', 'noimageai', 'noml', 'noarchive', 'nosnippet']);

const pageTokensRow = (signals: AiPageSignals | undefined): BuiltRow => {
  const base = { source: 'page usage tokens', scope: 'page (seed)' as const, search: NA, maturity: 'non-standard' as const };
  if (signals === undefined) {
    return { row: { ...base, train: NOT_CHECKED, grounding: NOT_CHECKED, raw: 'seed page not checked', honoredBy: 'none documented' }, found: false };
  }
  const found = [...new Set([...signals.robotsMetaTokens, ...signals.xRobotsTokens])].filter((t) => AI_PAGE_TOKENS.has(t));
  if (found.length === 0) {
    return { row: { ...base, train: NOT_PRESENT, grounding: NOT_PRESENT, raw: 'no noai/noimageai/noarchive/nosnippet on the seed page', honoredBy: 'none documented' }, found: false };
  }
  const carrierOf = (token: string): string => {
    const inMeta = signals.robotsMetaTokens.includes(token);
    const inHeader = signals.xRobotsTokens.includes(token);
    return inMeta && inHeader ? 'meta + header' : inMeta ? 'meta' : 'header';
  };
  const trainTokens = found.filter((t) => t !== 'nosnippet');
  const rawParts = found.map((t) => {
    if (t === 'noarchive') {
      return `noarchive (${carrierOf(t)}): Amazon treats it as "do not train"; Bing stops counting it as an AI preference from 1 Mar 2027`;
    }
    if (t === 'nosnippet') return `nosnippet (${carrierOf(t)}): Apple limits use in answers`;
    return `${t} (${carrierOf(t)}): no vendor documents honoring it`;
  });
  return {
    row: {
      ...base,
      train: trainTokens.length === 0 ? NO_PREF : trainTokens.join(', '),
      grounding: found.includes('nosnippet') ? 'nosnippet' : NO_PREF,
      raw: rawParts.join('; '),
      honoredBy: found.includes('noarchive') ? 'Amazon (noarchive as do-not-train)' : 'none documented',
    },
    found: true,
  };
};

const jsonLdRow = (signals: AiPageSignals | undefined): BuiltRow => {
  const base = { source: 'JSON-LD isAccessibleForFree', scope: 'page (seed)' as const, train: NA, search: NA, maturity: 'vendor convention' as const, honoredBy: 'Apple' };
  if (signals === undefined) {
    return { row: { ...base, grounding: NOT_CHECKED, raw: 'seed page not checked' }, found: false };
  }
  if (signals.isAccessibleForFree === undefined) {
    return { row: { ...base, grounding: NOT_PRESENT, raw: 'no isAccessibleForFree in seed JSON-LD' }, found: false };
  }
  return {
    row: { ...base, grounding: signals.isAccessibleForFree ? 'free' : 'not free', raw: `isAccessibleForFree: ${signals.isAccessibleForFree}` },
    found: true,
  };
};

const C11_SAFE = 'the table shows both statements';

export const aiPolicyConsistency = (severity: Severity): SiteRule => ({
  id: 'ai-policy-consistency',
  severity,
  categories: ['agents'],
  gateDefault: false, // #60 AC4: all specs are drafts/conventions — findings never gate without gate.includeDraftSpecs
  checkSite(ctx): Issue[] {
    const url = ctx.seed.url;
    // Contradictions sit one level above the rule default (default info → warning).
    const contraSeverity: Severity = severity === 'info' ? 'warning' : severity;
    const robotsUnknown = ctx.robots.outcome !== 'ok' && ctx.robots.outcome !== 'absent';
    const body = robotsUnknown ? '' : (ctx.robots.body ?? '');
    const ext = parseRobotsExtensions(body, url);
    const matrix = robotsMatrixDetailed(robotsUnknown ? null : (ctx.robots.body ?? null), url, AI_USER_AGENTS.entries);
    const byToken = new Map(matrix.map((r) => [r.token, r]));
    const sharedPref = byToken.get(SHARED_TRAINING_TOKEN)?.preference ?? 'unset';
    const signals = ctx.seedSignals;
    const seedPath = seedPathOf(url);

    const signalInfos = ext.notes.filter((n) => n.level === 'info' && /Content-Signal/i.test(n.message)).map((n) => `line ${n.line}: ${n.message}`);
    const usageInfos = ext.notes.filter((n) => n.level === 'info' && /Content-Usage/i.test(n.message)).map((n) => `line ${n.line}: ${n.message}`);

    const tdmPage = tdmPageRow(signals);
    const built: BuiltRow[] = [
      robotsRow(matrix, robotsUnknown),
      sharedRow(matrix, robotsUnknown),
      signalRow(ext.groups, robotsUnknown, signalInfos),
      usageRobotsRow(ext.groups, robotsUnknown, usageInfos),
      usageHeaderRow(signals),
      bingRow(signals),
      tdmFileRow(ctx, seedPath, tdmPage.statesSomething, tdmPage.effective),
      tdmPage.built,
      pageTokensRow(signals),
      jsonLdRow(signals),
    ];
    const sources = built.map((b) => b.row);
    const details: AiPolicySourcesDetails = { kind: 'ai-policy-sources', sources };
    const foundCount = built.filter((b) => b.found).length;

    const issues: Issue[] = [];
    let conflicts = 0;
    const contra = (message: string, fixHint: string, selector: string): void => {
      conflicts += 1;
      issues.push({ ruleId: 'ai-policy-consistency', severity: contraSeverity, message, evidence: { selector }, url, fixHint });
    };
    const note = (message: string, fixHint: string, selector: string): void => {
      issues.push({ ruleId: 'ai-policy-consistency', severity, message, evidence: { selector }, url, fixHint });
    };

    // Signal prefs across groups (first stated wins per key).
    const signalPrefs: Record<string, string> = {};
    for (const g of ext.groups) for (const [k, v] of Object.entries(g.contentSignals.prefs)) signalPrefs[k] ??= v;
    // Usage train-ai effective for the SEED path (attach-05: a statement
    // applies only to paths its group allows — P14 at rule level).
    const groupAllowsSeed = (agents: readonly string[]): boolean => {
      for (const agent of agents) {
        const own = matrix.find((r) => r.token.toLowerCase() === agent.toLowerCase() && r.matchedGroup === 'own');
        if (own !== undefined) return own.allowed;
      }
      const star = matrix.find((r) => r.matchedGroup === 'star');
      if (star !== undefined) return star.allowed;
      return true;
    };
    const usageTrain: string[] = [];
    for (const g of ext.groups) {
      const effective = effectiveContentUsage(g, seedPath, groupAllowsSeed(g.agents));
      if (effective?.['train-ai'] !== undefined) usageTrain.push(effective['train-ai']);
    }
    if (signals?.contentUsage?.['train-ai'] !== undefined) usageTrain.push(signals.contentUsage['train-ai']);
    const trainingAllowed = AI_USER_AGENTS.entries
      .filter((e) => e.purpose === 'training' && e.token !== SHARED_TRAINING_TOKEN)
      .every((e) => byToken.get(e.token)?.allowed !== false);

    // C1: signal says no to training, training bots allowed, no shared preference.
    if (!robotsUnknown && signalPrefs['ai-train'] === 'no' && trainingAllowed && sharedPref === 'unset') {
      note(
        'Content-Signal says no to training, but no vendor documents honoring it, and robots.txt sets no shared training preference',
        'Content-Signal training=no is honored by no documented vendor; the shared training token is the cross-vendor statement for the same preference',
        'robots.txt',
      );
      conflicts += 1;
    }
    // C2 (+ mirror): signal vs shared training preference.
    if (!robotsUnknown && signalPrefs['ai-train'] === 'yes' && sharedPref === 'oppose') {
      contra(
        'Content-Signal welcomes training (ai-train=yes) but the shared training preference opposes it (Disallow: /)',
        'state the same training preference in both places so automated readers see one answer',
        'robots.txt',
      );
    } else if (!robotsUnknown && signalPrefs['ai-train'] === 'no' && sharedPref === 'support') {
      note(
        'Content-Signal refuses training (ai-train=no) but the shared training preference allows it (Allow: /)',
        C11_SAFE,
        'robots.txt',
      );
      conflicts += 1;
    }
    // C3 (+ mirrors): Content-Usage train-ai vs the shared token.
    if (!robotsUnknown && usageTrain.includes('n') && sharedPref === 'unset') {
      note(
        'Content-Usage states train-ai=n, but robots.txt sets no shared training preference (the token vendors are adopting)',
        'the shared training token is the statement vendors are adopting for the same preference',
        'robots.txt',
      );
      conflicts += 1;
    } else if (!robotsUnknown && usageTrain.includes('n') && sharedPref === 'support') {
      note('Content-Usage states train-ai=n but the shared training preference allows training (Allow: /)', C11_SAFE, 'robots.txt');
      conflicts += 1;
    } else if (!robotsUnknown && usageTrain.includes('y') && sharedPref === 'oppose') {
      note('Content-Usage states train-ai=y but the shared training preference opposes it (Disallow: /)', C11_SAFE, 'robots.txt');
      conflicts += 1;
    }
    // C4: signal welcomes search but the AI search bots are blocked.
    if (!robotsUnknown && signalPrefs.search === 'yes' && AI_SEARCH_TOKENS.every((t) => byToken.get(t)?.allowed === false)) {
      contra(
        'Content-Signal welcomes search (search=yes) but the AI search bots are blocked (OAI-SearchBot, Claude-SearchBot, PerplexityBot Disallow: /)',
        `the AI search bots are blocked while Content-Signal welcomes search; ${C11_SAFE}`,
        'robots.txt',
      );
    }
    // C5: noai-style tokens — no vendor honors them; options, not advice.
    const pageTokens = [...new Set([...(signals?.robotsMetaTokens ?? []), ...(signals?.xRobotsTokens ?? [])])].filter((t) => t === 'noai' || t === 'noimageai' || t === 'noml');
    if (pageTokens.length > 0) {
      note(
        `The seed page states ${pageTokens.join(', ')}, which no vendor documents honoring. Documented options for the same preference: a __usage_ai-training robots group, Bing's ai-training page tag, or noarchive (Amazon treats it as do-not-train).`,
        'noai-style tokens are non-standard; equivalent documented statements are listed in the message',
        'seed page',
      );
    }
    // C6: TDM file reservation vs the shared preference.
    const tdmEntries: readonly TdmrepEntry[] = ctx.tdmrep?.outcome === 'ok' ? (ctx.tdmrep.entries ?? []) : [];
    const fileReservation = tdmrepFor(tdmEntries, seedPath)?.reservation;
    if (!robotsUnknown && fileReservation === 1 && sharedPref === 'support') {
      contra(
        'TDMRep reserves the seed path (tdm-reservation: 1) but the shared training preference allows training (Allow: /)',
        `TDM reservation and the shared preference disagree; ${C11_SAFE}`,
        'tdmrep.json',
      );
    }
    // C7: Bing's page tag vs the shared preference.
    const bingDisallows = signals?.bingMeta?.training === 'disallow' || signals?.bingHeader?.training === 'disallow';
    if (!robotsUnknown && bingDisallows === true && sharedPref === 'support') {
      contra(
        "Bing's page tag disallows training (ai-training:disallow) but the shared training preference allows it (Allow: /)",
        `Bing's page tag and the shared preference disagree; ${C11_SAFE}`,
        'seed page',
      );
    }
    // T4: malformed TDMRep file.
    if (ctx.tdmrep?.outcome === 'malformed') {
      note(
        '/.well-known/tdmrep.json is malformed and states no reservation',
        'serve valid JSON at /.well-known/tdmrep.json (an array of location/reservation entries)',
        'tdmrep.json',
      );
    }
    // T5: entry errors ride as one info.
    const entryErrors = tdmEntries.filter((e) => e.error !== undefined).map((e) => e.error!);
    if (entryErrors.length > 0) {
      note(
        `TDMRep entries with errors are treated as unset: ${entryErrors.join('; ')}`,
        'give every TDMRep entry a location and tdm-reservation 0 or 1',
        'tdmrep.json',
      );
    }
    // H6: invalid page tdm values.
    if (signals?.tdmHeader === 'invalid' || signals?.tdmMeta === 'invalid') {
      note(
        'tdm-reservation on the seed page is not 0/1 (treated as unset)',
        'use tdm-reservation 0 or 1 on the seed page',
        'seed page',
      );
    }
    // #56 to-do 5: malformed Content-Usage header / Bing tag values must
    // produce a finding (the values are recorded in the rows as unknown/ignored).
    const signalProblems = signals?.signalProblems ?? [];
    if (signalProblems.length > 0) {
      note(
        `Malformed AI-preference values on the seed page: ${signalProblems.map((p) => `${p.source}: ${p.message}`).join('; ')}`,
        'use y/n values for Content-Usage, and allow/disallow (or disallowextended for ai-grounding) for Bing tags',
        'seed page',
      );
    }

    const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
    const message =
      foundCount === 0
        ? 'no AI usage preferences found'
        : `AI usage signals: ${plural(foundCount, 'source', 'sources')} found, ${plural(conflicts, 'conflict', 'conflicts')}`;
    issues.unshift({
      ruleId: 'ai-policy-consistency',
      severity,
      message,
      evidence: { selector: 'ai-usage-signals', details },
      url,
      fixHint: 'read the sources table to see what each signal states',
    });
    return issues;
  },
});
