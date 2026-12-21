import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { distDir, readDist, readSrc, siteRoot } from './helpers';

/**
 * THEME gate — pins the visible applair.in house theme applied to lumen:
 * 16px root, 1120px landing max width, global heading scale/weights,
 * translucent sticky nav, hero glow, pill buttons, text links with a
 * border-bottom that turns cyan, card/code/table/footer/404 shapes, and
 * `/try` markup hooks. All colours/values stay AA in both themes.
 */

const tokensCss = readFileSync(join(siteRoot, 'src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function blockBody(css: string, selector: string): string {
  const start = css.indexOf(selector);
  if (start === -1) throw new Error(`selector not found: ${selector}`);
  const open = css.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`unclosed block: ${selector}`);
}

function parseAllTokens(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of blockBody(css, selector).matchAll(/(--[a-z0-9-]+):\s*([^;]+);/gi)) {
    out[m[1] as string] = (m[2] as string).trim().replace(/\s+/g, ' ');
  }
  return out;
}

const dark = parseAllTokens(tokensCss, ':root {');
const light = parseAllTokens(tokensCss, '[data-theme="light"]');
const mediaLight = parseAllTokens(tokensCss, ':root:not([data-theme="dark"])');

const assets = join(distDir, 'assets');
const cssFiles = readdirSync(assets).filter((f) => f.endsWith('.css'));
const builtCss = cssFiles.map((f) => readFileSync(join(assets, f), 'utf8')).join('\n');
const tryCss = cssFiles
  .filter((f) => f.startsWith('try.'))
  .map((f) => readFileSync(join(assets, f), 'utf8'))
  .join('\n');

