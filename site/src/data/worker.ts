/**
 * Deployed lumen Worker base URL (no trailing slash) — the endpoint the
 * /try widget talks to. `lumen-mcp` is deployed by Cloudflare Workers Builds
 * to `https://lumen-mcp.<subdomain>.workers.dev`; the endpoint field stays
 * editable so a visitor can paste a different endpoint (e.g. a local
 * `wrangler dev` URL) instead.
 */
export const WORKER_BASE_URL = 'https://lumen-mcp.nitishagar.workers.dev';
