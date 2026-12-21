/**
 * Workers Builds cutover gate (CFCI): the token-based GitHub Actions deploy
 * workflow is gone, its references are cleaned up, docs/release.md documents
 * the Git-connected Cloudflare Workers Builds settings, the Pages/release/CI/
 * canary workflows stay, and no remaining workflow consumes the retired
 * Cloudflare/Google repository secrets.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW_DIR = join(ROOT, '.github', 'workflows');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const normalize = (s) => s.replace(/\s+/g, ' ').trim();
const workflowFiles = () => readdirSync(WORKFLOW_DIR).filter((f) => /\.ya?ml$/.test(f)).sort();

describe('Workers Builds cutover (CFCI)', () => {
  it('removes the token-based deploy workflow', () => {
    expect(existsSync(join(WORKFLOW_DIR, 'deploy-worker.yml'))).toBe(false);
    expect(workflowFiles()).not.toContain('deploy-worker.yml');
  });

  it('removes deploy-worker references from docs, comments, scripts and workflows', () => {
    const checked = [
      'docs/release.md',
      'packages/mcp/worker/wrangler.jsonc',
      'scripts/ci/cli-smoke.mjs',
      'site/src/data/worker.ts',
    ];
    for (const file of checked) {
      expect(normalize(read(file)), `${file} still references deploy-worker`).not.toMatch(/deploy-worker/);
    }
    for (const file of workflowFiles()) {
      expect(read(`.github/workflows/${file}`), `${file} still references deploy-worker`).not.toMatch(/deploy-worker/);
    }
  });

  it('documents the exact Workers Builds settings in docs/release.md', () => {
    const doc = normalize(read('docs/release.md'));
    // Worker name + production branch
    expect(doc).toContain('lumen-mcp');
    expect(doc).toMatch(/Production branch\W+main/i);
    // Repo-root root directory, with explicit --config in the commands
    expect(doc).toMatch(/Root directory\W+(`?\/`?|repository root)/i);
    expect(doc).toContain('packages/mcp/worker/wrangler.jsonc');
    // Commands (npm exec picks the workspace-pinned Wrangler 4.132.0). Pin the
    // production deploy bullet separately so the Preview command cannot mask it.
    expect(doc).toContain('npm run build:worker -w @lumen-seo/mcp');
    expect(doc).toMatch(/\*\*Deploy command\*\*:\s*`npm exec --workspace=@lumen-seo\/mcp -- wrangler deploy --config worker\/wrangler\.jsonc`/);
    expect(doc).toMatch(/non-production branch \/ Preview command is `npm exec --workspace=@lumen-seo\/mcp -- wrangler deploy --config worker\/wrangler\.jsonc --dry-run`/);
    // Watch paths cover every imported workspace + lockfile (+ root tsconfig)
    for (const path of ['packages/mcp/*', 'packages/providers/*', 'packages/core/*', 'package-lock.json', 'package.json', 'tsconfig.base.json']) {
      expect(doc, `docs/release.md missing watch path ${path}`).toContain(path);
    }
    // Node version pinned to 22 for production and Preview base settings
    expect(doc).toContain('NODE_VERSION=22');
    expect(doc).toMatch(/Preview builds.*enabled/is);
    // Worker secrets persist across deploys and are set once by the owner
    expect(doc).toContain('LUMEN_PSI_KEY');
    expect(doc).toContain('LUMEN_CRUX_KEY');
    expect(doc).toMatch(/persist across Workers Builds deploys/i);
    expect(doc).toMatch(/set once by the owner/i);
  });

  it('wrangler.jsonc comments document persistent, once-set demo Worker secrets', () => {
    const config = normalize(read('packages/mcp/worker/wrangler.jsonc'));
    expect(config).toContain('LUMEN_PSI_KEY');
    expect(config).toContain('LUMEN_CRUX_KEY');
    expect(config).toMatch(/persist across Workers Builds deploys/i);
    expect(config).toMatch(/set once by the owner/i);
  });

  it('keeps the Pages, release, CI and canary workflows and drops the retired repo secrets', () => {
    const expectedNames = {
      'ci.yml': 'CI',
      'pages.yml': 'Deploy Pages',
      'release.yml': 'Release',
      'gray-canary.yml': 'gray-endpoint-canary',
    };
    const files = workflowFiles();
    for (const [file, name] of Object.entries(expectedNames)) {
      expect(files).toContain(file);
      expect(read(`.github/workflows/${file}`)).toMatch(new RegExp(`^name:\\s*['"]?${name}['"]?\\s*$`, 'm'));
    }
    let sawNodeAuthToken = false;
    for (const file of files) {
      const yaml = read(`.github/workflows/${file}`);
      for (const retired of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'GOOGLE_API_KEY']) {
        expect(yaml, `${file} still references ${retired}`).not.toContain(retired);
      }
      if (yaml.includes('secrets.NODE_AUTH_TOKEN')) sawNodeAuthToken = true;
    }
    // Guard against a vacuous scan: release.yml really is read here.
    expect(sawNodeAuthToken).toBe(true);
  });
});
