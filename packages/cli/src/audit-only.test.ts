/**
 * #60 Phase 1: `--only` reaches the engine on the real CLI path (regression:
 * `composition/node.ts` rebuilt the scope without `only`, so `--only` was
 * silently ignored and even a bogus token audited the target). Real loopback
 * server + real bin, modelled on `allow-private.spawn.test.ts`.
 */
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnCli } from './spawn.js';

const PAGE = `<!doctype html><html lang="en"><head><title>Only fixture with a fine title</title>
<meta name="description" content="An adequately long meta description for the fixture page."></head>
<body><h1>Only fixture</h1><p>hello</p></body></html>`;

const AGENT_RULE_IDS = ['ai-bot-wall', 'ai-crawler-access', 'llms-txt', 'content-in-raw-html', 'ai-policy-consistency', 'markdown-negotiation'];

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
  dir = await mkdtemp(join(tmpdir(), 'lumen-audit-only-'));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

describe('--only on the real CLI path (#60)', () => {
  it('--only bogus-token exits 2 with the ConfigError text and zero requests', async () => {
    hits = 0;
    const res = await spawnCli(['audit', base, '--allow-private', '--only', 'bogus-token', '--max-pages', '1'], { cwd: dir });
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('unknown category or rule id');
    expect(res.stderr).toContain('bogus-token');
    expect(hits).toBe(0); // rule-set validation runs before the robots gate
  });

  it('--only agents runs exactly the agent rules', async () => {
    const res = await spawnCli(
      ['audit', base, '--allow-private', '--only', 'agents', '--max-pages', '1', '--fail-threshold', 'off', '--format', 'json'],
      { cwd: dir, env: { LUMEN_HISTORY_DIR: join(dir, '.lumen', 'history') } },
    );
    expect([0, 1]).toContain(res.code);
    const doc = JSON.parse(res.stdout) as { pages: { issues: { ruleId: string }[] }[] };
    const ruleIds = doc.pages.flatMap((p) => p.issues.map((i) => i.ruleId));
    expect(ruleIds.length).toBeGreaterThan(0);
    for (const id of ruleIds) {
      expect(AGENT_RULE_IDS, `non-agent rule ran under --only agents: ${id}`).toContain(id);
    }
  });

  it('--only ai-search still works and prints a deprecation note', async () => {
    const res = await spawnCli(
      ['audit', base, '--allow-private', '--only', 'ai-search', '--max-pages', '1', '--fail-threshold', 'off', '--format', 'json'],
      { cwd: dir, env: { LUMEN_HISTORY_DIR: join(dir, '.lumen', 'history') } },
    );
    expect([0, 1]).toContain(res.code);
    expect(res.stderr).toContain('ai-search');
    expect(res.stderr.toLowerCase()).toContain('deprecat');
    const doc = JSON.parse(res.stdout) as { pages: { issues: { ruleId: string }[] }[] };
    const ruleIds = doc.pages.flatMap((p) => p.issues.map((i) => i.ruleId));
    expect(ruleIds.length).toBeGreaterThan(0);
    for (const id of ruleIds) {
      expect(AGENT_RULE_IDS, `non-agent rule ran under --only ai-search: ${id}`).toContain(id);
    }
  });
});
