/**
 * AI-search readiness rules (E1.7) — site kind. Honest by construction:
 * the UA matrix NEVER recommends a training policy (the owner's choice);
 * llms.txt carries the plain "unproven proposal" disclaimer; missing
 * evidence reports unknown, never a pass.
 */
import type { Issue, RobotsMatchedGroup, Severity, TrainingPreference } from '@lumen-seo/core';
import { robotsMatrixDetailed, SHARED_TRAINING_TOKEN } from '@lumen-seo/core';
import type { SiteRule } from '../types.js';
import type { AiAgentObeysRobots, AiAgentPurpose, AiUserAgentEntry } from '../data/ai-user-agents.js';
import { AI_USER_AGENTS } from '../data/ai-user-agents.js';

/**
 * Vendored AI user-agent tokens (E1.7 FR-1). training = model-crawling;
 * retrieval = live search/assistant fetching.
 *
 * @deprecated Since #55: kept for one release so plugins don't break. Use
 * `AI_USER_AGENTS` from `../data/ai-user-agents.js` instead. The
 * `training`/`retrieval` arrays still hold today's exact 10 tokens (D7).
 */
export const AI_CRAWLER_UAS = Object.freeze({
  asOf: '2026-09-01',
  sourceUrl: 'https://github.com/nitishagar/lumen/blob/main/packages/audit/src/rules/ai-search.ts',
  training: ['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot', 'Applebot-Extended', 'Bytespider'] as readonly string[],
  retrieval: ['OAI-SearchBot', 'ChatGPT-User', 'Claude-SearchBot', 'PerplexityBot'] as readonly string[],
});

export const LLMS_TXT_DISCLAIMER =
  'llms.txt is a PROPOSAL (llmstxt.org) with unproven ranking impact — treat it as speculative hygiene, not a verified ranking factor.';

/** Label carried by every row whose vendor says robots.txt may not apply (R5). */
export const MAY_NOT_APPLY_LABEL = 'robots.txt may not apply';

/** One structured matrix row in `evidence.details` (R3). `line` is null when no rule decided. */
export type AiCrawlerMatrixRow = {
  token: string;
  vendor: string;
  purpose: AiAgentPurpose;
  allowed: boolean;
  matchedGroup: RobotsMatchedGroup;
  line: number | null;
  obeysRobots: AiAgentObeysRobots;
  note?: string;
  ipListUrl?: string;
};

/** Structured matrix evidence: the full per-token matrix, provenance, and vendor sources. */
export type AiCrawlerMatrixDetails = {
  kind: 'ai-crawler-matrix';
  asOf: string;
  schemaVersion: number;
  preference: TrainingPreference;
  matrix: AiCrawlerMatrixRow[];
  sources: { vendor: string; sourceUrl: string }[];
};

/** Renderer guard: is this `evidence.details` an ai-crawler matrix? */
export const isAiCrawlerMatrixDetails = (value: unknown): value is AiCrawlerMatrixDetails => {
  if (typeof value !== 'object' || value === null) return false;
  const d = value as Record<string, unknown>;
  return (
    d.kind === 'ai-crawler-matrix' &&
    typeof d.asOf === 'string' &&
    typeof d.schemaVersion === 'number' &&
    typeof d.preference === 'string' &&
    Array.isArray(d.matrix) &&
    (d.matrix as unknown[]).every(
      (r) => typeof r === 'object' && r !== null && typeof (r as Record<string, unknown>).token === 'string',
    ) &&
    Array.isArray(d.sources)
  );
};

const PREFERENCE_WORD: Record<TrainingPreference, string> = { support: 'supported', oppose: 'opposed', unset: 'unset' };

interface PurposeCounts {
  allowed: number;
  total: number;
  blockedNames: string[];
}

/** ` (blocked: A, B +N more)` — capped so the summary line stays ≤240 chars (R2). */
const blockedSuffix = (blockedNames: readonly string[], maxNames: number): string => {
  if (blockedNames.length === 0) return '';
  if (maxNames === 0) return ` (${blockedNames.length} blocked)`;
  const shown = blockedNames.slice(0, maxNames).join(', ');
  const rest = blockedNames.length > maxNames ? ` +${blockedNames.length - maxNames} more` : '';
  return ` (blocked: ${shown}${rest})`;
};

