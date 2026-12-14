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
import { AI_USER_AGENTS } from './data/ai-user-agents.js';
import type { Fetcher } from '@lumen-seo/core';
import type { BotWallEvidence, BotWallHeaders, BotWallRow, CrawlerDeps, StopReason } from './types.js';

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

/** Total probe-phase request cap: 6 targets × (8 default tokens + baseline). */
export const PROBE_REQUEST_CAP = 54;

/** Bounded phase duration (deps.now clock; remaining rows skip on expiry). */
export const PROBE_PHASE_MAX_MS = 120_000;

/** Per-response body prefix kept per row. */
export const PROBE_PREFIX_BYTES = 65_536;

/** Per-probe-request deadline (a hung token costs one attempt, I12). */
export const PROBE_TIMEOUT_MS = 5_000;

/** I5 identity caveat, appended to every finding and the table. */
export const BOT_WALL_CAVEAT =
  'Caveat: lumen sent its own User-Agent with probe=<token> appended; the real bot may be verified by IP/signature and treated differently.';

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

export const collectBotWallEvidence = async (opts: CollectBotWallOptions): Promise<BotWallEvidence> => {
  const { deps, limiter, signal } = opts;
  if (opts.stop === 'aborted') return notChecked('aborted');
  const knownTokens = new Set(AI_USER_AGENTS.entries.map((e) => e.token));
  let tokens = [...new Set(opts.tokens ?? DEFAULT_PROBE_TOKENS)];
  if (tokens.length === 0) return notChecked('no_tokens');
  const seedKey = opts.seed.href;
  if (!opts.pages.some((p) => p.url === seedKey)) return notChecked('seed_failed');
  const targets = [
    seedKey,
    new URL('/robots.txt', opts.seed).href,
    new URL('/llms.txt', opts.seed).href,
    ...pickTemplatePages(opts.pages, seedKey),
  ].filter((u, i, all) => all.indexOf(u) === i);
  if (targets.length === 0) return notChecked('no_targets'); // defensive: fixed targets always exist
  const maxTokens = Math.floor(PROBE_REQUEST_CAP / targets.length) - 1;
  if (tokens.length > maxTokens) {
    opts.onWarning(`bot_wall_probe_truncated:${tokens.length - maxTokens}`);
    tokens = tokens.slice(0, maxTokens);
  }
  const tokenMeta = tokens.map((token) => ({ token, known: knownTokens.has(token) }));

  // Work plan in request order: per target, baseline first, then each token.
  // The collector is total past this point: a limiter failure warns and
  // yields not_checked (per-request fetch failures isolate into their row).
  let plan: { url: string; host: string; token: string | null }[];
  try {
    plan = [];
    for (const url of targets) {
      const host = new URL(url).host;
      plan.push({ url, host, token: null });
      for (const token of tokens) plan.push({ url, host, token });
    }
  } catch {
    opts.onWarning('bot_wall_collect_failed');
    return notChecked('collect_failed');
  }

  const baselines: BotWallRow[] = [];
  const rows: BotWallRow[] = [];
  const consec429 = new Map<string, number>();
  const startMs = deps.now();
  const skeleton = (url: string, token: string | null, known: boolean, skipped: 'deadline' | 'rate_limited'): BotWallRow => ({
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

  for (const [index, item] of plan.entries()) {
    if (signal?.aborted === true) return notChecked('aborted');
    if (deps.now() - startMs >= PROBE_PHASE_MAX_MS) {
      for (const rest of plan.slice(index)) {
        (rest.token === null ? baselines : rows).push(
          skeleton(rest.url, rest.token, rest.token === null || knownTokens.has(rest.token), 'deadline'),
        );
      }
      break;
    }
    const host = item.host;
    if ((consec429.get(host) ?? 0) >= 3) {
      (item.token === null ? baselines : rows).push(
        skeleton(item.url, item.token, item.token === null || knownTokens.has(item.token), 'rate_limited'),
      );
      continue;
    }
    try {
      await limiter.waitForTurn(host, signal);
    } catch (e) {
      if ((e as Error)?.name === 'AbortedError' || (signal?.aborted ?? false)) return notChecked('aborted');
      opts.onWarning('bot_wall_collect_failed');
      return notChecked('collect_failed');
    }
    try {
      const res = await deps.fetcher.fetch(new URL(item.url), {
        ...(item.token === null ? {} : { probeToken: item.token }),
        observeStatus: true,
        timeoutMs: PROBE_TIMEOUT_MS,
        redirect: 'manual',
        signal,
      });
      const prefix = await readBodyPrefix(res, PROBE_PREFIX_BYTES);
      if (res.status === 429) {
        consec429.set(host, (consec429.get(host) ?? 0) + 1);
      } else {
        consec429.set(host, 0);
      }
      const crawlerPriceRaw = res.headers.get('crawler-price');
      const paymentRequired = res.headers.get('payment-required');
      const row: BotWallRow = {
        token: item.token ?? 'baseline',
        known: item.token === null || knownTokens.has(item.token),
        url: item.url,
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
                ...(paymentRequired === null ? {} : { x402: decodePaymentRequired(paymentRequired) }),
              },
        headers: {
          retryAfter: res.headers.get('retry-after'),
          cfMitigated: res.headers.get('cf-mitigated'),
          server: res.headers.get('server'),
        },
      };
      (item.token === null ? baselines : rows).push(row);
    } catch (e) {
      if ((e as Error)?.name === 'AbortedError' || (signal?.aborted ?? false)) return notChecked('aborted');
      (item.token === null ? baselines : rows).push({
        token: item.token ?? 'baseline',
        known: item.token === null || knownTokens.has(item.token),
        url: item.url,
        status: null,
        error: e instanceof Error ? e.name : 'UnknownError',
        contentType: null,
        bytes: 0,
        truncated: false,
        sizeRatio: null,
        headers: NULL_HEADERS,
      });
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

  return { status: 'ok', tokens: tokenMeta, targets, baselines, rows: sizedRows, caveat: BOT_WALL_CAVEAT };
};
