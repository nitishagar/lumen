/**
 * Bot-challenge detection (#58 stage 2, I7): pure, versioned classification
 * of (status, headers, body prefix). Total — never throws; regexes run on a
 * capped prefix with linear patterns only. Markers are justified per-vendor
 * in `../testing/fixtures/challenge/README.md`.
 */

export const CHALLENGE_MARKERS_VERSION = '2026-12-14';
export const CHALLENGE_MARKERS_AS_OF = '2026-12-14';

/** Body input past this is invisible to the detector (no unbounded regex input). */
export const CHALLENGE_BODY_CAP = 65_536;

export interface ChallengeDetection {
  vendor: string;
  marker: string;
  confidence: 'high' | 'medium';
}

export interface ChallengeInput {
  status: number;
  headers: Headers;
  bodyPrefix: string;
}

interface MarkerTest {
  vendor: string;
  id: string;
  confidence: 'high' | 'medium';
  /** All specified conditions must match. */
  status?: readonly number[];
  header?: { name: string; value: RegExp };
  body?: readonly RegExp[];
}

/**
 * Order matters: first match wins. Header/title/platform markers are
 * status-agnostic (a JS challenge can arrive as 200); widget-host markers
 * (`hcaptcha.com`, `recaptcha`) are status-gated so normal 200 pages that
 * embed those widgets stay benign.
 */
const MARKERS: readonly MarkerTest[] = [
  {
    vendor: 'cloudflare',
    id: 'cf-mitigated',
    confidence: 'high',
    header: { name: 'cf-mitigated', value: /challenge/i },
  },
  {
    vendor: 'cloudflare',
    id: 'just-a-moment',
    confidence: 'high',
    body: [/<title>\s*Just a moment\.\.\./i],
  },
  {
    vendor: 'cloudflare',
    id: 'turnstile-challenge',
    confidence: 'high',
    body: [/<title>\s*Verify you are human/i, /challenges\.cloudflare\.com/i],
  },
  {
    vendor: 'cloudflare',
    id: 'challenge-platform',
    confidence: 'high',
    body: [/challenge-platform/i],
  },
  {
    vendor: 'perimeterx',
    id: 'px-captcha',
    confidence: 'high',
    body: [/captcha\.px-cdn\.net|px-captcha/i],
  },
  {
    vendor: 'akamai',
    id: 'akamai-block',
    confidence: 'medium',
    status: [403],
    body: [/Access Denied/, /akamai/i],
  },
  {
    vendor: 'datadome',
    id: 'datadome-block',
    confidence: 'medium',
    status: [401, 403, 429],
    body: [/datadome/i],
  },
  {
    vendor: 'human',
    id: 'human-block',
    confidence: 'medium',
    status: [403, 429],
    body: [/humansecurity/i],
  },
  {
    vendor: 'hcaptcha',
    id: 'hcaptcha-page',
    confidence: 'medium',
    status: [403, 429, 503],
    body: [/hcaptcha\.com/i],
  },
  {
    vendor: 'recaptcha',
    id: 'recaptcha-page',
    confidence: 'medium',
    status: [403, 429, 503],
    body: [/recaptcha/i],
  },
];

export const detectChallenge = (input: ChallengeInput): ChallengeDetection | null => {
  const body = input.bodyPrefix.slice(0, CHALLENGE_BODY_CAP);
  for (const m of MARKERS) {
    if (m.status !== undefined && !m.status.includes(input.status)) continue;
    if (m.header !== undefined && !m.header.value.test(input.headers.get(m.header.name) ?? '')) continue;
    if (m.body !== undefined && !m.body.every((re) => re.test(body))) continue;
    return { vendor: m.vendor, marker: m.id, confidence: m.confidence };
  }
  return null;
};
