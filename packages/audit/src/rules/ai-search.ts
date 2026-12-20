/**
 * AI-search readiness rules (E1.7) — site kind. Honest by construction:
 * the UA matrix NEVER recommends a training policy (the owner's choice);
 * llms.txt carries an evidence-based disclaimer; missing evidence reports
 * unknown, never a pass.
 */
import type { Issue, RobotsMatchedGroup, Severity, TrainingPreference } from '@lumen-seo/core';
import { robotsMatrixDetailed, SHARED_TRAINING_TOKEN } from '@lumen-seo/core';
import type { LlmsSubpath, LlmsTxtEvidence, SiteRule } from '../types.js';
import type { AiAgentObeysRobots, AiAgentPurpose, AiUserAgentEntry } from '../data/ai-user-agents.js';
import { AI_USER_AGENTS } from '../data/ai-user-agents.js';
import { llmsArtifact, llmsContentLegs, lighthouseVerdict } from './llms-txt-lighthouse.js';
import type { LlmsParse } from './llms-txt-parse.js';
import { isRobotsShaped, parseLlmsTxt } from './llms-txt-parse.js';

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
  "llms.txt is read by some coding agents and assistants; Google Search does not use it (Google AI optimization guide, 2 Dec 2026); Ahrefs found 97% of llms.txt files received no requests in May 2026 (137k domains); Lighthouse's Agentic Browsing audit checks it. Absent is fine.";

/** Label carried by every row whose vendor says robots.txt may not apply (R5). */
export const MAY_NOT_APPLY_LABEL = 'robots.txt may not apply';

/** Neutral note for user-triggered fetchers whose vendor says robots.txt may not apply (#55 to-do 4). */
export const USER_FETCH_WAF_NOTE = "robots.txt alone can't block these; if you need to enforce a policy, use a WAF with the vendor's IP list";

/** `wafNote` for user-fetch entries whose vendor says robots.txt may not apply (partial or no). */
export const wafNoteFor = (entry: {
  readonly purpose: AiAgentPurpose;
  readonly obeysRobots: AiAgentObeysRobots;
  readonly ipListUrl?: string;
}): string | undefined => {
  if (entry.purpose !== 'user-fetch' || (entry.obeysRobots !== 'partial' && entry.obeysRobots !== 'no')) return undefined;
  return entry.ipListUrl !== undefined
    ? `${USER_FETCH_WAF_NOTE} (${entry.ipListUrl})`
    : `${USER_FETCH_WAF_NOTE} (no vendor IP list URL documented)`;
};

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
  /** #55 to-do 4: neutral WAF/IP-list note for user-triggered fetchers. */
  wafNote?: string;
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
      const wafNote = wafNoteFor(e);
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
        ...(wafNote === undefined ? {} : { wafNote }),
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

/** A v1-shaped file: links but no `##` sections (migration pointer, never a failure alone). */
const v1Shaped = (parsed: LlmsParse, body: string): boolean =>
  parsed.h1s.length >= 1 && parsed.sections.length === 0 && llmsContentLegs(body).hasLink;

const V1_FIX_HINT = 'migrate to v2.1: group links under ## sections (see the llms.txt docs)';
const SHAPE_FIX_HINT = 'follow the llms.txt v2.1 shape: one H1, then ## sections with - [name](url) items (see the llms.txt docs)';

/** Grouped listings cap at 10 entries; the rest collapse into a count. */
const listed = (entries: readonly string[]): string =>
  entries.length <= 10 ? entries.join('; ') : `${entries.slice(0, 10).join('; ')} +${entries.length - 10} more`;

/** Content-types a real llms.txt deployment serves (MIME part, case-insensitive). */
const isExpectedLlmsType = (contentType: string | null): boolean => {
  if (contentType === null) return true; // unlabeled — nothing to judge
  const mime = contentType.split(';')[0]!.trim().toLowerCase();
  return mime === 'text/plain' || mime === 'text/markdown';
};

