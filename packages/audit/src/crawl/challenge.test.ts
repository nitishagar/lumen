import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { CHALLENGE_MARKERS_VERSION, detectChallenge } from './challenge.js';

const fixture = (name: string): string =>
  readFileSync(new URL(`../testing/fixtures/challenge/${name}`, import.meta.url), 'utf8');

interface FixtureMeta {
  status: number;
  headers: Record<string, string>;
  expected: { vendor: string; marker: string };
}

const CASES = [
  'cloudflare-just-a-moment',
  'cloudflare-turnstile',
  'cloudflare-platform',
  'akamai-denied',
  'perimeterx-captcha',
  'datadome-block',
  'human-block',
  'hcaptcha-403',
  'recaptcha-503',
  'challenge-200',
] as const;

describe('detectChallenge (stage 2 phase 2: I7)', () => {
  it.each(CASES)('fixture %s classifies to its vendor', (name) => {
    const meta = JSON.parse(fixture(`${name}.json`)) as FixtureMeta;
    const got = detectChallenge({
      status: meta.status,
      headers: new Headers(meta.headers),
      bodyPrefix: fixture(`${name}.html`),
    });
    expect(got).toMatchObject(meta.expected);
    expect(got?.confidence === 'high' || got?.confidence === 'medium').toBe(true);
  });

  it('markers table is versioned', () => {
    expect(CHALLENGE_MARKERS_VERSION).toBe('2026-12-14');
  });

  it('false positive guard: a normal 403 JSON body is not a challenge', () => {
    expect(
      detectChallenge({ status: 403, headers: new Headers(), bodyPrefix: '{"error":"forbidden","code":403}' }),
    ).toBeNull();
  });

  it('false positive guard: prose merely mentioning captcha is not a challenge', () => {
    const body =
      '<!DOCTYPE html><html><head><title>Why captchas annoy users</title></head>' +
      '<body><article>We discuss captcha usability and why sites add a captcha to forms.</article></body></html>';
    expect(detectChallenge({ status: 200, headers: new Headers(), bodyPrefix: body })).toBeNull();
  });

  it('false positive guard: a 200 page embedding captcha widgets is not a challenge', () => {
    const body =
      '<!DOCTYPE html><html><head><title>Contact us</title></head><body>' +
      '<script src="https://js.hcaptcha.com/1/api.js"></script>' +
      '<script src="https://www.google.com/recaptcha/api.js"></script></body></html>';
    // Widget hosts only count on non-OK statuses; a normal 200 form page is benign.
    expect(detectChallenge({ status: 200, headers: new Headers(), bodyPrefix: body })).toBeNull();
  });

  it('false positive guard: a plain 200 article is not a challenge', () => {
    expect(
      detectChallenge({ status: 200, headers: new Headers(), bodyPrefix: '<html><body><p>Hello world.</p></body></html>' }),
    ).toBeNull();
  });

  it('body input past the 64 KB cap is invisible to the detector', () => {
    const pad = 'x'.repeat(70_000);
    expect(
      detectChallenge({ status: 403, headers: new Headers(), bodyPrefix: `${pad}<title>Just a moment...</title>` }),
    ).toBeNull();
    expect(
      detectChallenge({ status: 403, headers: new Headers(), bodyPrefix: `<title>Just a moment...</title>${pad}` }),
    ).toMatchObject({ vendor: 'cloudflare' });
  });
});
