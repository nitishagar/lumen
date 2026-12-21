# Release runbook

How a lumen version gets from `main` to npm + GitHub Releases. The whole
pipeline is tag-driven; nothing publishes from a laptop.

## One-time setup

1. **npm scope** — the org/scope `@lumen-seo` must exist on npmjs.com and be
   owned by the publishing account. Create it once at
   <https://www.npmjs.com/org/create> (a free individual scope works for
   `--access public` packages).
2. **Automation token** — create an npm *granular access token* with
   "Read and write" permission limited to the `@lumen-seo` scope packages
   (<https://www.npmjs.com/settings/<user>/tokens/granular-access-tokens/new>).
3. **Repository secret** — add it as `NODE_AUTH_TOKEN` in
   *Settings → Secrets and variables → Actions*. Without it, `release.yml`
   creates the GitHub Release and **skips npm publish with a notice** (this is
   why v0.1.0 shipped a Release but no packages on the registry).

## Worker deploys (Cloudflare Workers Builds)

The `lumen-mcp` Worker is deployed by Cloudflare Workers Builds from the
Git-connected `nitishagar/lumen` repository (no GitHub Actions token). Set
these in the Worker's Cloudflare dashboard (**Settings** > **Build**):

- **Worker name**: `lumen-mcp` (must match `name` in
  `packages/mcp/worker/wrangler.jsonc`).
- **Production branch**: `main`.
- **Root directory**: `/` (repository root: the npm workspaces lockfile and
  workspace manifests live here; the Wrangler config is
  `packages/mcp/worker/wrangler.jsonc`, so the commands pass `--config`).
- **Build command**: `npm run build:worker -w @lumen-seo/mcp`.
- **Deploy command**:
  `npm exec --workspace=@lumen-seo/mcp -- wrangler deploy --config worker/wrangler.jsonc`.
- **Build watch paths (includes)**: `packages/mcp/*`, `packages/providers/*`,
  `packages/core/*`, `package-lock.json`, `package.json`,
  `tsconfig.base.json`; excludes: none (`[]`). The Worker bundle imports only
  the mcp, providers and core workspaces (verified from the esbuild metafile),
  so those paths cover every workspace it reads.
- **Node version**: build variable `NODE_VERSION=22` in both the production
  settings and the Preview base config (the build image default is Node 24;
  the repo targets Node 22). Leave npm at the build-image default (10.9.2).
- **Preview builds**: enabled. The non-production branch / Preview command is
  `npm exec --workspace=@lumen-seo/mcp -- wrangler deploy --config worker/wrangler.jsonc --dry-run`
  — validation only, no upload, so feature branches never deploy production.
- **Worker runtime secrets**: `LUMEN_PSI_KEY` and `LUMEN_CRUX_KEY` are Worker
  secrets, not build variables. They persist across Workers Builds deploys and
  are set once by the owner:

  ```bash
  npm exec --workspace=@lumen-seo/mcp -- wrangler secret put LUMEN_PSI_KEY --config worker/wrangler.jsonc
  npm exec --workspace=@lumen-seo/mcp -- wrangler secret put LUMEN_CRUX_KEY --config worker/wrangler.jsonc
  ```

  Unset keeps header-only BYOK (the `/try` demo then has no owner quota key).
  The old workflow's `GOOGLE_API_KEY` repository secret only existed to
  provision these two secrets and is no longer read by any workflow.

## Per release

1. **Prepare** — fold `[Unreleased]` in [CHANGELOG.md](../CHANGELOG.md) into a
   `## [X.Y.Z] — YYYY-MM-DD` heading and update the compare links at the
   bottom. Land it on `main` through the usual PR flow.
2. **Dry-run the publish plan** (no registry access needed):

   ```bash
   node scripts/ci/publish-workspaces.mjs --tag vX.Y.Z --dry-run
   ```

   It should print the topological order `core → audit → providers → mcp → cli`
   with the exact version each manifest gets.
3. **Tag and push**:

   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

   Strict SemVer only (`vMAJOR.MINOR.PATCH`) — the publish script rejects
   anything else.
4. **What the workflow does** — `release.yml` runs the full `npm run validate`
   gate (typecheck + lint + worker build + site build + all tests + CLI
   smoke), creates the GitHub Release idempotently (`--generate-notes`), then
   publishes the five workspaces in dependency order with `--access public`.
   Manifest rewrites (version, `private` removal, pinned `@lumen-seo/*`
   ranges) happen runner-local only; nothing is committed back.
5. **Paste the changelog** into the GitHub Release body (the generated notes
   are a PR list; the changelog is the human-readable part).
6. **Verify**:

   ```bash
   npm view @lumen-seo/cli version        # → X.Y.Z
   npx -y @lumen-seo/cli audit https://example.com --max-pages 3
   ```

   A rerun of the same tag is safe: duplicate publishes (403/409) are treated
   as idempotent success, so a partially-published set completes green.

## Publishing model

The publish pipeline compiles each workspace (`npm run build -w <pkg>`,
tsc → `dist/` JS + `.d.ts`) and repoints `exports` at `dist/` in the
runner-local manifest rewrite — Node >= 22.18 refuses type-stripped `.ts`
under `node_modules`, so registry artifacts must be compiled. The TypeScript
sources remain the repo's source of truth; nothing build-related is committed.
