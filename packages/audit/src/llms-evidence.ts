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
    const requestedUrl = new URL(path, seed);
    const res = await deps.fetcher.fetch(requestedUrl, { redirect: 'manual', signal });
    const status = res.status;
    const contentType = res.headers.get('content-type');
    const finalUrl = res.url === '' ? null : res.url;
    // #57 to-do 1: the core fetcher follows redirects like Lighthouse
    // (returning the final response + res.url). Record the redirect target
    // when observable: res.url differs from the requested URL (single-hop
    // Location equals it), or defensively resolve a 3xx Location header from
    // a non-following/custom fetcher. Absolute http(s) only.
    let redirectLocation: string | undefined;
    if (finalUrl !== null && finalUrl !== requestedUrl.href) {
      redirectLocation = finalUrl;
    } else if (status >= 300 && status < 400) {
      const header = res.headers.get('location');
      if (header !== null) {
        try {
          const resolved = new URL(header, requestedUrl);
          if (resolved.protocol === 'http:' || resolved.protocol === 'https:') redirectLocation = resolved.href;
        } catch {
          // malformed Location: no redirect target to record
        }
      }
    }
    const redirect = redirectLocation === undefined ? {} : { redirectLocation };
    const outcome = outcomeForStatus(status);
    if (outcome === 'ok' || outcome === 'redirect') {
      const { text, oversized } = await readBodyCapped(res, LLMS_TXT_MAX_BYTES, { keepPartial: true });
      if (outcome === 'redirect') {
        return { body: text, outcome, status, contentType, finalUrl, ...redirect, ...(oversized ? { truncated: true as const } : {}) };
      }
      if (oversized) return { body: text, outcome: 'oversized', status, contentType, finalUrl, ...redirect, truncated: true };
      return { body: text, outcome, status, contentType, finalUrl, ...redirect };
    }
    return { body: null, outcome, status, contentType, finalUrl, ...redirect };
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
      if (res.status === 405) {
        // The fallback GET is a second request (request starts paced per host).
        await opts.limiter.waitForTurn(new URL(t.url).host, opts.signal);
        res = await opts.deps.fetcher.fetch(new URL(t.url), { method: 'GET', redirect: 'manual', signal: opts.signal });
      }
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

export interface LlmsLinkDoc {
  readonly body: string;
  readonly finalUrl: string | null;
}

export interface LlmsLinkDocChecks {
  readonly checked: LlmsLinkCheck[];
  readonly unchecked: LlmsUncheckedLink[];
}

export interface CollectLlmsLinksBatchOptions {
  readonly seed: URL;
  readonly cap: number;
  readonly checkExternal: boolean;
  readonly deps: Pick<CrawlerDeps, 'now' | 'delay'> & { fetcher: Fetcher };
  readonly limiter: RateLimiter;
  readonly signal: AbortSignal | undefined;
}

export interface CollectLlmsLinksOptions extends CollectLlmsLinksBatchOptions {
  /** Where the file was actually fetched from (redirects) — link base when no `Base URL:`. */
  readonly finalUrl: string | null;
}

const isMarkdownTarget = (url: string): boolean => {
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.md');
  } catch {
    return false;
  }
};

interface DocOccurrence {
  readonly url: string;
  readonly line: number;
  readonly internal: boolean;
}

/**
 * #57 Phase 3 (I6/I7): the bounded link phase shared across the root file and
 * subpath files. Parser links resolve per document against that file's
 * `Base URL:` (else its own final URL, else the seed); same-origin targets
 * always run, cross-origin only with `checkExternal`; unique targets across
 * ALL documents share one `cap` budget (root occurrences first, then subpaths
 * in order). A repeated URL is fetched once and reported on every line; the
 * rest are returned unchecked with their reason. Unresolvable or exotic URLs
 * are skipped silently — never fetched.
 *
 * Request bound: ≤ `cap` unique targets, each HEAD with a GET fallback on 405
 * (`.md` targets GET directly), all paced through the shared limiter ⇒ ≤
 * `2 × cap` caller-level link requests. Across the whole llms-txt site rule
 * that is ≤ 1 root file fetch + ≤ 3 subpath file probes + ≤ `2 × cap` link
 * requests; the core fetcher may still retry (up to 3 attempts) and follow
 * up to 5 redirect hops per caller-level request under its own policy.
 */
export const collectLlmsLinksBatch = async (
  docs: readonly LlmsLinkDoc[],
  opts: CollectLlmsLinksBatchOptions,
): Promise<LlmsLinkDocChecks[]> => {
  const checkableByDoc: DocOccurrence[][] = [];
  const uncheckedByDoc: LlmsUncheckedLink[][] = docs.map(() => []);
  for (const [di, doc] of docs.entries()) {
    const parsed = parseLlmsTxt(doc.body);
    const base = parsed.baseUrl ?? doc.finalUrl ?? opts.seed.href;
    const occurrences: DocOccurrence[] = [];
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
    for (const o of occurrences) {
      if (!o.internal && !opts.checkExternal) uncheckedByDoc[di]!.push({ url: o.url, line: o.line, reason: 'cross-origin' });
    }
    checkableByDoc.push(occurrences.filter((o) => o.internal || opts.checkExternal));
  }
  // One shared budget: first time a checkable URL is seen within cap it is
  // probed; later occurrences reuse that outcome; once cap is reached the rest
  // are unchecked (cap), across every document.
  const probeTargets: string[] = [];
  const probedSet = new Set<string>();
  for (const checkable of checkableByDoc) {
    for (const o of checkable) {
      if (probedSet.has(o.url)) continue;
      if (probeTargets.length < opts.cap) {
        probeTargets.push(o.url);
        probedSet.add(o.url);
      }
    }
  }
  const outcomes = await probeUrls(
    probeTargets.map((url) => ({ url })),
    { deps: opts.deps, limiter: opts.limiter, signal: opts.signal, getFirst: isMarkdownTarget, sniffBytes: 2048 },
  );
  const byUrl = new Map(outcomes.map((o) => [o.url, o]));
  return checkableByDoc.map((checkable, di) => {
    const checked: LlmsLinkCheck[] = [];
    const unchecked = uncheckedByDoc[di]!;
    for (const o of checkable) {
      const outcome = byUrl.get(o.url);
      if (outcome === undefined) {
        // Not probed (cap) or probed but the phase aborted mid-run.
        unchecked.push({ url: o.url, line: o.line, reason: probedSet.has(o.url) ? 'aborted' : 'cap' });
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
  });
};

/** Single-document wrapper over the shared batch collector (used by direct callers/tests). */
export const collectLlmsLinks = async (
  body: string,
  opts: CollectLlmsLinksOptions,
): Promise<{ checked: LlmsLinkCheck[]; unchecked: LlmsUncheckedLink[] }> => {
  const [result] = await collectLlmsLinksBatch([{ body, finalUrl: opts.finalUrl }], opts);
  return result!;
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
