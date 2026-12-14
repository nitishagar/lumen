import { describe, expect, it } from 'vitest';
import robotsParserImport from 'robots-parser';
import { createFetcher } from './fetcher.js';
import type { FetchTransport } from './fetcher.js';
import { loadRobots, robotsMatrixDetailed, SHARED_TRAINING_TOKEN } from './robots.js';
import type { RobotsMatrixDetailedRow, RobotsMatrixToken } from './robots.js';
import { USER_AGENT } from './ua.js';

/** A fetcher whose transport serves a fixed robots response (or throws), recording requests. */
const robotsFetcher = (res: () => Response | Promise<Response>) => {
  const requests: { url: string; userAgent: string | null }[] = [];
  const delegate: FetchTransport = async (url: URL, init?: RequestInit) => {
    requests.push({ url: url.href, userAgent: new Headers(init?.headers).get('user-agent') });
    return res();
  };
  return { fetcher: createFetcher({ delegate, sleep: async () => {} }), requests };
};

const site = new URL('https://example.com/');

describe('robots.txt policy matrix (SC-14 / BA-9)', () => {
  it('2xx → body parsed: allow/deny enforced, crawlDelay + sitemaps surfaced', async () => {
    const { fetcher } = robotsFetcher(() =>
      new Response(
        [
          'User-agent: *',
          'Disallow: /private/',
          'Crawl-delay: 7',
          'Sitemap: https://example.com/sitemap.xml',
          'Sitemap: https://s3.example.com/other.xml',
        ].join('\n'),
        { status: 200 },
      ),
    );
    const policy = await loadRobots(fetcher, site);
    expect(policy.isAllowed(new URL('https://example.com/'))).toBe(true);
    expect(policy.isAllowed(new URL('https://example.com/private/x'))).toBe(false);
    expect(policy.crawlDelay).toBe(7); // seconds per RFC 9309
    expect(policy.sitemaps).toEqual([
      new URL('https://example.com/sitemap.xml'),
      new URL('https://s3.example.com/other.xml'),
    ]);
  });

  it('a group matching the lumen UA token wins over the * group', async () => {
    const { fetcher } = robotsFetcher(() =>
      new Response(
        ['User-agent: lumen', 'Disallow: /only-lumen/', 'User-agent: *', 'Disallow: /everyone/'].join('\n'),
        { status: 200 },
      ),
    );
    const policy = await loadRobots(fetcher, site);
    expect(policy.isAllowed(new URL('https://example.com/only-lumen/x'))).toBe(false);
    expect(policy.isAllowed(new URL('https://example.com/everyone/x'))).toBe(true); // * group not applied
  });

  it('4xx (incl. 404) → allow-all, no sitemaps, no crawl delay', async () => {
    for (const status of [404, 410]) {
      const { fetcher } = robotsFetcher(() => new Response('gone', { status }));
      const policy = await loadRobots(fetcher, site);
      expect(policy.isAllowed(new URL('https://example.com/anything')), String(status)).toBe(true);
      expect(policy.sitemaps).toEqual([]);
      expect(policy.crawlDelay).toBeUndefined();
    }
  });

  it('429 and 5xx → disallow-all (conservative, I4)', async () => {
    for (const status of [429, 500, 503]) {
      const { fetcher } = robotsFetcher(() => new Response('nope', { status }));
      const policy = await loadRobots(fetcher, site);
      expect(policy.isAllowed(new URL('https://example.com/')), String(status)).toBe(false);
      expect(policy.sitemaps).toEqual([]);
    }
  });

  it('network failure → disallow-all', async () => {
    const { fetcher } = robotsFetcher(() => Promise.reject(new TypeError('fetch failed')));
    const policy = await loadRobots(fetcher, site);
    expect(policy.isAllowed(new URL('https://example.com/'))).toBe(false);
  });

  it('unparseable body → allow-all (documented, Google-compatible)', async () => {
    const { fetcher } = robotsFetcher(() => new Response('\x00\x01 {{{ garbage \x7f', { status: 200 }));
    const policy = await loadRobots(fetcher, site);
    expect(policy.isAllowed(new URL('https://example.com/anything'))).toBe(true);
    expect(policy.sitemaps).toEqual([]);
  });

  it('relative Sitemap: directives resolve against the robots URL; unconstructable ones are dropped, never thrown', async () => {
    // Relative Sitemap: values are common in the wild; a throw here would
    // reject the entire audit run (red-team round 1). Values that cannot
    // form a URL even against the robots URL are dropped.
    const { fetcher } = robotsFetcher(() =>
      new Response(
        ['User-agent: *', 'Disallow:', 'Sitemap: /sitemap.xml', 'Sitemap: http://exa mple.com/x', 'Sitemap: https://cdn.example.com/s.x.xml'].join('\n'),
        { status: 200 },
      ),
    );
    const policy = await loadRobots(fetcher, site);
    expect(policy.sitemaps).toEqual([
      new URL('https://example.com/sitemap.xml'),
      new URL('https://cdn.example.com/s.x.xml'),
    ]);
  });

  it('a path with no matching group is allowed (undefined → true)', async () => {
    const { fetcher } = robotsFetcher(() =>
      new Response(['User-agent: otherbot', 'Disallow: /'].join('\n'), { status: 200 }),
    );
    const policy = await loadRobots(fetcher, site);
    expect(policy.isAllowed(new URL('https://example.com/anything'))).toBe(true);
  });
});

