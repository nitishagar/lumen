/**
 * 402 / x402 decoding (#58 stage 2, I8): report-only, never pays. Malformed
 * or oversized input is reported as malformed — these functions never throw.
 */

export interface X402Accept {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
}

export interface X402PaymentRequired {
  x402Version: number;
  accepts: X402Accept[];
}

export type PaymentRequiredReason =
  | 'too_large'
  | 'invalid_base64'
  | 'invalid_json'
  | 'wrong_version'
  | 'missing_accepts'
  | 'invalid_accept';

export type DecodePaymentRequiredResult =
  | { ok: true; value: X402PaymentRequired }
  | { ok: false; reason: PaymentRequiredReason };

const MAX_HEADER_CHARS = 8192;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** Strict base64 (standard or url-safe alphabet): null when not decodable. */
const decodeBase64Strict = (s: string): string | null => {
  const std = s.replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(std) || std.length % 4 === 1) return null;
  const padded = std + '='.repeat((4 - (std.length % 4)) % 4);
  let bytes: Buffer;
  try {
    bytes = Buffer.from(padded, 'base64');
  } catch {
    return null;
  }
  // Round-trip: Buffer skips invalid chars, so re-encode to prove canonical.
  if (bytes.toString('base64') !== padded) return null;
  return bytes.toString('utf8');
};

export const decodePaymentRequired = (headerValue: string): DecodePaymentRequiredResult => {
  if (headerValue.length > MAX_HEADER_CHARS) return { ok: false, reason: 'too_large' };
  const json = decodeBase64Strict(headerValue);
  if (json === null) return { ok: false, reason: 'invalid_base64' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json) as unknown;
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  if (!isRecord(parsed)) return { ok: false, reason: 'invalid_json' };
  if (parsed['x402Version'] !== 2) return { ok: false, reason: 'wrong_version' };
  const accepts = parsed['accepts'];
  if (!Array.isArray(accepts) || accepts.length === 0) return { ok: false, reason: 'missing_accepts' };
  const clean: X402Accept[] = [];
  for (const entry of accepts) {
    if (
      !isRecord(entry) ||
      !isNonEmptyString(entry['scheme']) ||
      !isNonEmptyString(entry['network']) ||
      !isNonEmptyString(entry['amount']) ||
      !isNonEmptyString(entry['asset']) ||
      !isNonEmptyString(entry['payTo']) ||
      typeof entry['maxTimeoutSeconds'] !== 'number'
    ) {
      return { ok: false, reason: 'invalid_accept' };
    }
    clean.push({
      scheme: entry['scheme'],
      network: entry['network'],
      amount: entry['amount'],
      asset: entry['asset'],
      payTo: entry['payTo'],
      maxTimeoutSeconds: entry['maxTimeoutSeconds'],
    });
  }
  return { ok: true, value: { x402Version: 2, accepts: clean } };
};

export interface CrawlerPrice {
  currency: string;
  amount: string;
}

/** Parses `crawler-price: USD 0.01`; null when absent or malformed. */
export const parseCrawlerPrice = (headers: Headers): CrawlerPrice | null => {
  const raw = headers.get('crawler-price');
  if (raw === null) return null;
  const m = /^([A-Z]{3})\s+(\d+(?:\.\d+)?)$/.exec(raw.trim());
  if (m === null) return null;
  return { currency: m[1]!, amount: m[2]! };
};
