/**
 * Versioned AI user-agent data file (#55): every vendor-documented AI token
 * plus the shared `__usage_ai-training` training-preference signal.
 *
 * Workers-safe: a frozen TS object, no imports, no I/O. Issues #56/#58/#60
 * read this file. `verifiedOn` is the ISO date the vendor page was last
 * read; `asOf` is the file-level snapshot date.
 */
export type AiAgentPurpose = 'training' | 'search' | 'user-fetch' | 'control' | 'ads' | 'preview' | 'generic';

export type AiAgentObeysRobots = 'yes' | 'no' | 'partial' | 'unknown' | 'n/a';

export interface AiUserAgentEntry {
  readonly token: string;
  readonly vendor: string;
  readonly purpose: AiAgentPurpose;
  /** Vendor's stated robots.txt behavior: `partial` = "may not apply"; `n/a` = not a crawler. */
  readonly obeysRobots: AiAgentObeysRobots;
  /** Vendor-documented fallback groups to try before `*` (e.g. Applebot → Googlebot). */
  readonly fallbackTo?: readonly string[];
  readonly ipListUrl?: string;
  readonly sourceUrl: string;
  /** ISO date the vendor page was read. */
  readonly verifiedOn: string;
}

export interface AiUserAgentsData {
  readonly schemaVersion: 1;
  readonly asOf: string;
  readonly entries: readonly AiUserAgentEntry[];
}

const V = '2026-12-14';

