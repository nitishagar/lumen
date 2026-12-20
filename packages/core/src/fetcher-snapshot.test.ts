/**
 * #58 review2: retry-exhausted / Retry-After-cap errors carry an additive,
 * size-capped final-response snapshot (via non-enumerable WeakMap accessor)
 * so the crawler can detect bot challenges on 429/5xx responses without
 * changing retry counts, sleeps, thrown types or error messages.
 */
import { describe, expect, it } from 'vitest';
import { createFetcher, getFinalResponseSnapshot } from './fetcher.js';
import { RetryAfterCapError, RetryExhaustedError } from './errors.js';

const CHALLENGE = '<html><head><title>Just a moment...</title></head><body>SECRET_CHALLENGE_BODY_TOKEN</body></html>';

describe('final-response snapshots on retry errors (#58 review2)', () => {
  it('503 RetryExhaustedError carries status, headers of interest and body prefix; no secret leakage', async () => {
    let calls = 0;
    const delegate = async () => {
      calls += 1;
      return new Response(CHALLENGE, {
        status: 503,
        headers: { 'cf-mitigated': 'challenge', server: 'cloudflare', 'content-type': 'text/html', 'x-secret': 'no' },
      });
    };
    const sleeps: number[] = [];
    const fetcher = createFetcher({
      delegate,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      rng: () => 0,
    });
    const err = await fetcher.fetch(new URL('https://example.com/')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RetryExhaustedError);
    expect(calls).toBe(3); // retry count unchanged
    expect(sleeps).toHaveLength(2);
    const snap = getFinalResponseSnapshot(err);
    expect(snap).toBeDefined();
    expect(snap?.status).toBe(503);
    expect(snap?.headers['cf-mitigated']).toBe('challenge');
    expect(snap?.headers['server']).toBe('cloudflare');
    expect(snap?.headers['x-secret']).toBeUndefined();
    expect(snap?.bodyPrefix).toContain('SECRET_CHALLENGE_BODY_TOKEN');
    // Never in messages or enumerable/JSON forms.
    expect((err as Error).message).not.toContain('SECRET_CHALLENGE_BODY_TOKEN');
    expect(JSON.stringify(err)).not.toContain('SECRET_CHALLENGE_BODY_TOKEN');
    expect(JSON.stringify(err)).not.toContain('cf-mitigated');
  });

  it('429 Retry-After > cap carries the snapshot on RetryAfterCapError with no sleep and one call', async () => {
    let calls = 0;
    const fetcher = createFetcher({
      delegate: async () => {
        calls += 1;
        return new Response(CHALLENGE, {
          status: 429,
          headers: { 'retry-after': '3600', 'cf-mitigated': 'challenge', 'content-type': 'text/html' },
        });
      },
      sleep: async () => {
        throw new Error('must not sleep');
      },
    });
    const err = await fetcher.fetch(new URL('https://example.com/')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RetryAfterCapError);
    expect(calls).toBe(1);
    const snap = getFinalResponseSnapshot(err);
    expect(snap?.status).toBe(429);
    expect(snap?.headers['retry-after']).toBe('3600');
    expect(snap?.bodyPrefix).toContain('Just a moment');
    expect((err as Error).message).not.toContain('SECRET_CHALLENGE_BODY_TOKEN');
    expect(JSON.stringify(err)).not.toContain('SECRET_CHALLENGE_BODY_TOKEN');
  });

  it('snapshot body prefix is size-capped at 64 KiB', async () => {
    const big = `${'a'.repeat(70_000)}TAIL_MARKER`;
    const fetcher = createFetcher({
      delegate: async () => new Response(big, { status: 503, headers: { 'content-type': 'text/html' } }),
      sleep: async () => {},
      rng: () => 0,
      maxRetries: 0,
    });
    const err = await fetcher.fetch(new URL('https://example.com/')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RetryExhaustedError);
    const snap = getFinalResponseSnapshot(err);
    expect(snap?.bodyPrefix.length).toBe(65_536);
    expect(snap?.bodyPrefix).not.toContain('TAIL_MARKER');
  });
});
