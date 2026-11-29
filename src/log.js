/**
 * Tiny logger. Silent by default; `BK_LIGHT_DEBUG=1` logs to stderr,
 * like Python's `log_notifications`.
 * @module log
 */

/**
 * @typedef {object} Logger
 * @property {(...args: unknown[]) => void} debug
 * @property {(...args: unknown[]) => void} info
 * @property {(...args: unknown[]) => void} warn
 */

const noop = () => {};

/** A logger that discards everything. @type {Logger} */
export const noopLogger = Object.freeze({ debug: noop, info: noop, warn: noop });

/**
 * Create the default logger: stderr when `BK_LIGHT_DEBUG` is set (and not `0`/empty), else noop.
 * @param {Record<string, string|undefined>} [env=process.env]
 * @returns {Logger}
 */
export function createLogger(env = process.env) {
  const flag = env.BK_LIGHT_DEBUG;
  if (!flag || flag === '0' || flag === 'false') return noopLogger;
  const out = (level) => (...args) => console.error(`[bk-light] ${level}`, ...args);
  return { debug: out('debug'), info: out('info'), warn: out('warn') };
}

/**
 * Format bytes as upper-case hex separated by dashes, e.g. `08-00-01-80`
 * (same as Python `bytes_to_hex`).
 * @param {Uint8Array|ArrayLike<number>} bytes
 * @returns {string}
 */
export function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join('-');
}