export const llmsTxt = (severity: Severity): SiteRule => ({
  id: 'llms-txt',
  severity,
  categories: ['agents'],
  gateDefault: false, // #60: draft-spec rule — findings never gate without gate.includeDraftSpecs
  checkSite(ctx): Issue[] {
    const url = ctx.seed.url;
    const ev = ctx.llmsTxt;
    // Broken deployments (HTML catch-all, robots.txt copy) sit one level
    // above the rule default (default info → warning), mirroring #56.
    const brokenSeverity: Severity = severity === 'info' ? 'warning' : severity;
    const issue = (message: string, fixHint: string, sev: Severity = severity, snippet?: string): Issue => ({
      ruleId: 'llms-txt',
      severity: sev,
      message: `${message} ${LLMS_TXT_DISCLAIMER}`,
      evidence: { selector: 'llms.txt', ...(snippet === undefined ? {} : { snippet }) },
      url,
      fixHint,
    });
    // #57 to-do 1: show the recorded redirect target where the rule reports
    // on a redirected file (pinned info; never escalated by a severity override).
    const redirectNoteFor = (evidence: LlmsTxtEvidence, path: string): Issue | undefined =>
      evidence.redirectLocation === undefined
        ? undefined
        : issue(
            `${path} was redirected to ${evidence.redirectLocation}.`,
            'no action needed if intended — redirects are followed like Lighthouse; link directly to the final URL if the redirect is permanent',
            'info',
          );
    const withRedirect = (list: Issue[]): Issue[] => {
      const note = redirectNoteFor(ev, '/llms.txt');
      return note === undefined ? list : [...list, note];
    };
    // I6/I7: grouped link judgment shared by the root file and subpath files.
    const linkFindingsFor = (evidence: LlmsTxtEvidence, path: string): Issue[] => {
      const found: Issue[] = [];
      if (evidence.linkChecks !== undefined) {
        const broken = evidence.linkChecks.filter((c) => c.status === null || c.status < 200 || c.status >= 300);
        if (broken.length > 0) {
          const entries = broken.map((c) => `line ${c.line}: ${c.url} (${c.status ?? c.error ?? 'no response'})`);
          found.push(issue(
            `${path} has ${broken.length} broken link${broken.length === 1 ? '' : 's'}: ${listed(entries)}.`,
            `fix or remove the broken links in ${path}, then re-run the audit`,
          ));
        }
        const mdHtml = evidence.linkChecks.filter((c) => c.htmlLike === true);
        if (mdHtml.length > 0) {
          const entries = mdHtml.map((c) => `line ${c.line}: ${c.url}`);
          found.push(issue(
            `${path} has ${mdHtml.length} Markdown (.md) target${mdHtml.length === 1 ? '' : 's'} serving HTML: ${listed(entries)}.`,
            'serve real markdown at the .md URLs (they return an HTML page — likely a catch-all)',
          ));
        }
      }
      if (evidence.linksUnchecked !== undefined && evidence.linksUnchecked.length > 0) {
        const unchecked = evidence.linksUnchecked;
        const byReason = (reason: 'cap' | 'cross-origin' | 'aborted'): number =>
          unchecked.filter((u) => u.reason === reason).length;
        const capCount = byReason('cap');
        const crossCount = byReason('cross-origin');
        const abortedCount = byReason('aborted');
        const parts: string[] = [];
        if (capCount > 0) {
          parts.push(
            `${capCount} beyond the ${ctx.config.crawl.llmsTxtLinkCap ?? 50}-unique-link shared cap (each checked link can take up to 2 caller-level requests)`,
          );
        }
        if (crossCount > 0) parts.push(`${crossCount} cross-origin (enable crawl.checkExternal to check them)`);
        if (abortedCount > 0) parts.push(`${abortedCount} skipped after the run aborted`);
        found.push(issue(
          `${path}: ${unchecked.length} link${unchecked.length === 1 ? '' : 's'} unchecked (${parts.join('; ')}).`,
          'raise crawl.llmsTxtLinkCap (one shared budget across /llms.txt and subpath files; each checked link can take up to 2 caller-level requests) or enable crawl.checkExternal to check the remaining links',
        ));
      }
      return found;
    };
    // Issue #57 §3: the Lighthouse sub-result is shown in the evidence.
    const snippetFor = (evidence: LlmsTxtEvidence): string | undefined => {
      const artifact = llmsArtifact(evidence);
      if (artifact === null) return undefined;
      const verdict = lighthouseVerdict(artifact, evidence.truncated === true);
      return `lighthouse: ${verdict.verdict} (${verdict.reason})`;
    };
    // I5: an unexpected content-type is an info note; the shape is still judged.
    const typeNoteFor = (evidence: LlmsTxtEvidence, path: string): Issue | undefined => {
      if (evidence.contentType === null || isExpectedLlmsType(evidence.contentType)) return undefined;
      const label = evidence.contentType.trim();
      return issue(
        `${path} is served as ${label} (expected text/plain or text/markdown).`,
        `serve ${path} as text/plain or text/markdown`,
        severity,
        snippetFor(evidence),
      );
    };
    // I8: policy lines are noted, never parsed; the robots comparison never
    // recommends a policy (mirrors the matrix rule's honesty line).
    const policyComparison = (): string => {
      if (ctx.robots.outcome !== 'ok' || ctx.robots.body === null) {
        return 'robots.txt is unavailable, so the policy cannot be compared';
      }
      const purposeOf = new Map(AI_USER_AGENTS.entries.map((e) => [e.token, e.purpose] as const));
      const training = robotsMatrixDetailed(ctx.robots.body, url, AI_USER_AGENTS.entries).filter(
        (r) => purposeOf.get(r.token) === 'training' && r.token !== SHARED_TRAINING_TOKEN,
      );
      const allowed = training.filter((r) => r.allowed).map((r) => r.token);
      if (allowed.length === 0) return `robots.txt blocks all ${training.length} training crawlers, consistent with the policy`;
      const names = allowed.length <= 3 ? allowed.join(', ') : `${allowed.slice(0, 3).join(', ')} +${allowed.length - 3} more`;
      return `robots.txt allows ${allowed.length} of ${training.length} training crawlers, contradicting the policy (allowed: ${names})`;
    };
    const policyIssueFor = (parsed: LlmsParse, path: string): Issue | undefined => {
      if (parsed.policyLines.length === 0) return undefined;
      const lines = parsed.policyLines.map((p) => p.line).join(', ');
      const quote = parsed.policyLines[0]!.text.slice(0, 80);
      return issue(
        `${path} line ${lines} states an AI-use policy ("${quote}") — policy text in llms.txt is not machine-readable; ${policyComparison()}.`,
        'express AI-use policy in robots.txt, not llms.txt (llms.txt policy text is not machine-readable)',
      );
    };

    // D2: disallowed seed whose robots.txt mentions llms.txt — intent unclear.
    if (ctx.seedRobotsAllowed === false && ctx.robots.body !== null && ctx.robots.body.toLowerCase().includes('llms.txt')) {
      return withRedirect([issue('/llms.txt is blocked by robots.txt — but robots.txt itself mentions it, so the intent is unclear.', 'decide whether /llms.txt should exist: allow it in robots.txt or remove the mention')]);
    }
    // I4: no verdict — never a silent pass, never a failure.
    if (ev.outcome === 'skipped') {
      return withRedirect([issue('/llms.txt not checked (evidence collection skipped).', 'no action needed — the fetch was skipped this run')]);
    }
    if (ev.error === 'AbortedError') {
      return withRedirect([issue('/llms.txt not checked (audit aborted).', 're-run the audit to judge /llms.txt')]);
    }
    const issues: Issue[] = [];
    if (ev.outcome === 'absent') {
      issues.push(issue(`/llms.txt absent (HTTP ${ev.status ?? 'unknown'}).`, 'optionally publish an llms.txt (an H1 plus link lists per llmstxt.org v2.1) — purely optional', severity, snippetFor(ev)));
    } else if (ev.outcome === 'client_error') {
      issues.push(issue(`/llms.txt request returned HTTP ${ev.status ?? 'unknown'}.`, 'check the server allows public GET /llms.txt', severity, snippetFor(ev)));
    } else if (ev.outcome === 'rate_limited') {
      const cap = ev.error === 'RetryAfterCapError' ? ', Retry-After exceeds cap' : '';
      issues.push(issue(`/llms.txt rate limited (HTTP ${ev.status ?? 429}${cap}) — the verdict may change on retry.`, 're-run the audit later; the rate limit is temporary', severity, snippetFor(ev)));
    } else if (ev.outcome === 'server_error') {
      issues.push(issue(`/llms.txt temporarily unavailable (HTTP ${ev.status ?? 'unknown'}) — the verdict may change on retry.`, 're-run the audit later; the server error is temporary', severity, snippetFor(ev)));
    } else if (ev.outcome === 'fetch_failed') {
      issues.push(issue(`/llms.txt could not be fetched (${ev.error ?? 'fetch failed'}).`, 'check /llms.txt serves a plain 200 so crawlers can fetch it', severity, snippetFor(ev)));
    } else {
      // Verdict path (ok / redirect / oversized): the Lighthouse port judges,
      // the v2.1 parser locates shape problems.
      const artifact = llmsArtifact(ev);
      if (artifact === null || ev.body === null) {
        issues.push(issue('/llms.txt not checked (no verdict).', 're-run the audit to judge /llms.txt'));
      } else {
        const verdict = lighthouseVerdict(artifact, ev.truncated === true);
        const snippet = `lighthouse: ${verdict.verdict} (${verdict.reason})`;
        const parsed = parseLlmsTxt(ev.body);
        // Wrong-file checks first: HTML is start-anchored (definite even in a
        // truncated prefix, L13); robots-shape needs the whole body.
        if (verdict.reason === 'HTML document') {
          issues.push(issue('/llms.txt is served as HTML (soft 404 or SPA catch-all), not markdown.', 'serve real markdown at /llms.txt instead of the app shell', brokenSeverity, snippet));
        } else if (ev.truncated === true) {
          issues.push(issue(`/llms.txt exceeds 2 MB — ${verdict.reason}, so no verdict (indeterminate).`, 'shrink /llms.txt under 2 MB so the whole file can be judged', severity, snippet));
          const note = typeNoteFor(ev, '/llms.txt');
          if (note !== undefined) issues.push(note);
        } else if (isRobotsShaped(ev.body)) {
          issues.push(issue('/llms.txt looks like a robots.txt copy (only User-agent/Disallow-style lines), not markdown.', 'serve the real llms.txt markdown at /llms.txt instead of robots.txt content', brokenSeverity, snippet));
        } else if (verdict.verdict === 'pass') {
          const v1 = v1Shaped(parsed, ev.body);
          const found = [...parsed.problems.map((p) => `line ${p.line}: ${p.message}`)];
          if (v1) found.push('the file looks v1-shaped (links but no ## sections)');
          for (const n of parsed.notes) found.push(`note: ${n.message}`);
          if (found.length > 0) {
            issues.push(issue(`/llms.txt present but has v2.1 shape notes: ${found.join('; ')}.`, v1 ? V1_FIX_HINT : SHAPE_FIX_HINT, severity, snippet));
          }
          const note = typeNoteFor(ev, '/llms.txt');
          if (note !== undefined) issues.push(note);
        } else {
          // Port legs failed: list port reasons + line-located parser problems.
          const v1 = v1Shaped(parsed, ev.body);
          const reasons = [verdict.reason, ...parsed.problems.map((p) => `line ${p.line}: ${p.message}`)];
          if (v1) reasons.push('the file looks v1-shaped (links but no ## sections)');
          issues.push(issue(`/llms.txt fails the shape check: ${reasons.join('; ')}.`, v1 ? V1_FIX_HINT : SHAPE_FIX_HINT, severity, snippet));
          const note = typeNoteFor(ev, '/llms.txt');
          if (note !== undefined) issues.push(note);
        }
        const policy = policyIssueFor(parsed, '/llms.txt');
        if (policy !== undefined) issues.push(policy);
      }
      // I6/I7: grouped link findings (root + shared subpath link phase).
      issues.push(...linkFindingsFor(ev, '/llms.txt'));
    }
    const rootRedirect = redirectNoteFor(ev, '/llms.txt');
    if (rootRedirect !== undefined) issues.push(rootRedirect);
    // I7: subpath probes are judged like the root, scoped to their prefix —
    // independent of the root outcome (a missing subpath stays silent).
    for (const sub of ev.subpaths ?? []) {
      issues.push(...subpathIssues(issue, snippetFor, typeNoteFor, policyIssueFor, brokenSeverity, sub, linkFindingsFor, redirectNoteFor));
    }
    return issues;
  },
});

