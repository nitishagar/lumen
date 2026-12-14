/**
 * #59 Phase 1: RFC 8288 Link-header parsing + Markdown alternate discovery
 * (header + `<link>` tag). Failing-first: `link-header.ts` does not exist.
 */
import { describe, expect, it } from 'vitest';
import { makePage } from '../testing/page.js';
import {
  markdownAlternateFromDom,
  markdownAlternateFromLinkHeader,
  parseLinkHeader,
} from './link-header.js';

const BASE = new URL('https://example.com/docs/');

describe('parseLinkHeader (#59 Phase 1)', () => {
  it('parses multiple links with quoted params', () => {
    const entries = parseLinkHeader(
      '<https://a.test/x.md>; rel="alternate"; type="text/markdown", </y>; rel=alternate; type="text/html"',
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({ uri: 'https://a.test/x.md', params: { rel: 'alternate', type: 'text/markdown' } });
    expect(entries[1]).toEqual({ uri: '/y', params: { rel: 'alternate', type: 'text/html' } });
  });

  it('does not split on commas or semicolons inside quotes or URIs', () => {
    const entries = parseLinkHeader('</a,b>; title="x;y,z"; rel=alternate, </c>; rel=next');
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({ uri: '/a,b', params: { title: 'x;y,z', rel: 'alternate' } });
  });

  it('unescapes quoted pairs and lowercases param names', () => {
    const entries = parseLinkHeader('</a>; TITLE="p\\"q"; REL=Alternate');
    expect(entries).toEqual([{ uri: '/a', params: { title: 'p"q', rel: 'Alternate' } }]);
  });

  it('ignores malformed segments and empty input', () => {
    expect(parseLinkHeader('')).toEqual([]);
    expect(parseLinkHeader('not a link header')).toEqual([]);
    expect(parseLinkHeader('</ok>; rel=alternate, garbage')).toHaveLength(1);
  });
});

describe('markdownAlternateFromLinkHeader (#59 Phase 1)', () => {
  it('finds the markdown alternate and resolves it against the base', () => {
    expect(markdownAlternateFromLinkHeader('</guide.md>; rel=alternate; type="text/markdown"', BASE)).toBe(
      'https://example.com/guide.md',
    );
  });

  it('matches rel/type case-insensitively and tolerates type suffixes', () => {
    expect(
      markdownAlternateFromLinkHeader('</g.md>; REL="Alternate"; TYPE="Text/Markdown; charset=utf-8"', BASE),
    ).toBe('https://example.com/g.md');
  });

  it('returns undefined when nothing qualifies', () => {
    expect(markdownAlternateFromLinkHeader(null, BASE)).toBeUndefined();
    expect(markdownAlternateFromLinkHeader('', BASE)).toBeUndefined();
    expect(markdownAlternateFromLinkHeader('</y>; rel=alternate; type="text/html"', BASE)).toBeUndefined();
    expect(markdownAlternateFromLinkHeader('</y>; rel=next; type="text/markdown"', BASE)).toBeUndefined();
  });
});

describe('markdownAlternateFromDom (#59 Phase 1)', () => {
  const domOf = (head: string) =>
    makePage(`<!doctype html><html><head>${head}</head><body><h1>H</h1></body></html>`).dom;

  it('finds the link tag and resolves href against the base', () => {
    const dom = domOf('<link rel="alternate" type="text/markdown" href="/x.md">');
    expect(markdownAlternateFromDom(dom, BASE)).toBe('https://example.com/x.md');
  });

  it('ignores hreflang alternates and matches rel tokens + type case-insensitively', () => {
    const dom = domOf(
      '<link rel="alternate" hreflang="fr" href="/fr/">\n' +
        '<link rel="Alternate Stylesheet" TYPE="Text/Markdown" href="/s.md">',
    );
    expect(markdownAlternateFromDom(dom, BASE)).toBe('https://example.com/s.md');
  });

  it('skips tags without a usable href', () => {
    const dom = domOf('<link rel="alternate" type="text/markdown"><link rel="alternate" type="text/markdown" href="/ok.md">');
    expect(markdownAlternateFromDom(dom, BASE)).toBe('https://example.com/ok.md');
    expect(markdownAlternateFromDom(domOf('<link rel="alternate" type="text/markdown">'), BASE)).toBeUndefined();
  });
});
