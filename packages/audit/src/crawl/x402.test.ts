import { describe, expect, it } from 'vitest';
import { decodePaymentRequired, parseCrawlerPrice } from './x402.js';

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');
const b64url = (s: string): string =>
  Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const VALID = {
  x402Version: 2,
  accepts: [
    {
      scheme: 'exact',
      network: 'base',
      amount: '10000',
      asset: '0xUSDC',
      payTo: '0xPAYEE',
      maxTimeoutSeconds: 60,
    },
  ],
};

describe('decodePaymentRequired (stage 2 phase 2: I8)', () => {
  it('decodes a valid v2 header (standard base64)', () => {
    const got = decodePaymentRequired(b64(JSON.stringify(VALID)));
    expect(got.ok).toBe(true);
    if (got.ok) {
      expect(got.value.x402Version).toBe(2);
      expect(got.value.accepts).toHaveLength(1);
      expect(got.value.accepts[0]).toMatchObject({ scheme: 'exact', network: 'base' });
    }
  });

  it('decodes url-safe base64 without padding', () => {
    expect(decodePaymentRequired(b64url(JSON.stringify(VALID))).ok).toBe(true);
  });

  it('tolerates extra fields', () => {
    const got = decodePaymentRequired(b64(JSON.stringify({ ...VALID, extra: { nested: [1] } })));
    expect(got.ok).toBe(true);
  });

  it('rejects invalid base64', () => {
    expect(decodePaymentRequired('!!!not-base64!!!')).toEqual({ ok: false, reason: 'invalid_base64' });
  });

  it('rejects non-JSON payloads', () => {
    expect(decodePaymentRequired(b64('just a string'))).toEqual({ ok: false, reason: 'invalid_json' });
  });

  it('rejects the wrong x402 version', () => {
    const got = decodePaymentRequired(b64(JSON.stringify({ ...VALID, x402Version: 1 })));
    expect(got).toEqual({ ok: false, reason: 'wrong_version' });
  });

  it('rejects a missing accepts array', () => {
    const { accepts: _drop, ...rest } = VALID;
    expect(decodePaymentRequired(b64(JSON.stringify(rest)))).toEqual({ ok: false, reason: 'missing_accepts' });
  });

  it('rejects an accepts entry missing a required field', () => {
    const bad = { ...VALID, accepts: [{ scheme: 'exact', network: 'base' }] };
    expect(decodePaymentRequired(b64(JSON.stringify(bad)))).toEqual({ ok: false, reason: 'invalid_accept' });
  });

  it('rejects oversized headers', () => {
    expect(decodePaymentRequired('a'.repeat(9000))).toEqual({ ok: false, reason: 'too_large' });
  });
});

describe('parseCrawlerPrice (stage 2 phase 2: I8)', () => {
  it('parses "USD 0.01"', () => {
    expect(parseCrawlerPrice(new Headers({ 'crawler-price': 'USD 0.01' }))).toEqual({
      currency: 'USD',
      amount: '0.01',
    });
  });

  it('returns null when absent or malformed', () => {
    expect(parseCrawlerPrice(new Headers())).toBeNull();
    expect(parseCrawlerPrice(new Headers({ 'crawler-price': 'free-ish' }))).toBeNull();
    expect(parseCrawlerPrice(new Headers({ 'crawler-price': 'USD' }))).toBeNull();
  });
});
