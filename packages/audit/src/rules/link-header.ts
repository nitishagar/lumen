/**
 * RFC 8288 Link-header parsing + Markdown alternate discovery (#59 I1).
 * Pure: no I/O, no fetcher. The `<link>` tag wins over the `Link` header at
 * the call site (crawl `metaOf`); both resolve against the page URL and
 * accept http(s) targets only.
 */
import type { CheerioAPI } from 'cheerio';

export interface LinkHeaderEntry {
  readonly uri: string;
  /** Param names lowercased; values unquoted with quoted pairs unescaped. */
  readonly params: Readonly<Record<string, string>>;
}

/** Split on `sep` outside quotes (and outside `<...>` for commas). */
const splitTopLevel = (value: string, sep: ',' | ';'): string[] => {
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  let inUri = false;
  let escaped = false;
  for (const ch of value) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inQuotes) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (sep === ',' && ch === '<' && !inQuotes) inUri = true;
    if (sep === ',' && ch === '>' && !inQuotes) inUri = false;
    if (ch === sep && !inQuotes && !inUri) {
      if (current.trim() !== '') parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '') parts.push(current);
  return parts;
};

const unquote = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(.)/g, '$1');
  }
  return trimmed;
};

/**
 * Parse an RFC 8288 Link header value (comma-joined multi-link values split
 * only outside `<...>` and quotes). Malformed segments are skipped, never
 * thrown on.
 */
export const parseLinkHeader = (value: string): LinkHeaderEntry[] => {
  const entries: LinkHeaderEntry[] = [];
  for (const seg of splitTopLevel(value, ',')) {
    const m = /^\s*<([^>]*)>\s*(.*)$/.exec(seg);
    if (m === null) continue;
    const rest = m[2]!.trim();
    if (rest !== '' && !rest.startsWith(';')) continue;
    const params: Record<string, string> = {};
    for (const part of splitTopLevel(rest, ';')) {
      const eq = part.indexOf('=');
      if (eq === -1) continue;
      const name = part.slice(0, eq).trim().toLowerCase();
      if (name === '') continue;
      params[name] = unquote(part.slice(eq + 1));
    }
    entries.push({ uri: m[1]!, params });
  }
  return entries;
};

const isMarkdownType = (type: string | undefined): boolean => {
  if (type === undefined) return false;
  return type.split(';')[0]!.trim().toLowerCase() === 'text/markdown';
};

const hasRelToken = (rel: string | undefined, token: string): boolean => {
  if (rel === undefined) return false;
  return rel.split(/\s+/).some((t) => t.toLowerCase() === token);
};

const resolveHttp = (uri: string, base: URL): string | undefined => {
  try {
    const resolved = new URL(uri, base);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return undefined;
    return resolved.href;
  } catch {
    return undefined;
  }
};

/** First `rel=alternate` + `type=text/markdown` entry, resolved against base. */
export const markdownAlternateFromLinkHeader = (value: string | null, base: URL): string | undefined => {
  if (value === null || value === '') return undefined;
  for (const entry of parseLinkHeader(value)) {
    if (!hasRelToken(entry.params.rel, 'alternate') || !isMarkdownType(entry.params.type)) continue;
    const resolved = resolveHttp(entry.uri, base);
    if (resolved !== undefined) return resolved;
  }
  return undefined;
};

/** First `<link rel=alternate type=text/markdown href>` in the DOM, resolved against base. */
export const markdownAlternateFromDom = (dom: CheerioAPI, base: URL): string | undefined => {
  for (const el of dom('link[rel]').toArray()) {
    if (!hasRelToken(dom(el).attr('rel'), 'alternate')) continue;
    if (!isMarkdownType(dom(el).attr('type'))) continue;
    const href = dom(el).attr('href');
    if (href === undefined || href === '') continue;
    const resolved = resolveHttp(href, base);
    if (resolved !== undefined) return resolved;
  }
  return undefined;
};