export const aiCrawlerAccess = (severity: Severity): SiteRule => ({
  id: 'ai-crawler-access',
  severity,
  categories: ['agents'],
  gateDefault: true, // #60: matches the registry entry (pinned by the consistency test)
  checkSite(ctx): Issue[] {
    const url = ctx.seed.url;
    if (ctx.robots.outcome === 'bypassed') {
      return [
        {
          ruleId: 'ai-crawler-access',
          severity,
          message: 'AI-crawler matrix unknown — the robots gate was disabled (respectRobots: false), so no robots evidence exists (not judged, not a pass)',
          evidence: { selector: 'robots.txt' },
          url,
          fixHint: 're-enable the robots gate (or accept that AI-crawler access is unjudged this run)',
        },
      ];
    }
    // RFC 9309: no robots.txt = unrestricted. Honest allow-all, not unknown —
    // the matrix still rides in details (R8).
    const absent = ctx.robots.outcome === 'absent' || ctx.robots.body === null;
    const detailed = robotsMatrixDetailed(absent ? null : ctx.robots.body, url, AI_USER_AGENTS.entries);
    const byToken = new Map(detailed.map((r) => [r.token, r]));
    const matrix: AiCrawlerMatrixRow[] = AI_USER_AGENTS.entries.map((e: AiUserAgentEntry) => {
      const row = byToken.get(e.token);
      return {
        token: e.token,
        vendor: e.vendor,
        purpose: e.purpose,
        allowed: row?.allowed ?? true,
        matchedGroup: row?.matchedGroup ?? 'none',
        line: row?.line ?? null,
        obeysRobots: e.obeysRobots,
        ...(e.obeysRobots === 'partial'
          ? { note: MAY_NOT_APPLY_LABEL }
          : row?.note !== undefined
            ? { note: row.note }
            : {}),
        ...(e.ipListUrl !== undefined ? { ipListUrl: e.ipListUrl } : {}),
      };
    });
    const shared = byToken.get(SHARED_TRAINING_TOKEN);
    const preference: TrainingPreference = shared?.preference ?? 'unset';
    const counts = (purpose: AiAgentPurpose, excludeShared: boolean): PurposeCounts => {
      const rows = matrix.filter((r) => r.purpose === purpose && (!excludeShared || r.token !== SHARED_TRAINING_TOKEN));
      return {
        allowed: rows.filter((r) => r.allowed).length,
        total: rows.length,
        blockedNames: rows.filter((r) => !r.allowed).map((r) => r.token),
      };
    };
    const search = counts('search', false);
    const training = counts('training', true);
    const userFetch = matrix.filter((r) => r.purpose === 'user-fetch');
    const userFetchExempt = userFetch.filter((r) => r.obeysRobots === 'partial').length;
    const control = matrix.filter((r) => r.purpose === 'control');
    const controlOptedOut = control.filter((r) => !r.allowed).length;
    const other = matrix.filter((r) => r.purpose === 'ads' || r.purpose === 'preview' || r.purpose === 'generic');
    const otherBlocked = other.filter((r) => !r.allowed).length;
    const prefix = absent ? 'AI-crawler matrix (robots.txt absent — all allowed): ' : 'AI-crawler matrix: ';
    const buildSummary = (maxNames: number): string =>
      `${prefix}search ${search.allowed}/${search.total} allowed${blockedSuffix(search.blockedNames, maxNames)}, ` +
      `training ${training.allowed}/${training.total} allowed${blockedSuffix(training.blockedNames, maxNames)}, ` +
      `training preference: ${PREFERENCE_WORD[preference]}, ` +
      `${userFetch.length} user-triggered fetchers (robots.txt may not apply to ${userFetchExempt}), ` +
      `control ${controlOptedOut}/${control.length} opted out, ` +
      `other ${other.length} (${otherBlocked} blocked).`;
    // Name blocked tokens when they fit; fall back to counts — the 240-char
    // cap (I6/R2) holds for every fixture by construction.
    const message = [2, 1, 0].map(buildSummary).find((s) => s.length <= 240) ?? buildSummary(0);
    const seenSources = new Map<string, string>();
    for (const e of AI_USER_AGENTS.entries) {
      if (!seenSources.has(e.sourceUrl)) seenSources.set(e.sourceUrl, e.vendor);
    }
    const details: AiCrawlerMatrixDetails = {
      kind: 'ai-crawler-matrix',
      asOf: AI_USER_AGENTS.asOf,
      schemaVersion: AI_USER_AGENTS.schemaVersion,
      preference,
      matrix,
      sources: [...seenSources].map(([sourceUrl, vendor]) => ({ vendor, sourceUrl })),
    };
    const issues: Issue[] = [
      {
        ruleId: 'ai-crawler-access',
        severity,
        message,
        evidence: { selector: 'robots.txt', details },
        url,
        fixHint:
          search.blockedNames.length > 0
            ? `if the block is unintended, add explicit Allow groups for: ${search.blockedNames.slice(0, 3).join(', ')}${search.blockedNames.length > 3 ? ` +${search.blockedNames.length - 3} more` : ''} (training policy is the owner's choice)`
            : 'no action needed for search access; training policy is the owner\'s choice',
      },
    ];
    // Contradiction (info, I10/R6): a vendor's search bot blocked via `*`
    // while its training bot is explicitly allowed — usually unintended. The
    // reverse split (training blocked, search allowed) is common and stays silent.
    if (!absent) {
      const vendors = [...new Set(matrix.map((r) => r.vendor))].filter((v) => v !== '(shared)');
      for (const vendor of vendors) {
        const searchBlocked = matrix.filter((r) => r.vendor === vendor && r.purpose === 'search' && !r.allowed && r.matchedGroup === 'star');
        const trainingAllowed = matrix.filter((r) => r.vendor === vendor && r.purpose === 'training' && r.token !== SHARED_TRAINING_TOKEN && r.allowed && r.matchedGroup === 'own');
        if (searchBlocked.length > 0 && trainingAllowed.length > 0) {
          issues.push({
            ruleId: 'ai-crawler-access',
            severity,
            message: `${vendor}'s search bot (${searchBlocked.map((r) => r.token).join(', ')}) is blocked by the * group while its training bot (${trainingAllowed.map((r) => r.token).join(', ')}) is allowed — the * block may be broader than intended.`,
            evidence: { selector: 'robots.txt', details },
            url,
            fixHint: `if the split is unintended, add an explicit Allow group for ${searchBlocked.map((r) => r.token).join(', ')} (training policy is the owner's choice)`,
          });
        }
      }
    }
    return issues;
  },
});

