/**
 * The real audit engine + page-meta adapter (Phase 6 rebase commit — the
 * mapping documented at `@lumen-seo/mcp/ports.ts`).
 *
 * - AuditRunner: the caller's ResolvedConfig (already loaded by the core
 *   loader) feeds `runSiteAudit(seed, config, deps, signal)` from
 *   @lumen-seo/audit — crawl budgets from core's config (R3) with the
 *   `--max-pages` override applied on top (`undefined` → core's config
 *   default, R8; the engine hard-clamps at MAX_PAGES_CEILING), and the
 *   configured severityOverrides honored by the engine's rule set. Typed
 *   robots errors (LumenSeedDisallowedError, LumenRobotsUnreachableError)
 *   propagate to run()'s exit envelope (exit 2 with guidance).
 * - PageMetaFetcher: one fetch through core's Fetcher — `redirect: 'manual'`
 *   so every hop is SSRF-revalidated by core's redirect iterator (I12) —
 *   then cheerio meta extraction, Node-side only. Every extracted string is
 *   engine-sanitized (sanitizeText, I13); a non-HTML/oversize body degrades
 *   to `null` ("page meta unavailable"), never a partial guess (I3).
 */
import { randomUUID } from 'node:crypto';
import { load as loadDom } from 'cheerio';
import { AbortedError } from '@lumen-seo/core';
import type { ResolvedConfig, SiteAuditReport } from '@lumen-seo/core';
import { DEFAULT_BUDGETS } from '@lumen-seo/core';
import { createNodeFetcher } from '@lumen-seo/core/node';
import { runSiteAudit, sanitizeText } from '@lumen-seo/audit';
import type { AuditConfig, CancellableDelay, CrawlerDeps } from '@lumen-seo/audit';
import { createPrivateScopePolicy, isLoopbackHostname, seedIsPrivate } from '@lumen-seo/core';
import type { SsrfPolicy } from '@lumen-seo/core';
import type { AuditInput, AuditRunner, PageMeta, PageMetaFetcher } from '@lumen-seo/mcp/ports';

/** Page-meta body cap (bytes) — aligned with the audit engine's default maxBodyBytes. */
const META_MAX_BYTES = 2_000_000;

/**
 * Cancellable sleep — the engine's single time seam (I10). Abort rejects with
 * core's AbortedError (the convention the crawler's rate limiter and robots
 * gate rely on); `cancel()` stops the timer without rejecting.
 */
const delay = (ms: number, signal?: AbortSignal): CancellableDelay => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const pending = new Promise<void>((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new AbortedError('audit'));
      return;
    }
    timer = setTimeout(resolve, ms);
    onAbort = () => {
      if (timer !== undefined) clearTimeout(timer);
      reject(new AbortedError('audit'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  }) as CancellableDelay;
  pending.cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort);
  };
  return pending;
};

/** Production CrawlerDeps (ports.ts mapping): real fetcher, wall clock, random jitter/id. */
const crawlerDeps = (fetcher: ReturnType<typeof createNodeFetcher>): CrawlerDeps => ({
  fetcher,
  now: () => Date.now(),
  delay,
  jitter: () => Math.random(),
  randomId: () => randomUUID(),
});

/**
 * Launch-time private-target scope (PRD E1.1/D3): `loopback` is the
 * `--allow-private` flag (loopback-only); `allowHosts` is
 * `crawl.allowPrivateHosts`. Undefined = strict guard everywhere.
 */
export interface PrivateScopeSpec {
  loopback: boolean;
  allowHosts?: readonly string[];
}

/** The launch-time spec plus FR-5's canonical origin, resolved per run. */
export interface RunnerScope {
  privateScope?: PrivateScopeSpec;
  canonicalOrigin?: URL;
  /** E1.7 FR-4: --only categories/rule ids (validated by the engine's rule set). */
  only?: readonly string[];
  /**
   * #58 stage 3: explicit agent-probe request — set ONLY from the
   * `--probe-agents` launch flag by `cmd/audit.ts`. No config key, no env
   * var, no MCP argument can produce it (absence is the refusal).
   */
  probeAgents?: AuditConfig['probeAgents'];
}

/**
 * Pure `AuditConfig` construction (#58 stage 3 test seam): `probeAgents`
 * flows ONLY from `scope` — the config object has no such key.
 */
