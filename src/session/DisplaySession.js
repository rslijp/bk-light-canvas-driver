/**
 * Protocol state machine on top of a {@link Transport}: connect, handshake once per
 * connection, send frames and await their ACK, periodic validation. Sends are serialised.
 * Port of Python `BleDisplaySession`, including its retry/reconnect strategy:
 * every operation gets `1 + maxRetries` attempts; a retryable failure
 * ({@link AckTimeoutError}, {@link TransportError}, {@link DeviceNotFoundError}) drops the link, waits
 * `reconnectDelayMs`, then reconnects and handshakes again.
 * @module session/DisplaySession
 */
import { EventEmitter } from 'node:events';
import {
  HANDSHAKE_FIRST, HANDSHAKE_SECOND, FRAME_VALIDATION, DEFAULTS, toBytes,
} from '../protocol/constants.js';
import { AckWatcher, systemClock } from '../protocol/ackWatcher.js';
import { buildFrame } from '../protocol/frame.js';
import { assertTransport } from '../transport/Transport.js';
import {
  BkLightError, AckTimeoutError, TransportError, DeviceNotFoundError, DisplayClosedError,
} from '../errors.js';
import { noopLogger, hex } from '../log.js';

/**
 * @typedef {object} SessionOptions
 * @property {number} [ackTimeoutMs=5000]
 * @property {number} [handshakeDelayMs=200] pause after each handshake step
 * @property {number} [frameDelayMs=50] pause after each frame ACK
 * @property {number} [validationEvery=30] send FRAME_VALIDATION every N frames, 0 disables
 * @property {number} [maxRetries=3] retries after the first attempt
 * @property {number} [reconnectDelayMs=2000]
 * @property {number} [writeTimeoutMs=10000] a write that does not settle in time fails with a retryable TransportError
 * @property {number} [connectTimeoutMs=20000] whole `transport.connect()` (scan included); aborts it on expiry
 * @property {'withResponse'|'withoutResponse'} [frameWrite='withResponse']
 * @property {import('../protocol/ackWatcher.js').Clock} [clock]
 * @property {import('../log.js').Logger} [logger]
 */

/**
 * Drives one panel through a transport.
 * Events: `connect` (transport info), `disconnect` (reason), `reconnect` ({attempt, error}).
 */
export class DisplaySession extends EventEmitter {
  /**
   * @param {import('../transport/Transport.js').Transport} transport
   * @param {SessionOptions} [options]
   */
  constructor(transport, options = {}) {
    super();
    assertTransport(transport);
    const o = { ...DEFAULTS, frameWrite: 'withResponse', ...stripUndefined(options) };
    if (o.frameWrite !== 'withResponse' && o.frameWrite !== 'withoutResponse') {
      throw new RangeError(`frameWrite must be 'withResponse' or 'withoutResponse', got ${o.frameWrite}`);
    }
    for (const k of ['ackTimeoutMs', 'handshakeDelayMs', 'frameDelayMs', 'validationEvery', 'maxRetries', 'reconnectDelayMs', 'writeTimeoutMs', 'connectTimeoutMs']) {
      if (!Number.isFinite(o[k]) || o[k] < 0) throw new RangeError(`${k} must be a number >= 0, got ${o[k]}`);
    }
    this.transport = transport;
    this.options = o;
    this.clock = o.clock ?? systemClock;
    this.logger = o.logger ?? noopLogger;
    this.watcher = new AckWatcher({ clock: this.clock, logger: this.logger });
    /** True once the handshake completed on the current connection. */
    this.primed = false;
    this.framesSinceValidation = 0;
    this.closed = false;
    this._abort = new AbortController();
    this._tail = Promise.resolve();
    this._unsubscribe = [
      transport.onNotify((data) => this.watcher.handle(data)),
      transport.onDisconnect((reason) => this._onLinkLost(reason)),
    ];
  }

  /** Panel variant detected during the handshake. @type {'ACT1026'|'ACT1025'|'unknown'} */
  get variant() {
    return this.watcher.variant;
  }

