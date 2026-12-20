/**
 * The built-in rule catalog (E1.5): a WORKER-SAFE frozen literal — the Worker
 * must register prompts and the `lumen://rules` resource WITHOUT importing
 * `@lumen-seo/audit` (bundle-scan bans it from the worker graph).
 *
 * Drift is impossible to hide: `rules-catalog.test.ts` pins this list against
 * the REAL registry (`builtInRuleMetadata`) and the REAL emitted fixHints
 * (rules instantiated over violating fixture pages), so a rule change without
 * a catalog change fails validate.
 */
export interface RuleCatalogEntry {
  readonly id: string;
  readonly defaultSeverity: 'error' | 'warning' | 'info';
  readonly fixHint: string;
  readonly helpUrl: string;
  /** #60 agent metadata (present on agent rules; pinned against `builtInRuleMetadata`). */
  readonly agentGroup?: import('@lumen-seo/core').AgentGroup;
  readonly specs?: readonly import('@lumen-seo/core').RuleSpecRef[];
  readonly gateDefault?: boolean;
}

const RULES_REFERENCE_BASE = 'https://nitishagar.github.io/lumen/docs/rules-reference/';

const entry = (
  id: string,
  defaultSeverity: RuleCatalogEntry['defaultSeverity'],
  fixHint: string,
  agent?: Pick<RuleCatalogEntry, 'agentGroup' | 'specs' | 'gateDefault'>,
): RuleCatalogEntry => ({
  id,
  defaultSeverity,
  fixHint,
  helpUrl: `${RULES_REFERENCE_BASE}#${id}`,
  ...(agent === undefined ? {} : agent),
});

