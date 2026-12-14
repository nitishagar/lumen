/**
 * Output sanitization (I13 — audit owns it for stored report data): crawled
 * strings stored in reports are INERT — C0/C1 control characters stripped
 * (the plan's locked regex; tab/LF survive), length-capped. Consumers (CLI
 * terminal, site HTML) still escape at render time — this guarantees the
 * stored form is safe to escape, not a license to skip escaping.
 */
import type { Issue } from '@lumen-seo/core';

/** Strip C0/C1 control characters, cap at `max` code points (default 300). */
export const sanitizeText = (s: string, max = 300): string =>
  // control chars are the rule's PURPOSE (I13) — the no-control-regex
  // lint guard is for accidental usage, intentionally suppressed here
  [...s.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '')].slice(0, max).join(''); // eslint-disable-line no-control-regex

/**
 * Deep-sanitize rule-defined structured evidence: every nested string is
 * control-stripped and capped, depth/breadth bounded so a hostile plugin
 * rule cannot smuggle page-derived blobs (or giant structures) into the
 * stored report. Returns a fresh structure (no in-place mutation).
 */
export const sanitizeJson = (value: unknown, depth = 0): unknown => {
  if (typeof value === 'string') return sanitizeText(value, 2000);
  if (typeof value !== 'object' || value === null) return value;
  if (depth >= 5) return Array.isArray(value) ? [] : {};
  if (Array.isArray(value)) return value.slice(0, 500).map((v) => sanitizeJson(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value).slice(0, 200)) out[sanitizeText(k, 100)] = sanitizeJson(v, depth + 1);
  return out;
};

/**
 * Sanitize every crawled-derived string of an issue: `message`,
 * `evidence.selector`, `evidence.snippet`, `evidence.details`, `fixHint`.
 * `ruleId`, `severity`, and the attribution `url` are engine-controlled and
 * preserved untouched. Built by explicit allowlist (NOT a `...issue`
 * spread, red-team round 1): a plugin rule emitting page-derived extra
 * fields (e.g. `rawHtml`) must not have them forwarded verbatim into the
 * stored report.
 */
export const sanitizeIssue = (issue: Issue): Issue => ({
  ruleId: issue.ruleId,
  severity: issue.severity,
  message: sanitizeText(issue.message),
  evidence: {
    ...(issue.evidence.selector !== undefined ? { selector: sanitizeText(issue.evidence.selector) } : {}),
    ...(issue.evidence.snippet !== undefined ? { snippet: sanitizeText(issue.evidence.snippet) } : {}),
    ...(issue.evidence.details !== undefined ? { details: sanitizeJson(issue.evidence.details) as Record<string, unknown> } : {}),
  },
  ...(issue.url !== undefined ? { url: issue.url } : {}),
  ...(issue.fixHint !== undefined ? { fixHint: sanitizeText(issue.fixHint) } : {}),
  // helpUrl is ENGINE-controlled (rules-reference anchor, E1.2 FR-3) — preserved
  // untouched like url, never sanitized page-derived text.
  ...(issue.helpUrl !== undefined ? { helpUrl: issue.helpUrl } : {}),
});