  /** @type {boolean} */
  get connected() {
    return !!this.transport.connected;
  }

  /**
   * Connect and handshake now (otherwise this happens on the first frame).
   * Like Python `__aenter__`, the connection itself gets `1 + maxRetries` attempts;
   * the handshake then runs under the normal retry loop.
   * @returns {Promise<void>}
   */
  open() {
    return this._enqueue(async () => {
      await this._ensureConnected();
      await this._withRetry(async () => {});
    });
  }

  /**
   * Send PNG bytes (already in the panel's orientation).
   * @param {Uint8Array} png
   * @returns {Promise<void>}
   */
  sendPng(png) {
    return this.sendFrame(buildFrame(png));
  }

  /**
   * Send a complete frame (see {@link buildFrame}) and wait for its ACK.
   * @param {Uint8Array} frame
   * @returns {Promise<void>}
   */
  sendFrame(frame) {
    return this._enqueue(() => this._withRetry(() => this._sendOnce(frame)));
  }

  /**
   * Abort pending waits, disconnect, then let the in-flight operation settle. Idempotent.
   * @returns {Promise<void>}
   */
  async close() {
    if (this.closed) return;
    this.closed = true;
    const err = new DisplayClosedError('session closed');
    this._abort.abort(err);
    this.watcher.failAll(err);
    for (const off of this._unsubscribe) off();
    this.primed = false;
    try {
      await (typeof this.transport.close === 'function' ? this.transport.close() : this.transport.disconnect());
    } catch (e) {
      this.logger.debug('close error ignored', e);
    }
    await this._tail;
  }

  _enqueue(task) {
    if (this.closed) return Promise.reject(new DisplayClosedError('session closed'));
    const run = this._tail.then(() => {
      if (this.closed) throw new DisplayClosedError('session closed');
      return task();
    });
    this._tail = run.catch(() => {});
    return run;
  }

  /** Python `send_frame` loop: connect, handshake if needed, run `task`, retry on link errors. */
  async _withRetry(task) {
    const { maxRetries, reconnectDelayMs } = this.options;
    for (let attempt = 1; ; attempt++) {
      try {
        // single connect attempt: this loop already retries (Python nests a second
        // loop here, giving (1+maxRetries)² scans before a vanished panel is reported)
        await this._ensureConnected({ retry: false });
        if (!this.primed) await this._handshake();
        return await task();
      } catch (err) {
        if (this.closed || !isRetryable(err)) throw err;
        this.framesSinceValidation = 0;
        await this._safeDisconnect();
        if (attempt > maxRetries) throw err;
        this.logger.warn(`attempt ${attempt} failed (${err.message}), reconnecting`);
        this.emit('reconnect', { attempt, error: err });
        await this._sleep(reconnectDelayMs);
      }
    }
  }

  /**
   * Python `_connect`: `1 + maxRetries` connection attempts, or a single one with
   * `retry: false` (used inside {@link DisplaySession#_withRetry}).
   */
  async _ensureConnected({ retry = true } = {}) {
    if (this.transport.connected) return;
    const maxAttempts = retry ? 1 + this.options.maxRetries : 1;
    for (let attempt = 1; ; attempt++) {
      try {
        await this._connectOnce();
        break;
      } catch (e) {
        const err = this.closed ? new DisplayClosedError('session closed') : wrap(e, 'connect failed');
        if (!isRetryable(err) || attempt >= maxAttempts) {
          await this._safeDisconnect();
          throw err;
        }
        await this._sleep(this.options.reconnectDelayMs);
      }
    }
    this.primed = false;
    this.framesSinceValidation = 0;
    this.logger.info('connected', this.transport.info);
    this.emit('connect', this.transport.info);
  }

  /** One `transport.connect()`, aborted on close or after `connectTimeoutMs`. */
  async _connectOnce() {
    const ac = new AbortController();
    const { connectTimeoutMs } = this.options;
    const onClose = () => ac.abort(this._abort.signal.reason);
    this._abort.signal.addEventListener('abort', onClose, { once: true });
    try {
      await this._bounded(this.transport.connect({ signal: ac.signal }), connectTimeoutMs, () => {
        const err = new TransportError(`connect did not finish within ${connectTimeoutMs} ms`);
        ac.abort(err);
        return err;
      });
    } finally {
      this._abort.signal.removeEventListener('abort', onClose);
    }
  }

