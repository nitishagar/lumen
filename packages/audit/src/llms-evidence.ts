/**
 * llms.txt evidence (#57 E-cases): one bounded, robots-polite same-origin
 * GET, shared by `/llms.txt` and subpath probes (the `path` parameter).
 * Error classification mirrors `fetch-page.ts`'s classifier (same mapping,
 * no new vocabulary) plus status extraction; the verdict mapping lives in
 * `llms-txt-lighthouse.ts`. Phase 3 adds the shared paced prober
 * (`probeUrls`, extracted from run.ts `fetchExternalLinks`), the bounded
 * link phase (`collectLlmsLinks`) and subpath-prefix picking.
 */
import type { Fetcher } from '@lumen-seo/core';
import { AbortedError, RetryAfterCapError, RetryExhaustedError } from '@lumen-seo/core';
import { readBodyCapped } from './crawl/body-reader.js';
import { RateLimiter } from './crawl/rate-limiter.js';
import { sniffHtmlLike } from './rules/llms-txt-lighthouse.js';
import { parseLlmsTxt } from './rules/llms-txt-parse.js';
import type { CrawlerDeps, LlmsLinkCheck, LlmsTxtEvidence, LlmsUncheckedLink } from './types.js';

const LLMS_TXT_MAX_BYTES = 2_000_000;

const errorName = (e: unknown): string => (e instanceof Error ? e.name : 'fetch failed');

/** Outcome for a response status (HEAD-equivalent mapping; bodies read separately). */
const outcomeForStatus = (status: number): LlmsTxtEvidence['outcome'] => {
  if (status === 404 || status === 410) return 'absent';
  if (status === 429) return 'rate_limited';
  if (status >= 400 && status < 500) return 'client_error';
  if (status >= 500) return 'server_error';
  if (status >= 300) return 'redirect';
  return 'ok';
};

export const fetchLlmsTxt = async (
  seed: URL,
  deps: Pick<CrawlerDeps, 'now' | 'delay'> & { fetcher: Fetcher },
  limiter: RateLimiter,
  signal: AbortSignal | undefined,
  path = '/llms.txt',
): Promise<LlmsTxtEvidence> => {
  try {
    await limiter.waitForTurn(seed.host, signal);
    const res = await deps.fetcher.fetch(new URL(path, seed), { redirect: 'manual', signal });
    const status = res.status;
    const contentType = res.headers.get('content-type');
    const finalUrl = res.url === '' ? null : res.url;
    const outcome = outcomeForStatus(status);
    if (outcome === 'ok' || outcome === 'redirect') {
      const { text, oversized } = await readBodyCapped(res, LLMS_TXT_MAX_BYTES, { keepPartial: true });
      if (outcome === 'redirect') {
        return { body: text, outcome, status, contentType, finalUrl, ...(oversized ? { truncated: true as const } : {}) };
      }
      if (oversized) return { body: text, outcome: 'oversized', status, contentType, finalUrl, truncated: true };
      return { body: text, outcome, status, contentType, finalUrl };
    }
    return { body: null, outcome, status, contentType, finalUrl };
  } catch (e) {
    if (e instanceof AbortedError || signal?.aborted === true) {
      return { body: null, outcome: 'fetch_failed', status: null, contentType: null, finalUrl: null, error: 'AbortedError' };
    }
    if (e instanceof RetryAfterCapError) {
      return { body: null, outcome: 'rate_limited', status: 429, contentType: null, finalUrl: null, error: 'RetryAfterCapError' };
    }
    if (e instanceof RetryExhaustedError && e.status !== undefined) {
      return { body: null, outcome: outcomeForStatus(e.status), status: e.status, contentType: null, finalUrl: null, error: 'RetryExhaustedError' };
    }
    return { body: null, outcome: 'fetch_failed', status: null, contentType: null, finalUrl: null, error: errorName(e) };
  }
};

/** #57 Phase 3: one probe target (`pageUrl` = the containing document, when known). */
export interface ProbeTarget {
  readonly url: string;
  readonly pageUrl?: string;
}

