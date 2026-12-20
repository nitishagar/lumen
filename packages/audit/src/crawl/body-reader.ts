import { AbortedError } from '@lumen-seo/core';

/**
 * Capped body reads (I15): Content-Length pre-check plus a capped stream
 * read. Oversized bodies abort the read — pages are skipped `oversized`;
 * sitemaps keep the truncated prefix (`keepPartial`) so their entries still
 * seed discovery, with a warning.
 */
export interface BodyResult {
  text: string;
  bytes: number;
  oversized: boolean;
}

const byteLength = (s: string): number => new TextEncoder().encode(s).length;

export const readBodyCapped = async (res: Response, cap: number, o: { keepPartial?: boolean } = {}): Promise<BodyResult> => {
  const declared = Number(res.headers.get('content-length'));
  if (res.body !== null && Number.isFinite(declared) && declared > cap) {
    await res.body.cancel().catch(() => {});
    return { text: '', bytes: declared, oversized: true };
  }
  if (res.body === null) {
    const text = await res.text();
    return { text, bytes: byteLength(text), oversized: false };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > cap) {
      await reader.cancel().catch(() => {});
      return { text: o.keepPartial === true ? text : '', bytes, oversized: true };
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode(); // flush the decoder
  return { text, bytes, oversized: false };
};

export interface BodyPrefix {
  text: string;
  /** Prefix bytes read (≤ cap) — check `truncated` before treating this as a size. */
  bytes: number;
  truncated: boolean;
}

/**
 * Bounded prefix read for probe rows (#58 stage 4): streams and stops at
 * the cap, returning the first bytes either way. Unlike `readBodyCapped`
 * it does not short-circuit to empty text when Content-Length exceeds the
 * cap, and `bytes` is the prefix length, never a full-size claim.
 */
export interface BodyPrefixOptions {
  /** Abort the read promptly (cancels the underlying stream reader). */
  readonly signal?: AbortSignal;
}

const abortError = (): AbortedError => new AbortedError('audit');

/** Race one promise with a caller signal so a slow-drip body cannot hang the probe. */
const raceSignal = async <T>(promise: Promise<T>, signal: AbortSignal | undefined, onAbort?: () => void): Promise<T> => {
  if (signal === undefined) return promise;
  if (signal.aborted) {
    onAbort?.();
    throw abortError();
  }
  return await new Promise<T>((resolve, reject) => {
    const abort = (): void => {
      onAbort?.();
      reject(abortError());
    };
    signal.addEventListener('abort', abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(err);
      },
    );
  });
};

export const readBodyPrefix = async (res: Response, cap: number, o: BodyPrefixOptions = {}): Promise<BodyPrefix> => {
  const slicePrefix = (bytes: Uint8Array): BodyPrefix => {
    const truncated = bytes.length > cap;
    const prefix = truncated ? bytes.subarray(0, cap) : bytes;
    return { text: new TextDecoder().decode(prefix), bytes: prefix.length, truncated };
  };
  if (res.body === null) {
    const text = await raceSignal(res.text(), o.signal);
    return slicePrefix(new TextEncoder().encode(text));
  }
  const reader = res.body.getReader();
  const cancelReader = (): void => {
    void reader.cancel().catch(() => {});
  };
  if (o.signal?.aborted === true) {
    cancelReader();
    throw abortError();
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await raceSignal(reader.read(), o.signal, cancelReader);
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return slicePrefix(all);
};

/**
 * Content-type classification: HTML flavors are parsed; everything else is
 * skipped `non_html`. An absent content-type is treated as HTML (lenient
 * default — rules then fire naturally on the parsed document).
 */
export const isHtmlContentType = (res: Response): boolean => {
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  if (ct === '') return true;
  return ct.includes('text/html') || ct.includes('application/xhtml+xml');
};
