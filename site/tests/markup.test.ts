import { load } from 'cheerio';
import { describe, expect, test } from 'vitest';
import { builtHtmlFiles, builtJs, readDist, urlOf } from './helpers';

/**
 * Built-HTML markup hygiene:
 *  - Code.astro blocks render one clean row per source line with no template
 *    indentation/blank rows and copy clean text;
 *  - prose text never runs together across an inline tag boundary
 *    (e.g. "freeGoogle", "locally:quickstart", "health</a>opens");
 *  - the /try health link text is not duplicated by the script.
 */

const pages = builtHtmlFiles();

describe('built HTML code blocks', () => {
  test('every .code-block has clean terminal rows and no template whitespace', () => {
    let count = 0;
    for (const page of pages) {
      const $ = load(readDist(page));
      $('.code-block').each((_, block) => {
        count++;
        const code = $(block).find('pre code');
        expect(code.length, `${urlOf(page)} .code-block lacks pre code`).toBe(1);
        const codeEl = code[0]!;
        const strayText = code.contents().filter((_, node) => node.type === 'text' && (node.data ?? '').trim() !== '');
        expect(strayText.length, `${urlOf(page)} code has stray template text`).toBe(0);
        const lines = code.find('span.terminal-line');
        expect(lines.length, `${urlOf(page)} code has no terminal lines`).toBeGreaterThan(0);
        const full = code.text().replace(/\n$/, '');
        expect(full, `${urlOf(page)} code has blank rows`).not.toMatch(/\n\s*\n/);
        const rows = full.split('\n');
        expect(rows.length, `${urlOf(page)} code rows vs spans`).toBe(lines.length);
        lines.each((i, line) => {
          const text = $(line).text();
          expect(text.endsWith('\n'), `${urlOf(page)} line ${i} missing newline`).toBe(true);
          expect(text.slice(0, -1), `${urlOf(page)} line ${i} has a newline inside`).not.toContain('\n');
          expect(text.slice(0, -1), `${urlOf(page)} line ${i} has trailing whitespace`).not.toMatch(/\s$/);
          expect(text.slice(0, -1), `${urlOf(page)} line ${i} row mismatch`).toBe(rows[i]);
        });
        void codeEl;
      });
    }
    expect(count).toBeGreaterThan(0);
  });
});

describe('prose text does not run into inline tags', () => {
  const allowedBefore = new Set(['(', '[', '{', '<', '"', "'", '/', '-', '\u2018', '\u201c']);
  const allowedAfterStart = /^[\p{L}\p{N}(]/u;

  test('no built page has a missing space between text and em/a/strong/code', () => {
    const problems: string[] = [];
    for (const page of pages) {
      const $ = load(readDist(page));
      $('body')
        .find('em, a, strong, code')
        .each((_, el) => {
          const $el = $(el);
          if ($el.closest('pre, script, style, svg').length > 0) return;
          const own = $el.text();
          if (own === '') return;
          const prev = el.prev;
          const next = el.next;
          if (prev && prev.type === 'text' && prev.data) {
            const last = prev.data.slice(-1);
            if (/\S/.test(last) && !allowedBefore.has(last) && /^[\p{L}\p{N}-]/u.test(own)) {
              problems.push(`${urlOf(page)} before <${el.tagName}>: "${prev.data.slice(-30)}" | "${own.slice(0, 40)}"`);
            }
          }
          if (next && next.type === 'text' && next.data) {
            const first = next.data.slice(0, 1);
            if (/[\p{L}\p{N}]$/u.test(own) && allowedAfterStart.test(first)) {
              problems.push(`${urlOf(page)} after <${el.tagName}>: "${own.slice(-40)}" | "${next.data.slice(0, 30)}"`);
            }
          }
        });
    }
    expect(problems).toEqual([]);
  });
});

describe('/try health link copy', () => {
  test('script does not rewrite link text into a duplicated phrase', () => {
    expect(builtJs()).not.toContain('Worker health (opens /healthz)');
  });

  test('built /try note has a space after the Worker health link', () => {
    const html = readDist('try/index.html');
    expect(html).toMatch(/Worker health<\/a>\s*opens <code[^>]*>\/healthz<\/code> in a new tab/);
  });
});
