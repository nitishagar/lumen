/**
 * The one injectable `Fetcher` (ARCHITECTURE lock): every outbound HTTP call in
 * lumen flows through `createFetcher`, which composes
 *
 * - the pure SSRF guard + scheme whitelist, re-validated on EVERY redirect hop
 *   (I12/SC-10/SC-13), plus pre-connect validation of DNS results through the
 *   injectable `resolve` seam on Node (BA-7);
 * - a fixed User-Agent by default (SC-12); an explicit per-call probe
 *   suffix (`FetchCallInit.probeToken`, built only by
 *   `buildProbeUserAgent`) is the sole exception;
 * - a per-attempt timeout composed with the caller's AbortSignal (I14/F3);
 * - bounded retries (GET/HEAD only; network errors, 429, 5xx retryable —
 *   BA-5) with exponential backoff + full jitter and Retry-After honoring
 *   (delta-seconds or HTTP-date, capped at 30 s — BA-4);
 * - manual redirect iteration with a hop cap (5) and seen-set loop detection.
 *
 * Determinism seams (I9/I10): `delegate` (transport), `resolve` (DNS),
 * `sleep`, `rng`, and `now` are all injectable, so every behavior above is
 * testable with zero live network and zero wall-clock dependence.
 */
import { AbortedError, RedirectError, RetryAfterCapError, RetryExhaustedError, SsrfBlockedError, TimeoutError, UnsupportedSchemeError } from './errors.js';
import type { SsrfPolicy } from './private-scope.js';
import { isAllowedScheme, isBlockedHost, isBlockedIpAddress, isIpLiteral } from './ssrf.js';
import { USER_AGENT, buildProbeUserAgent } from './ua.js';
import { attachFinalResponseSnapshot, captureFinalResponseSnapshot } from './final-response-snapshot.js';

export { getFinalResponseSnapshot } from './final-response-snapshot.js';
export type { FinalResponseSnapshot } from './final-response-snapshot.js';

/**
 * Per-request overrides carried on the fetch init. `timeoutMs` raises the
 * per-attempt deadline for slow upstreams (PageSpeed runs full Lighthouse —
 * minutes, not the 10s default); unknown fields are stripped before the
 * transport call, so fakes and narrow transports keep working untouched.
 */
export interface FetchCallInit extends RequestInit {
  timeoutMs?: number;
  /**
   * Stage 1 probe seam: when present and a valid probe token, every
   * attempt/hop of this call carries `buildProbeUserAgent(token)` instead of
   * the fixed UA. Invalid tokens throw `ConfigError` before any network.
   * Survives retries and redirect hops (a plain init field, like
   * `timeoutMs`); stripped before the transport call.
   */
  probeToken?: string;
  /**
   * Stage 2 observation seam: when `true`, this call makes a single attempt
   * — 429/5xx responses are returned as-is (no retry, no throw) and network
   * errors/timeouts surface classified after one attempt. Redirects are
   * still followed and SSRF-checked. Default `false`: retry-then-throw.
   */
  observeStatus?: boolean;
  /**
   * F58: when `false`, a 3xx response is returned unfollowed from the first
   * hop (Location exposed; no redirect target is requested). SSRF/scheme
   * validation of the requested URL still runs before transport and default
   * `true` behaviour is unchanged. Stripped before the transport call.
   */
  followRedirects?: boolean;
}

export interface Fetcher {
  fetch(url: URL, init?: FetchCallInit): Promise<Response>;
}

/** Narrow transport seam — the fetcher always calls it with a parsed URL. */
export type FetchTransport = (url: URL, init?: RequestInit) => Promise<Response>;

