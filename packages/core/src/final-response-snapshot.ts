/**
 * #58 review2: bounded snapshot of a final retryable response (429/5xx)
 * attached to RetryExhaustedError / RetryAfterCapError through a WeakMap so
 * it never appears in error messages, logs, JSON, or reports. The crawler
 * reads it only to run the pure challenge detector on final responses the
 * default retry-then-throw path would otherwise discard.
 */
export const FINAL_RESPONSE_SNAPSHOT_BODY_CAP = 65_536;
const SNAPSHOT_READ_TIMEOUT_MS = 2_000;
const SNAPSHOT_HEADER_NAMES = ['cf-mitigated', 'server', 'retry-after', 'content-type'] as const;

export interface FinalResponseSnapshot {
  readonly status: number;
  /** Headers of interest only (lower-cased names); never the full header map. */
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyPrefix: string;
}

const SNAPSHOTS = new WeakMap<object, FinalResponseSnapshot>();

/** Internal capability used by the core fetcher and the audit test fake; never enumerable. */
export const attachFinalResponseSnapshot = (error: object, snapshot: FinalResponseSnapshot): void => {
  SNAPSHOTS.set(error, snapshot);
};

/** Read the additive snapshot for a thrown retry error, if one was attached. */
export const getFinalResponseSnapshot = (error: unknown): FinalResponseSnapshot | undefined =>
  typeof error === 'object' && error !== null ? SNAPSHOTS.get(error) : undefined;

/** Read a size-capped snapshot from a final response; total (never throws). */
export const captureFinalResponseSnapshot = async (res: Response): Promise<FinalResponseSnapshot | undefined> => {
  try {
    const headers: Record<string, string> = {};
    for (const name of SNAPSHOT_HEADER_NAMES) {
      const value = res.headers.get(name);
      if (value !== null) headers[name] = value;
    }
    let bodyPrefix = '';
    if (res.body !== null) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('snapshot read timed out')), SNAPSHOT_READ_TIMEOUT_MS);
      });
      try {
        for (;;) {
          const { done, value } = await Promise.race([reader.read(), timeout]);
          if (done) break;
          chunks.push(value);
          total += value.byteLength;
          if (total > FINAL_RESPONSE_SNAPSHOT_BODY_CAP) {
            await reader.cancel().catch(() => {});
            break;
          }
        }
      } catch {
        await reader.cancel().catch(() => {});
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      const capped = new Uint8Array(Math.min(total, FINAL_RESPONSE_SNAPSHOT_BODY_CAP));
      let at = 0;
      for (const chunk of chunks) {
        if (at >= capped.length) break;
        const take = Math.min(chunk.byteLength, capped.length - at);
        capped.set(chunk.subarray(0, take), at);
        at += take;
      }
      bodyPrefix = new TextDecoder().decode(capped);
    }
    return { status: res.status, headers, bodyPrefix };
  } catch {
    return undefined;
  }
};
