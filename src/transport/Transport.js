/**
 * The byte-pipe contract between {@link DisplaySession} and a physical link.
 *
 * A transport must provide:
 * - `connect({signal}?): Promise<void>` — connect, discover characteristics, subscribe to
 *   notifications; may honour the optional `AbortSignal` (aborted on session close)
 * - `disconnect(): Promise<void>` — idempotent, never throws, does not fire `onDisconnect`
 * - `write(bytes, {withResponse}): Promise<void>`
 * - `onNotify(cb): () => void` — returns an unsubscribe function
 * - `onDisconnect(cb): () => void` — unexpected link loss only
 * - `close(): Promise<void>` — optional; final disconnect + release of resources, called once
 *   by `DisplaySession.close()` (falls back to `disconnect()`)
 * - `connected: boolean`, `info: {id?, address?, name?, mtu?}`
 * @module transport/Transport
 */

const METHODS = ['connect', 'disconnect', 'write', 'onNotify', 'onDisconnect'];

/**
 * Check that `obj` implements the transport contract.
 * @param {unknown} obj
 * @returns {asserts obj is Transport}
 * @throws {TypeError}
 */
export function assertTransport(obj) {
  if (!obj || typeof obj !== 'object') throw new TypeError('transport must be an object');
  const missing = METHODS.filter((m) => typeof obj[m] !== 'function');
  if (!('connected' in obj)) missing.push('connected');
  if (missing.length) throw new TypeError(`transport is missing: ${missing.join(', ')}`);
}

/**
 * Base class with listener bookkeeping. Subclasses implement `connect`, `disconnect`,
 * `write` and `connected`, and call `emitNotify` / `emitDisconnect`.
 */
export class Transport {
  constructor() {
    /** @type {Set<(data: Uint8Array) => void>} */
    this._notifyListeners = new Set();
    /** @type {Set<(reason?: Error) => void>} */
    this._disconnectListeners = new Set();
  }

  /**
   * @param {{signal?: AbortSignal}} [_opts]
   * @returns {Promise<void>}
   */
  async connect(_opts) {
    throw new Error('not implemented');
  }

  /** @returns {Promise<void>} */
  async disconnect() {}

  /**
   * Final shutdown; the transport is not reused afterwards. Defaults to `disconnect()`.
   * @returns {Promise<void>}
   */
  async close() {
    await this.disconnect();
  }

  /**
   * @param {Uint8Array} _bytes
   * @param {{withResponse: boolean}} _opts
   * @returns {Promise<void>}
   */
  async write(_bytes, _opts) {
    throw new Error('not implemented');
  }

  /** @type {boolean} */
  get connected() {
    return false;
  }

  /** @type {{id?: string, address?: string|null, name?: string, mtu?: number}} */
  get info() {
    return {};
  }

  /**
   * @param {(data: Uint8Array) => void} cb
   * @returns {() => void} unsubscribe
   */
  onNotify(cb) {
    this._notifyListeners.add(cb);
    return () => this._notifyListeners.delete(cb);
  }

  /**
   * @param {(reason?: Error) => void} cb
   * @returns {() => void} unsubscribe
   */
  onDisconnect(cb) {
    this._disconnectListeners.add(cb);
    return () => this._disconnectListeners.delete(cb);
  }

  /** @param {Uint8Array} data */
  emitNotify(data) {
    for (const cb of [...this._notifyListeners]) cb(data);
  }

  /** @param {Error} [reason] */
  emitDisconnect(reason) {
    for (const cb of [...this._disconnectListeners]) cb(reason);
  }
}