  async _handshake() {
    await this._request('stage1', HANDSHAKE_FIRST, false);
    await this._sleep(this.options.handshakeDelayMs);
    try {
      await this._request('stage2', HANDSHAKE_SECOND, false);
    } catch (err) {
      if (!(err instanceof AckTimeoutError)) throw err;
      this.logger.debug('handshake stage two skipped');
    }
    await this._sleep(this.options.handshakeDelayMs);
    this.primed = true;
  }

  async _sendOnce(frame) {
    await this._request('frame', frame, this.options.frameWrite === 'withResponse');
    this.framesSinceValidation++;
    const every = this.options.validationEvery;
    if (every > 0 && this.framesSinceValidation >= every) {
      await this._write(toBytes(FRAME_VALIDATION), false);
      this.framesSinceValidation = 0;
    }
    await this._sleep(this.options.frameDelayMs);
  }

  /**
   * Arm the ACK expectation (so an early ACK is not missed), write, then start the ACK
   * timer and wait — like Python, which clears its events, awaits the write, then waits 5 s.
   */
  async _request(kind, bytes, withResponse) {
    const exp = this.watcher.expect(kind, this.options.ackTimeoutMs, this._abort.signal, { deferTimer: true });
    try {
      await this._write(bytes instanceof Uint8Array ? bytes : toBytes(bytes), withResponse);
    } catch (err) {
      exp.cancel();
      throw err;
    }
    exp.start();
    await exp.promise;
  }

  async _write(bytes, withResponse) {
    this.logger.debug('TX', bytes.length > 32 ? `${hex(bytes.subarray(0, 15))} … (${bytes.length} B)` : hex(bytes));
    const { writeTimeoutMs } = this.options;
    try {
      await this._bounded(this.transport.write(bytes, { withResponse }), writeTimeoutMs,
        () => new TransportError(`write did not finish within ${writeTimeoutMs} ms`));
    } catch (err) {
      throw wrap(err, 'write failed');
    }
  }

  /**
   * Settle with `promise`, or reject with `onTimeout()` after `ms`, or with the close reason.
   * A transport call that never settles can therefore not hang the session.
   */
  _bounded(promise, ms, onTimeout) {
    const signal = this._abort.signal;
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      let timer;
      const done = (fn, v) => {
        this.clock.clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        fn(v);
      };
      const onAbort = () => done(reject, signal.reason);
      timer = this.clock.setTimeout(() => done(reject, onTimeout()), ms);
      signal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve(promise).then((v) => done(resolve, v), (e) => done(reject, e));
    });
  }

  _onLinkLost(reason) {
    this.primed = false;
    this.framesSinceValidation = 0;
    const err = new TransportError(`link lost${reason?.message ? `: ${reason.message}` : ''}`, { cause: reason });
    this.logger.info('disconnected', reason?.message ?? '');
    this.watcher.failAll(err);
    this.emit('disconnect', reason);
  }

  async _safeDisconnect() {
    this.primed = false;
    try {
      await this.transport.disconnect();
    } catch (err) {
      this.logger.debug('disconnect error ignored', err);
    }
  }

  _sleep(ms) {
    const signal = this._abort.signal;
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const onAbort = () => {
        this.clock.clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = this.clock.setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
}

function isRetryable(err) {
  // DeviceNotFoundError is retried like Python's BleakError("... was not found"),
  // so a panel that is power-cycled mid-run is picked up again.
  return err instanceof AckTimeoutError || err instanceof TransportError || err instanceof DeviceNotFoundError;
}

function wrap(err, message) {
  if (err instanceof BkLightError) return err;
  return new TransportError(`${message}: ${err?.message ?? err}`, { cause: err });
}

function stripUndefined(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}