describe('robots request plumbing (I4)', () => {
  it('robots.txt is fetched from the site root through the guarded fetcher with the lumen UA', async () => {
    const { fetcher, requests } = robotsFetcher(() => new Response('', { status: 200 }));
    await loadRobots(fetcher, new URL('https://example.com/deep/path?q=1'));
    expect(requests.map((r) => r.url)).toEqual(['https://example.com/robots.txt']);
    expect(requests[0]?.userAgent).toBe(USER_AGENT); // SC-12 applies to robots too
  });

  it('an SSRF-blocked robots target degrades to disallow-all (fetch failure matrix)', async () => {
    const fetcher = createFetcher({ label: 'robots' });
    const policy = await loadRobots(fetcher, new URL('http://127.0.0.1:8080/'));
    expect(policy.isAllowed(new URL('http://127.0.0.1:8080/x'))).toBe(false);
  });
});

describe('robotsMatrixDetailed (#55 U-cases)', () => {
  const URL = 'https://example.com/';
  const toks = (...tokens: string[]): RobotsMatrixToken[] => tokens.map((token) => ({ token }));
  const APPLEBOT: RobotsMatrixToken = { token: 'Applebot', fallbackTo: ['Googlebot'] };
  const byToken = (rows: readonly RobotsMatrixDetailedRow[]): Map<string, RobotsMatrixDetailedRow> =>
    new Map(rows.map((r) => [r.token, r]));

  it('U1: absent robots (null body) — every token allowed/none, shared preference unset', () => {
    const rows = byToken(robotsMatrixDetailed(null, URL, [...toks('GPTBot', 'OAI-SearchBot'), { token: SHARED_TRAINING_TOKEN }]));
    expect(rows.get('GPTBot')).toEqual({ token: 'GPTBot', allowed: true, matchedGroup: 'none' });
    expect(rows.get('OAI-SearchBot')).toEqual({ token: 'OAI-SearchBot', allowed: true, matchedGroup: 'none' });
    expect(rows.get(SHARED_TRAINING_TOKEN)).toEqual({ token: SHARED_TRAINING_TOKEN, allowed: true, matchedGroup: 'none', preference: 'unset' });
  });

  it('U2: star-only disallow — GPTBot blocked via star (line 2); the shared signal stays unset (I2)', () => {
    const body = 'User-agent: *\nDisallow: /';
    const rows = byToken(robotsMatrixDetailed(body, URL, [...toks('GPTBot'), { token: SHARED_TRAINING_TOKEN }]));
    expect(rows.get('GPTBot')).toEqual({ token: 'GPTBot', allowed: false, matchedGroup: 'star', line: 2 });
    // The `*` group must not apply to the shared signal even though the library would apply it (U14).
    expect(rows.get(SHARED_TRAINING_TOKEN)).toEqual({ token: SHARED_TRAINING_TOKEN, allowed: true, matchedGroup: 'none', preference: 'unset' });
  });

  it('U3: own group decides; an unrelated token is allowed via none', () => {
    const body = 'User-agent: GPTBot\nDisallow: /';
    const rows = byToken(robotsMatrixDetailed(body, URL, toks('GPTBot', 'OAI-SearchBot')));
    expect(rows.get('GPTBot')).toEqual({ token: 'GPTBot', allowed: false, matchedGroup: 'own', line: 2 });
    expect(rows.get('OAI-SearchBot')).toEqual({ token: 'OAI-SearchBot', allowed: true, matchedGroup: 'none' });
  });

  it('U4: shared own group — oppose at / (line 2), support at /blog/post (line 3)', () => {
    const body = 'User-agent: __usage_ai-training\nDisallow: /\nAllow: /blog/';
    const entries = [{ token: SHARED_TRAINING_TOKEN }];
    expect(robotsMatrixDetailed(body, URL, entries)).toEqual([
      { token: SHARED_TRAINING_TOKEN, allowed: false, matchedGroup: 'own', line: 2, preference: 'oppose' },
    ]);
    expect(robotsMatrixDetailed(body, 'https://example.com/blog/post', entries)).toEqual([
      { token: SHARED_TRAINING_TOKEN, allowed: true, matchedGroup: 'own', line: 3, preference: 'support' },
    ]);
  });

  it('U4b: shared own group with no rule matching the path — preference unset, no line', () => {
    const body = 'User-agent: __usage_ai-training\nDisallow: /private';
    expect(robotsMatrixDetailed(body, URL, [{ token: SHARED_TRAINING_TOKEN }])).toEqual([
      { token: SHARED_TRAINING_TOKEN, allowed: true, matchedGroup: 'own', preference: 'unset' },
    ]);
  });

  it('U5: vendor own group takes priority — ClaudeBot blocked/own, shared support with a priority note', () => {
    const body = 'User-agent: __usage_ai-training\nAllow: /\n\nUser-agent: ClaudeBot\nDisallow: /';
    const rows = byToken(robotsMatrixDetailed(body, URL, [toks('ClaudeBot')[0] as RobotsMatrixToken, { token: SHARED_TRAINING_TOKEN }]));
    expect(rows.get('ClaudeBot')).toEqual({ token: 'ClaudeBot', allowed: false, matchedGroup: 'own', line: 5 });
    const shared = rows.get(SHARED_TRAINING_TOKEN);
    expect(shared?.preference).toBe('support');
    expect(shared?.matchedGroup).toBe('own');
    expect(shared?.note ?? '').toContain('ClaudeBot');
    expect(shared?.note ?? '').toContain('takes priority');
  });

  it('U6: Applebot with no own group follows the Googlebot group (fallback), own * ignored', () => {
    const body = 'User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nAllow: /';
    expect(robotsMatrixDetailed(body, URL, [APPLEBOT])).toEqual([
      { token: 'Applebot', allowed: false, matchedGroup: 'fallback:Googlebot', line: 2 },
    ]);
  });

  it('U6b: fallback token without a group falls through to star, then none', () => {
    const starOnly = 'User-agent: *\nDisallow: /';
    expect(robotsMatrixDetailed(starOnly, URL, [APPLEBOT])).toEqual([
      { token: 'Applebot', allowed: false, matchedGroup: 'star', line: 2 },
    ]);
    const unrelated = 'User-agent: SomeUnknownBot\nDisallow: /';
    expect(robotsMatrixDetailed(unrelated, URL, [APPLEBOT])).toEqual([
      { token: 'Applebot', allowed: true, matchedGroup: 'none' },
    ]);
  });

  it('U7: Applebot own group wins over the Googlebot group', () => {
    const body = 'User-agent: Applebot\nAllow: /\n\nUser-agent: Googlebot\nDisallow: /';
    expect(robotsMatrixDetailed(body, URL, [APPLEBOT])).toEqual([
      { token: 'Applebot', allowed: true, matchedGroup: 'own', line: 2 },
    ]);
  });

  it('U8: user-agent match is case-insensitive (directive and token)', () => {
    const body = 'user-agent: gptbot\ndisallow: /';
    expect(robotsMatrixDetailed(body, URL, toks('GPTBot'))).toEqual([
      { token: 'GPTBot', allowed: false, matchedGroup: 'own', line: 2 },
    ]);
  });

  it('U9: one group listing two agents — both own', () => {
    const body = 'User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /';
    const rows = byToken(robotsMatrixDetailed(body, URL, toks('GPTBot', 'ClaudeBot')));
    expect(rows.get('GPTBot')).toEqual({ token: 'GPTBot', allowed: false, matchedGroup: 'own', line: 3 });
    expect(rows.get('ClaudeBot')).toEqual({ token: 'ClaudeBot', allowed: false, matchedGroup: 'own', line: 3 });
  });

  it('U10: equal-length Allow/Disallow tie goes to Allow', () => {
    const body = 'User-agent: *\nDisallow: /a\nAllow: /a';
    expect(robotsMatrixDetailed(body, 'https://example.com/a', toks('GPTBot'))).toEqual([
      { token: 'GPTBot', allowed: true, matchedGroup: 'star', line: 3 },
    ]);
  });

  it('U11: longest match wins (line 3)', () => {
    const body = 'User-agent: *\nDisallow: /\nAllow: /public/';
    expect(robotsMatrixDetailed(body, 'https://example.com/public/x', toks('GPTBot'))).toEqual([
      { token: 'GPTBot', allowed: true, matchedGroup: 'star', line: 3 },
    ]);
  });

  it('U12: CRLF line endings and a leading UTF-8 BOM parse like U2', () => {
    const body = '\uFEFFUser-agent: *\r\nDisallow: /\r\n';
    const rows = byToken(robotsMatrixDetailed(body, URL, toks('GPTBot')));
    expect(rows.get('GPTBot')).toEqual({ token: 'GPTBot', allowed: false, matchedGroup: 'star', line: 2 });
  });

  it('U13: unknown-bot body — no crash; every token allowed via none', () => {
    const body = 'User-agent: SomeUnknownBot\nDisallow: /';
    const entries: RobotsMatrixToken[] = [...toks('GPTBot', 'OAI-SearchBot', 'Applebot', 'CCBot'), APPLEBOT, { token: SHARED_TRAINING_TOKEN }];
    const rows = robotsMatrixDetailed(body, URL, entries);
    expect(rows).toHaveLength(entries.length);
    for (const r of rows) {
      expect(r.allowed, r.token).toBe(true);
      expect(r.matchedGroup, r.token).toBe('none');
      expect(r.line, r.token).toBeUndefined();
    }
    expect(rows.find((r) => r.token === SHARED_TRAINING_TOKEN)?.preference).toBe('unset');
  });

  it('U14: pins robots-parser raw underscore behavior — the library applies * (lumen must not)', () => {
    const parse = robotsParserImport as unknown as (url: string, body: string) => {
      isAllowed(url: string, ua?: string): boolean | undefined;
      getMatchingLineNumber(url: string, ua?: string): number;
    };
    const parsed = parse('https://example.com/robots.txt', 'User-agent: *\nDisallow: /');
    // If a library upgrade changes either answer, I2's no-`*` special case needs revisiting.
    expect(parsed.isAllowed(URL, SHARED_TRAINING_TOKEN)).toBe(false);
    expect(parsed.getMatchingLineNumber(URL, SHARED_TRAINING_TOKEN)).toBe(2);
  });

  it('U15: odd agent lines — scanner matchedGroup agrees with the library answer', () => {
    for (const uaLine of ['User-agent: GPTBot/1.0', 'User-agent:   GPTBot   ', 'User-agent: GPTBot # crawler', 'User-agent:GPTBot']) {
      const rows = robotsMatrixDetailed(`${uaLine}\nDisallow: /`, URL, toks('GPTBot'));
      expect(rows, uaLine).toEqual([{ token: 'GPTBot', allowed: false, matchedGroup: 'own', line: 2 }]);
    }
    // A bare `*` group with no rules: star applies but no line decided.
    expect(robotsMatrixDetailed('User-agent: *', URL, toks('GPTBot'))).toEqual([
      { token: 'GPTBot', allowed: true, matchedGroup: 'star' },
    ]);
  });
});
