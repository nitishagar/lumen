import { describe, expect, it } from 'vitest';
import { createFetcher } from './fetcher.js';
import type { FetchTransport } from './fetcher.js';
import { SsrfBlockedError } from './errors.js';

describe('followRedirects additive fetch option', () => {
  it('default behaviour still follows a 302 to the Location target', async () => {
    const seen: string[] = [];
    const delegate: FetchTransport = async (url: URL) => {
      seen.push(url.href);
      if (url.hostname === 'a.example') {
        return new Response('', { status: 302, headers: { location: 'https://b.example/landing' } });
      }
      return new Response('landed', { status: 200 });
    };
    const fetcher = createFetcher({ delegate });
    const res = await fetcher.fetch(new URL('https://a.example/'));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('landed');
    expect(seen).toEqual(['https://a.example/', 'https://b.example/landing']);
  });

  it('followRedirects:false returns the 3xx response unfollowed and records Location', async () => {
    const seen: string[] = [];
    let transportInit: RequestInit | undefined;
    const delegate: FetchTransport = async (url: URL, init?: RequestInit) => {
      seen.push(url.href);
      transportInit = init;
      return new Response('', { status: 301, headers: { location: 'https://b.example/next' } });
    };
    const fetcher = createFetcher({ delegate });
    const res = await fetcher.fetch(new URL('https://a.example/'), { followRedirects: false, probeToken: 'GPTBot', observeStatus: true });
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://b.example/next');
    expect(seen).toEqual(['https://a.example/']); // target never fetched
    expect(transportInit?.redirect).toBe('manual'); // default transport also returns 3xx unfollowed
    expect(transportInit !== undefined && 'followRedirects' in transportInit).toBe(false);
  });

  it('an SSRF-blocked target is still refused before transport even with followRedirects:false', async () => {
    let calls = 0;
    const delegate: FetchTransport = async () => {
      calls += 1;
      return new Response('ok');
    };
    const fetcher = createFetcher({ delegate });
    await expect(
      fetcher.fetch(new URL('http://127.0.0.1/'), { followRedirects: false, observeStatus: true }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(calls).toBe(0);
  });

  it('a Location pointing at a private address is never requested when followRedirects:false', async () => {
    const seen: string[] = [];
    const delegate: FetchTransport = async (url: URL) => {
      seen.push(url.href);
      return new Response('', { status: 302, headers: { location: 'http://127.0.0.1/admin' } });
    };
    const fetcher = createFetcher({ delegate });
    const res = await fetcher.fetch(new URL('https://a.example/'), { followRedirects: false });
    expect(res.status).toBe(302);
    expect(seen).toEqual(['https://a.example/']);
  });
});
