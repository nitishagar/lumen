/**
 * The Lighthouse llms-txt verdict, ported (#57 L-cases): `llmsArtifact`
 * adapts lumen evidence to the gatherer shape `{status, content,
 * contentType, errorMessage}` (or null when there is no verdict —
 * aborted/skipped ⇒ "not checked"), and `lighthouseVerdict` judges it.
 * The port core is line-for-line (order + the five regexes verbatim); the
 * only lumen addition is `indeterminate` for truncated prefixes.
 */
import type { LlmsTxtEvidence } from '../types.js';

export interface LlmsArtifact {
  status: number | null;
  content: string | null;
  contentType: string | null;
  errorMessage: string | null;
}

export type LlmsLighthouse = 'pass' | 'fail' | 'not-applicable' | 'indeterminate';

export interface LlmsLighthouseVerdict {
  verdict: LlmsLighthouse;
  reason: string;
}

/** Lighthouse gatherer adapter. `null` = no verdict (report "not checked"). */
export const llmsArtifact = (evidence: LlmsTxtEvidence): LlmsArtifact | null => {
  if (evidence.outcome === 'skipped' || evidence.error === 'AbortedError') return null;
  if (evidence.error === 'RetryAfterCapError') {
    return { status: 429, content: null, contentType: null, errorMessage: null };
  }
  if (evidence.error !== undefined) {
    return { status: evidence.status ?? null, content: evidence.body ?? null, contentType: evidence.contentType ?? null, errorMessage: evidence.error };
  }
  return { status: evidence.status ?? null, content: evidence.body ?? null, contentType: evidence.contentType ?? null, errorMessage: null };
};

// Verbatim from the Lighthouse audit (see the #57 light-bundle Research quotes):
const HTML_BODY_RE = /^\s*<(!doctype\s+html|html)\b/i;

/**
 * #57 Phase 3: is a sniffed `.md` response HTML? Either signal suffices — a
 * start-anchored HTML body-open, or an HTML content-type label.
 */
export const sniffHtmlLike = (start: string, contentType: string | null): boolean =>
  HTML_BODY_RE.test(start) || /html/i.test(contentType ?? '');
const HTML_CT_RE = /^\s*<(!doctype|html|head|body|meta|title|script|style|link)\b/i;
const HAS_H1_RE = /^[^\S\r\n]*#[^\S\r\n]+.+/m;
const HAS_LINK_RE = /\[[^[\]\r\n]+\]\([^)\r\n]+\)/;

/** The three content legs, shared by the port and the v1-shape heuristic. */
export const llmsContentLegs = (content: string): { hasH1: boolean; hasLink: boolean; tooShort: boolean } => ({
  hasH1: HAS_H1_RE.test(content),
  hasLink: HAS_LINK_RE.test(content),
  tooShort: content.length < 50,
});

/**
 * Line-for-line port of the Lighthouse verdict. `truncated` marks a 2 MB
 * prefix (LUMEN ADDITION): a passing prefix passes and HTML still fails, but
 * missing-H1/link/length failures become `indeterminate`.
 */
export const lighthouseVerdict = (artifact: LlmsArtifact, truncated = false): LlmsLighthouseVerdict => {
  if (artifact.errorMessage !== null || artifact.status === null) {
    return { verdict: 'fail', reason: artifact.errorMessage === null ? 'fetch error (no status)' : `fetch error: ${artifact.errorMessage}` };
  }
  if (artifact.status >= 500 || artifact.status === 429) {
    return { verdict: 'fail', reason: `status ${artifact.status}` };
  }
  if (artifact.status >= 400) {
    return { verdict: 'not-applicable', reason: `status ${artifact.status}` };
  }
  if (artifact.content === null) {
    return { verdict: 'fail', reason: 'empty body' };
  }
  const contentType = artifact.contentType ?? '';
  if (HTML_BODY_RE.test(artifact.content) || (/html/i.test(contentType) && HTML_CT_RE.test(artifact.content))) {
    return { verdict: 'fail', reason: 'HTML document' };
  }
  const legs = llmsContentLegs(artifact.content);
  const reasons: string[] = [];
  if (!legs.hasH1) reasons.push('missing H1');
  if (!legs.hasLink) reasons.push('missing markdown link');
  if (legs.tooShort) reasons.push('too short (<50 chars)');
  if (reasons.length === 0) return { verdict: 'pass', reason: 'H1 + link + length' };
  if (truncated) return { verdict: 'indeterminate', reason: `truncated at 2 MB: ${reasons.join('; ')}` };
  return { verdict: 'fail', reason: reasons.join('; ') };
};
