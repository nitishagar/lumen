/**
 * #58 stage 3: `--probe-agents` / `--probe-tokens` reach the engine only via
 * an explicit CLI launch flag. Real loopback server + real bin (spawn),
 * modelled on `audit-only.test.ts`; engine-config assertions go through the
 * exported pure `buildAuditConfig` seam.
 */
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ResolvedConfig } from '@lumen-seo/core';
import { spawnCli } from './spawn.js';
import { buildAuditConfig } from './composition/audit-adapter.js';
import { parseProbeTokens } from './cmd/audit.js';

const PAGE = `<!doctype html><html lang="en"><head><title>Probe fixture with a fine title</title>
<meta name="description" content="An adequately long meta description for the fixture page."></head>
<body><h1>Probe fixture</h1><p>hello</p></body></html>`;

let server: Server;
let base: string;
let dir: string;
let hits: number;

beforeAll(async () => {
  server = createServer((_req, res) => {
    hits += 1;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no loopback port');
  base = `http://127.0.0.1:${addr.port}`;
  dir = await mkdtemp(join(tmpdir(), 'lumen-probe-flags-'));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

describe('probe flags (stage 3)', () => {
  it('--probe-tokens without --probe-agents exits 2 naming the dependency', async () => {
    hits = 0;
    const res = await spawnCli(['audit', base, '--allow-private', '--probe-tokens', 'GPTBot', '--max-pages', '1'], {
      cwd: dir,
    });
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('--probe-tokens requires --probe-agents');
    expect(hits).toBe(0);
  });

  it('an invalid --probe-tokens value exits 2 before any request', async () => {
    hits = 0;
    const res = await spawnCli(
      ['audit', base, '--allow-private', '--probe-agents', '--probe-tokens', 'a b', '--max-pages', '1'],
      { cwd: dir },
    );
    expect(res.code).toBe(2);
    expect(res.stderr).toMatch(/invalid probe token/i);
    expect(hits).toBe(0);
  });

  it('token boundaries: empty string and >16 tokens are UsageErrors; duplicates dedupe', async () => {
    hits = 0;
    const empty = await spawnCli(
      ['audit', base, '--allow-private', '--probe-agents', '--probe-tokens', '', '--max-pages', '1'],
      { cwd: dir },
    );
    expect(empty.code).toBe(2);
    const many = await spawnCli(
      ['audit', base, '--allow-private', '--probe-agents', '--probe-tokens', Array.from({ length: 17 }, (_, i) => `T${'o'.repeat(i + 1)}ken`).join(','), '--max-pages', '1'],
      { cwd: dir },
    );
    expect(many.code).toBe(2);
    expect(many.stderr).toMatch(/at most 16/i);
    expect(hits).toBe(0);
  });

  it('parseProbeTokens dedupes preserving order and rejects bad input', () => {
    expect(parseProbeTokens('GPTBot,Claude-User,GPTBot')).toEqual(['GPTBot', 'Claude-User']);
    expect(parseProbeTokens('  GPTBot , , meta-externalagent ')).toEqual(['GPTBot', 'meta-externalagent']);
    expect(() => parseProbeTokens('')).toThrow(/must not be empty/);
    expect(() => parseProbeTokens('a b')).toThrow(/invalid probe token/);
    expect(() => parseProbeTokens('ok-token,__usage_ai-training')).toThrow(/invalid probe token/);
  });

  it('--probe-agents reaches buildAuditConfig as AuditConfig.probeAgents; absent without the flag', () => {
    const stubConfig = {
      crawl: { maxPages: 100, perHostMinDelayMs: 1000 },
      severityOverrides: {},
      gate: { includeDraftSpecs: false },
    } as unknown as ResolvedConfig;
    const input = { url: new URL('https://example.com/') };
    const withProbe = buildAuditConfig(input, stubConfig, { probeAgents: { tokens: ['GPTBot', 'GPTBot', 'Claude-User'] } }, undefined);
    expect(withProbe.probeAgents).toEqual({ tokens: ['GPTBot', 'GPTBot', 'Claude-User'] });
    const withoutProbe = buildAuditConfig(input, stubConfig, {}, undefined);
    expect(withoutProbe.probeAgents).toBeUndefined();
    const noTokens = buildAuditConfig(input, stubConfig, { probeAgents: {} }, undefined);
    expect(noTokens.probeAgents).toEqual({});
  });

  it('(f) a config holding every valid crawl key still cannot enable probing without the scope', () => {
    const fullCrawl = {
      maxPages: 10,
      maxDepth: 2,
      maxDurationMs: 1000,
      maxConcurrency: 2,
      perHostMinDelayMs: 500,
      allowPrivateHosts: [],
      checkExternal: false,
      externalLinkCap: 5,
      llmsTxtLinkCap: 5,
      markdownProbeCap: 5,
    };
    const stubConfig = {
      crawl: fullCrawl,
      severityOverrides: {},
      gate: { includeDraftSpecs: false },
    } as unknown as ResolvedConfig;
    const input = { url: new URL('https://example.com/') };
    // No scope at all (the stdio-MCP shape: buildDeps without probeAgents).
    expect(buildAuditConfig(input, stubConfig, undefined, undefined).probeAgents).toBeUndefined();
    expect(buildAuditConfig(input, stubConfig, {}, undefined).probeAgents).toBeUndefined();
    // Even a hostile extra key on the config object is never read (no such key exists).
    const hostile = { ...stubConfig, probeAgents: { tokens: ['GPTBot'] } } as unknown as ResolvedConfig;
    expect(buildAuditConfig(input, hostile, {}, undefined).probeAgents).toBeUndefined();
  });

  it('lumen mcp --probe-agents exits 2 (unknown flag — MCP launch cannot probe)', async () => {
    const res = await spawnCli(['mcp', '--probe-agents'], { cwd: dir });
    expect(res.code).toBe(2);
  });
});
