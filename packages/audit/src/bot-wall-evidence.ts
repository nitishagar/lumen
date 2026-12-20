/**
 * Agent-probe evidence collection (#58 stage 4, I4/I6/I12): bounded,
 * sequential, limiter-paced re-requests of probe targets with the stage 1
 * probe UA seam and the stage 2 observation flag. Rules never fetch; the
 * `ai-bot-wall` rule judges this evidence. Never throws for per-request
 * failures (each is isolated into its row); an abort or a failed seed
 * yields `not_checked`, never a pass.
 */
import { detectChallenge } from './crawl/challenge.js';
import { readBodyPrefix } from './crawl/body-reader.js';
import { decodePaymentRequired, parseCrawlerPrice } from './crawl/x402.js';
import type { RateLimiter } from './crawl/rate-limiter.js';
import { normalizeKey } from './crawl/url-normalize.js';
import { AI_USER_AGENTS } from './data/ai-user-agents.js';
import type { Fetcher } from '@lumen-seo/core';
import type { BotWallEvidence, BotWallHeaders, BotWallRow, BotWallTargetNotice, BotWallX402, CrawlerDeps, StopReason } from './types.js';

/** The 8 issue-named default probe tokens (all members of the #55 data file). */
export const DEFAULT_PROBE_TOKENS: readonly string[] = [
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-User',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Agent',
];

/** Total probe-phase request cap (54; legacy 6×9 arithmetic). */
export const PROBE_REQUEST_CAP = 54;

/** F58 review1: max template pages keeps promised targets ≤5 (seed/robots/llms + 2) so
 *  the default 8 tokens use 45 requests, leaving 9 requests for baseline redirect hops. */
export const PROBE_TEMPLATE_PAGE_CAP = 2;

/** F58 review1: baseline redirect chain hop limit (each hop paced + capped). */
export const PROBE_MAX_REDIRECT_HOPS = 3;

/** Bounded phase duration (deps.now clock; remaining rows skip on expiry). */
export const PROBE_PHASE_MAX_MS = 120_000;

/** Per-response body prefix kept per row. */
export const PROBE_PREFIX_BYTES = 65_536;

/** Per-probe-request deadline (a hung token costs one attempt, I12). */
export const PROBE_TIMEOUT_MS = 5_000;

/** I5 identity caveat, appended LAST to every finding that carries probe evidence. */
export const BOT_WALL_CAVEAT =
  'Caveat: lumen sent its own User-Agent with probe=<token> appended; the real bot may be verified by IP/signature and treated differently.';

/** F58: truthful caveat when no probe request was sent at all. */
export const BOT_WALL_NO_PROBE_CAVEAT =
  "Caveat: no probe was sent; lumen never impersonates bots — probes append the token to lumen's own User-Agent, and the real bot may be verified by IP/signature and treated differently.";

/** F58 review1: truthful caveat for a target that was not probed (offsite/hop-cap redirect). */
export const BOT_WALL_TARGET_NOT_PROBED_CAVEAT =
  "Caveat: this target was not probed; probes append the token to lumen's own User-Agent (never the real bot), and the real bot may be verified by IP/signature and treated differently.";

/** F58: truthful caveat when probing aborted/failed part-way (some probes may have run). */
export const BOT_WALL_INCOMPLETE_PROBE_CAVEAT =
  'Caveat: probe results are incomplete; any probe lumen sent used its own User-Agent with probe=<token> appended (never the real bot), and the real bot may be verified by IP/signature and treated differently.';

export interface BotWallSamplePage {
  url: string;
  status: number | null;
}

export interface CollectBotWallOptions {
  readonly seed: URL;
  readonly pages: readonly BotWallSamplePage[];
  /** Requested tokens (`undefined` ⇒ the default set); deduped in order. */
  readonly tokens: readonly string[] | undefined;
  readonly deps: Pick<CrawlerDeps, 'now'> & { fetcher: Fetcher };
  readonly limiter: RateLimiter;
  readonly signal: AbortSignal | undefined;
  readonly stop: StopReason;
  readonly onWarning: (code: string) => void;
}

