/**
 * #57 P-cases: the v2.1 line parser (pure, fence/BOM/CRLF aware).
 * Case IDs from the issue ride in the test names.
 */
import { describe, expect, it } from 'vitest';
import { parseLlmsTxt } from './llms-txt-parse.js';

describe('parseLlmsTxt (#57 P-cases)', () => {
  it('P-v2.1: full valid file parses with no problems', () => {
    const parsed = parseLlmsTxt(
      '# Acme\n\n> The best widgets on the web.\n\nBase URL: https://example.com\n\n## Docs\n\n- [Guide](https://example.com/guide): start here\n- [API](/api)\n\n## Blog\n\n- [News](https://example.com/news)\n',
    );
    expect(parsed.problems).toEqual([]);
    expect(parsed.h1s).toEqual([{ text: 'Acme', line: 1 }]);
    expect(parsed.summary).toBe('The best widgets on the web.');
    expect(parsed.baseUrl).toBe('https://example.com/');
    expect(parsed.sections.map((s) => s.title)).toEqual(['Docs', 'Blog']);
    expect(parsed.sections[0]!.links).toEqual([
      { text: 'Guide', url: 'https://example.com/guide', notes: 'start here', line: 9 },
      { text: 'API', url: '/api', line: 10 },
    ]);
  });

  it('P-second-h1: a second H1 is a problem with its line', () => {
    const parsed = parseLlmsTxt('# One\n\n## A\n\n- [x](https://example.com/x)\n\n# Two\n');
    expect(parsed.h1s.map((h) => h.line)).toEqual([1, 7]);
    expect(parsed.problems).toEqual([{ line: 7, code: 'second-h1', message: 'second H1 (first at line 1)' }]);
  });

  it('P-preamble: H2 before any H1 and content before the H1 are problems', () => {
    const h2First = parseLlmsTxt('## Early\n\n# Late\n');
    expect(h2First.problems).toEqual([{ line: 1, code: 'h2-in-preamble', message: 'H2 before the first H1' }]);
    const contentFirst = parseLlmsTxt('Some intro text\n\n# Late\n');
    expect(contentFirst.problems).toEqual([{ line: 3, code: 'h1-in-preamble', message: 'H1 must come first (content at line 1)' }]);
  });

  it('P-fences: fenced # lines are not headings', () => {
    const parsed = parseLlmsTxt('# Real\n\n```\n# Not a heading\n## Not a section\n```\n\n## S\n\n- [x](https://example.com/x)\n');
    expect(parsed.h1s).toHaveLength(1);
    expect(parsed.sections.map((s) => s.title)).toEqual(['S']);
    expect(parsed.problems).toEqual([]);
  });

  it('P-base-url: bad Base URL is a problem; trailing slash normalised', () => {
    const bad = parseLlmsTxt('# T\n\nBase URL: not-a-url\n\n## S\n\n- [x](https://example.com/x)\n');
    expect(bad.baseUrl).toBeNull();
    expect(bad.problems).toEqual([{ line: 3, code: 'bad-base-url', message: 'Base URL is not an absolute http(s) URL: "not-a-url"' }]);
    const ok = parseLlmsTxt('# T\n\nBase URL: https://example.com/docs\n\n## S\n\n- [x](https://example.com/x)\n');
    expect(ok.baseUrl).toBe('https://example.com/docs/');
    expect(ok.problems).toEqual([]);
  });

  it('P-bad-link: malformed link items report their line; plain bullets are ignored', () => {
    const parsed = parseLlmsTxt('# T\n\n## S\n\n- [ok](https://example.com/ok)\n- [broken](https://example.com/broken\n- just a bullet\n');
    expect(parsed.sections[0]!.links.map((l) => l.text)).toEqual(['ok']);
    expect(parsed.problems).toEqual([{ line: 6, code: 'bad-link', message: 'malformed link item' }]);
  });

  it('P-empty-section: an H2 with no links is a problem at the H2 line', () => {
    const parsed = parseLlmsTxt('# T\n\n## Empty\n\nSome prose, no links.\n\n## Full\n\n- [x](https://example.com/x)\n');
    expect(parsed.problems).toEqual([{ line: 3, code: 'empty-section', message: 'section "Empty" has no links' }]);
  });

  it('P-optional: ## Optional yields an info note, never a failure', () => {
    const parsed = parseLlmsTxt('# T\n\n## Optional\n\n- [x](https://example.com/x)\n');
    expect(parsed.problems).toEqual([]);
    expect(parsed.notes).toEqual([{ line: 3, message: '## Optional has no special meaning in llms.txt v2.1' }]);
  });

  it('P-relative: relative links are captured as written; BOM/CRLF tolerated', () => {
    const parsed = parseLlmsTxt('\uFEFF# T\r\n\r\nBase URL: https://example.com\r\n\r\n## S\r\n\r\n- [rel](/docs/a)\r\n');
    expect(parsed.problems).toEqual([]);
    expect(parsed.sections[0]!.links).toEqual([{ text: 'rel', url: '/docs/a', line: 7 }]);
  });
});
