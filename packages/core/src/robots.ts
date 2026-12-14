/**
 * robots.txt policy (I4 / SC-14, BA-1/BA-9): `robots-parser` (pure JS,
 * RFC 9309) behind a core-owned `RobotsPolicy` wrapper — the vendoring escape
 * hatch if the unmaintained package ever breaks.
 *
 * Failure matrix (Google-compatible, conservative on fetch failure):
 * - 2xx → parse the body;
 * - 4xx (incl. 404) → allow-all;
 * - 429 / 5xx / network failure → disallow-all (any fetcher error degrades
 *   here — the seed's own SSRF block is enforced at page-fetch time);
 * - unparseable body → allow-all (documented).
 *
 * robots.txt itself is fetched through the SAME guarded Fetcher, so UA
 * (SC-12), SSRF (I12), timeout, and Retry-After semantics all apply.
 */
import robotsParserImport from 'robots-parser';
import type { Fetcher } from './fetcher.js';
import { USER_AGENT } from './ua.js';

/** Structural type for robots-parser's parse result (its shipped d.ts binds oddly under NodeNext). */
interface ParsedRobots {
  isAllowed(url: string, ua?: string): boolean | undefined;
  getCrawlDelay(ua?: string): number | undefined;
  getSitemaps(): string[];
  /** 1-based line of the deciding rule, or -1 when no rule matched. */
  getMatchingLineNumber(url: string, ua?: string): number;
}

// Single cast at the wrapper boundary — BA-1's vendoring escape hatch.
const robotsParser = robotsParserImport as unknown as (url: string, robotstxt: string) => ParsedRobots;

export interface RobotsPolicy {
  isAllowed(url: URL): boolean;
  /** Seconds (per RFC 9309), present only when a matching group declared one. */
  crawlDelay?: number;
  /** Absolute sitemap URLs from `Sitemap:` directives — P2 seeds discovery from these. */
  readonly sitemaps: readonly URL[];
}

export interface LoadRobotsOptions {
  signal?: AbortSignal;
}

const allowAll: RobotsPolicy = Object.freeze({ isAllowed: () => true, sitemaps: Object.freeze([]) });
const disallowAll: RobotsPolicy = Object.freeze({ isAllowed: () => false, sitemaps: Object.freeze([]) });

export const loadRobots = async (
  fetcher: Fetcher,
  site: URL,
  o: LoadRobotsOptions = {},
): Promise<RobotsPolicy> => {
  const robotsUrl = new URL('/robots.txt', site);

  let res: Response;
  try {
    res = await fetcher.fetch(
      robotsUrl,
      o.signal === undefined ? { redirect: 'manual' } : { redirect: 'manual', signal: o.signal },
    );
  } catch {
    return disallowAll; // network failure (incl. blocked target) → disallow-all (BA-9)
  }

  if (res.status === 429 || res.status >= 500) return disallowAll;
  if (res.status >= 400) return allowAll;

  let body: string;
  try {
    body = await res.text();
  } catch {
    return allowAll; // unreadable body → treat as unparseable
  }

  let parsed: ParsedRobots;
  try {
    parsed = robotsParser(robotsUrl.href, body);
  } catch {
    return allowAll; // unparseable body → allow-all (documented, Google-compatible)
  }

  const crawlDelay = parsed.getCrawlDelay(USER_AGENT);
  // Sitemap: values are site-controlled and frequently relative (or garbage);
  // resolve against the robots URL and drop anything invalid — a throw here
  // would reject the entire audit run (red-team round 1).
  const sitemaps = parsed
    .getSitemaps()
    .map((s) => {
      try {
        return new URL(s, robotsUrl);
      } catch {
        return null;
      }
    })
    .filter((u): u is URL => u !== null);
  return Object.freeze({
    isAllowed: (url: URL): boolean => parsed.isAllowed(url.href, USER_AGENT) ?? true,
    ...(crawlDelay !== undefined ? { crawlDelay } : {}),
    sitemaps: Object.freeze(sitemaps),
  });
};

/**
 * E1.7: per-token robots matrix — queries the SAME parsed robots for each
 * vendored AI user-agent token. Stays behind the wrapper so audit never
 * imports robots-parser. `null` body → all tokens unknown (honest).
 */
export interface RobotsMatrixRow {
  readonly token: string;
  readonly allowed: boolean | null; // null = unknown (no robots evidence)
}

export const robotsMatrix = (body: string | null, url: string, tokens: readonly string[]): RobotsMatrixRow[] => {
  if (body === null) return tokens.map((token) => ({ token, allowed: null }));
  const parsed = robotsParser(url, body) as ParsedRobots;
  return tokens.map((token) => ({ token, allowed: parsed.isAllowed(url, token) ?? true }));
};

/** The shared training-preference signal (draft-kelley-aipref): never answered from `*` (I2). */
export const SHARED_TRAINING_TOKEN = '__usage_ai-training';

/** Minimal token shape `robotsMatrixDetailed` needs — audit's data entries satisfy it structurally. */
export interface RobotsMatrixToken {
  readonly token: string;
  readonly fallbackTo?: readonly string[];
}

/** Which robots group decided a row: the token's own, a documented fallback, `*`, or none. */
export type RobotsMatchedGroup = 'own' | `fallback:${string}` | 'star' | 'none';

/** The shared signal's expressed preference: support/oppose, or unset when unexpressed. */
export type TrainingPreference = 'support' | 'oppose' | 'unset';