/** #57 Phase 3: one probe outcome — status-only for HEAD, sniffed for GET-first targets. */
export interface ProbeOutcome {
  readonly url: string;
  readonly pageUrl?: string;
  readonly status: number | null;
  /** Response content-type (GET-first `.md` probes only). */
  readonly contentType?: string | null;
  /** A GET-first target whose label or body start looks like HTML. */
  readonly htmlLike?: boolean;
  /** Thrown error class name when no response arrived. */
  readonly error?: string;
}

export interface ProbeUrlsOptions {
  readonly deps: Pick<CrawlerDeps, 'now' | 'delay'> & { fetcher: Fetcher };
  readonly limiter: RateLimiter;
  readonly signal: AbortSignal | undefined;
  /** Targets needing a body sniff: GET directly (no HEAD) and read `sniffBytes`. */
  readonly getFirst?: (url: string) => boolean;
  /** Sniff bytes for GET-first targets (default 2048). */
  readonly sniffBytes?: number;
}

/**
 * #57 Phase 3: the shared bounded paced prober, extracted from run.ts
 * `fetchExternalLinks` — one HEAD per target (GET on 405), per-host paced
 * through the shared limiter, sequential, abort abandons the rest. GET-first
 * targets (`.md` links) skip HEAD and sniff a body prefix for HTML instead.
 * Every probe is outcome-recorded; a throw without abort records the error.
 */
export const probeUrls = async (
  targets: readonly ProbeTarget[],
  opts: ProbeUrlsOptions,
): Promise<ProbeOutcome[]> => {
  const outcomes: ProbeOutcome[] = [];
  for (const t of targets) {
    // Already aborted — don't start another probe (I6: stops promptly).
    if (opts.signal?.aborted === true) break;
    try {
      await opts.limiter.waitForTurn(new URL(t.url).host, opts.signal);
    } catch {
      break; // abort — abandon the rest of the check
    }
    try {
      if (opts.getFirst?.(t.url) === true) {
        const res = await opts.deps.fetcher.fetch(new URL(t.url), { method: 'GET', redirect: 'manual', signal: opts.signal });
        const contentType = res.headers.get('content-type');
        const { text } = await readBodyCapped(res, opts.sniffBytes ?? 2048, { keepPartial: true });
        outcomes.push({
          url: t.url,
          ...(t.pageUrl === undefined ? {} : { pageUrl: t.pageUrl }),
          status: res.status,
          contentType,
          htmlLike: sniffHtmlLike(text, contentType),
        });
        continue;
      }
      let res = await opts.deps.fetcher.fetch(new URL(t.url), { method: 'HEAD', redirect: 'manual', signal: opts.signal });
      if (res.status === 405) res = await opts.deps.fetcher.fetch(new URL(t.url), { method: 'GET', redirect: 'manual', signal: opts.signal });
      outcomes.push({
        url: t.url,
        ...(t.pageUrl === undefined ? {} : { pageUrl: t.pageUrl }),
        status: res.status,
      });
    } catch (e) {
      // The signal can flip mid-probe, so re-read it here; the truthiness
      // form (not `=== true`) is what keeps TS2367 quiet under the
      // top-of-loop narrowing.
      if (opts.signal?.aborted ?? false) break;
      outcomes.push({
        url: t.url,
        ...(t.pageUrl === undefined ? {} : { pageUrl: t.pageUrl }),
        status: null,
        error: e instanceof Error ? e.name : 'fetch failed',
      });
    }
  }
  return outcomes;
};

export interface CollectLlmsLinksOptions {
  readonly seed: URL;
  /** Where the file was actually fetched from (redirects) — link base when no `Base URL:`. */
  readonly finalUrl: string | null;
  readonly cap: number;
  readonly checkExternal: boolean;
  readonly deps: Pick<CrawlerDeps, 'now' | 'delay'> & { fetcher: Fetcher };
  readonly limiter: RateLimiter;
  readonly signal: AbortSignal | undefined;
}