/** llmstxt.org shape: an H1, an optional blockquote summary, then link sections. */
const llmsShapeOk = (body: string): { ok: boolean; problems: string[] } => {
  const problems: string[] = [];
  const lines = body.split('\n');
  if (!lines.some((l) => /^#\s+\S/.test(l))) problems.push('no H1 title line');
  if (!lines.some((l) => /^>\s+\S/.test(l))) problems.push('no blockquote summary');
  const linkLines = lines.filter((l) => /^-\s+\[[^\]]+\]\(\S+\)/.test(l)).length;
  if (linkLines === 0) problems.push('no markdown link list entries');
  return { ok: problems.length === 0, problems };
};

export const llmsTxt = (severity: Severity): SiteRule => ({
  id: 'llms-txt',
  severity,
  categories: ['agents'],
  gateDefault: false, // #60: draft-spec rule — findings never gate without gate.includeDraftSpecs
  checkSite(ctx): Issue[] {
    const url = ctx.seed.url;
    if (ctx.llmsTxt.outcome !== 'ok' || ctx.llmsTxt.body === null) {
      // Absent is a legitimate state (it is a proposal) — info-level note, never a warning.
      const state = ctx.llmsTxt.outcome === 'absent' ? 'absent' : 'could not be fetched';
      return [
        {
          ruleId: 'llms-txt',
          severity,
          message: `/llms.txt ${state}. ${LLMS_TXT_DISCLAIMER}`,
          evidence: { selector: 'llms.txt' },
          url,
          fixHint: 'optionally publish an llms.txt (H1 + blockquote summary + link lists per llmstxt.org) — unproven impact, purely optional',
        },
      ];
    }
    const shape = llmsShapeOk(ctx.llmsTxt.body);
    if (shape.ok) {
      return [
        {
          ruleId: 'llms-txt',
          severity: 'info',
          message: `/llms.txt present and well-formed (H1 + summary + links). ${LLMS_TXT_DISCLAIMER}`,
          evidence: { selector: 'llms.txt' },
          url,
          fixHint: 'no action needed — keep the file in sync with the site\'s best content',
        },
      ];
    }
    return [
      {
        ruleId: 'llms-txt',
        severity,
        message: `/llms.txt is present but does not follow the llmstxt.org shape: ${shape.problems.join('; ')}. ${LLMS_TXT_DISCLAIMER}`,
        evidence: { selector: 'llms.txt' },
        url,
        fixHint: 'follow the llmstxt.org shape: one H1 title, a blockquote summary, then markdown link lists',
      },
    ];
  },
});
