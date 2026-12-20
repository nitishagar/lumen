/**
 * The single network boundary for every test in this package (I9 — no live
 * network; the plan's `test/helpers/fake-fetcher.ts`, colocated under `src/`
 * per the repo's vitest include convention).
 *
 * The fake models the CORE FETCHER contract, not the raw transport:
 * - it returns FINAL responses (redirects already followed — core's fetcher
 *   iterates hops internally and never surfaces 3xx to callers);
 * - redirect failures surface as core's typed `RedirectError` (`loop`,
 *   `hop-cap`), post-retry 429/5xx as `RetryExhaustedError`, caller aborts as
 *   `AbortedError` — exactly what `@lumen-seo/core`'s fetcher throws;
 * - `finalUrl` simulates undici's `Response.url` after a followed chain.
 *
 * It records every call (URL, wall-time from the injected clock, init) and
 * tracks peak in-flight concurrency for the worker-pool cap test.
 */
import {
  AbortedError,
  attachFinalResponseSnapshot,
  captureFinalResponseSnapshot,
  RedirectError,
  RetryExhaustedError,
} from '@lumen-seo/core';
import type { FetchCallInit, Fetcher } from '@lumen-seo/core';

export interface FakeRoute {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  /** Build the body from encoded chunks (streamed read tests); no Content-Length is derived. */
  chunks?: readonly string[];
  contentType?: string;
  /** Explicit Content-Length override (e.g. oversized pages without a real body). */
  contentLength?: number;
  /** Simulate a followed redirect: `Response.url` reports this final URL. */
  finalUrl?: string;
  /** Simulate a redirect-discipline failure the core fetcher would throw. */
  redirectError?: 'loop' | 'hop-cap';
  /** Fetcher-level failure (network error, exhausted retries, …). */
  throw?: Error;
  /** Resolve only when the test calls `release()` (pending-response tests). */
  defer?: boolean;
  /**
   * Return 429/5xx responses AS-IS instead of throwing `RetryExhaustedError`
   * (core's real fetcher always throws for retryable GET statuses; this opt-in
   * models a non-retrying fetcher so audit's header-driven 429 path is testable).
   */
  passStatus?: boolean;
  /**
   * #59: serve this entry only when the request headers match (every name
   * present with an equal value, both case-insensitive). Entries with
   * `whenHeaders` are tried first (first match wins, repeatable, never
   * consumes the plain sequence); anything else falls through to the plain
   * entries in sequence. A route with ONLY header entries answers 404 to
   * plain requests.
   */
  whenHeaders?: Record<string, string>;
  /**
   * #58 stage 4: serve this entry only when `init.probeToken` equals this
   * token. Same selective semantics as `whenHeaders` (first match wins,
   * repeatable); when both are present, both must match. Models
   * UA-differential origins (the fake does not stamp UA, so token presence
   * is the observable; stage 1's capture-delegate test proves the real UA).
   */
  whenProbe?: string;
}

export interface FakeCall {
  url: string;
  at: number;
  init?: FetchCallInit;
}

const encoder = new TextEncoder();

export class FakeFetcher implements Fetcher {
  private readonly routes: Map<string, readonly FakeRoute[]>;
  private readonly callsByRoute = new Map<string, number>();
  private readonly deferred = new Map<string, ((res: Response) => void)[]>();
  /** #59: once opened by `undefer()`, deferred routes resolve immediately. */
  private gateOpen = false;
  readonly log: FakeCall[] = [];
  inFlight = 0;
  maxInFlight = 0;
  private readonly now: () => number;

  constructor(routes: Record<string, FakeRoute | readonly FakeRoute[]>, now: () => number = () => 0) {
    this.routes = new Map(
      Object.entries(routes).map(([url, route]) => [url, Array.isArray(route) ? route : [route]]),
    );
    this.now = now;
  }

  private routeFor(url: string, init?: FetchCallInit): FakeRoute {
    const seq = this.routes.get(url);
    if (seq === undefined) return { status: 404, body: '' }; // realistic default: not found
    // Selective entries win first (repeatable — no counter advance): #59
    // `whenHeaders`, #58 `whenProbe`; when both are present both must match.
    const selective = seq.filter((r) => r.whenHeaders !== undefined || r.whenProbe !== undefined);
    if (selective.length > 0) {
      const headers = new Headers(init?.headers ?? {});
      const probeToken = init?.probeToken;
      for (const r of selective) {
        const wanted = r.whenHeaders ?? {};
        const headersOk = Object.entries(wanted).every(
          ([name, want]) => (headers.get(name) ?? '').toLowerCase() === want.toLowerCase(),
        );
        const probeOk = r.whenProbe === undefined || probeToken === r.whenProbe;
        if (headersOk && probeOk) return r;
      }
    }
    const plain = seq.filter((r) => r.whenHeaders === undefined && r.whenProbe === undefined);
    if (plain.length === 0) return { status: 404, body: '' };
    const n = this.callsByRoute.get(url) ?? 0;
    this.callsByRoute.set(url, n + 1);
    return plain[Math.min(n, plain.length - 1)]!;
  }