export interface RobotsMatrixDetailedRow {
  readonly token: string;
  readonly allowed: boolean;
  readonly matchedGroup: RobotsMatchedGroup;
  /** 1-based line of the deciding rule; omitted when no rule decided (I3). */
  readonly line?: number;
  /** Shared training signal only. */
  readonly preference?: TrainingPreference;
  /** Shared signal only: vendor groups that take priority for their vendors (U5). */
  readonly note?: string;
}

/**
 * Normalize a `User-agent:` value the way robots-parser matches it (pinned by
 * probe + U8/U12/U15): strip `#` comments, trim, cut `/version`, lowercase,
 * then EXACT compare — no prefix matching, no whitespace cutting.
 */
const normalizeAgentName = (raw: string): string => {
  const noComment = raw.split('#', 1)[0] ?? '';
  return (noComment.split('/', 1)[0] ?? '').trim().toLowerCase();
};

/** Lower-cased product tokens named by `User-agent:` lines (BOM/CRLF-safe line scan). */
const collectAgentNames = (body: string): Set<string> => {
  const names = new Set<string>();
  for (const line of body.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const m = /^\s*user-agent\s*:(.*)$/i.exec(line);
    if (m === null) continue;
    const name = normalizeAgentName(m[1] ?? '');
    if (name !== '') names.add(name);
  }
  return names;
};

const safeIsAllowed = (parsed: ParsedRobots, url: string, ua: string): boolean | undefined => {
  try {
    return parsed.isAllowed(url, ua);
  } catch {
    return undefined;
  }
};

const safeLine = (parsed: ParsedRobots, url: string, ua: string): number => {
  try {
    return parsed.getMatchingLineNumber(url, ua);
  } catch {
    return -1;
  }
};

/**
 * #55: group-aware per-token robots matrix. Own-group-first, then the token's
 * documented `fallbackTo` groups, then `*` (I1); allow/line answers come from
 * robots-parser — no path matching reimplemented. The shared training signal
 * never takes its answer from `*` (I2). A hostile body that breaks the scan
 * or parse fails open (allowed, no group) instead of throwing.
 */
export const robotsMatrixDetailed = (
  body: string | null,
  url: string,
  entries: readonly RobotsMatrixToken[],
): RobotsMatrixDetailedRow[] => {
  const openRow = (token: string): RobotsMatrixDetailedRow =>
    token === SHARED_TRAINING_TOKEN
      ? { token, allowed: true, matchedGroup: 'none', preference: 'unset' }
      : { token, allowed: true, matchedGroup: 'none' };
  if (body === null) return entries.map((e) => openRow(e.token)); // absent = unrestricted (U1)
  let names: Set<string>;
  let parsed: ParsedRobots;
  try {
    names = collectAgentNames(body);
    parsed = robotsParser(url, body);
  } catch {
    return entries.map((e) => openRow(e.token));
  }
  const vendorOwnGroups = entries
    .filter((e) => e.token !== SHARED_TRAINING_TOKEN && names.has(e.token.toLowerCase()))
    .map((e) => e.token);
  return entries.map((e) => {
    if (e.token === SHARED_TRAINING_TOKEN) return sharedRow(parsed, url, e.token, names.has(SHARED_TRAINING_TOKEN), vendorOwnGroups);
    const lower = e.token.toLowerCase();
    if (names.has(lower)) return libraryRow(parsed, url, e.token, e.token, 'own');
    const fallback = (e.fallbackTo ?? []).find((f) => names.has(f.toLowerCase()));
    if (fallback !== undefined) return libraryRow(parsed, url, e.token, fallback, `fallback:${fallback}`);
    if (names.has('*')) return libraryRow(parsed, url, e.token, e.token, 'star');
    return { token: e.token, allowed: true, matchedGroup: 'none' as const };
  });
};

/** A row whose allow/line answers come from the library, asked as `effectiveToken`. */
const libraryRow = (
  parsed: ParsedRobots,
  url: string,
  token: string,
  effectiveToken: string,
  matchedGroup: RobotsMatchedGroup,
): RobotsMatrixDetailedRow => {
  const line = safeLine(parsed, url, effectiveToken);
  return {
    token,
    allowed: safeIsAllowed(parsed, url, effectiveToken) ?? true,
    matchedGroup,
    ...(line >= 1 ? { line } : {}),
  };
};

/** The shared signal's row: own group → oppose/support by longest-match (Allow wins ties); else unset. */
const sharedRow = (
  parsed: ParsedRobots,
  url: string,
  token: string,
  hasOwnGroup: boolean,
  vendorOwnGroups: readonly string[],
): RobotsMatrixDetailedRow => {
  if (!hasOwnGroup) return { token, allowed: true, matchedGroup: 'none', preference: 'unset' };
  const note =
    vendorOwnGroups.length === 0
      ? undefined
      : vendorOwnGroups.length === 1
        ? `${vendorOwnGroups[0]}'s own group takes priority for its vendor`
        : `own groups take priority for their vendors (${vendorOwnGroups.join(', ')})`;
  const line = safeLine(parsed, url, token);
  if (line < 1) {
    // Own group but no rule matching the path: no preference expressed (U4b).
    return { token, allowed: true, matchedGroup: 'own', preference: 'unset', ...(note === undefined ? {} : { note }) };
  }
  const allowed = safeIsAllowed(parsed, url, token) ?? true;
  return {
    token,
    allowed,
    matchedGroup: 'own',
    line,
    preference: allowed ? 'support' : 'oppose',
    ...(note === undefined ? {} : { note }),
  };
};