export interface FetcherOptions {
  /** Per-attempt timeout (R3 default 10 000). */
  timeoutMs?: number;
  /** Retry budget on top of the first attempt (R3 default 2). */
  maxRetries?: number;
  /** Exponential backoff base, factor 2, full jitter (BA-4 default 500). */
  baseBackoffMs?: number;
  /** Redirect hop cap (R3 default 5). */
  maxRedirects?: number;
  /** Provider/label name carried on every typed error (I17). */
  label?: string;
  /** Transport seam (default: globalThis.fetch). */
  delegate?: FetchTransport;
  /** Hostname → resolved IPs; ANY blocked IP refuses the request pre-connect (Node: node:dns). */
  resolve?: (host: string) => Promise<string[]>;
  /** Scoped private-target opt-in (E1.1): may relax the host + resolved-IP blocklist
   *  checks for hosts it permits (it owns the seed-origin check). Undefined = strict. */
  allowPrivate?: SsrfPolicy;
  /** Sleep seam (default: setTimeout; fake timers / recorders in tests). */
  sleep?: (ms: number) => Promise<void>;
  /** RNG seam for full jitter (default: Math.random; seeded in tests). */
  rng?: () => number;
  /** Clock seam, ms since epoch — used for HTTP-date Retry-After (default: Date.now). */
  now?: () => number;
}

/** Retry-After values above this surface as RetryAfterCapError instead of blocking (BA-4). */
export const RETRY_AFTER_CAP_MS = 30_000;

const DEFAULTS = {
  timeoutMs: 10_000,
  maxRetries: 2,
  baseBackoffMs: 500,
  maxRedirects: 5,
} as const;

const isRedirectStatus = (status: number): boolean =>
  status === 301 || status === 302 || status === 303 || status === 307 || status === 308;

const isRetryableStatus = (status: number): boolean =>
  status === 429 || (status >= 500 && status <= 599);

const defaultSleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Per-call fields the fetcher consumes itself; stripped before the transport
 * call so fakes and narrow transports never see them. Later stages add
 * field names here only.
 */
const stripCallFields = (init: FetchCallInit): RequestInit => {
  const { timeoutMs: _perCallTimeout, probeToken: _probeToken, observeStatus: _observeStatus, followRedirects: _followRedirects, ...transportInit } = init;
  void _perCallTimeout;
  void _probeToken;
  void _observeStatus;
  void _followRedirects;
  return transportInit;
};

