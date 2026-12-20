/**
 * #58 review3: real-CLI baseline semantics for findings on skipped challenged
 * pages (seed and inner), including --baseline --fail-threshold warning exits.
 */
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnCli } from './spawn.js';

const CHALLENGE = '<html><head><title>Just a moment...</title></head><body>challenge</body></html>';
const ROBOTS = 'User-agent: *\nAllow: /\n';
const PAGE = '<!doctype html><html lang="en"><head><title>Example page title</title></head><body><a href="/inner">inner</a></body></html>';

let server: Server;
let dir: string;
let base: string;
let seedMode: 'ok' | 'challenge' | 'plain' = 'ok';
let innerMode: 'ok' | 'challenge' | 'plain' = 'ok';

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(ROBOTS);
      return;
    }
    if (path === '/sitemap.xml') {
      res.writeHead(404);
      res.end('');
      return;
    }
    const mode = path === '/' ? seedMode : path === '/inner' ? innerMode : 'ok';
    if (mode === 'challenge') {
      res.writeHead(503, { 'retry-after': '0', 'content-type': 'text/html' });
      res.end(CHALLENGE);
      return;
    }
    if (mode === 'plain') {
      res.writeHead(503, { 'retry-after': '0', 'content-type': 'text/html' });
      res.end('<html><body>busy</body></html>');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${addr.port}`;
  dir = await mkdtemp(join(tmpdir(), 'lumen-baseline-skipped-'));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

const audit = (args: string[]) =>
  spawnCli(['audit', base, '--allow-private', '--only', 'bot-challenge', ...args], {
    cwd: dir,
    env: { LUMEN_HISTORY_DIR: join(dir, '.lumen', 'history') },
  });

interface BaselineDoc {
  baseline?: { new: { ruleId: string }[]; existingCount: number; fixed: string[]; unknownCount: number };
}

describe.each(['seed', 'inner'] as const)('review3 baseline on skipped challenged %s page (real CLI)', (which) => {
  it('existing/new/unknown plus --baseline --fail-threshold warning exit codes', async () => {
    const setMode = (target: 'challenge' | 'plain' | 'ok'): void => {
      if (which === 'seed') seedMode = target;
      else innerMode = target;
    };
    seedMode = which === 'seed' ? 'ok' : 'ok';
    innerMode = which === 'inner' ? 'ok' : 'ok';
    const baselinePath = join(dir, `${which}-skipped-baseline.json`);
    const plainBaselinePath = join(dir, `${which}-skipped-plain-baseline.json`);

    // existing: baseline created from the skipped challenge, rerun identical.
    setMode('challenge');
    expect((await audit(['--update-baseline', baselinePath])).code).toBe(0);
    const existing = await audit(['--baseline', baselinePath, '--fail-threshold', 'warning', '--json']);
    expect(existing.code, existing.stdout + existing.stderr).toBe(0);
    const existingDoc = JSON.parse(existing.stdout) as BaselineDoc;
    expect(existingDoc.baseline).toMatchObject({ existingCount: 1, unknownCount: 0, new: [], fixed: [] });
    // control: the same run without --baseline gates at warning threshold
    expect((await audit(['--fail-threshold', 'warning', '--json'])).code).toBe(1);

    // new: baseline from a skipped plain 503 (no challenge finding), then challenge appears.
    setMode('plain');
    expect((await audit(['--update-baseline', plainBaselinePath])).code).toBe(0);
    setMode('challenge');
    const fresh = await audit(['--baseline', plainBaselinePath, '--fail-threshold', 'warning', '--json']);
    expect(fresh.code, fresh.stdout + fresh.stderr).toBe(1);
    const freshDoc = JSON.parse(fresh.stdout) as BaselineDoc;
    expect(freshDoc.baseline?.new.map((i) => i.ruleId)).toContain('bot-challenge');

    // unknown: baseline has the challenge entry; skipped page no longer carries it.
    setMode('plain');
    const unknown = await audit(['--baseline', baselinePath, '--fail-threshold', 'warning', '--json']);
    expect(unknown.code, unknown.stdout + unknown.stderr).toBe(0);
    const unknownDoc = JSON.parse(unknown.stdout) as BaselineDoc;
    expect(unknownDoc.baseline).toMatchObject({ existingCount: 0, unknownCount: 1, new: [], fixed: [] });
  }, 60_000);
});
