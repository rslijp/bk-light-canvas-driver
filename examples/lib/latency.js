// Pure helpers for the URL latency monitor: measuring, classifying and history.

/** Colour classes, checked top to bottom. `null` latency means no reply. */
export const LEVELS = Object.freeze([
  { name: 'green', max: 100, color: '#00ff40' },
  { name: 'lime', max: 200, color: '#a0ff00' }, // 100–200 ms: between green and yellow
  { name: 'yellow', max: 1000, color: '#ffd000' },
  { name: 'orange', max: Infinity, color: '#ff6a00' },
]);
export const DOWN = Object.freeze({ name: 'red', color: '#ff0000' });

/**
 * Classify a latency sample.
 * green < 100 ms, lime 100–200 ms, yellow 200–1000 ms, orange ≥ 1 s, red = no reply.
 * @param {number|null} ms
 * @returns {{name: string, color: string}}
 */
export function classify(ms) {
  if (ms == null || !Number.isFinite(ms)) return DOWN;
  return LEVELS.find((l) => ms < l.max) ?? LEVELS[LEVELS.length - 1];
}

/**
 * Time one HTTP request until the response headers arrive.
 * Any HTTP response counts as a reply; network errors and timeouts do not.
 * @param {string} url
 * @param {{timeoutMs?: number, fetchImpl?: typeof fetch, now?: () => number}} [opts]
 * @returns {Promise<{ms: number|null, status?: number, error?: string}>}
 */
export async function measure(url, { timeoutMs = 5000, fetchImpl = fetch, now = () => performance.now() } = {}) {
  const start = now();
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const ms = now() - start;
    res.body?.cancel?.().catch(() => {}); // we only care about time-to-headers
    return { ms, status: res.status };
  } catch (err) {
    return { ms: null, error: err?.name === 'TimeoutError' ? `timeout ${timeoutMs}ms` : (err?.cause?.code ?? err?.message ?? String(err)) };
  }
}

/** Format a latency for the panel: "87", "1234", "12S" (≥ 10 s). */
export function formatMs(ms) {
  if (ms == null) return 'DOWN';
  const r = Math.round(ms);
  return r >= 10000 ? `${Math.round(r / 1000)}S` : String(r);
}

/** Fixed-size ring of recent samples (oldest first). */
export class History {
  constructor(size) {
    this.size = size;
    this.samples = [];
  }

  push(ms) {
    this.samples.push(ms);
    if (this.samples.length > this.size) this.samples.shift();
  }

  /**
   * Bar heights for a sparkline, log-scaled so 10 ms…10 s spans the full height.
   * A missing reply is a full-height bar (it is drawn red).
   */
  bars(height) {
    return this.samples.map((ms) => {
      if (ms == null) return height;
      const t = (Math.log10(Math.max(ms, 10)) - 1) / 3; // 10ms → 0, 10s → 1
      return Math.max(1, Math.min(height, Math.round(1 + t * (height - 1))));
    });
  }
}