export const AI_USER_AGENTS: AiUserAgentsData = Object.freeze({
  schemaVersion: 1,
  asOf: '2026-12-14',
  entries: Object.freeze([
    Object.freeze({ token: 'GPTBot', vendor: 'OpenAI', purpose: 'training', obeysRobots: 'yes', ipListUrl: 'https://openai.com/gptbot.json', sourceUrl: 'https://developers.openai.com/api/docs/bots', verifiedOn: V }),
    Object.freeze({ token: 'OAI-SearchBot', vendor: 'OpenAI', purpose: 'search', obeysRobots: 'yes', ipListUrl: 'https://openai.com/searchbot.json', sourceUrl: 'https://developers.openai.com/api/docs/bots', verifiedOn: V }),
    Object.freeze({ token: 'ChatGPT-User', vendor: 'OpenAI', purpose: 'user-fetch', obeysRobots: 'partial', ipListUrl: 'https://openai.com/chatgpt-user.json', sourceUrl: 'https://developers.openai.com/api/docs/bots', verifiedOn: V }),
    Object.freeze({ token: 'OAI-AdsBot', vendor: 'OpenAI', purpose: 'ads', obeysRobots: 'unknown', ipListUrl: 'https://openai.com/adsbot.json', sourceUrl: 'https://developers.openai.com/api/docs/bots', verifiedOn: V }),
    Object.freeze({ token: 'ClaudeBot', vendor: 'Anthropic', purpose: 'training', obeysRobots: 'yes', sourceUrl: 'https://support.claude.com/en/articles/8896518', verifiedOn: V }),
    Object.freeze({ token: 'Claude-SearchBot', vendor: 'Anthropic', purpose: 'search', obeysRobots: 'yes', sourceUrl: 'https://support.claude.com/en/articles/8896518', verifiedOn: V }),
    Object.freeze({ token: 'Claude-User', vendor: 'Anthropic', purpose: 'user-fetch', obeysRobots: 'yes', sourceUrl: 'https://support.claude.com/en/articles/8896518', verifiedOn: V }),
    // Hosted browser acting for users; the vendor doc states no robots.txt behavior → unknown.
    Object.freeze({ token: 'Claude-Agent', vendor: 'Anthropic', purpose: 'user-fetch', obeysRobots: 'unknown', ipListUrl: 'https://claude.com/.well-known/sail', sourceUrl: 'https://support.claude.com/en/articles/18234133-how-do-anthropic-hosted-browsers-identify-themselves-when-they-browse-the-web-on-a-user-s-behalf', verifiedOn: V }),
    Object.freeze({ token: 'Google-Extended', vendor: 'Google', purpose: 'control', obeysRobots: 'n/a', sourceUrl: 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers', verifiedOn: V }),
    Object.freeze({ token: 'Google-CloudVertexBot', vendor: 'Google', purpose: 'generic', obeysRobots: 'yes', fallbackTo: Object.freeze(['Googlebot']), sourceUrl: 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers', verifiedOn: V }),
    Object.freeze({ token: 'GoogleOther', vendor: 'Google', purpose: 'generic', obeysRobots: 'yes', sourceUrl: 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers', verifiedOn: V }),
    // No verified IP-list JSON URL (only the verification doc below) → no ipListUrl.
    Object.freeze({ token: 'Google-Agent', vendor: 'Google', purpose: 'user-fetch', obeysRobots: 'partial', sourceUrl: 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent', verifiedOn: V }),
    Object.freeze({ token: 'Google-GeminiNotebook', vendor: 'Google', purpose: 'user-fetch', obeysRobots: 'partial', sourceUrl: 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent', verifiedOn: V }),
    Object.freeze({ token: 'Google-Read-Aloud', vendor: 'Google', purpose: 'user-fetch', obeysRobots: 'partial', sourceUrl: 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent', verifiedOn: V }),
    Object.freeze({ token: 'Applebot', vendor: 'Apple', purpose: 'search', obeysRobots: 'yes', fallbackTo: Object.freeze(['Googlebot']), sourceUrl: 'https://support.apple.com/en-euro/119829', verifiedOn: V }),
    Object.freeze({ token: 'Applebot-Extended', vendor: 'Apple', purpose: 'control', obeysRobots: 'n/a', sourceUrl: 'https://support.apple.com/en-euro/119829', verifiedOn: V }),
    Object.freeze({ token: 'PerplexityBot', vendor: 'Perplexity', purpose: 'search', obeysRobots: 'yes', ipListUrl: 'https://www.perplexity.ai/perplexitybot.json', sourceUrl: 'https://docs.perplexity.ai/docs/resources/perplexity-crawlers.md', verifiedOn: V }),
    Object.freeze({ token: 'Perplexity-User', vendor: 'Perplexity', purpose: 'user-fetch', obeysRobots: 'partial', ipListUrl: 'https://www.perplexity.ai/perplexity-user.json', sourceUrl: 'https://docs.perplexity.ai/docs/resources/perplexity-crawlers.md', verifiedOn: V }),
    Object.freeze({ token: 'meta-externalagent', vendor: 'Meta', purpose: 'training', obeysRobots: 'yes', sourceUrl: 'https://developers.facebook.com/documentation/sharing/webmasters/web-crawlers.md', verifiedOn: V }),
    Object.freeze({ token: 'meta-webindexer', vendor: 'Meta', purpose: 'search', obeysRobots: 'yes', sourceUrl: 'https://developers.facebook.com/documentation/sharing/webmasters/web-crawlers.md', verifiedOn: V }),
    Object.freeze({ token: 'meta-externalads', vendor: 'Meta', purpose: 'ads', obeysRobots: 'yes', sourceUrl: 'https://developers.facebook.com/documentation/sharing/webmasters/web-crawlers.md', verifiedOn: V }),
    Object.freeze({ token: 'meta-externalfetcher', vendor: 'Meta', purpose: 'user-fetch', obeysRobots: 'partial', sourceUrl: 'https://developers.facebook.com/documentation/sharing/webmasters/web-crawlers.md', verifiedOn: V }),
    Object.freeze({ token: 'facebookexternalhit', vendor: 'Meta', purpose: 'preview', obeysRobots: 'yes', sourceUrl: 'https://developers.facebook.com/documentation/sharing/webmasters/web-crawlers.md', verifiedOn: V }),
    Object.freeze({ token: 'Amazonbot', vendor: 'Amazon', purpose: 'training', obeysRobots: 'yes', sourceUrl: 'https://developer.amazon.com/docs/amazonbot/amazonbot.html', verifiedOn: V }),
    Object.freeze({ token: 'Amzn-SearchBot', vendor: 'Amazon', purpose: 'search', obeysRobots: 'yes', sourceUrl: 'https://developer.amazon.com/docs/amazonbot/amazonbot.html', verifiedOn: V }),
    Object.freeze({ token: 'Amzn-User', vendor: 'Amazon', purpose: 'user-fetch', obeysRobots: 'partial', sourceUrl: 'https://developer.amazon.com/docs/amazonbot/amazonbot.html', verifiedOn: V }),
    Object.freeze({ token: 'MistralAI-Training', vendor: 'Mistral', purpose: 'training', obeysRobots: 'yes', sourceUrl: 'https://docs.mistral.ai/robots', verifiedOn: V }),
    Object.freeze({ token: 'MistralAI-Index', vendor: 'Mistral', purpose: 'search', obeysRobots: 'unknown', sourceUrl: 'https://docs.mistral.ai/robots', verifiedOn: V }),
    Object.freeze({ token: 'MistralAI-User', vendor: 'Mistral', purpose: 'user-fetch', obeysRobots: 'yes', sourceUrl: 'https://docs.mistral.ai/robots', verifiedOn: V }),
    Object.freeze({ token: 'DuckAssistBot', vendor: 'DuckDuckGo', purpose: 'search', obeysRobots: 'yes', sourceUrl: 'https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot', verifiedOn: V }),
    Object.freeze({ token: 'CCBot', vendor: 'Common Crawl', purpose: 'training', obeysRobots: 'yes', ipListUrl: 'https://index.commoncrawl.org/ccbot.json', sourceUrl: 'https://commoncrawl.org/ccbot', verifiedOn: V }),
    Object.freeze({ token: 'Coherebot', vendor: 'Cohere', purpose: 'generic', obeysRobots: 'yes', sourceUrl: 'https://docs.cohere.com/docs/cohere-web-crawlers', verifiedOn: V }),
    // No first-party vendor doc found: kept as unverified; provenance is the tracking issue.
    Object.freeze({ token: 'Bytespider', vendor: 'ByteDance', purpose: 'training', obeysRobots: 'unknown', sourceUrl: 'https://github.com/nitishagar/lumen/issues/55', verifiedOn: V }),
    // Shared training-preference signal (draft-kelley-aipref): never answered from `*`.
    Object.freeze({ token: '__usage_ai-training', vendor: '(shared)', purpose: 'training', obeysRobots: 'n/a', sourceUrl: 'https://datatracker.ietf.org/doc/draft-kelley-aipref-training-preference-signal/', verifiedOn: V }),
  ] as readonly AiUserAgentEntry[]),
});