export const RULES_CATALOG: readonly RuleCatalogEntry[] = Object.freeze([
  entry('title-missing', 'error', 'add a unique, descriptive <title> to the <head>'),
  entry('title-length', 'warning', 'aim for 15-65 characters'),
  entry('description-missing', 'error', 'add <meta name="description" content="…"> summarizing the page'),
  entry('description-length', 'warning', 'aim for 50-165 characters'),
  entry('h1-missing', 'error', 'add exactly one <h1> describing the page topic'),
  entry('h1-multiple', 'info', 'demote extra <h1>s to <h2>+ so the outline stays unambiguous'),
  entry('canonical-present', 'info', 'add <link rel="canonical" href="…"> to declare the preferred URL'),
  entry('lang-attr', 'warning', 'set <html lang="en"> (or the page language) for accessibility and indexing'),
  entry('viewport-meta', 'warning', 'add <meta name="viewport" content="width=device-width, initial-scale=1">'),
  entry('image-alt-coverage', 'warning', 'add alt text to every <img> (alt="" for purely decorative images)'),
  entry('broken-internal-link', 'error', 'fix or remove the broken link'),
  entry('redirect-chain', 'warning', 'link and canonicalize directly to the final URL to avoid redirect chains'),
  entry('robots-noindex', 'info', 'remove the noindex directive (meta or X-Robots-Tag) if the page should be indexed; otherwise link to it from nowhere internal'),
  entry('status-error', 'error', 'fix or remove the broken URL, or return the correct status for the content that is there'),
  entry('bot-challenge', 'warning', 'this page answers automated fetches with a bot challenge — verify in a browser whether real visitors (and AI crawlers you welcome) see content or the same wall'),
  entry('insecure-http', 'warning', 'serve the page over https: and redirect http: to it'),
  entry('mixed-content', 'error', 'load every subresource over https:'),
  entry('response-latency', 'warning', 'reduce server response time (caching, CDN, less blocking work)'),
  entry('og-tags-missing', 'info', 'add the missing og: meta tags for link previews'),
  entry('hreflang-present', 'info', 'add hreflang link entries for each locale the page serves (skip when single-locale)'),
  entry('duplicate-content', 'warning', 'canonicalize duplicates to one URL or differentiate the content'),
  entry('structured-data-invalid', 'error', 'fix the JSON-LD syntax — search engines drop unparseable structured data'),
  entry('structured-data-required-props', 'warning', 'add the missing properties per schema.org (the table version is in the report)'),
  entry('canonical-target-invalid', 'error', 'point the canonical at a live, final, indexable URL'),
  entry('sitemap-invalid', 'warning', 'fix the sitemap XML or split it (50,000 URLs per file maximum)'),
  entry('sitemap-url-nonindexable', 'warning', 'remove non-indexable URLs from the sitemap or fix the pages'),
  entry('robots-invalid', 'warning', 'correct the invalid robots.txt directives (unknown directives are ignored)'),
  entry('hreflang-reciprocity', 'warning', 'make hreflang bidirectional: valid codes, self-references, return tags'),
  entry('orphan-page', 'info', 'link orphan pages from relevant internal pages or drop them from the sitemap'),
  entry('broken-external-link', 'warning', 'fix or remove the dead external link (the check is opt-in and capped)'),
  entry('meta-refresh-redirect', 'warning', 'replace meta refresh with a real HTTP 3xx redirect'),
  entry('security-headers', 'info', 'send the missing header(s) from the server'),
  entry('twitter-card-missing', 'info', 'add <meta name="twitter:card"> alongside the Open Graph tags'),
  entry('thin-content', 'info', 'expand the page to at least'),
  entry('ai-crawler-access', 'info', 'audit the robots matrix for retrieval bots (training policy is the owner\'s choice)', {
    agentGroup: 'access',
    specs: [
      { name: 'RFC 9309', url: 'https://www.rfc-editor.org/rfc/rfc9309', version: 'RFC 9309', maturity: 'rfc', asOf: '2026-12-14' },
      { name: 'draft-kelley-aipref-training-preference-signal', url: 'https://datatracker.ietf.org/doc/draft-kelley-aipref-training-preference-signal/', version: 'draft-01', maturity: 'ietf-draft', asOf: '2026-12-14' },
    ],
    gateDefault: true,
  }),
  entry('llms-txt', 'info', 'follow the llms.txt v2.1 shape: one H1, then ## sections with - [name](url) items (unproven impact — speculative)', {
    agentGroup: 'understanding',
    specs: [{ name: 'llms.txt', url: 'https://llmstxt.org/', version: '2.1', maturity: 'proposal', asOf: '2026-12-14' }],
    gateDefault: false,
  }),
  entry('content-in-raw-html', 'warning', 'server-render primary content — most AI crawlers do not execute JavaScript', {
    agentGroup: 'access',
    specs: [{ name: 'lumen heuristic: content in raw HTML', url: 'https://nitishagar.github.io/lumen/docs/rules-reference/#content-in-raw-html', version: '0.3.0', maturity: 'non-standard', asOf: '2026-12-14' }],
    gateDefault: true,
  }),
  entry('ai-policy-consistency', 'info', 'read the AI sources table to see what each signal states (policy is the owner\'s choice)', {
    agentGroup: 'access',
    specs: [
      { name: 'Cloudflare Content Signals', url: 'https://blog.cloudflare.com/content-signals-policy/', version: '2025-09-24', maturity: 'vendor-convention', asOf: '2026-12-14' },
      { name: 'draft-ietf-aipref-vocab', url: 'https://www.ietf.org/archive/id/draft-ietf-aipref-vocab-07.txt', version: 'draft-07', maturity: 'ietf-draft', asOf: '2026-12-14' },
      { name: 'draft-ietf-aipref-attach', url: 'https://www.ietf.org/archive/id/draft-ietf-aipref-attach-05.html', version: 'draft-05', maturity: 'ietf-draft', asOf: '2026-12-14' },
      { name: 'TDMRep', url: 'https://w3c.github.io/cg-reports/tdmrep/CG-FINAL-tdmrep-20240510/', version: 'CG-FINAL-20240510', maturity: 'w3c-cg-draft', asOf: '2026-12-14' },
      { name: 'Bing page-level AI controls', url: 'https://blogs.bing.com/search/2026/10/your-content-your-choice-clearer-preferences-for-training-and-grounding/', version: '2026-10-30', maturity: 'vendor-convention', asOf: '2026-12-14' },
    ],
    gateDefault: false,
  }),
  entry('markdown-negotiation', 'info', 'serve Markdown via Accept negotiation with Vary: Accept, an advertised alternate, or .md siblings', {
    agentGroup: 'understanding',
    specs: [
      { name: 'Cloudflare Markdown for Agents', url: 'https://developers.cloudflare.com/fundamentals/reference/markdown-for-agents/', version: '2026-11-25', maturity: 'vendor-convention', asOf: '2026-12-14' },
      { name: 'llms.txt Markdown copies', url: 'https://llmstxt.org/', version: '2.1', maturity: 'proposal', asOf: '2026-12-14' },
    ],
    gateDefault: false,
  }),
  entry('ai-bot-wall', 'warning', 'this bot is allowed by robots.txt but walled in practice — either let it through the challenge/rate-limit or disallow it in robots.txt so the wall is declared', {
    agentGroup: 'access',
    specs: [
      { name: 'RFC 9309', url: 'https://www.rfc-editor.org/rfc/rfc9309.html', version: 'RFC 9309', maturity: 'rfc', asOf: '2026-12-14' },
      { name: 'Cloudflare Pay Per Crawl (crawler-price)', url: 'https://developers.cloudflare.com/ai-crawl-control/features/pay-per-crawl/use-pay-per-crawl-as-ai-owner/crawl-pages', version: 'pay-per-crawl', maturity: 'vendor-convention', asOf: '2026-12-14' },
      { name: 'x402', url: 'https://github.com/x402-foundation/x402', version: 'v2', maturity: 'vendor-convention', asOf: '2026-12-14' },
    ],
    gateDefault: false,
  }),
]);