const NULL_HEADERS: BotWallHeaders = { retryAfter: null, cfMitigated: null, server: null };
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** ≤3 crawled 200-HTML pages with distinct first path segments, in URL order. */
export const pickTemplatePages = (
  pages: readonly BotWallSamplePage[],
  seedKey: string,
  cap = 3,
): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  const sorted = [...pages].map((p) => p.url).sort();
  for (const url of sorted) {
    if (url === seedKey || out.length >= cap) continue;
    const page = pages.find((p) => p.url === url);
    if (page?.status !== 200) continue;
    let segment: string;
    try {
      segment = new URL(url).pathname.split('/').filter((s) => s !== '')[0] ?? '';
    } catch {
      continue;
    }
    if (seen.has(segment)) continue;
    seen.add(segment);
    out.push(url);
  }
  return out;
};

const notChecked = (
  reason: NonNullable<BotWallEvidence['reason']>,
): BotWallEvidence => ({ status: 'not_checked', reason, tokens: [], targets: [], baselines: [], rows: [], caveat: BOT_WALL_CAVEAT });

/** Flatten the decoded x402 result to depth-safe scalars (F58 sanitizer cap). */
const flattenX402 = (decoded: ReturnType<typeof decodePaymentRequired>): BotWallX402 => {
  if (!decoded.ok) return { ok: false, reason: decoded.reason };
  const accepts = decoded.value.accepts;
  const first = accepts[0]!;
  return {
    ok: true,
    version: decoded.value.x402Version,
    scheme: first.scheme,
    network: first.network,
    amount: first.amount,
    asset: first.asset,
    payTo: first.payTo,
    maxTimeoutSeconds: first.maxTimeoutSeconds,
    acceptsCount: accepts.length,
    offers: accepts
      .map((a) => `${a.scheme} on ${a.network} amount ${a.amount} asset ${a.asset} (payTo ${a.payTo}, maxTimeoutSeconds ${a.maxTimeoutSeconds})`)
      .join('; '),
  };
};

