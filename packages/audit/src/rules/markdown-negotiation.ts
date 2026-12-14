/**
 * Markdown negotiation site rule (#59): judges the post-crawl probe evidence.
 * Support = a 200 Markdown representation via negotiation, an advertised
 * alternate, or a `.md` guess — with `Vary`, untruncated, and cache-safe.
 * Advisory by construction: absent support is one info finding with guidance.
 */
import type { Issue, Severity } from '@lumen-seo/core';
import type { MarkdownEvidence, MarkdownProbe, SiteRule } from '../types.js';
import { sniffHtmlLike } from './llms-txt-lighthouse.js';

/** Grouped listings cap at 10 entries; the rest collapse into a count. */
const listed = (entries: readonly string[]): string =>
  entries.length <= 10 ? entries.join('; ') : `${entries.slice(0, 10).join('; ')} +${entries.length - 10} more`;

const mimeOf = (contentType: string | null): string | null => {
  if (contentType === null) return null;
  return contentType.split(';')[0]!.trim().toLowerCase();
};

/** Q2: a text/plain body counts only when it begins with a Markdown H1 or front matter. */
const startsMarkdown = (start: string): boolean => {
  const text = start.replace(/^\uFEFF/, '').trimStart();
  return /^(#{1,6}\s+\S|---(\r\n|\r|\n))/.test(text);
};

/** I2: is this probe a Markdown representation? (Callers exclude off-origin finals first.) */
const isMarkdown = (probe: MarkdownProbe): boolean => {
  if (probe.status !== 200) return false;
  const mime = mimeOf(probe.contentType);
  if (mime !== 'text/markdown' && mime !== 'text/plain') return false;
  // The content-type pre-check makes the label half moot: this is the body-start check.
  if (sniffHtmlLike(probe.start, probe.contentType)) return false;
  if (mime === 'text/plain' && !startsMarkdown(probe.start)) return false;
  return true;
};

const isOffOrigin = (probe: MarkdownProbe, seedOrigin: string): boolean => {
  if (probe.finalUrl === null) return false;
  try {
    return new URL(probe.finalUrl).origin !== seedOrigin;
  } catch {
    return true;
  }
};

/** I3: `Vary` covers negotiation when it names `accept` (or `*`, which covers everything). */
const varyCoversAccept = (vary: string | null): boolean => {
  if (vary === null) return false;
  return vary.split(',').some((t) => {
    const token = t.trim().toLowerCase();
    return token === 'accept' || token === '*';
  });
};

/** An advertised alternate that 404s (or 410s) or serves HTML is broken. */
const brokenAlternate = (probe: MarkdownProbe): 'http' | 'html' | null => {
  if (probe.status === 404 || probe.status === 410) return 'http';
  if (probe.status === 200 && probe.contentType !== null && sniffHtmlLike(probe.start, probe.contentType)) return 'html';
  return null;
};

export const markdownNegotiation = (severity: Severity): SiteRule => ({
  id: 'markdown-negotiation',
  severity,
  categories: ['agents'],
  gateDefault: false, // optional agent hygiene — warnings inform but never gate without gate.includeDraftSpecs
  checkSite(ctx): Issue[] {
    const url = ctx.seed.url;
    const warn: Severity = severity === 'info' ? 'warning' : severity;
    const issue = (message: string, fixHint: string, sev: Severity = severity): Issue => ({
      ruleId: 'markdown-negotiation',
      severity: sev,
      message,
      evidence: { selector: 'markdown' },
      url,
      fixHint,
    });
    const notChecked = (): Issue => issue(
      'Markdown support not checked (the crawl did not complete or the run stopped early).',
      're-run the audit to completion to check Markdown support',
    );

    const ev: MarkdownEvidence | undefined = ctx.markdown;
    if (ev === undefined || ev.outcome === 'not_checked') return [notChecked()];
    if (ev.pages.length === 0) {
      return [issue(
        'No HTML pages were sampled, so Markdown support was not checked.',
        'no action needed — negotiation needs HTML pages to probe',
      )];
    }
    const seedOrigin = new URL(ctx.seed.url).origin;
    const supported = (probe: MarkdownProbe): boolean => isMarkdown(probe) && !isOffOrigin(probe, seedOrigin);

    // Per-probe judgments (grouped below).
    const missingVary: string[] = [];
    const brokenAlt: string[] = [];
    const truncated: string[] = [];
    const failed: string[] = [];
    const offOrigin: string[] = [];
    let anySupport = false;
    let anyNegotiated = false;
    let anyAlternate = false;
    let anyGuessed = false;
    for (const page of ev.pages) {
      const negOk = supported(page.negotiated);
      const altOk = supported(page.alternate);
      if (negOk || altOk) anySupport = true;
      if (negOk) anyNegotiated = true;
      if (altOk && !page.guessed) anyAlternate = true;
      if (altOk && page.guessed) anyGuessed = true;
      if (negOk && !varyCoversAccept(page.negotiated.vary)) missingVary.push(page.url);
      if (!page.guessed && page.advertised !== null) {
        const broken = brokenAlternate(page.alternate);
        if (broken === 'http') brokenAlt.push(`${page.alternate.url} (HTTP ${page.alternate.status})`);
        else if (broken === 'html') brokenAlt.push(`${page.alternate.url} (serves HTML)`);
      }
      const truncCheck = (probe: MarkdownProbe, mechanism: string): void => {
        if (!supported(probe) || probe.truncated || page.htmlWords <= 0) return;
        const pct = Math.round((100 * probe.words) / page.htmlWords);
        if (pct < 30) truncated.push(`${probe.url} (${mechanism}, ${pct}% of ${page.htmlWords} visible words)`);
      };
      truncCheck(page.negotiated, 'negotiated');
      truncCheck(page.alternate, page.guessed ? 'guessed .md' : 'advertised alternate');
      for (const probe of [page.negotiated, page.alternate]) {
        if (probe.status === null) failed.push(`${probe.url} (${probe.error ?? 'no response'})`);
        else if (isOffOrigin(probe, seedOrigin)) offOrigin.push(probe.url);
      }
    }
    const cache = ev.cacheCheck;
    const cacheUnsafe = cache !== null && cache.status === 200 && mimeOf(cache.contentType) !== 'text/html';
    if (cache !== null && cache.status === null) failed.push(`seed cache re-request (${cache.error ?? 'no response'})`);

    const findings: Issue[] = [];
    if (missingVary.length > 0) {
      findings.push(issue(
        `${missingVary.length} negotiated Markdown response${missingVary.length === 1 ? '' : 's'} miss${missingVary.length === 1 ? 'es' : ''} Vary: Accept (shared caches can mix up HTML and Markdown): ${listed(missingVary)}.`,
        'add Vary: Accept to negotiated Markdown responses so shared caches keep the variants apart',
        warn,
      ));
    }
    if (brokenAlt.length > 0) {
      findings.push(issue(
        `${brokenAlt.length} advertised Markdown alternate${brokenAlt.length === 1 ? '' : 's'} ${brokenAlt.length === 1 ? 'is' : 'are'} broken: ${listed(brokenAlt)}.`,
        'fix or remove the broken advertised alternate (it 404s or serves HTML instead of Markdown)',
        warn,
      ));
    }
    if (truncated.length > 0) {
      findings.push(issue(
        `Markdown is heavily truncated on ${truncated.length} probe${truncated.length === 1 ? '' : 's'}: ${listed(truncated)}.`,
        'serve the full page text as Markdown (the Markdown is heavily truncated next to the HTML)',
        warn,
      ));
    }
    if (cacheUnsafe) {
      findings.push(issue(
        `The seed serves ${cache!.contentType} to a normal request after Markdown was negotiated — shared caches may serve Markdown to browsers (cache-unsafe).`,
        'make sure negotiated Markdown responses carry Vary: Accept so shared caches keep variants apart',
        warn,
      ));
    }
    if (findings.length === 0) {
      if (!anySupport) {
        findings.push(issue(
          `No Markdown support found on ${ev.pages.length} sampled page${ev.pages.length === 1 ? '' : 's'}: negotiation, alternate links and .md guesses all failed.`,
          'to serve Markdown to agents: enable your host\'s markdown toggle (e.g. Cloudflare Markdown for Agents), add an Accept-based rewrite (Next.js middleware, nginx map $http_accept, Netlify/Vercel headers), publish .md siblings, or advertise <link rel="alternate" type="text/markdown">',
        ));
      } else {
        const mechanisms: string[] = [];
        if (anyNegotiated) mechanisms.push('negotiation');
        if (anyAlternate) mechanisms.push('alternate links');
        if (anyGuessed) mechanisms.push('.md URLs');
        const supportedCount = ev.pages.filter(
          (p) => supported(p.negotiated) || supported(p.alternate),
        ).length;
        findings.push(issue(
          `Markdown is supported on ${supportedCount} of ${ev.pages.length} sampled pages (${mechanisms.join(' + ')}).`,
          'no action needed — Markdown is served correctly on the sampled pages',
        ));
      }
    }
    if (failed.length > 0) {
      findings.push(issue(
        failed.length === 1
          ? `1 Markdown probe failed (${failed[0]}) — not judged.`
          : `${failed.length} Markdown probes failed — not judged: ${listed(failed)}.`,
        're-run the audit; failed probes were not judged',
      ));
    }
    if (offOrigin.length > 0) {
      findings.push(issue(
        `${offOrigin.length} probe${offOrigin.length === 1 ? '' : 's'} redirected off-origin — not counted as Markdown support: ${listed(offOrigin)}.`,
        'no action needed unless the off-origin redirect is unexpected',
      ));
    }
    return findings;
  },
});
