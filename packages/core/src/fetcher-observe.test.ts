import { describe, expect, it } from 'vitest';
import { createFetcher } from './fetcher.js';
import type { FetchTransport } from './fetcher.js';
import { RetryExhaustedError, TimeoutError } from './errors.js';

describe('observeStatus pass-through (stage 2 phase 1: I6)', () => {
  it('(a) with observeStatus a 429 with Retry-After and body returns once, intact', async () => {
    let calls = 0;
    const delegate: FetchTransport = async () => {
      calls++;
      return new Response('rate limited body', {
        status: 429,
        headers: { 'retry-after': '1', 'cf-mitigated': 'challenge' },
      });
    };
    const fetcher = createFetcher({ delegate, sleep: async () => {} });
    const res = await fetcher.fetch(new URL('https://example.com/'), { observeStatus: true });
    expect(calls).toBe(1);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('1');
    expect(res.headers.get('cf-mitigated')).toBe('challenge');
    await expect(res.text()).resolves.toBe('rate limited body');
  });

  it('(b) with observeStatus a 503 challenge body is readable', async () => {
    const delegate: FetchTransport = async () => new Response('<html>challenge</html>', { status: 503 });
    const fetcher = createFetcher({ delegate, sleep: async () => {} });
    const res = await fetcher.fetch(new URL('https://example.com/'), { observeStatus: true });
    expect(res.status).toBe(503);
    await expect(res.text()).resolves.toBe('<html>challenge</html>');
  });

  it('(c) guard: without the flag the same 429 still retries then throws RetryExhaustedError', async () => {
    let calls = 0;
    const delegate: FetchTransport = async () => {
      calls++;
      return new Response('busy', { status: 429, headers: { 'retry-after': '0' } });
    };
    const fetcher = createFetcher({ delegate, sleep: async () => {}, rng: () => 0 });
    await expect(fetcher.fetch(new URL('https://example.com/'))).rejects.toBeInstanceOf(RetryExhaustedError);
    expect(calls).toBe(3); // 1 + maxRetries 2
  });

  it('(d) with observeStatus a cross-origin redirect is followed and the final response returned as-is', async () => {
    const seen: string[] = [];
    const delegate: FetchTransport = async (url: URL) => {
      seen.push(url.hostname);
      if (url.hostname === 'a.example') {
        return new Response('', { status: 302, headers: { location: 'https://b.example/landing' } });
      }
      return new Response('denied', { status: 503 });
    };
    const fetcher = createFetcher({ delegate, sleep: async () => {} });
    const res = await fetcher.fetch(new URL('https://a.example/'), { observeStatus: true });
    expect(seen).toEqual(['a.example', 'b.example']);
    expect(res.status).toBe(503); // flag survived the hop: returned, not thrown
    await expect(res.text()).resolves.toBe('denied');
  });

  it('(e-observe) with observeStatus a transport timeout is attempted once and surfaces TimeoutError', async () => {
    let calls = 0;
    const delegate: FetchTransport = async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 5000));
      return new Response('too late');
    };
    const fetcher = createFetcher({ delegate, timeoutMs: 20, sleep: async () => {} });
    await expect(fetcher.fetch(new URL('https://example.com/'), { observeStatus: true })).rejects.toBeInstanceOf(
      TimeoutError,
    );
    expect(calls).toBe(1);
  });

  it('(e-guard) without the flag a transport timeout still retries before failing', async () => {
    let calls = 0;
    const delegate: FetchTransport = async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 5000));
      return new Response('too late');
    };
    const fetcher = createFetcher({ delegate, timeoutMs: 20, sleep: async () => {}, rng: () => 0 });
    await expect(fetcher.fetch(new URL('https://example.com/'))).rejects.toBeInstanceOf(RetryExhaustedError);
    expect(calls).toBe(3);
  });

  it('observeStatus never reaches the transport init', async () => {
    let seen: RequestInit | undefined;
    const delegate: FetchTransport = async (_url: URL, init?: RequestInit) => {
      seen = init;
      return new Response('limited', { status: 429 });
    };
    const fetcher = createFetcher({ delegate, sleep: async () => {} });
    await fetcher.fetch(new URL('https://example.com/'), { observeStatus: true });
    expect('observeStatus' in (seen ?? {})).toBe(false);
  });
});
