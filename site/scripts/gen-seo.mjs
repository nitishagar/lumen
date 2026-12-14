// gen-seo.mjs — post-build step: write dist/sitemap.xml + dist/robots.txt for
// the host being built (SITE_URL + SITE_BASE, same env astro.config.mjs
// reads). The site ships to two hosts (GitHub Pages under /lumen and
// lumen.applair.in from the domain root), so the committed public/ copies
// (GitHub Pages URLs) stay only as a fallback for builders that bypass
// `npm run build`; this step overwrites them in dist with host-correct URLs.
// Defaults reproduce the GitHub Pages URL set (sorted).
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';

const siteDir = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const distDir = join(siteDir, 'dist');

const siteUrl = (process.env.SITE_URL ?? 'https://nitishagar.github.io').replace(/\/+$/, '');
const rawBase = process.env.SITE_BASE ?? '/lumen';
const base = rawBase.replace(/\/+$/, '') || '/';
const prefix = base === '/' ? '' : base;

function htmlFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...htmlFiles(full));
      continue;
    }
    if (entry.endsWith('.html')) out.push(relative(distDir, full).split(sep).join('/'));
  }
  return out;
}

function toUrl(rel) {
  if (rel === 'index.html') return `${siteUrl}${prefix}/`;
  if (rel.endsWith('/index.html')) return `${siteUrl}${prefix}/${rel.slice(0, -'index.html'.length)}`;
  return `${siteUrl}${prefix}/${rel}`;
}

const locs = htmlFiles(distDir)
  .filter((p) => p !== '404.html')
  .map(toUrl)
  .sort();

const sitemap =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  locs.map((u) => `  <url><loc>${u}</loc></url>`).join('\n') +
  '\n</urlset>\n';
const robots = `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}${prefix}/sitemap.xml\n`;

writeFileSync(join(distDir, 'sitemap.xml'), sitemap);
writeFileSync(join(distDir, 'robots.txt'), robots);
process.stdout.write(`gen-seo: ${locs.length} urls for ${siteUrl}${prefix || '/'}\n`);
