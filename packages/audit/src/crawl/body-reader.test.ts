import { describe, expect, it } from 'vitest';
import { isHtmlContentType, readBodyCapped, readBodyPrefix } from './body-reader.js';
import { AbortedError } from '@lumen-seo/core';

const streamBody = (parts: string[]): ReadableStream<Uint8Array> => {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const p of parts) controller.enqueue(enc.encode(p));
      controller.close();
    },
  });
};

describe('readBodyPrefix (stage 4: probe rows)', () => {
  it('Content-Length beyond the cap still returns the first bytes (no empty short-circuit)', async () => {
    const res = new Response(streamBody(['x'.repeat(100)]), {
      headers: { 'content-length': '1000000' },
    });
    const got = await readBodyPrefix(res, 64);
    expect(got.bytes).toBe(64);
    expect(got.text).toBe('x'.repeat(64));
    expect(got.truncated).toBe(true);
  });

  it('a chunked body under the cap returns whole with truncated false', async () => {
    const res = new Response(streamBody(['hello ', 'world']));
    const got = await readBodyPrefix(res, 64);
    expect(got).toEqual({ text: 'hello world', bytes: 11, truncated: false });
  });

  it('a small string body returns whole', async () => {
    const got = await readBodyPrefix(new Response('tiny'), 64);
    expect(got).toEqual({ text: 'tiny', bytes: 4, truncated: false });
  });

  it('a null body returns empty, never truncated', async () => {
    const got = await readBodyPrefix(new Response(null, { status: 204 }), 64);
    expect(got).toEqual({ text: '', bytes: 0, truncated: false });
  });

  it('aborts a slow/hanging body promptly and cancels the stream reader', async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('x'));
      },
      cancel() {
        cancelled = true;
      },
    });
    const res = new Response(stream);
    const controller = new AbortController();
    const p = readBodyPrefix(res, 64, { signal: controller.signal });
    await Promise.resolve();
    controller.abort();
    await expect(p).rejects.toBeInstanceOf(AbortedError);
    expect(cancelled).toBe(true);
  });

  it('multi-byte characters straddling the cap do not throw and stay within the cap', async () => {
    const got = await readBodyPrefix(new Response('é'.repeat(100)), 64);
    expect(got.bytes).toBeLessThanOrEqual(64);
    expect(got.truncated).toBe(true);
  });
});

describe('readBodyCapped guards (unchanged behaviour)', () => {
  it('Content-Length beyond the cap short-circuits to oversized without reading', async () => {
    const res = new Response(streamBody(['x'.repeat(100)]), {
      headers: { 'content-length': '1000000' },
    });
    const got = await readBodyCapped(res, 64);
    expect(got).toEqual({ text: '', bytes: 1000000, oversized: true });
  });

  it('isHtmlContentType classifies as before', () => {
    expect(isHtmlContentType(new Response('', { headers: { 'content-type': 'text/html' } }))).toBe(true);
    expect(isHtmlContentType(new Response('', { headers: { 'content-type': 'application/json' } }))).toBe(false);
    expect(isHtmlContentType(new Response(null, { status: 200 }))).toBe(true); // absent content-type
  });
});
