/**
 * Promise-based ACK matching (port of Python `AckWatcher` + `wait_for_ack`).
 * @module protocol/ackWatcher
 */
import {
  ACK_STAGE_ONE, ACK_STAGE_ONE_ALT, ACK_STAGE_TWO, ACK_STAGE_TWO_ALT, ACK_STAGE_THREE, bytesEqual,
} from './constants.js';
import { AckTimeoutError, DisplayClosedError } from '../errors.js';
import { noopLogger, hex } from '../log.js';

/** @typedef {'stage1'|'stage2'|'frame'} AckKind */
/** @typedef {'ACT1026'|'ACT1025'|'unknown'} Variant */

/**
 * @typedef {object} Clock
 * @property {(fn: () => void, ms: number) => any} setTimeout
 * @property {(handle: any) => void} clearTimeout
 */

/** Real timers. @type {Clock} */
export const systemClock = Object.freeze({
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h),
});

const PATTERNS = [
  [ACK_STAGE_ONE, 'stage1', 'ACT1026'],
  [ACK_STAGE_ONE_ALT, 'stage1', 'ACT1025'],
  [ACK_STAGE_TWO, 'stage2', 'ACT1026'],
  [ACK_STAGE_TWO_ALT, 'stage2', 'ACT1025'],
  [ACK_STAGE_THREE, 'frame', undefined],
];

/**
 * Classify a notification by exact byte equality, as Python does.
 * @param {ArrayLike<number>} bytes
 * @returns {{kind: AckKind|'unknown', variant?: 'ACT1026'|'ACT1025'}}
 */
export function classifyAck(bytes) {
  for (const [pattern, kind, variant] of PATTERNS) {
    if (bytesEqual(bytes, pattern)) return variant ? { kind, variant } : { kind };
  }
  return { kind: 'unknown' };
}

/** Receives notifications and resolves pending expectations. */
export class AckWatcher {
  /**
   * @param {{clock?: Clock, logger?: import('../log.js').Logger}} [options]
   */
  constructor({ clock = systemClock, logger = noopLogger } = {}) {
    this.clock = clock;
    this.logger = logger;
    /** Variant detected from the stage-1 ACK. @type {Variant} */
    this.variant = 'unknown';
    /** @type {Set<{kind: string, resolve: Function, reject: Function, cleanup: Function}>} */
    this.waiters = new Set();
  }

  /**
   * Feed one notification. ACKs that nobody is waiting for are ignored.
   * @param {Uint8Array} bytes
   */
  handle(bytes) {
    const { kind, variant } = classifyAck(bytes);
    this.logger.debug('RX', hex(bytes), kind);
    if (kind === 'stage1' && variant) this.variant = variant;
    if (kind === 'unknown') return;
    for (const w of this.waiters) {
      if (w.kind === kind) {
        w.cleanup();
        w.resolve(Uint8Array.from(bytes));
      }
    }
  }

  /**
   * Start waiting for an ACK. Call this *before* the write that triggers it, so an ACK
   * that arrives while the write is still in progress is not missed.
   * The promise rejects with {@link AckTimeoutError} (with `stage`) `timeoutMs` after the
   * timer starts, or with the abort reason when `signal` aborts. With `deferTimer` the timer
   * only starts when `start()` is called (Python starts its 5 s wait after the write).
   * Call `cancel()` if you will not await the promise.
   * @param {AckKind} kind
   * @param {number} timeoutMs
   * @param {AbortSignal} [signal]
   * @param {{deferTimer?: boolean}} [options]
   * @returns {{promise: Promise<Uint8Array>, cancel: () => void, start: () => void}}
   */
  expect(kind, timeoutMs, signal, { deferTimer = false } = {}) {
    let waiter;
    let timer = null;
    let startTimer;
    const promise = new Promise((resolve, reject) => {
      const onAbort = () => {
        waiter.cleanup();
        reject(signal.reason instanceof Error ? signal.reason : new DisplayClosedError());
      };
      startTimer = () => {
        if (timer !== null || !this.waiters.has(waiter)) return;
        timer = this.clock.setTimeout(() => {
          waiter.cleanup();
          reject(new AckTimeoutError(`no ${kind} ACK within ${timeoutMs} ms`, { stage: kind }));
        }, timeoutMs);
      };
      waiter = {
        kind,
        resolve,
        reject,
        cleanup: () => {
          if (timer !== null) this.clock.clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          this.waiters.delete(waiter);
        },
      };
      this.waiters.add(waiter);
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      if (!deferTimer) startTimer();
    });
    // Mark as handled: a rejection that lands before the caller awaits must not crash the process.
    promise.catch(() => {});
    return { promise, cancel: () => waiter.cleanup(), start: startTimer };
  }

  /**
   * Reject every pending expectation (e.g. on disconnect).
   * @param {Error} error
   */
  failAll(error) {
    for (const w of [...this.waiters]) {
      w.cleanup();
      w.reject(error);
    }
  }

  /** Number of pending expectations. @type {number} */
  get pending() {
    return this.waiters.size;
  }
}
