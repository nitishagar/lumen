/**
 * ai-bot-wall site rule (#58 stage 4, I9): judges agent-probe evidence.
 * Never fetches; compares each token's treatment against the same URL with
 * the normal UA and against what robots.txt allows. Findings that report
 * observations always carry the I5 identity caveat; `not_checked` infos
 * (nothing was observed) do not.
 */
import type { Issue, Severity } from '@lumen-seo/core';
import { robotsMatrixDetailed } from '@lumen-seo/core';
import { AI_USER_AGENTS } from '../data/ai-user-agents.js';
import { BOT_WALL_CAVEAT } from '../bot-wall-evidence.js';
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

const cell = (s: string): string => s.replace(/\|/g, '\\|');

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

const rowFingerprint = (r: BotWallRow): string =>
  JSON.stringify({ s: r.status, b: r.bytes, t: r.truncated, c: r.challenge ?? null, p: r.payment ?? null });

const paymentDetail = (r: BotWallRow): string => {
  const parts: string[] = [];
  if (r.payment?.crawlerPrice !== undefined) {
    parts.push(`${r.payment.crawlerPrice.currency} ${r.payment.crawlerPrice.amount}`);
  } else if (r.payment?.crawlerPriceRaw !== undefined) {
    parts.push(`malformed crawler-price (${r.payment.crawlerPriceRaw})`);
  }
  if (r.payment?.x402 !== undefined) {
    parts.push(
      r.payment.x402.ok
        ? r.payment.x402.value.accepts.map((a) => a.scheme).join(',')
        : `malformed x402 (${r.payment.x402.reason})`,
    );
  }
  if (parts.length === 0) return 'no payment details served';
  if (parts.some((p) => p.startsWith('malformed'))) return `malformed payment details (${parts.join('; ')})`;
  return parts.join(' ');
};

export const aiBotWall = (severity: Severity): SiteRule => ({
  id: 'ai-bot-wall',
  severity,
  categories: ['agents'],
  gateDefault: false, // probe observations inform but never gate CI unless gate.includeDraftSpecs opts in
  checkSite(ctx): Issue[] {
    const url = ctx.seed.url;
    const caveated = (message: string): string => `${message} ${BOT_WALL_CAVEAT}`;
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
          'AI bot treatment not checked (probing not requested — re-run with --probe-agents)',
          're-run with --probe-agents to observe how this site treats AI-crawler User-Agents',
          'info',
        ),
      ];
    }
    if (botWall.status === 'not_checked') {
      const reason = REASON_PHRASE[botWall.reason ?? 'collect_failed'] ?? REASON_PHRASE.collect_failed;
      return [issue(`AI bot treatment not checked (${reason.message})`, reason.fixHint, 'info')];
    }

    const robotsBody = ctx.robots.body;
    const entryFor = (token: string): { token: string; fallbackTo?: readonly string[] } =>
      AI_USER_AGENTS.entries.find((e) => e.token === token) ?? { token };
    const allowedFor = (token: string, target: string): boolean =>
      robotsMatrixDetailed(robotsBody, target, [entryFor(token)])[0]?.allowed ?? true;

    const issues: Issue[] = [];
    let walledPairs = 0;
    let paywalledPairs = 0;
    let identicalTargets = 0;

    for (const target of botWall.targets) {
      const baseline = botWall.baselines.find((b) => b.url === target);
      const tokenRows = botWall.rows.filter((r) => r.url === target);
      const executed = tokenRows.filter((r) => r.status !== null && r.skipped === undefined);

      for (const r of executed) {
        if (r.status === 402) {
          paywalledPairs += 1;
          issues.push(
            issue(
              caveated(`${r.url} answers ${r.token} with 402: ${paymentDetail(r)}`),
              caveated('a 402 asks agents to pay for access — lumen never pays; allow-list the agents you want or accept the paywall'),
              'info',
              { token: r.token, url: r.url, status: 402, signal: 'paywall-402' },
            ),
          );
        }
        const signal =
          r.status === 402
            ? 'paywalled'
            : r.challenge !== undefined
              ? `a ${r.challenge.vendor} challenge`
              : r.status === 403 || r.status === 429
                ? `HTTP ${r.status}`
                : null;
        if (signal !== null && r.status !== 402 && allowedFor(r.token, r.url)) {
          walledPairs += 1;
          const infra = isInfraTarget(r.url);
          issues.push(
            infra === null
              ? issue(
                  caveated(`robots allows ${r.token} but ${r.url} answers it with ${signal}`),
                  caveated(
                    'this bot is allowed by robots.txt but walled in practice — either let it through the challenge/rate-limit or disallow it in robots.txt so the wall is declared',
                  ),
                  severity,
                  { token: r.token, url: r.url, status: r.status, signal },
                )
              : issue(
                  caveated(`${infra} is blocked for ${r.token} (${signal}) though robots allows it`),
                  caveated(
                    `agents cannot rely on ${infra} when it walls them — serve it to allowed bots or disallow them in robots.txt so the wall is declared`,
                  ),
                  severity,
                  { token: r.token, url: r.url, status: r.status, signal },
                ),
          );
        } else if (signal === 'paywalled' && allowedFor(r.token, r.url) && isInfraTarget(r.url) !== null) {
          walledPairs += 1;
          issues.push(
            issue(
              caveated(`${isInfraTarget(r.url)} is paywalled for ${r.token} (${paymentDetail(r)}) though robots allows it`),
              caveated(
                'agents cannot rely on this file when it charges them — serve it to allowed bots or disallow them in robots.txt so the wall is declared',
              ),
              severity,
              { token: r.token, url: r.url, status: 402, signal: 'paywalled' },
            ),
          );
        }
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
            caveated(`identical for all ${tokenRows.length} tokens on ${target} (HTTP ${baseline.status}, ${baseline.bytes}B)`),
            caveated('no action needed — every probed token is treated exactly like a normal visitor on this URL'),
            'info',
            { url: target, tokens: tokenRows.map((r) => r.token), status: baseline.status },
          ),
        );
      }
    }

    const tableLines = [
      '| Token | URL | HTTP | Size vs baseline | Challenge | 402 | Robots |',
      '|---|---|---|---|---|---|---|',
      ...botWall.rows.map((r) => {
        const http =
          r.skipped !== undefined ? `skipped:${r.skipped}` : r.status === null ? `error:${r.error ?? 'unknown'}` : `${r.status}`;
        const size = r.sizeRatio === null ? '—' : r.sizeRatio.toFixed(2);
        const challenge = r.challenge?.vendor ?? '—';
        const pay = r.status === 402 ? paymentDetail(r) : '—';
        const robots = allowedFor(r.token, r.url) ? 'allows' : 'blocks';
        return `| ${cell(r.token)} | ${cell(r.url)} | ${http} | ${size} | ${cell(challenge)} | ${cell(pay)} | ${robots} |`;
      }),
      '',
      BOT_WALL_CAVEAT,
    ];
    issues.push(
      issue(
        caveated(
          `agent probe: ${botWall.tokens.length} tokens × ${botWall.targets.length} targets — ${walledPairs} walled pairs, ${paywalledPairs} paywalled pairs, ${identicalTargets} identical targets`,
        ),
        caveated('inspect the per-token table in this finding; re-run with --probe-tokens to narrow the token set'),
        'info',
        {
          table: tableLines.join('\n'),
          caveat: BOT_WALL_CAVEAT,
          tokens: botWall.tokens,
          targets: botWall.targets,
          rows: botWall.rows,
          baselines: botWall.baselines,
        },
      ),
    );
    return issues;
  },
});