export const createFetcher = (opts: FetcherOptions = {}): Fetcher => {
  const {
    timeoutMs = DEFAULTS.timeoutMs,
    maxRetries = DEFAULTS.maxRetries,
    baseBackoffMs = DEFAULTS.baseBackoffMs,
    maxRedirects = DEFAULTS.maxRedirects,
    label,
    delegate = (url, init) => globalThis.fetch(url, init),
    resolve,
    allowPrivate,
    sleep = defaultSleep,
    rng = Math.random,
    now = Date.now,
  } = opts;

  /** Scheme + blocklist + (when wired) resolved-IP validation for one hop.
   *  The optional `allowPrivate` policy may ONLY relax the two blocklist
   *  checks — and only for hosts/IPs it explicitly permits (the scoped
   *  private-target policy does its own origin checking, E1.1). Scheme,
   *  resolution-failure refusal, and everything else stay strict. */
  const assertHopAllowed = async (url: URL, isRedirectHop: boolean): Promise<void> => {
    if (!isAllowedScheme(url.protocol)) {
      throw isRedirectHop
        ? new RedirectError('scheme', `redirect to non-http(s) target ${url.href}`, label)
        : new UnsupportedSchemeError(url.protocol, url.href, label);
    }
    if (isBlockedHost(url.hostname) && !(allowPrivate?.allowHost(url) ?? false)) {
      throw new SsrfBlockedError(url.href, label);
    }
    if (resolve !== undefined && !isIpLiteral(url.hostname)) {
      let ips: string[];
      try {
        ips = await resolve(url.hostname);
      } catch {
        throw new SsrfBlockedError(url.href, label); // resolution failure → refuse (conservative)
      }
      if (ips.some((ip) => isBlockedIpAddress(ip) && !(allowPrivate?.allowIp(url, ip) ?? false))) {
        throw new SsrfBlockedError(url.href, label);
      }
    }
  };

  /** One transport call: UA applied, deadline + caller-abort raced, typed classification. */
  const attemptOnce = async (
    url: URL,
    method: string,
    init: RequestInit,
    signal: AbortSignal | undefined,
    attemptTimeoutMs: number,
  ): Promise<Response> => {
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new TimeoutError(url.href, attemptTimeoutMs, label));
      }, attemptTimeoutMs);
    });

    let abortPromise: Promise<never> | undefined;
    if (signal !== undefined) {
      abortPromise = new Promise<never>((_, reject) => {
        onAbort = () => {
          controller.abort(signal.reason);
          reject(new AbortedError(label));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }

    const headers = new Headers(init.headers);
    // Fixed by default (SC-12); the per-call probe suffix is the only
    // exception, and it wins only via the builder (validated in `fetch()`).
    const probeToken = (init as FetchCallInit).probeToken;
    headers.set('user-agent', probeToken === undefined ? USER_AGENT : buildProbeUserAgent(probeToken));
    const transportInit = stripCallFields(init as FetchCallInit);
    const composedInit: RequestInit = {
      ...transportInit,
      method,
      headers,
      signal: controller.signal,
      ...((init as FetchCallInit).followRedirects === false ? { redirect: 'manual' as const } : {}),
    };

    try {
      const racers: Promise<Response | never>[] = [delegate(url, composedInit), timeoutPromise];
      if (abortPromise !== undefined) racers.push(abortPromise);
      return await Promise.race(racers);
    } catch (e) {
      if (e instanceof TimeoutError) throw e;
      if (signal?.aborted) throw new AbortedError(label);
      if (timedOut) throw new TimeoutError(url.href, attemptTimeoutMs, label);
      throw e; // raw transport error — classified by the retry loop
    } finally {
      clearTimeout(timer);
      if (signal !== undefined && onAbort !== undefined) signal.removeEventListener('abort', onAbort);
    }
  };

  /** Delay before the next attempt: Retry-After when present, else full-jitter backoff. */
  const computeRetryDelayMs = (res: Response, attempt: number): number => {
    const retryAfter = res.headers.get('retry-after');
    if (retryAfter !== null) {
      const seconds = Number.parseInt(retryAfter, 10);
      if (Number.isInteger(seconds) && /^[+-]?\d+$/.test(retryAfter.trim())) {
        const ms = seconds * 1000;
        if (ms > RETRY_AFTER_CAP_MS) throw new RetryAfterCapError(ms, RETRY_AFTER_CAP_MS, label);
        return Math.max(0, ms);
      }
      const dateMs = Date.parse(retryAfter);
      if (!Number.isNaN(dateMs)) {
        const ms = dateMs - now();
        if (ms > RETRY_AFTER_CAP_MS) throw new RetryAfterCapError(ms, RETRY_AFTER_CAP_MS, label);
        return Math.max(0, ms);
      }
      // invalid header → fall through to backoff
    }
    return rng() * baseBackoffMs * 2 ** attempt; // full jitter: uniform [0, base × 2^attempt]
  };

  const attemptWithRetries = async (
    url: URL,
    method: string,
    init: RequestInit,
    signal: AbortSignal | undefined,
    attemptTimeoutMs: number,
  ): Promise<Response> => {
    const retryableMethod = method === 'GET' || method === 'HEAD';
    // Stage 2: explicit per-call opt-in to observe responses intact —
    // a single attempt, no retry, no throw on retryable statuses.
    const observe = (init as FetchCallInit).observeStatus === true;
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new AbortedError(label);
      let outcome: Response | Error;
      try {
        outcome = await attemptOnce(url, method, init, signal, attemptTimeoutMs);
      } catch (e) {
        outcome = e instanceof Error ? e : new Error(String(e));
      }

      if (outcome instanceof Response) {
        if (!isRetryableStatus(outcome.status) || !retryableMethod || observe) return outcome;
        if (attempt >= maxRetries) {
          const err = new RetryExhaustedError(
            `${label ?? 'request'} to ${url.href} still failing with status ${outcome.status} after ${attempt + 1} attempts`,
            { attempts: attempt + 1, status: outcome.status, label },
          );
          // #58 review2: additive non-enumerable snapshot for challenge detection.
          const snapshot = await captureFinalResponseSnapshot(outcome);
          if (snapshot !== undefined) attachFinalResponseSnapshot(err, snapshot);
          throw err;
        }
        let delay: number;
        try {
          delay = computeRetryDelayMs(outcome, attempt);
        } catch (e) {
          if (e instanceof RetryAfterCapError) {
            const snapshot = await captureFinalResponseSnapshot(outcome);
            if (snapshot !== undefined) attachFinalResponseSnapshot(e, snapshot);
          }
          throw e;
        }
        await sleep(delay);
        continue;
      }

      // Error-class failure. Caller aborts fail fast regardless of budget.
      if (outcome instanceof AbortedError) throw outcome;
      if (observe) throw outcome; // single attempt: surface the classified error (mirrors the zero-budget path)
      if (attempt >= maxRetries) {
        if (maxRetries === 0) throw outcome; // zero-budget: surface the classified error (e.g. TimeoutError)
        throw new RetryExhaustedError(
          `${label ?? 'request'} to ${url.href} failed after ${attempt + 1} attempts: ${outcome.message}`,
          { attempts: attempt + 1, label, cause: outcome },
        );
      }
      await sleep(computeBackoffMs(attempt));
    }
  };

  const computeBackoffMs = (attempt: number): number => rng() * baseBackoffMs * 2 ** attempt;

  // Headers that may cross origins on a redirect hop (CORS-safelisted request
  // headers; user-agent is re-stamped per attempt and not part of init).
  // Anything else — credentials like `authorization`, provider keys like
  // `x-goog-api-key`, cookies — is dropped when a redirect leaves the origin
  // (red-team round 1): native fetch would strip them via CORS; this manual
  // loop re-sent init verbatim, leaking BYOK keys to redirect targets.
  const CROSS_ORIGIN_SAFE_HEADERS = new Set(['accept', 'accept-language', 'content-language', 'content-type', 'range']);

  const stripToCrossOriginSafe = (src: RequestInit): RequestInit => {
    const headers = new Headers(src.headers);
    for (const name of [...headers.keys()]) {
      if (!CROSS_ORIGIN_SAFE_HEADERS.has(name.toLowerCase())) headers.delete(name);
    }
    return { ...src, headers };
  };

  const fetchWithRedirects = async (
    url: URL,
    init: RequestInit,
    signal: AbortSignal | undefined,
    attemptTimeoutMs: number,
  ): Promise<Response> => {
    let current = url;
    let method = (init.method ?? 'GET').toUpperCase();
    let body = init.body;
    let hopInit = init;
    const seen = new Set<string>([url.href]);

    for (let hop = 0; ; hop++) {
      await assertHopAllowed(current, hop > 0); // scheme + SSRF re-validated EVERY hop (I12)

      const perHopInit: RequestInit = body === undefined ? { ...hopInit, body: undefined } : { ...hopInit, body };
      const res = await attemptWithRetries(current, method, perHopInit, signal, attemptTimeoutMs);

      if (!isRedirectStatus(res.status)) return res;
      if ((init as FetchCallInit).followRedirects === false) return res;
      const location = res.headers.get('location');
      if (location === null) return res; // 3xx without Location: treated as final

      if (hop >= maxRedirects) {
        throw new RedirectError(
          'hop-cap',
          `redirect chain exceeded ${maxRedirects} hops at ${current.href}`,
          label,
        );
      }
      // A malformed Location lets URL's TypeError propagate — not part of the locked reason vocabulary.
      const next = new URL(location, current);
      if (seen.has(next.href)) {
        throw new RedirectError('loop', `redirect loop: ${next.href} was already visited`, label);
      }
      seen.add(next.href);

      if (res.status === 301 || res.status === 302 || res.status === 303) {
        if (method !== 'GET' && method !== 'HEAD') {
          method = 'GET'; // standard downgrade; body dropped
          body = undefined;
        }
      }
      if (next.origin !== current.origin) hopInit = stripToCrossOriginSafe(hopInit);
      current = next;
    }
  };

  return {
    async fetch(url: URL, init: FetchCallInit = {}): Promise<Response> {
      const signal = init.signal ?? undefined;
      if (signal?.aborted) throw new AbortedError(label);
      // Probe token validated before any network (throws ConfigError);
      // `attemptOnce` re-derives the same builder output per attempt, so the
      // retry/redirect loops stay untouched.
      if (init.probeToken !== undefined) buildProbeUserAgent(init.probeToken);
      // Per-call deadline override (positive finite only — anything else
      // falls back to the constructed default); it survives redirect hops.
      const override = (init as FetchCallInit).timeoutMs;
      const attemptTimeoutMs = typeof override === 'number' && Number.isFinite(override) && override > 0 ? override : timeoutMs;
      return fetchWithRedirects(url, init, signal, attemptTimeoutMs);
    },
  };
};
