/**
 * #57 L-cases: the Lighthouse verdict port (`llmsArtifact` adapter +
 * `lighthouseVerdict`), one named test per table row. Evidence literals stand
 * in for fetches; the fetch layer is covered by `llms-txt-evidence.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import type { LlmsTxtEvidence } from '../types.js';
import { llmsArtifact, lighthouseVerdict } from './llms-txt-lighthouse.js';
import type { LlmsArtifact } from './llms-txt-lighthouse.js';

const V21 = '# Acme\n\n> Summary.\n\nBase URL: https://example.com\n\n## Docs\n\n- [Guide](https://example.com/guide)\n';
const V1 = '# Acme\n\nSome words about the site, more than fifty characters long for sure.\n';

const ev = (o: Partial<LlmsTxtEvidence> & { outcome: LlmsTxtEvidence['outcome'] }): LlmsTxtEvidence => ({
  body: null,
  status: null,
  contentType: null,
  finalUrl: null,
  ...o,
});

const judge = (evidence: LlmsTxtEvidence, truncated = false) => {
  const artifact = llmsArtifact(evidence);
  return artifact === null ? null : lighthouseVerdict(artifact, truncated);
};

describe('lighthouseVerdict (#57 L-cases)', () => {
  it('L1: full v2.1 file → pass', () => {
    expect(judge(ev({ outcome: 'ok', status: 200, body: V21, contentType: 'text/markdown' }))).toEqual({
      verdict: 'pass',
      reason: 'H1 + link + length',
    });
  });

  it('L2: missing H1 / link / short → fail with reasons', () => {
    expect(judge(ev({ outcome: 'ok', status: 200, body: 'no headings here, just prose long enough to pass the length bar easily.' }))?.verdict).toBe('fail');
    expect(judge(ev({ outcome: 'ok', status: 200, body: '# T\n\n[lone link, no h1 problem here but short]' }))?.reason).toMatch(/too short/);
    const reasons = judge(ev({ outcome: 'ok', status: 200, body: 'tiny' }))?.reason ?? '';
    expect(reasons).toMatch(/missing H1/);
    expect(reasons).toMatch(/missing markdown link/);
    expect(reasons).toMatch(/too short/);
  });

  it('L3: v1 file through the same port', () => {
    // A v1-shaped file (no links) fails the link leg like anything else.
    expect(judge(ev({ outcome: 'ok', status: 200, body: V1 }))?.reason).toMatch(/missing markdown link/);
  });

  it('L4: 404/410 → not-applicable', () => {
    expect(judge(ev({ outcome: 'absent', status: 404 }))).toEqual({ verdict: 'not-applicable', reason: 'status 404' });
    expect(judge(ev({ outcome: 'absent', status: 410 }))).toEqual({ verdict: 'not-applicable', reason: 'status 410' });
  });

  it('L5: 3xx without Location passes the artifact through', () => {
    const artifact = llmsArtifact(ev({ outcome: 'redirect', status: 301, body: '' }));
    expect(artifact).toMatchObject({ status: 301, content: '' });
    expect(artifact === null ? null : lighthouseVerdict(artifact).verdict).toBe('fail');
  });

  it('L6: other 4xx → not-applicable', () => {
    expect(judge(ev({ outcome: 'client_error', status: 403 }))).toEqual({ verdict: 'not-applicable', reason: 'status 403' });
  });

  it('L7: HTML body → fail, by content or content-type', () => {
    expect(judge(ev({ outcome: 'ok', status: 200, body: '<!doctype html><html><body>' + 'x'.repeat(100), contentType: 'text/html' }))?.reason).toMatch(/HTML/);
    expect(
      judge(ev({ outcome: 'ok', status: 200, body: '<head><title>t</title></head>' + 'x'.repeat(100), contentType: 'text/html; charset=utf-8' }))?.reason,
    ).toMatch(/HTML/);
  });

  it('L8: non-HTML content-type is ignored, content rules', () => {
    expect(judge(ev({ outcome: 'ok', status: 200, body: V21, contentType: 'application/octet-stream' }))?.verdict).toBe('pass');
  });

  it('L9: thrown RetryExhaustedError with status → fail', () => {
    const artifact: LlmsArtifact | null = llmsArtifact(ev({ outcome: 'server_error', status: 503, error: 'RetryExhaustedError' }));
    expect(artifact).toMatchObject({ status: 503, errorMessage: 'RetryExhaustedError' });
    expect(artifact === null ? null : lighthouseVerdict(artifact).verdict).toBe('fail');
  });

  it('L10: thrown error without status → errorMessage → fail', () => {
    const artifact = llmsArtifact(ev({ outcome: 'fetch_failed', error: 'RetryExhaustedError' }));
    expect(artifact).toMatchObject({ status: null, errorMessage: 'RetryExhaustedError' });
    expect(artifact === null ? null : lighthouseVerdict(artifact).verdict).toBe('fail');
  });

  it('L11: RetryAfterCapError → status 429 → fail', () => {
    const artifact = llmsArtifact(ev({ outcome: 'rate_limited', status: 429, error: 'RetryAfterCapError' }));
    expect(artifact).toMatchObject({ status: 429, errorMessage: null });
    expect(artifact === null ? null : lighthouseVerdict(artifact)?.reason).toMatch(/429/);
  });

  it('L12: redirect-loop error → errorMessage → fail', () => {
    const artifact = llmsArtifact(ev({ outcome: 'fetch_failed', error: 'RedirectError' }));
    expect(artifact?.errorMessage).toBe('RedirectError');
    expect(artifact === null ? null : lighthouseVerdict(artifact).verdict).toBe('fail');
  });

  it('L13: truncated prefix — pass stays pass, HTML stays fail, missing-legs go indeterminate', () => {
    expect(judge(ev({ outcome: 'oversized', status: 200, body: V21, truncated: true }), true)?.verdict).toBe('pass');
    expect(judge(ev({ outcome: 'oversized', status: 200, body: '<html>' + 'x'.repeat(100), truncated: true }), true)?.verdict).toBe('fail');
    expect(judge(ev({ outcome: 'oversized', status: 200, body: 'tiny', truncated: true }), true)).toMatchObject({ verdict: 'indeterminate' });
  });

  it('L14: abort / skipped → no artifact, no verdict', () => {
    expect(llmsArtifact(ev({ outcome: 'fetch_failed', error: 'AbortedError' }))).toBeNull();
    expect(llmsArtifact(ev({ outcome: 'skipped' }))).toBeNull();
  });
});
