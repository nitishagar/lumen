import { defineConfig } from 'astro/config';
import process from 'node:process';

// Pages project site under https://nitishagar.github.io/lumen/ — every URL
// carries the /lumen base (RENAMES.md; BA-1). Static output only: the site
// static, except the /try widget which fetches the Worker REST API at runtime.
//
// Second host: lumen.applair.in serves the same site from the domain root.
// SITE_BASE / SITE_URL override the GitHub Pages defaults at build time
// (all internal links go through the base-aware u() helper, so no page
// changes are needed per host).
export default defineConfig({
  site: process.env.SITE_URL ?? 'https://nitishagar.github.io',
  base: process.env.SITE_BASE ?? '/lumen',
  output: 'static',
  build: { assets: 'assets' },
});
// The prerender entry in site/dist imports `cookie` at runtime; Node's
// walk-up resolution from site/dist must find astro's ESM cookie@2.x, not
// the CJS cookie@0.7.2 that @lumen-seo/mcp's express chain hoists to the
// repo root ("Named export 'parseCookie' not found"). vite.ssr.noExternal
// does not reach the prerender entry, so the fix is a direct `cookie`
// dependency in site/package.json: npm installs the ESM copy at
// site/node_modules/cookie — the first directory walk-up hits.
