/**
 * Seed-page AI signals (#56 H-cases): X-Robots-Tag, Content-Usage and
 * tdm-reservation headers, robots/Bingbot/tdm meta tags, and JSON-LD
 * `isAccessibleForFree`. Pure over `(headers, dom)`; the crawler calls it
 * for the seed page only and the result rides `meta.aiSignals`.
 */
import type { CheerioAPI } from 'cheerio';
import type { UsagePrefs } from '@lumen-seo/core';
import { parseContentUsageValue } from '@lumen-seo/core';

export interface BingAiSignals {
  training?: 'allow' | 'disallow';
  grounding?: 'allow' | 'disallow' | 'disallowextended';
}

/** A malformed AI-preference value on the seed page (#56 to-do 5) — reported, never dropped. */
export interface AiSignalProblem {
  source: 'Content-Usage header' | 'Bingbot X-Robots-Tag' | 'Bingbot meta';
  message: string;
}

export interface AiPageSignals {
  /** Raw joined X-Robots-Tag header (absent when the header is absent). */
  xRobotsTag?: string;
  /** Lowercased global (agent-less) X-Robots-Tag tokens. */
  xRobotsTokens: string[];
  /** Bing-prefixed X-Robots-Tag AI tokens (H1/H2). */
  bingHeader?: BingAiSignals;
  /** Parsed Content-Usage response header (H5; P12 combiner input). */
  contentUsage?: UsagePrefs;
  contentUsageRaw?: string;
  /** Malformed response-header / Bing tag values (#56 to-do 5). */
  signalProblems?: AiSignalProblem[];
  /** tdm-reservation header: 0/1, or 'invalid' when present-but-not-0/1 (H6). */
  tdmHeader?: 0 | 1 | 'invalid';
  tdmPolicyHeader?: string;
  /** tdm-reservation meta, same encoding (H6). */
  tdmMeta?: 0 | 1 | 'invalid';
  tdmPolicyMeta?: string;
  /** Lowercased robots-meta tokens (H4/H8). */
  robotsMetaTokens: string[];
  /** meta name=Bingbot AI tokens (H3). */
  bingMeta?: BingAiSignals;
  /** Normalized JSON-LD `isAccessibleForFree` (H7; absent when unstated). */
  isAccessibleForFree?: boolean;
}

/** Directives that are never an agent prefix in X-Robots-Tag parsing. */
const TAG_DIRECTIVES: ReadonlySet<string> = new Set([
  'noindex', 'nofollow', 'noarchive', 'nosnippet', 'noimageindex', 'notranslate',
  'noai', 'noimageai', 'noml', 'index', 'follow', 'archive',
  'unavailable_after', 'max-image-preview', 'max-video-preview', 'max-snippet',
]);

const parseBingPair = (
  target: BingAiSignals,
  directive: string,
  value: string,
  source: AiSignalProblem['source'],
  problems: AiSignalProblem[],
): void => {
  const v = value.trim().toLowerCase();
  if (directive === 'ai-training') {
    if (v === 'allow' || v === 'disallow') target.training = v;
    else problems.push({ source, message: `invalid ${directive} value "${value.trim().slice(0, 40)}" (expected allow or disallow)` });
  } else if (directive === 'ai-grounding') {
    if (v === 'allow' || v === 'disallow' || v === 'disallowextended') target.grounding = v;
    else problems.push({ source, message: `invalid ${directive} value "${value.trim().slice(0, 40)}" (expected allow, disallow or disallowextended)` });
  }
};

/** `Bingbot: ai-training:disallow` → agent + directive + value (H1/H2). */
const parseTagToken = (
  token: string,
): { agent: string | null; directive: string; value: string } => {
  const parts = token.split(':').map((p) => p.trim());
  const head = (parts[0] ?? '').toLowerCase();
  if (parts.length >= 2 && head !== '' && !TAG_DIRECTIVES.has(head)) {
    return { agent: head, directive: (parts[1] ?? '').toLowerCase(), value: parts.slice(2).join(':') };
  }
  return { agent: null, directive: head, value: parts.slice(1).join(':') };
};

const parseReservation = (raw: string | null): 0 | 1 | 'invalid' | undefined => {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (trimmed === '0') return 0;
  if (trimmed === '1') return 1;
  return 'invalid';
};

const metaContents = (dom: CheerioAPI, name: string): string[] => {
  const out: string[] = [];
  dom(`meta[name="${name}" i]`).each((_, el) => {
    const content = dom(el).attr('content');
    if (content !== undefined) out.push(content);
  });
  return out;
};

const firstStatedFree = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (value.toLowerCase() === 'false') return false;
    if (value.toLowerCase() === 'true') return true;
  }
  return undefined;
};

