/**
 * ai-bot-wall site rule (#58 stage 4, I9; F58 gap fixes): judges agent-probe
 * evidence. Never fetches; compares each token's treatment against the same
 * URL with the normal UA and against what robots.txt allows. Findings carry
 * an identity caveat matching what actually happened (probed / no probe sent
 * / incomplete probe phase), always LAST inside the 300-char stored-message
 * cap, with long URLs shortened in the middle and price values never cut.
 */
import type { Issue, Severity } from '@lumen-seo/core';
import { robotsMatrixDetailed } from '@lumen-seo/core';
import { AI_USER_AGENTS } from '../data/ai-user-agents.js';
import {
  BOT_WALL_CAVEAT,
  BOT_WALL_INCOMPLETE_PROBE_CAVEAT,
  BOT_WALL_NO_PROBE_CAVEAT,
  BOT_WALL_TARGET_NOT_PROBED_CAVEAT,
} from '../bot-wall-evidence.js';
import type { BotWallEvidence, BotWallRow, SiteRule } from '../types.js';

const REASON_PHRASE: Record<NonNullable<BotWallEvidence['reason']>, { message: string; fixHint: string }> = {
  aborted: {
    message: 'the probe phase was aborted',
    fixHint: 're-run the audit (the probe phase was aborted with it)',
  },
  seed_failed: {
    message: 'the seed page was not crawled',
    fixHint: 'the seed page was not crawled, so there was nothing to probe',
  },
  no_targets: {
    message: 'no probe targets were eligible',
    fixHint: 'no probe targets were eligible for this crawl',
  },
  no_tokens: {
    message: 'no probe tokens were given',
    fixHint: 'pass --probe-tokens with at least one token (or omit it for the default set)',
  },
  collect_failed: {
    message: 'evidence collection failed',
    fixHint: 'evidence collection hit an unexpected error — re-run; if it persists this is a lumen bug',
  },
};

/** Flattened table row stored under details.tableRows (F58: renderers read this, never details.table). */
export interface AiBotWallTableRow {
  readonly token: string;
  readonly url: string;
  readonly http: string;
  readonly size: string;
  readonly challenge: string;
  readonly payment: string;
  readonly robots: 'allows' | 'blocks' | 'unknown';
}

/** Structured evidence on the ai-bot-wall summary finding (#58 F58). */
export interface AiBotWallDetails {
  readonly kind: 'ai-bot-wall';
  readonly caveat: string;
  readonly table: string;
  readonly tableRows: readonly AiBotWallTableRow[];
  readonly tokens: BotWallEvidence['tokens'];
  readonly targets: readonly string[];
  readonly rows: readonly BotWallRow[];
  readonly baselines: readonly BotWallRow[];
}

/** Guard for the CLI Markdown/HTML renderers (mirrors the #55/#56 details guards). */
export const isAiBotWallDetails = (value: unknown): value is AiBotWallDetails => {
  if (typeof value !== 'object' || value === null) return false;
  const d = value as { kind?: unknown; tableRows?: unknown };
  return d.kind === 'ai-bot-wall' && Array.isArray(d.tableRows);
};

/** Neutralise HTML + Markdown syntax in stored table strings (same rules as the CLI renderer). */
const cell = (s: string): string => {
  const out = s
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '&#96;')
    .replace(/\[/g, '&#91;')
    .replace(/\]/g, '&#93;')
    .replace(/\*/g, '&#42;')
    .replace(/_/g, '&#95;')
    .replace(/~/g, '&#126;');
  return out;
};

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const isRedirectStatus = (status: number | null): boolean => status !== null && REDIRECT_STATUSES.has(status);

const isInfraTarget = (url: string): 'robots.txt' | 'llms.txt' | null => {
  try {
    const path = new URL(url).pathname;
    if (path === '/robots.txt') return 'robots.txt';
    if (path === '/llms.txt') return 'llms.txt';
    return null;
  } catch {
    return null;
  }
};

