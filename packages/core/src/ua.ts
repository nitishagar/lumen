/**
 * Fixed User-Agent (SC-12 / I4, BA-8): honest identification with a contact
 * URL, applied to every request by default; an explicit per-call probe
 * suffix (stage 1: `FetchCallInit.probeToken`, CLI-flag-only in stage 3) is
 * the only exception. Caller `user-agent` headers are still always
 * overridden — the probe suffix wins only via `buildProbeUserAgent`.
 *
 * The version is a literal here (no runtime JSON import — Workers-safe, F6);
 * `fetcher-basics.test.ts` asserts it stays equal to this package's
 * package.json `version` so a release bump cannot silently desync it.
 */
import { ConfigError } from './errors.js';

export const UA_VERSION = '0.0.0';

export const USER_AGENT = `lumen/${UA_VERSION} (+https://github.com/nitishagar/lumen)`;

/**
 * Probe tokens are RFC 9309 product tokens (`ALPHA/-/_`, 1–64 chars — same
 * charset as the #55 agent data test D2): no digits, `;`, `)`, CR/LF or
 * space, so a token can never break out of the UA comment. The shared
 * AI-preference token is not a crawler and is rejected explicitly.
 */
const PROBE_TOKEN_RE = /^[A-Za-z_-]{1,64}$/;

export const isProbeToken = (token: string): boolean =>
  token !== '__usage_ai-training' && PROBE_TOKEN_RE.test(token);

/**
 * The ONLY constructor of a probe User-Agent (stage 1 stop-line): every
 * probe request carries exactly this string. Throws `ConfigError` on an
 * invalid token so misuse fails before any network.
 */
export const buildProbeUserAgent = (token: string): string => {
  if (!isProbeToken(token)) {
    throw new ConfigError([{ path: 'probeToken', message: `"${token}" is not a valid probe token (RFC 9309 product token, 1-64 chars of A-Z a-z _ -)` }]);
  }
  return `lumen/${UA_VERSION} (+https://github.com/nitishagar/lumen; probe=${token})`;
};