/** I7: judge one `<prefix>/llms.txt` probe — the same checks as the root, prefix-scoped. */
const subpathIssues = (
  issue: (message: string, fixHint: string, sev?: Severity, snippet?: string) => Issue,
  snippetFor: (evidence: LlmsTxtEvidence) => string | undefined,
  typeNoteFor: (evidence: LlmsTxtEvidence, path: string) => Issue | undefined,
  policyIssueFor: (parsed: LlmsParse, path: string) => Issue | undefined,
  brokenSeverity: Severity,
  sub: LlmsSubpath,
  linkFindingsFor: (evidence: LlmsTxtEvidence, path: string) => Issue[],
  redirectNoteFor: (evidence: LlmsTxtEvidence, path: string) => Issue | undefined,
): Issue[] => {
  const { path } = sub;
  const core = judgeSubpath(issue, snippetFor, typeNoteFor, policyIssueFor, brokenSeverity, sub);
  const extra: Issue[] = [];
  const note = redirectNoteFor(sub.evidence, path);
  if (note !== undefined) extra.push(note);
  extra.push(...linkFindingsFor(sub.evidence, path));
  return extra.length === 0 ? core : [...core, ...extra];
};

const judgeSubpath = (
  issue: (message: string, fixHint: string, sev?: Severity, snippet?: string) => Issue,
  snippetFor: (evidence: LlmsTxtEvidence) => string | undefined,
  typeNoteFor: (evidence: LlmsTxtEvidence, path: string) => Issue | undefined,
  policyIssueFor: (parsed: LlmsParse, path: string) => Issue | undefined,
  brokenSeverity: Severity,
  sub: LlmsSubpath,
): Issue[] => {
  const { prefix, path } = sub;
  const ev = sub.evidence;
  const scope = `/${prefix}/`;
  if (ev.outcome === 'absent') return [];
  if (ev.outcome === 'skipped' || ev.error === 'AbortedError') {
    return [issue(`${path} was not checked — coverage of ${scope} is unknown.`, `re-run the audit to check ${path}`)];
  }
  if (ev.outcome === 'client_error') {
    return [issue(`${path} returned HTTP ${ev.status ?? 'unknown'} — coverage of ${scope} is unknown.`, `check the server allows public GET ${path}`, undefined, snippetFor(ev))];
  }
  if (ev.outcome === 'rate_limited') {
    return [issue(`${path} was rate limited (HTTP ${ev.status ?? 429}) — coverage of ${scope} is unknown; the verdict may change on retry.`, 're-run the audit later; the rate limit is temporary', undefined, snippetFor(ev))];
  }
  if (ev.outcome === 'server_error') {
    return [issue(`${path} is temporarily unavailable (HTTP ${ev.status ?? 'unknown'}) — coverage of ${scope} is unknown; the verdict may change on retry.`, 're-run the audit later; the server error is temporary', undefined, snippetFor(ev))];
  }
  if (ev.outcome === 'fetch_failed') {
    return [issue(`${path} could not be fetched (${ev.error ?? 'fetch failed'}) — coverage of ${scope} is unknown.`, `check ${path} serves a plain 200 so crawlers can fetch it`, undefined, snippetFor(ev))];
  }
  const artifact = llmsArtifact(ev);
  if (artifact === null || ev.body === null) {
    return [issue(`${path} was not checked (no verdict) — coverage of ${scope} is unknown.`, `re-run the audit to check ${path}`)];
  }
  const verdict = lighthouseVerdict(artifact, ev.truncated === true);
  const snippet = `lighthouse: ${verdict.verdict} (${verdict.reason})`;
  const parsed = parseLlmsTxt(ev.body);
  const found: Issue[] = [];
  if (verdict.reason === 'HTML document') {
    return [issue(`${path} is served as HTML (soft 404 or SPA catch-all), not markdown — ${scope} has no usable file.`, `serve real markdown at ${path} instead of the app shell`, brokenSeverity, snippet)];
  }
  if (ev.truncated === true) {
    found.push(issue(`${path} exceeds 2 MB — ${verdict.reason}, so no verdict (indeterminate) for ${scope}.`, `shrink ${path} under 2 MB so the whole file can be judged`, undefined, snippet));
  } else if (isRobotsShaped(ev.body)) {
    return [issue(`${path} looks like a robots.txt copy (only User-agent/Disallow-style lines), not markdown — ${scope} has no usable file.`, `serve the real llms.txt markdown at ${path} instead of robots.txt content`, brokenSeverity, snippet)];
  } else if (verdict.verdict === 'pass') {
    const v1 = v1Shaped(parsed, ev.body);
    const notes = [...parsed.problems.map((p) => `line ${p.line}: ${p.message}`)];
    if (v1) notes.push('the file looks v1-shaped (links but no ## sections)');
    for (const n of parsed.notes) notes.push(`note: ${n.message}`);
    found.push(issue(
      notes.length === 0 ? `${path} covers ${scope} (v2.1 shape OK).` : `${path} covers ${scope} but has v2.1 shape notes: ${notes.join('; ')}.`,
      v1 ? V1_FIX_HINT : SHAPE_FIX_HINT,
      undefined,
      snippet,
    ));
  } else {
    const v1 = v1Shaped(parsed, ev.body);
    const reasons = [verdict.reason, ...parsed.problems.map((p) => `line ${p.line}: ${p.message}`)];
    if (v1) reasons.push('the file looks v1-shaped (links but no ## sections)');
    found.push(issue(`${path} covers ${scope} but fails the shape check: ${reasons.join('; ')}.`, v1 ? V1_FIX_HINT : SHAPE_FIX_HINT, undefined, snippet));
  }
  const note = typeNoteFor(ev, path);
  if (note !== undefined) found.push(note);
  const policy = policyIssueFor(parsed, path);
  if (policy !== undefined) found.push(policy);
  return found;
};
