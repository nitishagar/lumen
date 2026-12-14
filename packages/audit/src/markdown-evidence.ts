/**
 * Markdown probe evidence (#59): post-crawl, limiter-paced, capped probes —
 * one negotiation GET plus one alternate-or-guess GET per sampled page, and
 * one seed cache-safety re-request. Rules never fetch; they judge this.
 *
 * Every probe carries an explicit `Accept` header stating the wanted variant
 * (negotiation + alternate/guess: `text/markdown`; cache re-request:
 * `text/html`, an explicit normal-request simulation). Crawl fetches never
 * send `Accept`, so the header also identifies probe calls in fetch logs.
 */
import type { Fetcher } from '@lumen-seo/core';
import { AbortedError } from '@lumen-seo/core';
import { readBodyCapped } from './crawl/body-reader.js';
import { RateLimiter } from './crawl/rate-limiter.js';
import { normalizeKey } from './crawl/url-normalize.js';
import { countWords } from './rules/integrity.js';
import type {
  CrawlerDeps,
  MarkdownCacheCheck,
  MarkdownEvidence,
  MarkdownPageEvidence,
  MarkdownProbe,
  StopReason,
} from './types.js';

export type { MarkdownCacheCheck, MarkdownEvidence, MarkdownPageEvidence, MarkdownProbe } from './types.js';

const MD_MAX_BYTES = 2_000_000;
const MD_START_CHARS = 512;

/** Structural sample input — `CrawledPage` satisfies it. */
export interface MarkdownSamplePage {
  readonly url: string;
  readonly status: number | null;
  readonly meta?: { visibleWords?: number; markdownAlternate?: string };
}

export interface CollectMarkdownOptions {
  readonly seed: URL;
  readonly deps: Pick<CrawlerDeps, 'now' | 'delay'> & { fetcher: Fetcher };
  readonly limiter: RateLimiter;
  readonly signal: AbortSignal | undefined;
  /** Sampled non-seed pages (call-site default 5). */
  readonly cap: number;
  readonly stop: StopReason;
}

const firstSegment = (url: string): string => {
  try {
    return new URL(url).pathname.split('/').filter((s) => s !== '')[0] ?? '';
  } catch {
    return '';
  }
};

/**
 * #59: the seed first (when a 200 HTML page — crawl-time meta is HTML-only),
 * then first-per-distinct-first-segment others in URL order, up to `cap`.
 * Sorting keeps the sample deterministic across worker schedules.
 */
export const pickMarkdownSample = (
  pages: readonly MarkdownSamplePage[],
  seedKey: string,
  cap: number,
): string[] => {
  const sorted = [...pages]
    .filter((p) => p.status === 200 && p.meta !== undefined)
    .sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
  const sample: string[] = [];
  if (sorted.some((p) => p.url === seedKey)) sample.push(seedKey);
  const seen = new Set<string>();
  for (const p of sorted) {
    if (p.url === seedKey || sample.length - (sample.includes(seedKey) ? 1 : 0) >= cap) continue;
    const seg = firstSegment(p.url);
    if (seen.has(seg)) continue;
    seen.add(seg);
    sample.push(p.url);
  }
  return sample;
};

/**
 * One `.md` guess per page: `index.md` for directory URLs, extension-replaced
 * `.md` for `.html?` pages, appended `.md` otherwise (query dropped).
 */
