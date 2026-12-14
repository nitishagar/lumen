/**
 * #59 Phase 1: `FakeRoute.whenHeaders` — header-aware routing. Entries with
 * `whenHeaders` serve only matching requests (first match wins, repeatable);
 * anything else falls through to the plain entries in sequence. Failing-first:
 * `whenHeaders` does not exist.
 */
import { describe, expect, it } from 'vitest';
import { FakeFetcher } from './fake-fetcher.js';

const TARGET = 'https://example.com/a';

const fetcher = () =>
  new FakeFetcher({
    [TARGET]: [
      { whenHeaders: { accept: 'text/markdown' }, status: 200, contentType: 'text/markdown', body: '# A\n' },
      { status: 200, contentType: 'text/html', body: '<html></html>' },
    ],
  });

describe('FakeFetcher.whenHeaders (#59 Phase 1)', () => {
  it('serves the matching entry for the header, the default otherwise', async () => {
    const f = fetcher();
    const md = await f.fetch(new URL(TARGET), { headers: { Accept: 'text/markdown' } });
    expect(md.headers.get('content-type')).toBe('text/markdown');
    expect(await md.text()).toBe('# A\n');
    const html = await f.fetch(new URL(TARGET));
    expect(html.headers.get('content-type')).toBe('text/html');
  });

  it('header matches are repeatable and do not advance the plain sequence', async () => {
    const f = new FakeFetcher({
      [TARGET]: [
        { whenHeaders: { accept: 'text/markdown' }, status: 200, body: 'md' },
        { status: 200, body: 'first' },
        { status: 200, body: 'second' },
      ],
    });
    const u = new URL(TARGET);
    await expect(f.fetch(u, { headers: { Accept: 'text/markdown' } }).then((r) => r.text())).resolves.toBe('md');
    await expect(f.fetch(u).then((r) => r.text())).resolves.toBe('first');
    await expect(f.fetch(u, { headers: { Accept: 'text/markdown' } }).then((r) => r.text())).resolves.toBe('md');
    await expect(f.fetch(u).then((r) => r.text())).resolves.toBe('second');
  });

  it('matches header names case-insensitively; unmatched values fall through', async () => {
    const f = fetcher();
    const u = new URL(TARGET);
    await expect(f.fetch(u, { headers: { ACCEPT: 'text/markdown' } }).then((r) => r.text())).resolves.toBe('# A\n');
    await expect(f.fetch(u, { headers: { Accept: 'text/html' } }).then((r) => r.text())).resolves.toBe('<html></html>');
  });

  it('a whenHeaders-only route answers 404 to plain requests', async () => {
    const f = new FakeFetcher({
      [TARGET]: [{ whenHeaders: { accept: 'text/markdown' }, status: 200, body: 'md' }],
    });
    const res = await f.fetch(new URL(TARGET));
    expect(res.status).toBe(404);
  });
});

describe('FakeFetcher.whenProbe (#58 stage 4)', () => {
  const probed = () =>
    new FakeFetcher({
      [TARGET]: [
        { whenProbe: 'GPTBot', status: 403, contentType: 'text/html', body: 'walled' },
        { status: 200, contentType: 'text/html', body: 'open' },
      ],
    });

  it('serves the token entry to probes and the plain entry to baseline requests', async () => {
    const f = probed();
    const u = new URL(TARGET);
    await expect(f.fetch(u, { probeToken: 'GPTBot' }).then((r) => r.text())).resolves.toBe('walled');
    await expect(f.fetch(u).then((r) => r.text())).resolves.toBe('open');
    await expect(f.fetch(u, { probeToken: 'OtherBot' }).then((r) => r.text())).resolves.toBe('open');
  });

  it('probe matches are repeatable and never consume the plain sequence', async () => {
    const f = new FakeFetcher({
      [TARGET]: [
        { whenProbe: 'GPTBot', status: 403, body: 'walled' },
        { status: 200, body: 'first' },
        { status: 200, body: 'second' },
      ],
    });
    const u = new URL(TARGET);
    await expect(f.fetch(u, { probeToken: 'GPTBot' }).then((r) => r.text())).resolves.toBe('walled');
    await expect(f.fetch(u).then((r) => r.text())).resolves.toBe('first');
    await expect(f.fetch(u, { probeToken: 'GPTBot' }).then((r) => r.text())).resolves.toBe('walled');
    await expect(f.fetch(u).then((r) => r.text())).resolves.toBe('second');
  });

  it('whenProbe and whenHeaders combine: both must match', async () => {
    const f = new FakeFetcher({
      [TARGET]: [
        { whenProbe: 'GPTBot', whenHeaders: { accept: 'text/markdown' }, status: 200, body: 'md-walled' },
        { whenProbe: 'GPTBot', status: 403, body: 'walled' },
        { status: 200, body: 'open' },
      ],
    });
    const u = new URL(TARGET);
    await expect(
      f.fetch(u, { probeToken: 'GPTBot', headers: { Accept: 'text/markdown' } }).then((r) => r.text()),
    ).resolves.toBe('md-walled');
    await expect(f.fetch(u, { probeToken: 'GPTBot' }).then((r) => r.text())).resolves.toBe('walled');
    await expect(f.fetch(u, { headers: { Accept: 'text/markdown' } }).then((r) => r.text())).resolves.toBe('open');
  });
});