export const collectBotWallEvidence = async (opts: CollectBotWallOptions): Promise<BotWallEvidence> => {
  const { deps, limiter, signal } = opts;
  const callerAborted = (): boolean => opts.signal?.aborted === true;
  if (opts.stop === 'aborted') return notChecked('aborted');
  const knownTokens = new Set(AI_USER_AGENTS.entries.map((e) => e.token));
  let tokens = [...new Set(opts.tokens ?? DEFAULT_PROBE_TOKENS)];
  if (tokens.length === 0) return notChecked('no_tokens');
  const seedKey = normalizeKey(opts.seed);
  if (!opts.pages.some((p) => p.url === seedKey)) return notChecked('seed_failed');
  let originalTargets: string[];
  try {
    originalTargets = [
      seedKey,
      new URL('/robots.txt', opts.seed).href,
      new URL('/llms.txt', opts.seed).href,
      ...pickTemplatePages(opts.pages, seedKey, PROBE_TEMPLATE_PAGE_CAP),
    ].filter((u, i, all) => all.indexOf(u) === i);
  } catch {
    opts.onWarning('bot_wall_collect_failed');
    return notChecked('collect_failed');
  }
  if (originalTargets.length === 0) return notChecked('no_targets'); // defensive: fixed targets always exist
  const maxTokens = Math.floor(PROBE_REQUEST_CAP / originalTargets.length) - 1;
  if (tokens.length > maxTokens) {
    opts.onWarning(`bot_wall_probe_truncated:${tokens.length - maxTokens}`);
    tokens = tokens.slice(0, maxTokens);
  }
  const tokenMeta = tokens.map((token) => ({ token, known: knownTokens.has(token) }));

  const targets: string[] = [];
  const baselines: BotWallRow[] = [];
  const rows: BotWallRow[] = [];
  const notices: BotWallTargetNotice[] = [];
  const consec429 = new Map<string, number>();
  let requestsUsed = 0;
  const startMs = deps.now();

  const skeleton = (
    url: string,
    token: string | null,
    known: boolean,
    skipped: 'deadline' | 'rate_limited' | 'cap',
  ): BotWallRow => ({
    token: token ?? 'baseline',
    known,
    url,
    status: null,
    skipped,
    contentType: null,
    bytes: 0,
    truncated: false,
    sizeRatio: null,
    headers: NULL_HEADERS,
  });

  type RequestResult =
    | { kind: 'abort' }
    | { kind: 'collect_failed' }
    | { kind: 'row'; row: BotWallRow };

  /** One paced, capped, deadline-bounded request (baseline hops and token probes alike). */
  const performRequest = async (url: string, token: string | null): Promise<RequestResult> => {
    if (callerAborted()) return { kind: 'abort' };
    const known = token === null || knownTokens.has(token);
    const phaseNow = deps.now();
    if (phaseNow - startMs >= PROBE_PHASE_MAX_MS) {
      return { kind: 'row', row: skeleton(url, token, known, 'deadline') };
    }
    if (requestsUsed >= PROBE_REQUEST_CAP) {
      return { kind: 'row', row: skeleton(url, token, known, 'cap') };
    }
    const host = new URL(url).host;
    if ((consec429.get(host) ?? 0) >= 3) {
      return { kind: 'row', row: skeleton(url, token, known, 'rate_limited') };
    }
    try {
      await limiter.waitForTurn(host, signal, startMs + PROBE_PHASE_MAX_MS);
    } catch (e) {
      if ((e as Error)?.name === 'AbortedError' || callerAborted()) return { kind: 'abort' };
      return { kind: 'collect_failed' };
    }
    if (callerAborted()) return { kind: 'abort' };
    // Re-read the clock AFTER the limiter wait: a crawl-delay wait must not
    // let a request start past the 120 s phase deadline.
    const remainingPhaseMs = PROBE_PHASE_MAX_MS - (deps.now() - startMs);
    if (remainingPhaseMs <= 0) {
      return { kind: 'row', row: skeleton(url, token, known, 'deadline') };
    }
    requestsUsed += 1;
    // F58: one deadline covers headers + body read, capped by the phase
    // budget so a slow-drip body can never outlive PROBE_PHASE_MAX_MS.
    const requestBudgetMs = Math.max(1, Math.min(PROBE_TIMEOUT_MS, remainingPhaseMs));
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = (): void => {
      controller.abort(signal?.reason);
    };
    if (signal !== undefined) signal.addEventListener('abort', onExternalAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, requestBudgetMs);
    try {
      const res = await deps.fetcher.fetch(new URL(url), {
        ...(token === null ? {} : { probeToken: token }),
        observeStatus: true,
        followRedirects: false,
        timeoutMs: requestBudgetMs,
        redirect: 'manual',
        signal: controller.signal,
      });
      const prefix = await readBodyPrefix(res, PROBE_PREFIX_BYTES, { signal: controller.signal });
      if (res.status === 429) {
        consec429.set(host, (consec429.get(host) ?? 0) + 1);
      } else {
        consec429.set(host, 0);
      }
      const crawlerPriceRaw = res.headers.get('crawler-price');
      const paymentRequired = res.headers.get('payment-required');
      const decodedX402 = paymentRequired === null ? undefined : decodePaymentRequired(paymentRequired);
      const x402 = decodedX402 === undefined ? undefined : flattenX402(decodedX402);
      const x402Summaries =
        decodedX402?.ok === true
          ? decodedX402.value.accepts.map((a) => `${a.scheme} on ${a.network} amount ${a.amount} asset ${a.asset}`)
          : undefined;
      const row: BotWallRow = {
        token: token ?? 'baseline',
        known,
        url,
        status: res.status,
        contentType: res.headers.get('content-type'),
        bytes: prefix.bytes,
        truncated: prefix.truncated,
        sizeRatio: null, // filled after baselines complete
        challenge: detectChallenge({ status: res.status, headers: res.headers, bodyPrefix: prefix.text }) ?? undefined,
        payment:
          crawlerPriceRaw === null && paymentRequired === null
            ? undefined
            : {
                ...(crawlerPriceRaw === null
                  ? {}
                  : (() => {
                      const parsed = parseCrawlerPrice(res.headers);
                      return parsed === null ? { crawlerPriceRaw } : { crawlerPrice: parsed };
                    })()),
                ...(x402 === undefined ? {} : { x402 }),
                ...(x402Summaries === undefined ? {} : { x402Summaries }),
              },
        ...(REDIRECT_STATUSES.has(res.status) ? { location: res.headers.get('location') } : {}),
        headers: {
          retryAfter: res.headers.get('retry-after'),
          cfMitigated: res.headers.get('cf-mitigated'),
          server: res.headers.get('server'),
        },
      };
      return { kind: 'row', row };
    } catch (e) {
      if (callerAborted()) return { kind: 'abort' };
      const errorName = timedOut ? 'TimeoutError' : e instanceof Error ? e.name : 'UnknownError';
      if ((timedOut || errorName === 'TimeoutError') && requestBudgetMs < PROBE_TIMEOUT_MS) {
        // The phase budget, not the 5 s per-probe timeout, cut this request
        // short — record it as a deadline skip (no possible-block claim).
        return { kind: 'row', row: skeleton(url, token, known, 'deadline') };
      }
      return {
        kind: 'row',
        row: {
          token: token ?? 'baseline',
          known,
          url,
          status: null,
          error: errorName,
          contentType: null,
          bytes: 0,
          truncated: false,
          sizeRatio: null,
          headers: NULL_HEADERS,
        },
      };
    } finally {
      clearTimeout(timer);
      if (signal !== undefined) signal.removeEventListener('abort', onExternalAbort);
    }
  };

  /** Fill all still-unissued plan rows with one visible skip reason (deadline/cap/etc.). */
  const pushRemaining = (
    startTargetIdx: number,
    startTokenIdx: number,
    currentTargetUrl: string,
    baselineAlreadyPushed: boolean,
    skipped: 'deadline' | 'rate_limited' | 'cap',
  ): void => {
    for (let ti = startTargetIdx; ti < originalTargets.length; ti++) {
      const isCurrent = ti === startTargetIdx;
      const url = isCurrent ? currentTargetUrl : originalTargets[ti]!;
      if (!isCurrent || !baselineAlreadyPushed) {
        baselines.push(skeleton(url, null, true, skipped));
      }
      const tokenStart = isCurrent ? startTokenIdx : 0;
      for (let j = tokenStart; j < tokens.length; j++) {
        rows.push(skeleton(url, tokens[j]!, knownTokens.has(tokens[j]!), skipped));
      }
    }
  };

  let stopped = false;
  for (let ti = 0; ti < originalTargets.length && !stopped; ti++) {
    const originalTarget = originalTargets[ti]!;
    let currentUrl = originalTarget;
    const seenRedirectUrls = new Set<string>([currentUrl]);
    let baselineRow: BotWallRow | undefined;
    let notice: BotWallTargetNotice | undefined;

    for (let hop = 0; ; hop++) {
      const res = await performRequest(currentUrl, null);
      if (res.kind === 'abort') return notChecked('aborted');
      if (res.kind === 'collect_failed') {
        opts.onWarning('bot_wall_collect_failed');
        return notChecked('collect_failed');
      }
      const row = res.row;
      if (row.skipped === 'deadline' || row.skipped === 'cap') {
        baselines.push(row);
        pushRemaining(ti, 0, currentUrl, true, row.skipped);
        stopped = true;
        break;
      }
      baselineRow = row;
      if (row.skipped === 'rate_limited') break;
      if (row.status !== null && REDIRECT_STATUSES.has(row.status) && row.location != null) {
        let next: URL;
        try {
          next = new URL(row.location, currentUrl);
        } catch {
          notice = { target: originalTarget, reason: 'redirect_elsewhere', status: row.status, location: row.location };
          break;
        }
        if (!isAllowedRedirectTarget(new URL(currentUrl), next)) {
          notice = { target: originalTarget, reason: 'redirect_elsewhere', status: row.status, location: row.location };
          break;
        }
        if (hop >= PROBE_MAX_REDIRECT_HOPS) {
          notice = { target: originalTarget, reason: 'redirect_hop_cap', status: row.status, location: row.location };
          break;
        }
        if (seenRedirectUrls.has(next.href)) {
          notice = { target: originalTarget, reason: 'redirect_loop', status: row.status, location: row.location };
          break;
        }
        seenRedirectUrls.add(next.href);
        currentUrl = next.href;
        continue;
      }
      break;
    }
    if (stopped) break;
    if (notice !== undefined) {
      notices.push(notice);
      continue; // honest: target not probed, no token requests sent
    }
    if (baselineRow === undefined) continue;
    if (targets.includes(currentUrl)) continue; // duplicate resolved target — don't double-probe
    targets.push(currentUrl);
    baselines.push(baselineRow);

    for (let tj = 0; tj < tokens.length; tj++) {
      const token = tokens[tj]!;
      const res = await performRequest(currentUrl, token);
      if (res.kind === 'abort') return notChecked('aborted');
      if (res.kind === 'collect_failed') {
        opts.onWarning('bot_wall_collect_failed');
        return notChecked('collect_failed');
      }
      const row = res.row;
      rows.push(row);
      if (row.skipped === 'deadline' || row.skipped === 'cap') {
        pushRemaining(ti, tj + 1, currentUrl, true, row.skipped);
        stopped = true;
        break;
      }
    }
  }

  // Size ratios against each target's baseline (baselines run first, so a
  // token row that executed always has an executed baseline row).
  const baselineByUrl = new Map(baselines.filter((b) => b.status !== null).map((b) => [b.url, b]));
  const sizedRows = rows.map((r): BotWallRow => {
    if (r.status === null) return r;
    const base = baselineByUrl.get(r.url);
    if (base === undefined) return r;
    if (r.truncated && base.truncated) return r;
    const max = Math.max(r.bytes, base.bytes);
    return { ...r, sizeRatio: max === 0 ? 1 : Math.min(r.bytes, base.bytes) / max };
  });

  return {
    status: 'ok',
    tokens: tokenMeta,
    targets,
    baselines,
    rows: sizedRows,
    ...(notices.length === 0 ? {} : { notices }),
    caveat: BOT_WALL_CAVEAT,
  };
};

/** F58 review1: only same-host, http->https and apex<->www baseline redirects are followed. */
const isAllowedRedirectTarget = (from: URL, to: URL): boolean => {
  if (to.protocol !== 'http:' && to.protocol !== 'https:') return false;
  if (from.protocol === 'https:' && to.protocol !== 'https:') return false; // no https->http downgrade
  const effectivePort = (u: URL): string => (u.port !== '' ? u.port : u.protocol === 'https:' ? '443' : '80');
  const schemeUpgrade = from.protocol === 'http:' && to.protocol === 'https:';
  const portOk =
    effectivePort(from) === effectivePort(to) || (schemeUpgrade && from.port === '' && to.port === '');
  if (!portOk) return false;
  const stripWww = (host: string): string => host.toLowerCase().replace(/^www\./, '');
  const sameHost = from.hostname.toLowerCase() === to.hostname.toLowerCase();
  const apexWww = stripWww(from.hostname) === stripWww(to.hostname);
  return sameHost || apexWww;
};