export const guessMarkdownUrl = (pageUrl: string): string | undefined => {
  try {
    const u = new URL(pageUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    const pathname = u.pathname.endsWith('/')
      ? `${u.pathname}index.md`
      : /\.html?$/i.test(u.pathname)
        ? u.pathname.replace(/\.html?$/i, '.md')
        : `${u.pathname}.md`;
    return `${u.origin}${pathname}`;
  } catch {
    return undefined;
  }
};

/** One GET probe: paced, redirect-following (platform), body read capped. Abort rethrows; anything else records. */
const probeOne = async (
  url: string,
  headers: Headers,
  deps: Pick<CrawlerDeps, 'now' | 'delay'> & { fetcher: Fetcher },
  limiter: RateLimiter,
  signal: AbortSignal | undefined,
): Promise<MarkdownProbe> => {
  const failed = (error: string): MarkdownProbe => ({
    url,
    status: null,
    contentType: null,
    vary: null,
    xMarkdownTokens: null,
    finalUrl: null,
    bytes: 0,
    words: 0,
    start: '',
    truncated: false,
    error,
  });
  try {
    await limiter.waitForTurn(new URL(url).host, signal);
    const res = await deps.fetcher.fetch(new URL(url), { headers, redirect: 'manual', signal });
    const body = await readBodyCapped(res, MD_MAX_BYTES, { keepPartial: true });
    return {
      url,
      status: res.status,
      contentType: res.headers.get('content-type'),
      vary: res.headers.get('vary'),
      xMarkdownTokens: res.headers.get('x-markdown-tokens'),
      finalUrl: res.url === '' ? null : res.url,
      bytes: body.bytes,
      words: countWords(body.text),
      start: body.text.slice(0, MD_START_CHARS),
      truncated: body.oversized,
    };
  } catch (e) {
    if (e instanceof AbortedError || signal?.aborted === true) throw e;
    return failed(e instanceof Error ? e.name : 'fetch failed');
  }
};

/**
 * #59 I5/I7: sample the seed + ≤cap others and probe each (negotiation, then
 * the advertised alternate or the one `.md` guess), plus the seed cache
 * re-request. Bound: `2 * (cap + 1) + 1` fetcher calls. Skipped (no calls,
 * `not_checked`) when the crawl stopped early or the signal aborted.
 */
export const collectMarkdownEvidence = async (
  pages: readonly MarkdownSamplePage[],
  opts: CollectMarkdownOptions,
): Promise<MarkdownEvidence> => {
  const seedKey = normalizeKey(opts.seed);
  if (opts.stop !== 'completed' || opts.signal?.aborted === true) {
    return { outcome: 'not_checked', pages: [], cacheCheck: null };
  }
  const sample = pickMarkdownSample(pages, seedKey, opts.cap);
  const byUrl = new Map(pages.map((p) => [p.url, p]));
  try {
    const sampled: MarkdownPageEvidence[] = [];
    for (const key of sample) {
      if (opts.signal?.aborted ?? false) throw new AbortedError('audit');
      const page = byUrl.get(key)!;
      const negotiated = await probeOne(key, new Headers({ Accept: 'text/markdown' }), opts.deps, opts.limiter, opts.signal);
      const advertised = page.meta?.markdownAlternate ?? null;
      // The `?? key` fallback never fires for normalized http(s) keys; it
      // keeps the probe total (a real probe with an honest outcome).
      const altUrl = advertised ?? guessMarkdownUrl(key) ?? key;
      const alternate = await probeOne(altUrl, new Headers({ Accept: 'text/markdown' }), opts.deps, opts.limiter, opts.signal);
      sampled.push({
        url: key,
        htmlWords: page.meta?.visibleWords ?? 0,
        advertised,
        negotiated,
        alternate,
        guessed: advertised === null,
      });
    }
    let cacheCheck: MarkdownCacheCheck | null = null;
    if (sample.includes(seedKey)) {
      if (opts.signal?.aborted ?? false) throw new AbortedError('audit');
      const res = await probeOne(seedKey, new Headers({ Accept: 'text/html' }), opts.deps, opts.limiter, opts.signal);
      cacheCheck = {
        status: res.status,
        contentType: res.contentType,
        ...(res.error === undefined ? {} : { error: res.error }),
      };
    }
    return { outcome: 'ok', pages: sampled, cacheCheck };
  } catch (e) {
    if (e instanceof AbortedError || (opts.signal?.aborted ?? false)) {
      return { outcome: 'not_checked', pages: [], cacheCheck: null };
    }
    throw e;
  }
};