function channel(hex: string, part: number): number {
  return Number.parseInt(hex.slice(1 + part * 2, 3 + part * 2), 16) / 255;
}
function luminance(hex: string): number {
  const lin = [0, 1, 2].map((i) => {
    const c = channel(hex, i);
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}
function ratio(fg: string, bg: string): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(`${selector}{`);
  if (start === -1) return '';
  const open = css.indexOf('{', start);
  const end = css.indexOf('}', open);
  return css.slice(open + 1, end);
}

describe('THEME tokens and AA', () => {
  test('root scale, max width and radii match applair values', () => {
    expect(dark['--root-size']).toBe('16px');
    expect(dark['--max-landing']).toBe('1120px');
    expect(dark['--radius-code']).toBe('5px');
    expect(dark['--radius-card']).toBe('14px');
    expect(dark['--radius-btn']).toBe('8px');
  });

  test('new shape/theme tokens exist in all three theme blocks', () => {
    for (const key of [
      '--border-strong',
      '--nav-bg',
      '--glow-opacity',
      '--shadow',
      '--btn-primary-fg',
      '--btn-shadow',
      '--btn-shadow-hover',
      '--error',
    ]) {
      expect(dark[key], `dark ${key}`).toBeDefined();
      expect(light[key], `light ${key}`).toBeDefined();
      expect(mediaLight[key], `media-light ${key}`).toBeDefined();
    }
  });

  test('light block and no-JS media block are declaration-identical (hex, rgba, numeric)', () => {
    expect(mediaLight).toEqual(light);
  });

  test('hero kicker text passes AA over the composited violet glow in both themes', () => {
    const rgb = (hex: string): [number, number, number] => {
      const h = hex.replace('#', '');
      return [0, 1, 2].map((i) => Number.parseInt(h.slice(i * 2, i * 2 + 2), 16)) as [number, number, number];
    };
    const blend = (fg: string, bg: string, alpha: number): string => {
      const f = rgb(fg);
      const b = rgb(bg);
      return `#${f.map((v, i) => Math.round(v * alpha + b[i]! * (1 - alpha)).toString(16).padStart(2, '0')).join('')}`;
    };
    for (const [theme, tokens] of [['dark', dark], ['light', light]] as const) {
      const glow = blend(tokens['--accent-strong'] as string, tokens['--bg'] as string, Number(tokens['--glow-opacity']));
      const r = ratio(tokens['--accent-2'] as string, glow);
      expect(r, `${theme} kicker --accent-2 on glow ${glow} = ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('new text accent and error tokens pass WCAG AA on bg and surface in both themes', () => {
    for (const [theme, tokens] of [['dark', dark], ['light', light]] as const) {
      for (const [fg, bg] of [
        ['--accent-2', '--bg'],
        ['--accent-2', '--surface'],
        ['--error', '--bg'],
        ['--error', '--surface'],
        ['--btn-primary-fg', '--accent-strong'],
      ] as const) {
        const r = ratio(tokens[fg] as string, tokens[bg] as string);
        expect(r, `${theme} ${fg} on ${bg} = ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('THEME built CSS contract', () => {
  test('no stale 18px root / 1296px max-width', () => {
    expect(builtCss).not.toMatch(/--root-size:18px/);
    expect(builtCss).not.toMatch(/--max-landing:72rem/);
  });

  test('body uses applair 1.6 line-height and 16px root', () => {
    expect(ruleBody(builtCss, 'body')).toMatch(/line-height:1\.6/);
  });

  test('global heading scale, weights, hero and section heading overrides ship', () => {
    const h = builtCss.match(/h1,h2,h3,h4\{[^}]*\}/)?.[0] ?? '';
    expect(h).toMatch(/font-weight:700/);
    expect(h).toMatch(/line-height:1\.2/);
    expect(h).toMatch(/letter-spacing:-\.01em/);
    expect(builtCss).toMatch(/h1\{[^}]*font-size:clamp\(2\.25rem,\s*5vw\s*\+\s*1rem,\s*4\.25rem\)/);
    expect(builtCss).toMatch(/h1\{[^}]*font-weight:800/);
    expect(builtCss).toMatch(/h2\{[^}]*font-size:clamp\(1\.5rem,\s*2vw\s*\+\s*1rem,\s*2\.25rem\)/);
    expect(builtCss).toMatch(/h3\{[^}]*font-size:1\.2rem/);
  });

  test('hero has full-bleed radial glows and applair home heading/lead', () => {
    const hero = ruleBody(builtCss, '.hero');
    expect(hero).toMatch(/overflow:hidden/);
    expect(hero).toMatch(/isolation:isolate/);
    expect(hero).toMatch(/padding-block:clamp\(56px,\s*8vw,\s*120px\)\s+clamp\(48px,\s*6vw,\s*80px\)/);
    expect(builtCss).toMatch(/\.hero:before\{[^}]*background:radial-gradient\(closest-side, ?var\(--accent-strong\) 20%/);
    expect(builtCss).toMatch(/\.hero:after\{[^}]*background:radial-gradient\(closest-side, ?var\(--accent-2\) 20%/);
    expect(builtCss).toMatch(/\.hero:before,\.hero:after\{[^}]*opacity:var\(--glow-opacity\)/);
    expect(builtCss).toMatch(/\.hero-home h1\{[^}]*font-size:clamp\(2rem,\s*3\.4vw\s*\+\s*1rem,\s*3\.5rem\)/);
    expect(builtCss).toMatch(/\.hero \.lede\{[^}]*font-size:clamp\(1\.05rem,\s*1vw\s*\+\s*\.9rem,\s*1\.25rem\)/);
  });

  test('sticky translucent nav, pill CTA and cyan hover ship', () => {
    const header = ruleBody(builtCss, '.site-header');
    expect(header).toMatch(/position:sticky/);
    expect(header).toMatch(/background:var\(--nav-bg\)/);
    expect(header).toMatch(/backdrop-filter:saturate\(140%\) ?blur\(10px\)/);
    expect(ruleBody(builtCss, '.site-nav a.nav-cta')).toMatch(/background:var\(--text\)/);
    expect(ruleBody(builtCss, '.site-nav a.nav-cta')).toMatch(/color:var\(--bg\)/);
    expect(ruleBody(builtCss, '.site-nav a.nav-cta')).toMatch(/border-radius:999px/);
    expect(ruleBody(builtCss, '.site-nav a.nav-cta:hover')).toMatch(/background:var\(--accent-2\)/);
    expect(ruleBody(builtCss, '.site-nav a.nav-cta:hover')).toMatch(/color:var\(--bg\)/);
  });

  test('links are text-coloured with animated border, focus cyan offset 3', () => {
    const a = ruleBody(builtCss, 'a');
    expect(a).toMatch(/color:var\(--text\)/);
    expect(a).toMatch(/border-bottom:1px solid var\(--border-strong\)/);
    expect(a).toMatch(/transition:border-color (?:150ms|\.15s)(?: ease)?, ?color (?:150ms|\.15s)(?: ease)?/);
    expect(ruleBody(builtCss, 'a:hover')).toMatch(/border-bottom-color:var\(--accent-2\)/);
    const focus = builtCss.match(/:focus-visible\{[^}]*\}/)?.[0] ?? '';
    expect(focus).toMatch(/outline:2px solid var\(--accent-2\)/);
    expect(focus).toMatch(/outline-offset:3px/);
  });

  test('pill primary/ghost buttons use gradient, AA foreground and hover lift', () => {
    const btn = ruleBody(builtCss, '.btn');
    expect(btn).toMatch(/border-radius:999px/);
    expect(btn).toMatch(/padding:12px 20px/);
    expect(btn).toMatch(/font-weight:600/);
    const primary = ruleBody(builtCss, '.btn-primary');
    expect(primary).toMatch(/background:var\(--gradient\)/);
    expect(primary).toMatch(/color:var\(--btn-primary-fg\)/);
    expect(primary).toMatch(/box-shadow:var\(--btn-shadow\)/);
    expect(ruleBody(builtCss, '.btn-primary:hover')).toMatch(/transform:translateY\(-1px\)/);
    expect(ruleBody(builtCss, '.btn-ghost')).toMatch(/border-color:var\(--border-strong\)/);
    expect(ruleBody(builtCss, '.btn-ghost:hover')).toMatch(/border-color:var\(--accent-2\)/);
  });

  test('cards, inline code, pre, tables, footer and 404 shapes match', () => {
    expect(ruleBody(builtCss, '.install-box')).toMatch(/border-radius:var\(--radius-card\)/);
    expect(ruleBody(builtCss, '.install-box')).toMatch(/background:linear-gradient\(180deg, ?var\(--surface\)/);
    expect(ruleBody(builtCss, '.note')).toMatch(/border-left:3px solid var\(--accent-strong\)/);
    const code = builtCss.match(/(?:^|[},])code\{([^}]*)\}/)?.[1] ?? '';
    expect(code).toMatch(/font-size:\.92em|font-size:0\.92em/);
    expect(code).toMatch(/padding:2px 6px/);
    const pre = builtCss.match(/(?:^|[},])pre\{([^}]*)\}/)?.[1] ?? '';
    expect(pre).toMatch(/padding:12px 14px/);
    expect(pre).toMatch(/border-radius:var\(--radius-btn\)/);
    const table = ruleBody(builtCss, '.docs-prose table');
    expect(table).toMatch(/border:1px solid var\(--border\)/);
    expect(table).toMatch(/border-radius:var\(--radius-btn\)/);
    expect(table).toMatch(/font-size:\.94rem|font-size:0\.94rem/);
    expect(builtCss).toMatch(/\.docs-prose th[^{]*\{[^}]*background:var\(--surface\)/);
    expect(builtCss).toMatch(/\.docs-prose th[^{]*\{[^}]*font-family:var\(--font-sans\)/);
    const footer = ruleBody(builtCss, '.site-footer');
    expect(footer).toMatch(/border-top:1px solid var\(--border\)/);
    expect(builtCss).toMatch(/a\.plain[^{]*\.site-footer a[^{]*\{[^}]*border-bottom:none/);
    expect(ruleBody(builtCss, '.footer-col a:hover')).toMatch(/color:var\(--text\)/);
    expect(ruleBody(builtCss, '.error-page')).toMatch(/min-height:70vh/);
    const errH1 = ruleBody(builtCss, '.error-page h1');
    expect(errH1).toMatch(/font-size:6rem/);
    expect(errH1).toMatch(/background:var\(--gradient-text\)/);
    expect(errH1).toMatch(/background-clip:text/);
  });

  test('docs h2 divider spacing is roughly halved while keeping the rule', () => {
    const h2 = builtCss.match(/\.docs-prose>h2\{[^}]*\}/)?.[0] ?? '';
    expect(h2).toMatch(/border-top:1px solid var\(--border\)/);
    expect(h2).toMatch(/margin:1\.2em 0 \.5em|margin:1\.2em 0 0\.5em/);
    expect(h2).toMatch(/padding-top:\.6em|padding-top:0\.6em/);
  });

  test('landing h1 has a gradient span and theme-safe accent stops (AA)', () => {
    const html = readDist('index.html');
    expect(html).toMatch(/<h1[^>]*aria-label="See your site clearly\.">See your site <span class="grad">clearly\.<\/span><\/h1>/);
    expect(builtCss).toMatch(/\.hero \.grad\{[^}]*background:var\(--gradient-text\)/);
    for (const [theme, tokens] of [['dark', dark], ['light', light]] as const) {
      for (const fg of ['--accent', '--accent-2']) {
        const r = ratio(tokens[fg] as string, tokens['--bg'] as string);
        expect(r, `${theme} ${fg} gradient stop on bg = ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  test('responsive overrides no longer hide nav or shrink hero; table stays scrollable', () => {
    const base = readSrc('styles/base.css');
    expect(base).not.toMatch(/\.site-nav\s*\{\s*display:\s*none;/);
    expect(base).not.toMatch(/\.hero\s*\{\s*padding-block:\s*3rem 2\.5rem/);
    expect(base).toMatch(/@media \(max-width: 40rem\)[\s\S]*?\.site-nav a\.hide-sm/);
    expect(builtCss).not.toMatch(/@media \(max-width:50rem\)\{[^}]*\.site-nav\{display:none/);
    expect(builtCss).toMatch(/\.docs-prose table\{[^}]*overflow:(?:auto hidden|x:auto)/);
  });
});

describe('THEME markup hooks (content and URLs unchanged)', () => {
  test('landing hero is full-bleed home hero; all sections remain pagefind-scoped', () => {
    const html = readDist('index.html');
    expect(html).toContain('class="hero hero-home"');
    expect(html).toMatch(/<section class="hero hero-home"[^>]*data-pagefind-body/);
    expect(html.match(/data-pagefind-body/g)?.length ?? 0).toBeGreaterThanOrEqual(6);
  });

  test('header keeps nav visible with CTA and hides two links on small screens', () => {
    const html = readDist('index.html');
    expect(html).toMatch(/<a class="nav-cta" href="\/lumen\/try\/">try it<\/a>/);
    expect(html.match(/class="hide-sm"/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  test('/try uses hero + wrap, primary submit classes and note class', () => {
    const html = readDist('try/index.html');
    expect(html).toMatch(/<section class="hero"[^>]*data-pagefind-body/);
    expect(html).toContain('class="tryit-submit btn btn-primary"');
    expect(html.match(/tryit-submit btn btn-primary/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(html).toContain('class="hero-note"');
    expect(html).toContain('data-pagefind-body');
  });

  test('TryIt scoped styles drop old flat submit/input/card values and use new tokens', () => {
    expect(tryCss).toMatch(/\.tryit\[[^\]]+\]\{[^}]*background:var\(--hover\)/);
    expect(tryCss).toMatch(/\.tryit\[[^\]]+\]\{[^}]*border-color:var\(--border-strong\)|\.tryit\[[^\]]+\]\{[^}]*border:1px solid var\(--border-strong\)/);
    expect(tryCss).toMatch(/\.tryit-card\[[^\]]+\]\{[^}]*border-radius:var\(--radius-card\)/);
    expect(tryCss).toMatch(/\.tryit-error\[[^\]]+\]\{[^}]*border-color:var\(--error\)/);
    expect(tryCss).not.toContain('padding:.45rem .65rem');
    expect(tryCss).not.toMatch(/border-radius:var\(--radius-btn\)[^}]*background:var\(--bg\)/);
  });
});
