/**
 * bot-challenge page rule (#58 stage 2): reports bodies the crawler
 * classified as a bot challenge. The content behind a challenge was not
 * audited, so challenge pages run only the safe-rule allow-list
 * (CHALLENGE_SAFE_RULES in the crawler) — never thin-content/title/etc.
 */
import type { AuditRule, Issue, Severity } from '@lumen-seo/core';

export const botChallenge = (severity: Severity): AuditRule => ({
  id: 'bot-challenge',
  severity,
  categories: ['technical'],
  check(page): Issue[] {
    if (page.challenge === undefined) return [];
    const { vendor, marker, confidence } = page.challenge;
    return [
      {
        ruleId: 'bot-challenge',
        severity,
        message: `page served a bot challenge to lumen (${vendor}); content was not audited`,
        evidence: {
          selector: 'challenge',
          details: { vendor, marker, confidence },
        },
        fixHint:
          'this page answers automated fetches with a bot challenge — verify in a browser whether real visitors (and AI crawlers you welcome) see content or the same wall',
      },
    ];
  },
});