/** First stated `isAccessibleForFree` across JSON-LD blocks (document order, H7). */
const jsonLdFree = (dom: CheerioAPI): boolean | undefined => {
  const scripts = dom('script[type="application/ld+json"]');
  for (let i = 0; i < scripts.length; i++) {
    const text = dom(scripts[i]).text();
    if (text.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    const candidates = Array.isArray(parsed) ? parsed : [parsed];
    for (const candidate of unwrapGraph(candidates)) {
      if (typeof candidate === 'object' && candidate !== null && 'isAccessibleForFree' in candidate) {
        const stated = firstStatedFree((candidate as Record<string, unknown>).isAccessibleForFree);
        if (stated !== undefined) return stated;
      }
    }
  }
  return undefined;
};

const unwrapGraph = (candidates: readonly unknown[]): readonly unknown[] => {
  const out: unknown[] = [];
  for (const candidate of candidates) {
    out.push(candidate);
    if (typeof candidate === 'object' && candidate !== null && Array.isArray((candidate as Record<string, unknown>)['@graph'])) {
      out.push(...((candidate as Record<string, unknown>)['@graph'] as readonly unknown[]));
    }
  }
  return out;
};

export const extractAiSignals = (headers: Headers, dom: CheerioAPI): AiPageSignals => {
  const signals: AiPageSignals = { xRobotsTokens: [], robotsMetaTokens: [] };
  const problems: AiSignalProblem[] = [];

  const tagRaw = headers.get('x-robots-tag');
  if (tagRaw !== null) {
    signals.xRobotsTag = tagRaw;
    for (const token of tagRaw.split(',')) {
      const trimmed = token.trim();
      if (trimmed === '') continue;
      const parsed = parseTagToken(trimmed);
      if (parsed.agent === 'bingbot') {
        signals.bingHeader ??= {};
        parseBingPair(signals.bingHeader, parsed.directive, parsed.value, 'Bingbot X-Robots-Tag', problems);
      } else if (parsed.agent === null) {
        if (parsed.directive !== '' && !signals.xRobotsTokens.includes(parsed.directive)) {
          signals.xRobotsTokens.push(parsed.directive);
        }
      }
      // Other agents' tokens are out of scope (kept verbatim in xRobotsTag).
    }
  }

  const usageRaw = headers.get('content-usage');
  if (usageRaw !== null) {
    signals.contentUsageRaw = usageRaw;
    const parsedUsage = parseContentUsageValue(usageRaw, 0);
    signals.contentUsage = parsedUsage.prefs;
    for (const note of parsedUsage.notes) {
      // Unknown/forward-compatible categories are a vocab note, not malformed;
      // errors and non-y/n values are the malformed signals (#56 to-do 5).
      if (note.level === 'error' || /not y\/n/i.test(note.message)) {
        problems.push({ source: 'Content-Usage header', message: note.message });
      }
    }
    for (const [key, value] of Object.entries(parsedUsage.prefs)) {
      if (value === 'unknown' && !parsedUsage.notes.some((n) => n.message.includes(key))) {
        problems.push({ source: 'Content-Usage header', message: `Content-Usage value for ${key} is not y/n (treated as unknown)` });
      }
    }
  }

  const tdmHeader = parseReservation(headers.get('tdm-reservation'));
  if (tdmHeader !== undefined) signals.tdmHeader = tdmHeader;
  const tdmPolicyHeader = headers.get('tdm-policy');
  if (tdmPolicyHeader !== null && tdmPolicyHeader.trim() !== '') signals.tdmPolicyHeader = tdmPolicyHeader.trim();

  const tdmMetas = metaContents(dom, 'tdm-reservation');
  if (tdmMetas.length > 0) {
    const stated = parseReservation(tdmMetas[0]!);
    if (stated !== undefined) signals.tdmMeta = stated;
  }
  const tdmPolicyMetas = metaContents(dom, 'tdm-policy');
  if (tdmPolicyMetas.length > 0 && tdmPolicyMetas[0]!.trim() !== '') signals.tdmPolicyMeta = tdmPolicyMetas[0]!.trim();

  for (const content of metaContents(dom, 'robots')) {
    for (const token of content.split(',')) {
      const trimmed = token.trim().toLowerCase();
      if (trimmed !== '' && !signals.robotsMetaTokens.includes(trimmed)) signals.robotsMetaTokens.push(trimmed);
    }
  }

  for (const content of metaContents(dom, 'bingbot')) {
    for (const token of content.split(',')) {
      const trimmed = token.trim();
      if (trimmed === '') continue;
      const colon = trimmed.indexOf(':');
      if (colon === -1) {
        // Ordinary Bingbot directives without a colon (noindex, nocache, …)
        // are valid; only a bare AI directive is missing its value.
        const bare = trimmed.toLowerCase();
        if (bare === 'ai-training' || bare === 'ai-grounding') {
          problems.push({ source: 'Bingbot meta', message: `malformed entry "${trimmed.slice(0, 40)}" (expected directive:value)` });
        }
        continue;
      }
      const directive = trimmed.slice(0, colon).trim().toLowerCase();
      const value = trimmed.slice(colon + 1).trim();
      signals.bingMeta ??= {};
      parseBingPair(signals.bingMeta, directive, value, 'Bingbot meta', problems);
    }
  }

  const free = jsonLdFree(dom);
  if (free !== undefined) signals.isAccessibleForFree = free;

  if (problems.length > 0) signals.signalProblems = problems;
  return signals;
};
