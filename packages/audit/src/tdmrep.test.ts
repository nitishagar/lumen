/**
 * #56 T-cases: TDMRep fetch outcomes (FakeFetcher), the location matcher,
 * and the file < header < meta combiner.
 */
import { describe, expect, it } from 'vitest';
import { RateLimiter } from './crawl/rate-limiter.js';
import { FakeFetcher } from './testing/fake-fetcher.js';
import type { FakeRoute } from './testing/fake-fetcher.js';
import { makeTestDeps } from './testing/deps.js';
import { effectiveTdmReservation, fetchTdmrep, parseTdmrep, tdmrepFor } from './tdmrep.js';

const ORIGIN = 'https://example.com';
const TDM_URL = `${ORIGIN}/.well-known/tdmrep.json`;

const fetchWith = (route?: FakeRoute) => {
  const routes: Record<string, FakeRoute> = route === undefined ? {} : { [TDM_URL]: route };
  const deps = makeTestDeps(new FakeFetcher(routes));
  return fetchTdmrep(new URL(ORIGIN), deps, new RateLimiter(deps, 0), undefined);
};

describe('fetchTdmrep (#56 T-cases)', () => {
  it('T1: 404 → absent', async () => {
    await expect(fetchWith()).resolves.toEqual({ outcome: 'absent' });
  });

  it('T2: reservation 1 with a policy URL parses', async () => {
    const ev = await fetchWith({
      status: 200,
      contentType: 'application/json',
      body: '[{"location":"/*","tdm-reservation":1,"tdm-policy":"https://example.com/policy.json"}]',
    });
    expect(ev.outcome).toBe('ok');
    expect(ev.entries).toEqual([
      { location: '/*', reservation: 1, policy: 'https://example.com/policy.json' },
    ]);
    expect(tdmrepFor(ev.entries!, '/')?.reservation).toBe(1);
  });

  it('T3: first location match wins', async () => {
    const ev = await fetchWith({
      status: 200,
      contentType: 'application/json',
      body: '[{"location":"/blog/*","tdm-reservation":0},{"location":"/*","tdm-reservation":1}]',
    });
    expect(ev.outcome).toBe('ok');
    expect(tdmrepFor(ev.entries!, '/')?.reservation).toBe(1);
    expect(tdmrepFor(ev.entries!, '/blog/x')?.reservation).toBe(0);
    expect(tdmrepFor(ev.entries!, '/blog/x')?.location).toBe('/blog/*');
  });

  it('T4: cut-off JSON → malformed, no crash', async () => {
    await expect(fetchWith({ status: 200, contentType: 'application/json', body: '[{"location":' })).resolves.toEqual({
      outcome: 'malformed',
    });
    await expect(fetchWith({ status: 200, contentType: 'application/json', body: '{"not":"an array"}' })).resolves.toEqual({
      outcome: 'malformed',
    });
  });

  it('T5: non-0/1 reservation is an entry error; reservation unset', () => {
    const parsed = parseTdmrep('[{"location":"/*","tdm-reservation":"yes"}]');
    expect(parsed.outcome).toBe('ok');
    expect(parsed.entries![0]!.reservation).toBe('unset');
    expect(parsed.entries![0]!.error).toMatch(/not 0\/1/);
  });

  it('T6: redirect → fetch_failed, same as llms.txt', async () => {
    await expect(fetchWith({ status: 301, headers: { location: '/elsewhere.json' } })).resolves.toEqual({
      outcome: 'fetch_failed',
    });
    await expect(fetchWith({ status: 500, body: 'boom' })).resolves.toEqual({ outcome: 'fetch_failed' });
  });

  it('T7: oversized body → fetch_failed, same as llms.txt', async () => {
    await expect(
      fetchWith({ status: 200, contentType: 'application/json', body: '[]', contentLength: 3_000_000 }),
    ).resolves.toEqual({ outcome: 'fetch_failed' });
  });

  it('T8: meta beats header beats file', () => {
    expect(effectiveTdmReservation(0, 1, 0)).toBe(0);
    expect(effectiveTdmReservation(1, 0, undefined)).toBe(0);
    expect(effectiveTdmReservation(1, undefined, undefined)).toBe(1);
    expect(effectiveTdmReservation('unset', 'invalid', undefined)).toBeUndefined();
    expect(effectiveTdmReservation(undefined, undefined, undefined)).toBeUndefined();
  });
});
