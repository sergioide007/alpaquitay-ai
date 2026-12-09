/**
 * Transient-vs-permanent error classification and bounded retry with exponential backoff +
 * jitter for provider calls. Pure: `sleep` is injectable so tests never wait.
 */

export type ProviderErrorKind = 'transient' | 'auth' | 'invalid' | 'unknown';

/** Provider errors embed the HTTP status as "... API error <status>: ...". */
export function classifyProviderError(err: unknown): ProviderErrorKind {
  const msg = err instanceof Error ? err.message : String(err);
  if (/\b(401|403)\b/.test(msg) || /unauthorized|forbidden|invalid api key|authentication/i.test(msg)) { return 'auth'; }
  if (/\b400\b/.test(msg) || /invalid request|bad request/i.test(msg)) { return 'invalid'; }
  if (/\b(429|500|502|503|504)\b/.test(msg) || /timeout|timed out|aborterror|econnreset|econnrefused|fetch failed|network/i.test(msg)) {
    return 'transient';
  }
  return 'unknown';
}

export function isTransientError(err: unknown): boolean {
  return classifyProviderError(err) === 'transient';
}

export interface RetryOptions {
  /** Extra attempts after the first call. Default 2 (3 total). */
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Injected for tests; defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable jitter source [0,1); defaults to Math.random. */
  random?: () => number;
}

const realSleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** Exponential backoff with full jitter: delay ∈ [0, min(max, base * 2^attempt)). */
export function backoffDelayMs(attempt: number, baseDelayMs = 500, maxDelayMs = 8000, random: () => number = Math.random): number {
  const cap = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
  return Math.floor(random() * cap);
}

/**
 * Run `fn`, retrying only transient errors with bounded exponential backoff + jitter.
 * Auth (401/403) and invalid-request (400) errors fail immediately — retrying cannot help.
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const retries = opts.retries ?? 2;
  const sleep = opts.sleep ?? realSleep;
  const random = opts.random ?? Math.random;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (!isTransientError(e) || attempt === retries) { throw e; }
      await sleep(backoffDelayMs(attempt, opts.baseDelayMs, opts.maxDelayMs, random));
    }
  }
  throw lastErr;
}