const isMarkdownTarget = (url: string): boolean => {
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.md');
  } catch {
    return false;
  }
};

/**
 * #57 Phase 3 (I6): the bounded link phase. Parser links resolve against
 * `Base URL:` (else the final file URL, else the seed); same-origin targets
 * always run, cross-origin only with `checkExternal`; unique targets slice
 * to `cap` (a repeated URL is fetched once, reported on every line); the
 * rest are returned unchecked with their reason. Unresolvable or exotic
 * URLs are skipped silently — never fetched.
 */
export const collectLlmsLinks = async (
  body: string,
  opts: CollectLlmsLinksOptions,
): Promise<{ checked: LlmsLinkCheck[]; unchecked: LlmsUncheckedLink[] }> => {
  const parsed = parseLlmsTxt(body);
  const base = parsed.baseUrl ?? opts.finalUrl ?? opts.seed.href;
  const occurrences: { url: string; line: number; internal: boolean }[] = [];
  for (const section of parsed.sections) {
    for (const link of section.links) {
      let resolved: URL;
      try {
        resolved = new URL(link.url, base);
      } catch {
        continue;
      }
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
      occurrences.push({ url: resolved.href, line: link.line, internal: resolved.origin === opts.seed.origin });
    }
  }
  const checked: LlmsLinkCheck[] = [];
  const unchecked: LlmsUncheckedLink[] = [];
  const checkable = occurrences.filter((o) => o.internal || opts.checkExternal);
  for (const o of occurrences) {
    if (!o.internal && !opts.checkExternal) unchecked.push({ url: o.url, line: o.line, reason: 'cross-origin' });
  }
  const seen = new Set<string>();
  const uniques: typeof occurrences = [];
  for (const o of checkable) {
    if (seen.has(o.url)) continue;
    seen.add(o.url);
    uniques.push(o);
  }
  const probed = uniques.slice(0, opts.cap);
  const probedSet = new Set(probed.map((o) => o.url));
  for (const o of checkable) {
    if (!probedSet.has(o.url)) unchecked.push({ url: o.url, line: o.line, reason: 'cap' });
  }
  const outcomes = await probeUrls(
    probed.map((o) => ({ url: o.url })),
    { deps: opts.deps, limiter: opts.limiter, signal: opts.signal, getFirst: isMarkdownTarget, sniffBytes: 2048 },
  );
  const byUrl = new Map(outcomes.map((o) => [o.url, o]));
  for (const o of checkable) {
    const outcome = byUrl.get(o.url);
    if (outcome === undefined) {
      // A probed URL without an outcome ⟺ the phase aborted mid-run.
      if (probedSet.has(o.url)) unchecked.push({ url: o.url, line: o.line, reason: 'aborted' });
      continue;
    }
    checked.push({
      url: o.url,
      line: o.line,
      status: outcome.status,
      internal: o.internal,
      ...(outcome.contentType === undefined ? {} : { contentType: outcome.contentType }),
      ...(outcome.htmlLike === undefined ? {} : { htmlLike: outcome.htmlLike }),
      ...(outcome.error === undefined ? {} : { error: outcome.error }),
    });
  }
  return { checked, unchecked };
};

/**
 * #57 Phase 3 (I7): the top 3 first-path-segments of 200-status crawled
 * pages (paths with ≥2 segments; leaves and the root yield nothing), by
 * frequency, ties alphabetical.
 */
export const pickSubpathPrefixes = (pages: readonly { url: string; status: number | null }[]): string[] => {
  const counts = new Map<string, number>();
  for (const page of pages) {
    if (page.status !== 200) continue;
    let segments: string[];
    try {
      segments = new URL(page.url).pathname.split('/').filter((s) => s !== '');
    } catch {
      continue;
    }
    if (segments.length < 2) continue;
    const first = segments[0]!;
    counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, 3)
    .map(([seg]) => seg);
};