/** Compare redirect targets ignoring the query string/hash (same path = same redirect). */
const normalizeRedirectTarget = (location: string | null | undefined, baseUrl: string): string | null => {
  if (location === null || location === undefined) return null;
  try {
    const u = new URL(location, baseUrl);
    u.search = '';
    u.hash = '';
    return u.href;
  } catch {
    return location;
  }
};

const rowFingerprint = (r: BotWallRow): string =>
  JSON.stringify({
    s: r.status,
    b: r.bytes,
    t: r.truncated,
    c: r.challenge ?? null,
    p: r.payment ?? null,
    l: normalizeRedirectTarget(r.location, r.url),
  });

/** Stored finding-message cap (sanitizeText default 300). Finding first, caveat last. */
const MESSAGE_LIMIT = 300;
const findingBudget = (caveat: string): number => Math.max(20, MESSAGE_LIMIT - caveat.length - 1);

const shortenMiddle = (value: string, maxLen: number): string => {
  if (value.length <= maxLen) return value;
  if (maxLen <= 1) return '…';
  const keep = maxLen - 1;
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${value.slice(0, head)}…${value.slice(value.length - tail)}`;
};

const appendCaveat = (finding: string, caveat: string): string => {
  const budget = findingBudget(caveat);
  const fitted = finding.length <= budget ? finding : `${finding.slice(0, Math.max(1, budget - 1))}…`;
  return `${fitted} ${caveat}`;
};

/** Compose a finding containing one URL, shortening the URL in the middle to fit. */
const composeWithUrl = (build: (urlText: string) => string, url: string, caveat: string): string => {
  const budget = findingBudget(caveat);
  const minLen = Math.min(url.length, 12);
  let urlText = url;
  let finding = build(urlText);
  while (finding.length > budget && urlText.length > minLen) {
    const over = finding.length - budget;
    urlText = shortenMiddle(url, Math.max(minLen, urlText.length - over - 1));
    finding = build(urlText);
  }
  return appendCaveat(finding, caveat);
};

/** Full table/details payment text (payTo/timeout stay here, not in the 402 finding message). */
const paymentDetail = (r: BotWallRow): string => {
  const parts: string[] = [];
  if (r.payment?.crawlerPrice !== undefined) {
    parts.push(`${r.payment.crawlerPrice.currency} ${r.payment.crawlerPrice.amount}`);
  } else if (r.payment?.crawlerPriceRaw !== undefined) {
    parts.push(`malformed crawler-price (${r.payment.crawlerPriceRaw})`);
  }
  if (r.payment?.x402 !== undefined) {
    const x = r.payment.x402;
    if (x.ok) {
      const detail =
        x.offers !== undefined && x.offers !== ''
          ? x.offers
          : [x.scheme, x.network, x.amount, x.asset].filter((v): v is string => v !== undefined).join(' ');
      parts.push(`x402 ${detail === '' ? 'payment accepted' : detail}`);
    } else {
      parts.push(`malformed x402 (${x.reason ?? 'unknown'})`);
    }
  }
  if (parts.length === 0) return 'no payment details served';
  if (parts.some((p) => p.startsWith('malformed'))) return `malformed payment details (${parts.join('; ')})`;
  return parts.join(' ');
};

const x402SummariesOf = (r: BotWallRow): string[] => {
  const stored = r.payment?.x402Summaries;
  if (stored !== undefined) return [...stored];
  const x = r.payment?.x402;
  if (x?.ok === true && x.scheme !== undefined && x.network !== undefined && x.amount !== undefined && x.asset !== undefined) {
    return [`${x.scheme} on ${x.network} amount ${x.amount} asset ${x.asset}`];
  }
  return [];
};

/** Build a payment message from whole parts only (never slices inside a price/asset/network value). */
const buildPaymentText = (
  r: BotWallRow,
  includedOffers: number,
  compactSuffix: boolean,
  includeCrawler: boolean,
  crawlerRawOverride?: string,
): string => {
  const parts: string[] = [];
  if (includeCrawler) {
    if (r.payment?.crawlerPrice !== undefined) {
      parts.push(`${r.payment.crawlerPrice.currency} ${r.payment.crawlerPrice.amount}`);
    } else if (r.payment?.crawlerPriceRaw !== undefined) {
      parts.push(`malformed crawler-price (${crawlerRawOverride ?? r.payment.crawlerPriceRaw})`);
    }
  }
  if (r.payment?.x402 !== undefined) {
    const x = r.payment.x402;
    if (x.ok) {
      const offers = x402SummariesOf(r);
      const included = offers.slice(0, includedOffers);
      const more = offers.length - included.length;
      if (included.length === 0) {
        parts.push(`x402 (${offers.length} offer${offers.length === 1 ? '' : 's'} in details)`);
      } else {
        const suffix =
          more > 0
            ? compactSuffix
              ? ` (+${more} more offer${more === 1 ? '' : 's'})`
              : ` (+${more} more offer${more === 1 ? '' : 's'} in details)`
            : '';
        parts.push(`x402 ${included.join('; ')}${suffix}`);
      }
    } else {
      parts.push(`malformed x402 (${x.reason ?? 'unknown'})`);
    }
  }
  if (parts.length === 0) return includeCrawler ? 'no payment details served' : '';
  if (parts.some((p) => p.startsWith('malformed'))) return `malformed payment details (${parts.join('; ')})`;
  return parts.join(' ');
};

/** Fit payment text within a character budget: prefer more whole offers, then crawler price, then verbose suffix. */
const fitPaymentText = (r: BotWallRow, maxLen: number): string => {
  const offers = x402SummariesOf(r);
  const candidates: { text: string; count: number; compact: boolean; crawler: boolean }[] = [];
  for (let count = offers.length; count >= 0; count--) {
    for (const compact of [false, true]) {
      for (const crawler of offers.length > 0 ? [true, false] : [true]) {
        const text = buildPaymentText(r, count, compact, crawler);
        if (text.length <= maxLen) candidates.push({ text, count, compact, crawler });
      }
    }
  }
  if (candidates.length > 0) {
    candidates.sort(
      (a, b) =>
        b.count - a.count ||
        Number(b.crawler) - Number(a.crawler) ||
        Number(a.compact) - Number(b.compact),
    );
    return candidates[0]!.text;
  }
  // Malformed crawler-price: shorten the hostile value in the MIDDLE so the
  // surrounding finding (e.g. "though robots allows it") always survives.
  const raw = r.payment?.crawlerPriceRaw;
  if (raw !== undefined) {
    const full = buildPaymentText(r, 0, true, true);
    const fixedLen = full.length - raw.length;
    const targetRawLen = Math.max(1, maxLen - fixedLen);
    const shortened = shortenMiddle(raw, targetRawLen);
    const text = buildPaymentText(r, 0, true, true, shortened);
    if (text.length <= maxLen) return text;
  }
  // No complete candidate fits even with the shortest URL: keep a whole first
  // offer (or crawler price) rather than slicing any value.
  return offers.length > 0 ? buildPaymentText(r, 1, true, false) : buildPaymentText(r, 0, true, true);
};

const compose402 = (r: BotWallRow, caveat: string): string => {
  const budget = findingBudget(caveat);
  const minUrlLen = Math.min(r.url.length, 4);
  const minTokenLen = Math.min(r.token.length, 8);
  let urlText = r.url;
  let tokenText = r.token;
  let finding = '';
  for (;;) {
    const prefix = `${urlText} answers ${tokenText} with 402: `;
    const paymentText = fitPaymentText(r, Math.max(0, budget - prefix.length));
    finding = `${prefix}${paymentText}`;
    if (finding.length <= budget) break;
    const over = finding.length - budget;
    if (urlText.length > minUrlLen) {
      urlText = shortenMiddle(r.url, Math.max(minUrlLen, urlText.length - over - 1));
      continue;
    }
    if (tokenText.length > minTokenLen) {
      tokenText = shortenMiddle(r.token, Math.max(minTokenLen, tokenText.length - over - 1));
      continue;
    }
    break;
  }
  return appendCaveat(finding, caveat);
};

const composePaywalled = (r: BotWallRow, infra: string, caveat: string): string => {
  const budget = findingBudget(caveat);
  const suffix = ') though robots allows it';
  const minTokenLen = Math.min(r.token.length, 8);
  let tokenText = r.token;
  let finding = '';
  for (;;) {
    const prefix = `${infra} is paywalled for ${tokenText} (`;
    const paymentText = fitPaymentText(r, Math.max(0, budget - prefix.length - suffix.length));
    finding = `${prefix}${paymentText}${suffix}`;
    if (finding.length <= budget || tokenText.length <= minTokenLen) break;
    const over = finding.length - budget;
    tokenText = shortenMiddle(r.token, Math.max(minTokenLen, tokenText.length - over - 1));
  }
  return appendCaveat(finding, caveat);
};

/** Budget both the target URL and any Location so the honest phrase always fits. */
const composeRedirectNotice = (
  notice: { target: string; reason: string; status: number | null; location: string | null },
  caveat: string,
): string => {
  const budget = findingBudget(caveat);
  const build = (targetText: string, locationText: string | null): string =>
    notice.reason === 'redirect_elsewhere'
      ? `${targetText} redirects elsewhere (HTTP ${notice.status ?? '?'}${locationText !== null ? ` to ${locationText}` : ''}) and was not probed`
      : notice.reason === 'redirect_hop_cap'
        ? `${targetText} exceeds the baseline redirect hop limit and was not probed`
        : `${targetText} redirects in a loop and was not probed`;
  let targetText = notice.target;
  let locationText = notice.reason === 'redirect_elsewhere' ? notice.location : null;
  const minTarget = Math.min(notice.target.length, 8);
  const minLocation = locationText === null ? 0 : Math.min(locationText.length, 8);
  let message = build(targetText, locationText);
  while (message.length > budget && (targetText.length > minTarget || (locationText !== null && locationText.length > minLocation))) {
    const over = message.length - budget;
    if (locationText !== null && locationText.length > minLocation && (targetText.length <= minTarget || locationText.length >= targetText.length)) {
      locationText = shortenMiddle(notice.location!, Math.max(minLocation, locationText.length - over - 1));
    } else if (targetText.length > minTarget) {
      targetText = shortenMiddle(notice.target, Math.max(minTarget, targetText.length - over - 1));
    } else {
      break;
    }
    message = build(targetText, locationText);
  }
  return appendCaveat(message, caveat);
};

/** Local/config/scheme failures are never WAF-block evidence. */
const NON_BLOCK_ERRORS: ReadonlySet<string> = new Set([
  'ConfigError',
  'SsrfBlockedError',
  'UnsupportedSchemeError',
  'AbortedError',
  'RedirectError',
  'RetryExhaustedError',
  'RetryAfterCapError',
]);
const isPossibleBlockError = (name: string): boolean => !NON_BLOCK_ERRORS.has(name);

/** Same block observed for the normal UA and the token (so the token cannot be blamed). */
const sameBlockAsBaseline = (r: BotWallRow, baseline: BotWallRow | undefined): boolean => {
  if (baseline === undefined || baseline.status === null || baseline.skipped !== undefined) return false;
  if ((r.status === 403 || r.status === 429) && baseline.status === r.status) return true;
  if (r.challenge !== undefined && baseline.challenge !== undefined) return r.challenge.vendor === baseline.challenge.vendor;
  return false;
};

export const aiBotWall = (severity: Severity): SiteRule => ({
  id: 'ai-bot-wall',
  severity,
  categories: ['agents'],
  gateDefault: false, // probe observations inform but never gate CI unless gate.includeDraftSpecs opts in
  checkSite(ctx): Issue[] {
    const url = ctx.seed.url;
    const withCaveat = (finding: string, caveat: string = BOT_WALL_CAVEAT): string => appendCaveat(finding, caveat);
    const issue = (message: string, fixHint: string, sev: Severity, details?: Record<string, unknown>): Issue => ({
      ruleId: 'ai-bot-wall',
      severity: sev,
      message,
      evidence: { selector: 'bot-wall', details },
      url,
      fixHint,
    });

    const botWall = ctx.botWall;
    if (botWall === undefined) {
      return [
        issue(
          withCaveat(
            'AI bot treatment not checked (probing not requested — re-run with --probe-agents)',
            BOT_WALL_NO_PROBE_CAVEAT,
          ),
          're-run with --probe-agents to observe how this site treats AI-crawler User-Agents',
          'info',
        ),
      ];
    }
    if (botWall.status === 'not_checked') {
      const reason = REASON_PHRASE[botWall.reason ?? 'collect_failed'] ?? REASON_PHRASE.collect_failed;
      const caveat =
        botWall.reason === 'aborted' || botWall.reason === 'collect_failed'
          ? BOT_WALL_INCOMPLETE_PROBE_CAVEAT
          : BOT_WALL_NO_PROBE_CAVEAT;
      return [issue(withCaveat(`AI bot treatment not checked (${reason.message})`, caveat), reason.fixHint, 'info')];
    }

    const robotsBody = ctx.robots.body;
    const entryFor = (token: string): { token: string; fallbackTo?: readonly string[] } =>
      AI_USER_AGENTS.entries.find((e) => e.token === token) ?? { token };
    /** true/false when robots.txt gave evidence; null when the body is unavailable/unknown. */
    const allowedFor = (token: string, target: string): boolean | null => {
      if (robotsBody === null) return null;
      const row = robotsMatrixDetailed(robotsBody, target, [entryFor(token)])[0];
      return row?.allowed ?? true;
    };

    const issues: Issue[] = [];
    let walledPairs = 0;
    let paywalledPairs = 0;
    let identicalTargets = 0;

    // F58 review1: baseline redirects not followed are reported honestly.
    for (const notice of botWall.notices ?? []) {
      issues.push(
        issue(
          composeRedirectNotice(notice, BOT_WALL_TARGET_NOT_PROBED_CAVEAT),
          'probe the final URL directly, or make the placeholder redirect resolve within the same host / http→https / apex↔www scope',
          'info',
          {
            url: notice.target,
            status: notice.status,
            location: notice.location,
            reason: notice.reason,
            signal: 'redirect-unprobed',
          },
        ),
      );
    }

    for (const target of botWall.targets) {
      const baseline = botWall.baselines.find((b) => b.url === target);
      const tokenRows = botWall.rows.filter((r) => r.url === target);
      const executed = tokenRows.filter((r) => r.status !== null && r.skipped === undefined);
      let baselineSameBlockTokens = 0;

      for (const r of executed) {
        const baselineAlsoPaywalled =
          r.status === 402 &&
          baseline !== undefined &&
          baseline.status === 402 &&
          baseline.skipped === undefined;
        if (baselineAlsoPaywalled) baselineSameBlockTokens += 1;
        if (r.status === 402) {
          paywalledPairs += 1;
          issues.push(
            issue(
              compose402(r, BOT_WALL_CAVEAT),
              'a 402 asks agents to pay for access — lumen never pays; allow-list the agents you want or accept the paywall',
              'info',
              { token: r.token, url: r.url, status: 402, signal: 'paywall-402' },
            ),
          );
        }
        const redirectLocation = r.location ?? null;
        const signal =
          r.status === 402
            ? 'paywalled'
            : r.challenge !== undefined
              ? `a ${r.challenge.vendor} challenge`
              : r.status === 403
                ? 'HTTP 403'
                : r.status === 429
                  ? r.headers.retryAfter !== null
                    ? `HTTP 429 (Retry-After: ${r.headers.retryAfter})`
                    : 'HTTP 429'
                  : isRedirectStatus(r.status)
                    ? `HTTP ${r.status} redirect${redirectLocation !== null ? ` to ${redirectLocation}` : ''}`
                    : null;
        if (signal === null || signal === 'paywalled') {
          // 402 paywall infra warning (kept below); all other statuses are not wall signals.
        } else {
          const redirect = isRedirectStatus(r.status);
          const same = redirect
            ? baseline !== undefined &&
              baseline.status === r.status &&
              normalizeRedirectTarget(baseline.location, baseline.url) === normalizeRedirectTarget(redirectLocation, r.url)
            : sameBlockAsBaseline(r, baseline);
          if (same) {
            if (!redirect) baselineSameBlockTokens += 1; // same redirect is not a "block"
            continue;
          }
          const allowed = allowedFor(r.token, r.url);
          if (allowed === true) {
            walledPairs += 1;
            const infra = isInfraTarget(r.url);
            if (infra === null) {
              issues.push(
                issue(
                  composeWithUrl((u) => `robots allows ${r.token} but ${u} answers it with ${signal}`, r.url, BOT_WALL_CAVEAT),
                  'this bot is allowed by robots.txt but walled in practice — either let it through the challenge/rate-limit or disallow it in robots.txt so the wall is declared',
                  severity,
                  { token: r.token, url: r.url, status: r.status, signal },
                ),
              );
            } else {
              issues.push(
                issue(
                  withCaveat(`${infra} is blocked for ${r.token} (${signal}) though robots allows it`),
                  `agents cannot rely on ${infra} when it walls them — serve it to allowed bots or disallow them in robots.txt so the wall is declared`,
                  severity,
                  { token: r.token, url: r.url, status: r.status, signal },
                ),
              );
            }
          } else if (allowed === null) {
            walledPairs += 1;
            const infra = isInfraTarget(r.url);
            issues.push(
              issue(
                composeWithUrl(
                  (u) =>
                    infra === null
                      ? `${u} answers ${r.token} with ${signal}, and robots.txt is unavailable so whether this wall is declared cannot be determined`
                      : `${infra} is blocked for ${r.token} (${signal}), and robots.txt is unavailable so whether this wall is declared cannot be determined`,
                  r.url,
                  BOT_WALL_CAVEAT,
                ),
                'robots.txt could not be read — serve a readable robots.txt so agents can tell whether the wall matches your policy',
                severity,
                { token: r.token, url: r.url, status: r.status, signal, robots: 'unknown' },
              ),
            );
          }
        }
        if (signal === 'paywalled') {
          const allowed = allowedFor(r.token, r.url);
          const infra = isInfraTarget(r.url);
          if (allowed === true && infra !== null && !baselineAlsoPaywalled) {
            walledPairs += 1;
            issues.push(
              issue(
                composePaywalled(r, infra, BOT_WALL_CAVEAT),
                'agents cannot rely on this file when it charges them — serve it to allowed bots or disallow it in robots.txt so the wall is declared',
                severity,
                { token: r.token, url: r.url, status: 402, signal: 'paywalled' },
              ),
            );
          }
        }
      }

      // F58: a failed token request while the normal UA succeeded is a
      // possible block finding (not just a table cell).
      for (const r of tokenRows) {
        if (r.status !== null || r.error === undefined || r.skipped !== undefined) continue;
        if (!isPossibleBlockError(r.error)) continue;
        const allowed = allowedFor(r.token, r.url);
        if (allowed === false) continue;
        if (baseline === undefined || baseline.status === null || baseline.skipped !== undefined) continue;
        if (baseline.status < 200 || baseline.status >= 300) continue;
        walledPairs += 1;
        issues.push(
          issue(
            composeWithUrl(
              (u) =>
                allowed === null
                  ? `possible block for ${r.token} on ${u}: the request failed with ${r.error} while lumen's normal User-Agent succeeded (HTTP ${baseline.status}); robots.txt is unavailable so whether this wall is declared cannot be determined`
                  : `possible block for ${r.token} on ${u}: the request failed with ${r.error} while lumen's normal User-Agent succeeded (HTTP ${baseline.status})`,
              r.url,
              BOT_WALL_CAVEAT,
            ),
            'a connection failure only for a named bot may be an active WAF block; verify network logs and allow-list the agents you want',
            severity,
            {
              token: r.token,
              url: r.url,
              status: null,
              error: r.error,
              signal: 'possible-block',
              ...(allowed === null ? { robots: 'unknown' } : {}),
            },
          ),
        );
      }

      if (baselineSameBlockTokens > 0 && baseline !== undefined && baseline.status !== null) {
        issues.push(
          issue(
            composeWithUrl(
              (u) => `${u} blocks lumen's normal requests as well (HTTP ${baseline.status}), so nothing bot-specific can be concluded`,
              target,
              BOT_WALL_CAVEAT,
            ),
            'the site answers lumen itself the same way — compare with what is served to browsers before changing bot policy',
            'info',
            { url: target, status: baseline.status, tokens: baselineSameBlockTokens, signal: 'baseline-same-block' },
          ),
        );
      }

      if (
        baseline?.status !== null &&
        baseline !== undefined &&
        tokenRows.length === botWall.tokens.length &&
        tokenRows.length > 0 &&
        tokenRows.every((r) => r.status !== null && r.skipped === undefined && rowFingerprint(r) === rowFingerprint(baseline))
      ) {
        identicalTargets += 1;
        issues.push(
          issue(
            composeWithUrl(
              (u) => `identical for all ${tokenRows.length} tokens on ${u} (HTTP ${baseline.status}, ${baseline.bytes}B)`,
              target,
              BOT_WALL_CAVEAT,
            ),
            'no action needed — every probed token is treated exactly like a normal visitor on this URL',
            'info',
            { url: target, tokens: tokenRows.map((r) => r.token), status: baseline.status },
          ),
        );
      }
    }

    const tokenProbeAttempted = botWall.rows.some((r) => r.skipped === undefined);
    const evidenceCaveat = tokenProbeAttempted ? BOT_WALL_CAVEAT : BOT_WALL_NO_PROBE_CAVEAT;
    const tableRows: AiBotWallTableRow[] = botWall.rows.map((r) => {
      const http =
        r.skipped !== undefined
          ? `skipped:${r.skipped}`
          : r.status === null
            ? `error:${r.error ?? 'unknown'}`
            : `${r.status}${r.location ? ` -> ${r.location}` : ''}`;
      const size = r.sizeRatio === null ? '—' : r.sizeRatio.toFixed(2);
      const challenge = r.challenge?.vendor ?? '—';
      const pay = r.status === 402 ? paymentDetail(r) : '—';
      const allowed = allowedFor(r.token, r.url);
      const robots = allowed === null ? 'unknown' : allowed ? 'allows' : 'blocks';
      return {
        token: r.token,
        url: r.url,
        http,
        size,
        challenge,
        payment: pay,
        robots,
      };
    });
    const plannedTargetUrls = new Set<string>([
      ...botWall.targets,
      ...(botWall.notices?.map((n) => n.target) ?? []),
      ...botWall.baselines.map((b) => b.url),
      ...botWall.rows.map((r) => r.url),
    ]);
    const skippedTargetCount = [...plannedTargetUrls].filter((u) => !botWall.targets.includes(u)).length;
    const summaryTargets = `${plannedTargetUrls.size} targets${
      skippedTargetCount > 0 ? ` (${skippedTargetCount} skipped)` : ''
    }`;
    const tableLines = [
      '| Token | URL | HTTP | Size vs baseline | Challenge | 402 | Robots |',
      '|---|---|---|---|---|---|---|',
      ...tableRows.map(
        (r) =>
          `| ${cell(r.token)} | ${cell(r.url)} | ${cell(r.http)} | ${cell(r.size)} | ${cell(r.challenge)} | ${cell(r.payment)} | ${cell(r.robots)} |`,
      ),
      '',
      cell(evidenceCaveat),
    ];
    const details: AiBotWallDetails = {
      kind: 'ai-bot-wall',
      table: tableLines.join('\n'),
      tableRows,
      caveat: evidenceCaveat,
      tokens: botWall.tokens,
      targets: botWall.targets,
      rows: botWall.rows,
      baselines: botWall.baselines,
    };
    issues.push(
      issue(
        withCaveat(
          `agent probe: ${botWall.tokens.length} tokens × ${summaryTargets} — ${walledPairs} walled pairs, ${paywalledPairs} paywalled pairs, ${identicalTargets} identical targets`,
          evidenceCaveat,
        ),
        'inspect the per-token table in this finding; re-run with --probe-tokens to narrow the token set',
        'info',
        details as unknown as Record<string, unknown>,
      ),
    );
    return issues;
  },
});
