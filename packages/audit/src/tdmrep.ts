/**
 * TDMRep evidence (#56 T-cases): one bounded same-origin fetch of
 * `/.well-known/tdmrep.json` (modelled on `fetchLlmsTxt`), entry parsing,
 * the first-match location matcher, and the file < header < meta combiner.
 * Rules never call the fetch — `run.ts` does, once per audit.
 */
import type { Fetcher } from '@lumen-seo/core';
import { readBodyCapped } from './crawl/body-reader.js';
import { RateLimiter } from './crawl/rate-limiter.js';
import type { CrawlerDeps } from './types.js';

export type TdmrepOutcome = 'ok' | 'absent' | 'malformed' | 'fetch_failed' | 'skipped';

export interface TdmrepEntry {
  location: string;
  /** 0/1 reservation; 'unset' when the entry states no valid value (T5). */
  reservation: 0 | 1 | 'unset';
  policy?: string;
  error?: string;
}

export interface TdmrepEvidence {
  outcome: TdmrepOutcome;
  /** Parsed entries (`ok` only; possibly empty). */
  entries?: readonly TdmrepEntry[];
}

export const TDMREP_PATH = '/.well-known/tdmrep.json';
const TDMREP_MAX_BYTES = 2_000_000;

/** Parse a fetched TDMRep body (total: cut-off JSON → `malformed`, T4). */
export const parseTdmrep = (body: string): { outcome: 'ok' | 'malformed'; entries?: TdmrepEntry[] } => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { outcome: 'malformed' };
  }
  if (!Array.isArray(parsed)) return { outcome: 'malformed' };
  const entries: TdmrepEntry[] = [];
  for (const raw of parsed) {
    if (typeof raw !== 'object' || raw === null) {
      entries.push({ location: '', reservation: 'unset', error: 'entry is not an object' });
      continue;
    }
    const record = raw as Record<string, unknown>;
    const location = typeof record.location === 'string' ? record.location : '';
    const stated = record['tdm-reservation'];
    const reservation: 0 | 1 | 'unset' = stated === 0 || stated === 1 ? stated : 'unset';
    const entry: TdmrepEntry = { location, reservation };
    if (typeof record['tdm-policy'] === 'string' && (record['tdm-policy'] as string) !== '') {
      entry.policy = record['tdm-policy'] as string;
    }
    if (reservation === 'unset') entry.error = `tdm-reservation is not 0/1 for "${location}" (treated as unset)`;
    if (location === '') entry.error = 'entry has no location (treated as unset)';
    entries.push(entry);
  }
  return { outcome: 'ok', entries };
};

/**
 * First-match location lookup (T3): `*` matches anything, a trailing `$`
 * anchors the end. Returns the winning entry, or `undefined` when no
 * location matches.
 */
export const tdmrepFor = (entries: readonly TdmrepEntry[], path: string): TdmrepEntry | undefined => {
  for (const entry of entries) {
    if (entry.location === '') continue;
    const pattern = `^${entry.location
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, (c) => (c === '$' ? '$' : `\\${c}`)))
      .join('.*')}`;
    let matches = false;
    try {
      matches = new RegExp(pattern).test(path);
    } catch {
      matches = false;
    }
    if (matches) return entry;
  }
  return undefined;
};

export type TdmStatement = 0 | 1 | 'unset' | 'invalid' | undefined;

/**
 * Effective TDM reservation (T8): meta beats header beats file; 'unset' and
 * 'invalid' statements (T5/H6) abstain. `undefined` = no statement anywhere.
 */
export const effectiveTdmReservation = (file: TdmStatement, header: TdmStatement, meta: TdmStatement): 0 | 1 | undefined => {
  for (const stated of [meta, header, file]) {
    if (stated === 0 || stated === 1) return stated;
  }
  return undefined;
};

/** One bounded, robots-polite same-origin GET of `/.well-known/tdmrep.json`. */
export const fetchTdmrep = async (
  seed: URL,
  deps: Pick<CrawlerDeps, 'now' | 'delay'> & { fetcher: Fetcher },
  limiter: RateLimiter,
  signal: AbortSignal | undefined,
): Promise<TdmrepEvidence> => {
  try {
    await limiter.waitForTurn(seed.host, signal);
    const res = await deps.fetcher.fetch(new URL(TDMREP_PATH, seed), { redirect: 'manual', signal });
    if (res.status === 404) return { outcome: 'absent' };
    if (res.status < 200 || res.status >= 300) return { outcome: 'fetch_failed' };
    const { text, oversized } = await readBodyCapped(res, TDMREP_MAX_BYTES, { keepPartial: true });
    if (oversized) return { outcome: 'fetch_failed' };
    const parsed = parseTdmrep(text);
    if (parsed.outcome === 'malformed') return { outcome: 'malformed' };
    return { outcome: 'ok', entries: parsed.entries };
  } catch {
    return { outcome: 'fetch_failed' };
  }
};
