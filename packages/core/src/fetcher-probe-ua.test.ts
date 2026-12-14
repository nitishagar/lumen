import { describe, expect, it } from 'vitest';
import { createFetcher } from './fetcher.js';
import type { FetchTransport } from './fetcher.js';
import { ConfigError } from './errors.js';
import { USER_AGENT, buildProbeUserAgent, isProbeToken } from './ua.js';

const uaOf = (init?: RequestInit): string | null => new Headers(init?.headers).get('user-agent');

describe('probe User-Agent seam (stage 1: I1/I2/I11)', () => {
  it('P-ua-retry: a probe call sends the probe UA on every retry attempt (503,503,200)', async () => {
    const uas: (string | null)[] = [];
    let n = 0;
    const delegate: FetchTransport = async (_url: URL, init?: RequestInit) => {
      uas.push(uaOf(init));
      n++;
      return n < 3 ? new Response('busy', { status: 503 }) : new Response('ok');
    };
    const fetcher = createFetcher({ delegate, sleep: async () => {}, rng: () => 0 });
    const res = await fetcher.fetch(new URL('https://example.com/'), { probeToken: 'GPTBot' });
    expect(res.status).toBe(200);
    expect(uas).toEqual([buildProbeUserAgent('GPTBot'), buildProbeUserAgent('GPTBot'), buildProbeUserAgent('GPTBot')]);
  });

  it('P-ua-hop: a probe call keeps the probe UA across a cross-origin redirect hop', async () => {
    const uas: (string | null)[] = [];
    const delegate: FetchTransport = async (url: URL, init?: RequestInit) => {
      uas.push(uaOf(init));
      if (url.hostname === 'a.example') {
        return new Response('', { status: 302, headers: { location: 'https://b.example/landing' } });
      }
      return new Response('ok');
    };
    const fetcher = createFetcher({ delegate });
    const res = await fetcher.fetch(new URL('https://a.example/'), { probeToken: 'Claude-User' });
    expect(res.status).toBe(200);
    expect(uas).toEqual([buildProbeUserAgent('Claude-User'), buildProbeUserAgent('Claude-User')]);
  });

  it.each(['a)b', 'x;y', 'a\r\nHost: evil', '', 'x'.repeat(65), 'a1', '__usage_ai-training'])(
    'P-ua-inject: invalid probe token %q fails before any network',
    async (token) => {
      expect(isProbeToken(token)).toBe(false);
      let calls = 0;
      const delegate: FetchTransport = async () => {
        calls++;
        return new Response('ok');
      };
      const fetcher = createFetcher({ delegate });
      await expect(fetcher.fetch(new URL('https://example.com/'), { probeToken: token })).rejects.toBeInstanceOf(
        ConfigError,
      );
      expect(calls).toBe(0);
    },
  );

  it.each(['GPTBot', 'Claude-User', 'meta-externalagent'])('P-ua-accept: token %q builds a probe UA', async (token) => {
    expect(isProbeToken(token)).toBe(true);
    let captured: string | null = null;
    const delegate: FetchTransport = async (_url: URL, init?: RequestInit) => {
      captured = uaOf(init);
      return new Response('ok');
    };
    const fetcher = createFetcher({ delegate });
    await fetcher.fetch(new URL('https://example.com/'), { probeToken: token });
    expect(captured).toBe(buildProbeUserAgent(token));
    expect(captured).toMatch(/^lumen\/[\d.]+ \(\+https:\/\/github\.com\/nitishagar\/lumen; probe=[A-Za-z_-]+\)$/);
  });

  it('P-ua-no-leak: a default call after a probe call on the same instance sends the plain UA', async () => {
    const uas: (string | null)[] = [];
    const delegate: FetchTransport = async (_url: URL, init?: RequestInit) => {
      uas.push(uaOf(init));
      return new Response('ok');
    };
    const fetcher = createFetcher({ delegate });
    await fetcher.fetch(new URL('https://example.com/probed'), { probeToken: 'GPTBot' });
    await fetcher.fetch(new URL('https://example.com/plain'));
    expect(uas).toEqual([buildProbeUserAgent('GPTBot'), USER_AGENT]);
  });

  it('P-ua-override: a caller user-agent header is still overridden when a valid token is present', async () => {
    let captured: string | null = null;
    const delegate: FetchTransport = async (_url: URL, init?: RequestInit) => {
      captured = uaOf(init);
      return new Response('ok');
    };
    const fetcher = createFetcher({ delegate });
    await fetcher.fetch(new URL('https://example.com/'), {
      headers: { 'user-agent': 'sneaky/1.0' },
      probeToken: 'GPTBot',
    });
    expect(captured).toBe(buildProbeUserAgent('GPTBot'));
  });

  it('P-ua-stripped: probeToken never reaches the transport init', async () => {
    let seen: RequestInit | undefined;
    const delegate: FetchTransport = async (_url: URL, init?: RequestInit) => {
      seen = init;
      return new Response('ok');
    };
    const fetcher = createFetcher({ delegate });
    await fetcher.fetch(new URL('https://example.com/'), { probeToken: 'GPTBot' });
    expect(seen).toBeDefined();
    expect('probeToken' in (seen ?? {})).toBe(false);
  });
});
