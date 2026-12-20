/**
 * #57 E-cases: the evidence fetch (`fetchLlmsTxt`, shared by AGENTS.md and
 * subpath probes) — outcomes, recorded fields, and error classification.
 */
import { AbortedError, RetryAfterCapError, RetryExhaustedError, TimeoutError } from '@lumen-seo/core';
import { describe, expect, it } from 'vitest';
import { RateLimiter } from './crawl/rate-limiter.js';
import { fetchLlmsTxt } from './llms-evidence.js';
import { makeTestDeps } from './testing/deps.js';
import { FakeFetcher } from './testing/fake-fetcher.js';
import type { FakeRoute } from './testing/fake-fetcher.js';

const ORIGIN = 'https://example.com';
const LLMS_URL = `${ORIGIN}/llms.txt`;

const fetchWith = (route?: FakeRoute, path = '/llms.txt') => {
  const deps = makeTestDeps(new FakeFetcher(route === undefined ? {} : { [`${ORIGIN}${path}`]: route }));
  return fetchLlmsTxt(new URL(ORIGIN), deps, new RateLimiter(deps, 0), undefined, path);
};

describe('fetchLlmsTxt (#57 E-cases)', () => {
  it('E-ok: 200 with markdown records body, status, content-type', async () => {
    const ev = await fetchWith({ status: 200, contentType: 'text/markdown', body: '# T\n' });
    expect(ev).toMatchObject({ outcome: 'ok', status: 200, contentType: 'text/markdown', body: '# T\n' });
  });

  it('E-absent: 404/410 → absent with status', async () => {
    await expect(fetchWith()).resolves.toMatchObject({ outcome: 'absent', status: 404 });
    await expect(fetchWith({ status: 410 })).resolves.toMatchObject({ outcome: 'absent', status: 410 });
  });

  it('E-client-error: other 4xx → client_error', async () => {
    await expect(fetchWith({ status: 403 })).resolves.toMatchObject({ outcome: 'client_error', status: 403 });
  });

  it('E-rate-limited: 429 response → rate_limited', async () => {
    await expect(fetchWith({ status: 429, passStatus: true })).resolves.toMatchObject({ outcome: 'rate_limited', status: 429 });
  });

  it('E-server-error: 5xx response → server_error', async () => {
    await expect(fetchWith({ status: 500, passStatus: true })).resolves.toMatchObject({ outcome: 'server_error', status: 500 });
  });

  it('E-redirect: 3xx without Location → redirect with finalUrl', async () => {
    const ev = await fetchWith({ status: 301, finalUrl: `${ORIGIN}/llms.txt`, body: '# T\n' });
    expect(ev).toMatchObject({ outcome: 'redirect', status: 301, finalUrl: `${ORIGIN}/llms.txt` });
    expect(ev.redirectLocation).toBeUndefined();
  });

  it('E-redirect-followed: followed redirect records the redirect target', async () => {
    const ev = await fetchWith({ status: 200, contentType: 'text/markdown', finalUrl: `${ORIGIN}/docs/llms.txt`, body: '# T\n' });
    expect(ev).toMatchObject({
      outcome: 'ok',
      status: 200,
      finalUrl: `${ORIGIN}/docs/llms.txt`,
      redirectLocation: `${ORIGIN}/docs/llms.txt`,
    });
  });

  it('E-redirect-404: a redirect ending in 404 still records the redirect target', async () => {
    const ev = await fetchWith({ status: 404, finalUrl: `${ORIGIN}/docs/llms.txt` });
    expect(ev).toMatchObject({
      outcome: 'absent',
      status: 404,
      finalUrl: `${ORIGIN}/docs/llms.txt`,
      redirectLocation: `${ORIGIN}/docs/llms.txt`,
    });
  });

  it('E-redirect-location: a non-following 3xx Location resolves to an absolute http(s) URL', async () => {
    const ev = await fetchWith({ status: 301, headers: { location: '/docs/llms.txt' }, body: '# T\n' });
    expect(ev).toMatchObject({ outcome: 'redirect', status: 301, redirectLocation: `${ORIGIN}/docs/llms.txt` });
  });

  it('E-redirect-location-non-http: non-http(s) Location is ignored', async () => {
    const ev = await fetchWith({ status: 301, headers: { location: 'javascript:alert(1)' }, body: '# T\n' });
    expect(ev.outcome).toBe('redirect');
    expect(ev.redirectLocation).toBeUndefined();
  });

  it('E-no-redirect: a plain 200 does not set redirectLocation', async () => {
    const ev = await fetchWith({ status: 200, contentType: 'text/markdown', body: '# T\n' });
    expect(ev.redirectLocation).toBeUndefined();
  });

  it('E-oversized: body past 2 MB → oversized with prefix + truncated', async () => {
    const ev = await fetchWith({ status: 200, contentType: 'text/markdown', body: '# T\n', contentLength: 3_000_000 });
    expect(ev.outcome).toBe('oversized');
    expect(ev.truncated).toBe(true);
  });

  it('E-exhausted: thrown RetryExhaustedError keeps its status', async () => {
    const ev = await fetchWith({ throw: new RetryExhaustedError('still 503', { attempts: 3, status: 503, label: 'audit' }) });
    expect(ev).toMatchObject({ outcome: 'server_error', status: 503, error: 'RetryExhaustedError' });
  });

  it('E-exhausted-no-status: thrown error without status → fetch_failed + name', async () => {
    const ev = await fetchWith({ throw: new RetryExhaustedError('no status', { attempts: 3, label: 'audit' }) });
    expect(ev).toMatchObject({ outcome: 'fetch_failed', status: null, error: 'RetryExhaustedError' });
  });

  it('E-cap: RetryAfterCapError → rate_limited + status 429', async () => {
    const ev = await fetchWith({ throw: new RetryAfterCapError(60000, 5000, 'audit') });
    expect(ev).toMatchObject({ outcome: 'rate_limited', status: 429, error: 'RetryAfterCapError' });
  });

  it('E-loop: redirect-loop error → fetch_failed + name', async () => {
    const ev = await fetchWith({ redirectError: 'loop' });
    expect(ev).toMatchObject({ outcome: 'fetch_failed', error: 'RedirectError' });
  });

  it('E-timeout: TimeoutError → fetch_failed + name', async () => {
    const ev = await fetchWith({ throw: new TimeoutError(LLMS_URL, 1000, 'audit') });
    expect(ev).toMatchObject({ outcome: 'fetch_failed', error: 'TimeoutError' });
  });

  it('E-abort: AbortedError → fetch_failed + AbortedError', async () => {
    const ev = await fetchWith({ throw: new AbortedError('audit') });
    expect(ev).toMatchObject({ outcome: 'fetch_failed', error: 'AbortedError' });
  });

  it('E-subpath: custom path is fetched (AGENTS.md, subpath llms.txt)', async () => {
    const ev = await fetchWith({ status: 200, contentType: 'text/markdown', body: '# Agents\n' }, '/docs/llms.txt');
    expect(ev).toMatchObject({ outcome: 'ok', body: '# Agents\n' });
  });
});