export const buildAuditConfig = (
  input: AuditInput,
  config: ResolvedConfig,
  scope: RunnerScope | undefined,
  policy: SsrfPolicy | undefined,
): AuditConfig => {
  // FR-4: on a loopback target the user owns the server — the default
  // politeness delay drops to 0 unless explicitly configured otherwise
  // (an explicit non-default value always wins).
  const zeroDelay =
    scope?.privateScope !== undefined &&
    isLoopbackHostname(input.url.hostname) &&
    config.crawl.perHostMinDelayMs === DEFAULT_BUDGETS.perHostMinDelayMs;
  return {
    crawl: {
      ...config.crawl,
      ...(input.maxPages === undefined ? {} : { maxPages: input.maxPages }),
      ...(zeroDelay ? { perHostMinDelayMs: 0 } : {}),
    },
    severityOverrides: { ...config.severityOverrides },
    ...(scope?.canonicalOrigin === undefined ? {} : { canonicalOrigin: scope.canonicalOrigin.href }),
    ...(scope?.only === undefined || scope.only.length === 0 ? {} : { only: scope.only }),
    ...(scope?.probeAgents === undefined ? {} : { probeAgents: scope.probeAgents }),
    gate: { includeDraftSpecs: config.gate.includeDraftSpecs },
    // FR-4 honesty label: blocklisted seed OR the run's policy admits the seed.
    targetScope: seedIsPrivate(input.url) || (policy?.allowHost(input.url) ?? false) ? 'private' : 'public',
  };
};

/**
 * The scope-bearing fetcher for ONE seed: the policy is built per run with
 * the seed origin baked in, so the origin check in core's policy is provably
 * against THIS run's seed (FR-2) — never a stale or shared origin.
 */
const scopedFetcher = (url: URL, scope?: PrivateScopeSpec): { fetcher: ReturnType<typeof createNodeFetcher>; policy?: SsrfPolicy } => {
  if (scope === undefined) return { fetcher: createNodeFetcher() };
  const policy = createPrivateScopePolicy({ seedOrigin: url, loopback: scope.loopback, allowHosts: scope.allowHosts });
  return { fetcher: createNodeFetcher({ allowPrivate: policy }), policy };
};

export const createAuditRunner = (config: ResolvedConfig, scope?: RunnerScope): AuditRunner => ({
  run: async (input: AuditInput, signal?: AbortSignal): Promise<SiteAuditReport> => {
    const { fetcher, policy } = scopedFetcher(input.url, scope?.privateScope);
    const auditConfig = buildAuditConfig(input, config, scope, policy);
    return runSiteAudit(input.url, auditConfig, crawlerDeps(fetcher), signal);
  },
});

/** Reads the body up to META_MAX_BYTES; oversize → null (no unbounded reads, even without Content-Length). */
const readCapped = async (res: Response): Promise<string | null> => {
  const reader = res.body?.getReader();
  if (reader === undefined) return null;
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done === true) break;
    total += value.byteLength;
    if (total > META_MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    parts.push(decoder.decode(value, { stream: true }));
  }
  parts.push(decoder.decode()); // flush
  return parts.join('');
};

export const createPageMetaFetcher = (privateScope?: PrivateScopeSpec): PageMetaFetcher => {
  const textOrNull = (s: string | undefined): string | null => {
    const t = sanitizeText(s ?? '').trim();
    return t === '' ? null : t;
  };
  return {
    fetch: async (url: URL, signal?: AbortSignal): Promise<PageMeta | null> => {
      // Scoped builds construct the fetcher per call so the policy's seed
      // origin is THIS URL — never frozen at factory time (E1.1 FR-2).
      const { fetcher } = scopedFetcher(url, privateScope);
      const res = await fetcher.fetch(url, { redirect: 'manual', signal });
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('text/html')) return null;
      const html = await readCapped(res);
      if (html === null) return null;
      const dom = loadDom(html);
      return {
        url: res.url === '' ? url.href : res.url, // final URL after core's redirect iteration
        title: textOrNull(dom('head title').first().text()),
        description: textOrNull(dom('meta[name="description"]').attr('content')),
        canonical: textOrNull(dom('link[rel="canonical"]').attr('href')),
        lang: textOrNull(dom('html').attr('lang')),
        h1: dom('h1')
          .map((_, el) => sanitizeText(dom(el).text()).trim())
          .get()
          .filter((t) => t !== ''),
      };
    },
  };
};