  private buildResponse(route: FakeRoute): Response {
    const status = route.status ?? 200;
    const headers = new Headers(route.headers ?? {});
    const contentType = route.contentType ?? headers.get('content-type') ?? undefined;
    if (contentType !== undefined) headers.set('content-type', contentType);

    let body: ReadableStream<Uint8Array> | string | null = null;
    if (route.chunks !== undefined) {
      const parts = route.chunks.map((c) => encoder.encode(c));
      body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const part of parts) controller.enqueue(part);
          controller.close();
        },
      });
    } else {
      body = route.body ?? '';
      if (route.contentLength !== undefined) {
        headers.set('content-length', String(route.contentLength));
      } else {
        headers.set('content-length', String(encoder.encode(route.body ?? '').length));
      }
    }

    const res = new Response(body, { status, headers });
    if (route.finalUrl !== undefined) {
      Object.defineProperty(res, 'url', { value: route.finalUrl });
    } else {
      Object.defineProperty(res, 'url', { value: '' });
    }
    return res;
  }

  private releaseDeferred(url: string, res: Response): void {
    const waiters = this.deferred.get(url) ?? [];
    this.deferred.set(url, []);
    for (const w of waiters) w(res);
  }

  /** Settle deferred (pending) responses for `url` (or all deferred urls when omitted). */
  release(url?: string): void {
    if (url !== undefined) {
      const route = this.routeFor(url);
      this.releaseDeferred(url, this.buildResponse(route));
      return;
    }
    for (const key of [...this.deferred.keys()]) this.release(key);
  }

  /**
   * Open the deferral gate permanently: pending waiters settle and deferred
   * routes resolve immediately from now on. For tests whose deferral
   * choreography covers the crawl phase only — post-crawl work (e.g. #59
   * markdown probes hitting the same deferred routes) then drains itself.
   */
  undefer(): void {
    this.gateOpen = true;
    this.release();
  }

  async fetch(url: URL, init: FetchCallInit = {}): Promise<Response> {
    this.log.push({ url: url.href, at: this.now(), init });
    const signal = init.signal ?? undefined;
    if (signal?.aborted) throw new AbortedError('audit');

    const route = this.routeFor(url.href, init);

    if (route.defer === true && !this.gateOpen) {
      this.inFlight++;
      this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
      try {
        const res = await new Promise<Response>((resolve, reject) => {
          const waiters = this.deferred.get(url.href) ?? [];
          waiters.push(resolve);
          this.deferred.set(url.href, waiters);
          signal?.addEventListener(
            'abort',
            () => {
              const remaining = (this.deferred.get(url.href) ?? []).filter((w) => w !== resolve);
              this.deferred.set(url.href, remaining);
              reject(new AbortedError('audit'));
            },
            { once: true },
          );
        });
        return res;
      } finally {
        this.inFlight--;
      }
    }

    if (route.throw !== undefined) throw route.throw;
    if (route.redirectError === 'loop') {
      throw new RedirectError('loop', `redirect loop at ${url.href}`, 'audit');
    }
    if (route.redirectError === 'hop-cap') {
      throw new RedirectError('hop-cap', `redirect chain exceeded 5 hops at ${url.href}`, 'audit');
    }

    const res = this.buildResponse(route);
    if (res.status === 429 || res.status >= 500) {
      if (route.passStatus !== true) {
        // core's fetcher throws the post-retry terminal outcome for retryable GET statuses
        const err = new RetryExhaustedError(`request to ${url.href} still failing with status ${res.status}`, {
          attempts: 1,
          status: res.status,
          label: 'audit',
        });
        const snapshot = await captureFinalResponseSnapshot(res);
        if (snapshot !== undefined) attachFinalResponseSnapshot(err, snapshot);
        throw err;
      }
    }
    return res;
  }

  /**
   * Calls whose init carried `redirect: 'manual'` AND that are crawler PAGE
   * fetches. Since the security-review C1 fix, the robots.txt and sitemap
   * legs share the exact same transport contract (manual redirects, per-hop
   * SSRF revalidation) as page fetches — infrastructure is therefore excluded
   * by route kind: `/robots.txt` paths and `application/xml` routes.
   * #59 markdown probes are excluded by header: crawl fetches never send
   * `Accept`, while every probe carries an explicit one.
   */
  pageCalls(): FakeCall[] {
    return this.log.filter((c) => {
      if ((c.init as { redirect?: string } | undefined)?.redirect !== 'manual') return false;
      if (new Headers(c.init?.headers ?? {}).has('accept')) return false; // #59 probe, not a crawl fetch
      const path = new URL(c.url).pathname;
      if (path.endsWith('/robots.txt') || path.endsWith('.xml') || path.endsWith('/llms.txt') || path.endsWith('/tdmrep.json')) return false; // robots + sitemap + llms.txt + tdmrep infrastructure
      const seq = this.routes.get(c.url);
      return seq?.[0]?.contentType !== 'application/xml';
    });
  }

  /**
   * Crawl fetches of `url`. #59 markdown probes (identified by their explicit
   * `Accept` header — crawl fetches never send one) are not counted.
   */
  countFor(url: string): number {
    let n = 0;
    for (const c of this.log) {
      if (c.url !== url) continue;
      if (new Headers(c.init?.headers ?? {}).has('accept')) continue; // #59 probe
      n++;
    }
    return n;
  }
}

/** Helper: a `RetryExhaustedError` carrying a status (core's post-retry terminal outcome). */
export const exhausted = (status: number): RetryExhaustedError =>
  new RetryExhaustedError(`still failing with status ${status}`, { attempts: 3, status, label: 'audit' });
