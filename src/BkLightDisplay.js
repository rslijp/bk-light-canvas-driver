/**
 * Public facade: connect to a panel, `sync(canvas)`, `close()`.
 * @module BkLightDisplay
 */
import { EventEmitter } from 'node:events';
import { DisplaySession } from './session/DisplaySession.js';
import { NobleTransport, scanDevices } from './transport/NobleTransport.js';
import { resolveSelector } from './transport/discovery.js';
import { assertTransport } from './transport/Transport.js';
import { readRgba } from './image/canvasSource.js';
import { renderRgba, logicalSize } from './image/pipeline.js';
import { FRAME_HEADER_LENGTH, VARIANTS, DEFAULTS, bytesEqual } from './protocol/constants.js';
import { BkLightError, DisplayClosedError } from './errors.js';
import { createLogger } from './log.js';

/**
 * @typedef {object} SyncResult
 * @property {'sent'|'superseded'|'unchanged'} status
 * @property {number} bytes frame length on the wire (0 if not sent)
 * @property {number} durationMs from the call to completion
 */

/**
 * @typedef {object} ConnectOptions
 * @property {string} [id] CoreBluetooth UUID (macOS) or noble id
 * @property {string} [address] MAC address (not on macOS). A non-MAC value (CoreBluetooth UUID) is used as `id`.
 *   Defaults to `env.BK_LIGHT_ADDRESS` when none of `id`/`address`/`name` is given.
 * @property {string} [name='LED_BLE_'] advertised name prefix
 * @property {number} [width] physical panel width (default: `size`, `BK_LIGHT_SIZE`, then detected variant)
 * @property {number} [height] physical panel height
 * @property {string} [size] physical size as `"WxH"`, e.g. `"64x16"`. Overrides `BK_LIGHT_SIZE` and the
 *   size detected from the handshake.
 * @property {number} [brightness=1]
 * @property {0|90|180|270} [rotation=0] counter-clockwise
 * @property {'exact'|'crop'} [fit='exact']
 * @property {boolean} [coalesce=true] latest-wins for overlapping `sync()` calls
 * @property {boolean} [skipUnchanged=true] do not resend identical PNGs
 * @property {import('./transport/Transport.js').Transport} [transport] default `NobleTransport`
 * @property {number} [ackTimeoutMs=5000]
 * @property {number} [handshakeDelayMs=200]
 * @property {number} [frameDelayMs=50]
 * @property {number} [validationEvery=30]
 * @property {number} [maxRetries=3]
 * @property {number} [reconnectDelayMs=2000]
 * @property {number} [scanTimeoutMs=6000]
 * @property {number} [writeTimeoutMs=10000] watchdog for a single GATT write
 * @property {number} [connectTimeoutMs=20000] watchdog for one connect (scan included)
 * @property {'withResponse'|'withoutResponse'} [frameWrite='withResponse']
 * @property {import('./log.js').Logger} [logger]
 */

const ROTATIONS = [0, 90, 180, 270];

function checkRotation(r) {
  if (!ROTATIONS.includes(r)) throw new RangeError(`rotation must be 0, 90, 180 or 270, got ${r}`);
  return r;
}

function checkBrightness(b) {
  if (typeof b !== 'number' || !Number.isFinite(b) || b < 0) {
    throw new RangeError(`brightness must be a finite number >= 0, got ${b}`);
  }
  return b;
}

/**
 * Parse `"64x16"` (also `64X16`, `64×16`, `64*16`) into `{width, height}`.
 * @param {string} text
 * @returns {{width: number, height: number}}
 * @throws {RangeError}
 */
export function parseSize(text) {
  const m = /^\s*(\d+)\s*[x×*]\s*(\d+)\s*$/i.exec(String(text));
  const width = m && Number(m[1]);
  const height = m && Number(m[2]);
  if (!m || width < 1 || height < 1) throw new RangeError(`size must look like "64x16", got "${text}"`);
  return { width, height };
}

/**
 * Size from a `BK_LIGHT_SIZE` value for the panel called `deviceName`.
 * The value is either one size for every panel (`"64x16"`), or a comma-separated list of
 * `<name prefix>=<size>` pairs, optionally ending with a bare default size:
 * `"LED_BLE_A1B2=64x16,LED_BLE_C3=32x32"`. The longest matching prefix wins.
 * @param {string|undefined} value
 * @param {string} [deviceName='']
 * @returns {{width: number, height: number}|undefined}
 */
export function sizeFromSetting(value, deviceName = '') {
  if (!value || !value.trim()) return undefined;
  let fallback;
  let best;
  for (const entry of value.split(',').map((e) => e.trim()).filter(Boolean)) {
    const eq = entry.indexOf('=');
    if (eq < 0) {
      fallback = parseSize(entry);
      continue;
    }
    const prefix = entry.slice(0, eq).trim();
    const size = parseSize(entry.slice(eq + 1));
    if (deviceName.toUpperCase().startsWith(prefix.toUpperCase()) && (!best || prefix.length > best.prefix.length)) {
      best = { prefix, size };
    }
  }
  return best?.size ?? fallback;
}

/**
 * Physical panel size, in order of precedence: `width`+`height`, `size`, the `BK_LIGHT_SIZE`
 * setting (matched on the device name), then the variant detected in the handshake.
 * @param {string} variant
 * @param {number} [width]
 * @param {number} [height]
 * @param {{size?: string, deviceName?: string, env?: Record<string, string|undefined>}} [more]
 * @returns {{width: number, height: number, source: 'options'|'size'|'BK_LIGHT_SIZE'|'handshake'}}
 * @throws {BkLightError} if no size is given and the variant is unknown
 */
export function resolvePanelSize(variant, width, height, { size, deviceName = '', env = process.env } = {}) {
  if (width !== undefined && height !== undefined) return { width, height, source: 'options' };
  if (size !== undefined) return { ...parseSize(size), source: 'size' };
  const fromSetting = sizeFromSetting(env.BK_LIGHT_SIZE, deviceName);
  if (fromSetting) return { ...fromSetting, source: 'BK_LIGHT_SIZE' };
  const known = VARIANTS[variant];
  if (!known) {
    throw new BkLightError(
      `panel variant "${variant}" has no known size; pass size (e.g. "64x16") or width and height to connect(), ` +
        'or set BK_LIGHT_SIZE',
    );
  }
  return { width: known.width, height: known.height, source: 'handshake' };
}

function validate(o) {
  checkRotation(o.rotation);
  checkBrightness(o.brightness);
  if (o.fit !== 'exact' && o.fit !== 'crop') throw new RangeError(`fit must be 'exact' or 'crop', got ${o.fit}`);
  if ((o.width === undefined) !== (o.height === undefined)) throw new RangeError('pass both width and height, or neither');
  if (o.size !== undefined) parseSize(o.size);
  sizeFromSetting(process.env.BK_LIGHT_SIZE); // fail early on a malformed setting
  for (const k of ['width', 'height']) {
    if (o[k] !== undefined && !(Number.isInteger(o[k]) && o[k] > 0)) throw new RangeError(`${k} must be a positive integer`);
  }
  for (const k of ['coalesce', 'skipUnchanged']) {
    if (typeof o[k] !== 'boolean') throw new TypeError(`${k} must be a boolean`);
  }
  if (o.transport !== undefined) assertTransport(o.transport);
}

/**
 * A connected panel. Events: `connect`, `disconnect`, `reconnect`, `frame` (SyncResult),
 * `error` (only emitted when a listener is attached, never for `close()`). Exceptions thrown
 * by `frame`/`error` listeners are logged and swallowed.
 */
export class BkLightDisplay extends EventEmitter {
  /**
   * Connect, handshake and detect the panel size.
   * @param {ConnectOptions} [options]
   * @returns {Promise<BkLightDisplay>}
   */
  static async connect(options = {}) {
    const o = {
      brightness: 1, rotation: 0, fit: 'exact', coalesce: true, skipUnchanged: true,
      scanTimeoutMs: DEFAULTS.scanTimeoutMs,
      ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)),
    };
    validate(o);
    const logger = o.logger ?? createLogger();
    const transport = o.transport ?? new NobleTransport(
      resolveSelector({ id: o.id, address: o.address, name: o.name }),
      { scanTimeoutMs: o.scanTimeoutMs, logger },
    );
    let session;
    try {
      session = new DisplaySession(transport, {
      ackTimeoutMs: o.ackTimeoutMs, handshakeDelayMs: o.handshakeDelayMs, frameDelayMs: o.frameDelayMs,
      validationEvery: o.validationEvery, maxRetries: o.maxRetries, reconnectDelayMs: o.reconnectDelayMs,
      writeTimeoutMs: o.writeTimeoutMs, connectTimeoutMs: o.connectTimeoutMs, frameWrite: o.frameWrite, logger,
      });
    } catch (err) {
      if (!o.transport) await transport.close();
      throw err;
    }
    try {
      await session.open();
      const deviceName = transport.info?.name ?? '';
      const size = resolvePanelSize(session.variant, o.width, o.height, { size: o.size, deviceName });
      logger.info('panel size', { ...size, variant: session.variant, name: deviceName });
      return new BkLightDisplay(session, { ...o, logger, panelWidth: size.width, panelHeight: size.height });
    } catch (err) {
      await session.close();
      throw err;
    }
  }

  /**
   * List nearby panels (needs `@stoprocent/noble`).
   * @param {{timeoutMs?: number, name?: string, all?: boolean}} [opts]
   * @returns {Promise<import('./transport/discovery.js').DeviceInfo[]>}
   */
  static scan(opts) {
    return scanDevices(opts);
  }

  /**
   * Use {@link BkLightDisplay.connect}.
   * @param {DisplaySession} session an opened session
   * @param {object} o validated options plus `panelWidth` / `panelHeight`
   * @hideconstructor
   */
  constructor(session, o) {
    super();
    this.session = session;
    /** Physical width. @type {number} */
    this.panelWidth = o.panelWidth;
    /** Physical height. @type {number} */
    this.panelHeight = o.panelHeight;
    this._brightness = o.brightness;
    this._rotation = o.rotation;
    this.fit = o.fit;
    this.coalesce = o.coalesce;
    this.skipUnchanged = o.skipUnchanged;
    this.logger = o.logger;
    this._closed = false;
    this._queue = [];
    this._pumping = false;
    this._lastSent = null;
    const forget = () => (this._lastSent = null);
    session.on('connect', (info) => { forget(); this.emit('connect', info); });
    session.on('disconnect', (reason) => { forget(); this.emit('disconnect', reason); });
    session.on('reconnect', (info) => { forget(); this.emit('reconnect', info); });
  }

  /** Logical canvas width expected by `sync()` (swapped at 90/270). @type {number} */
  get width() {
    return logicalSize(this.panelWidth, this.panelHeight, this._rotation).width;
  }

  /** Logical canvas height expected by `sync()`. @type {number} */
  get height() {
    return logicalSize(this.panelWidth, this.panelHeight, this._rotation).height;
  }

  /** @type {'ACT1026'|'ACT1025'|'unknown'} */
  get variant() {
    return this.session.variant;
  }

  /** @type {boolean} */
  get connected() {
    return !this._closed && this.session.connected;
  }

  /** Brightness factor applied by `sync()` (0 = black, 1 = unchanged, > 1 brightens and clamps). */
  get brightness() {
    return this._brightness;
  }

  set brightness(value) {
    this._brightness = checkBrightness(value);
  }

  /** Counter-clockwise rotation applied by `sync()`. Changing it swaps `width`/`height` at 90/270. */
  get rotation() {
    return this._rotation;
  }

  set rotation(value) {
    this._rotation = checkRotation(value);
  }

  /**
   * Snapshot `source` synchronously, render it and send it. The caller may draw again
   * as soon as this returns.
   * @param {import('./image/canvasSource.js').CanvasLike|import('./image/canvasSource.js').ImageDataLike} source
   * @returns {Promise<SyncResult>}
   */
  sync(source) {
    if (this._closed) return Promise.reject(new DisplayClosedError());
    let png;
    try {
      png = renderRgba(readRgba(source), {
        panelWidth: this.panelWidth, panelHeight: this.panelHeight,
        rotation: this._rotation, brightness: this._brightness, fit: this.fit,
      });
    } catch (err) {
      return Promise.reject(err);
    }
    return this._submit(png);
  }

  /**
   * Send PNG bytes as they are (panel orientation, no transforms).
   * @param {Uint8Array} png
   * @returns {Promise<SyncResult>}
   */
  sendPng(png) {
    if (this._closed) return Promise.reject(new DisplayClosedError());
    if (!(png instanceof Uint8Array)) return Promise.reject(new TypeError('png must be a Uint8Array'));
    return this._submit(Uint8Array.from(png));
  }

  /**
   * Disconnect. Pending frames reject with {@link DisplayClosedError}. Idempotent.
   * @returns {Promise<void>}
   */
  async close() {
    if (this._closed) return;
    this._closed = true;
    for (const job of this._queue.splice(0)) job.reject(new DisplayClosedError());
    await this.session.close();
  }

  _submit(png) {
    return new Promise((resolve, reject) => {
      const job = { png, resolve, reject, start: performance.now() };
      if (this.coalesce) {
        for (const old of this._queue.splice(0)) old.resolve(this._result(old, 'superseded'));
      }
      this._queue.push(job);
      this._pump().catch((err) => this.logger?.warn?.('frame pump failed', err));
    });
  }

  async _pump() {
    if (this._pumping) return;
    this._pumping = true;
    try {
      while (this._queue.length) {
        const job = this._queue.shift();
        if (this.skipUnchanged && this._lastSent && bytesEqual(this._lastSent, job.png)) {
          job.resolve(this._result(job, 'unchanged'));
          continue;
        }
        let error = null;
        try {
          await this.session.sendPng(job.png);
          this._lastSent = job.png;
        } catch (err) {
          this._lastSent = null;
          error = err;
        }
        // Settle and emit outside the send try-block: a throwing listener must not turn a
        // sent frame into a failure, and must not stop the pump.
        if (error) {
          job.reject(error);
          if (!(error instanceof DisplayClosedError)) this._emitSafely('error', error);
        } else {
          const result = this._result(job, 'sent');
          job.resolve(result);
          this._emitSafely('frame', result);
        }
      }
    } finally {
      this._pumping = false;
    }
  }

  _emitSafely(event, value) {
    if (event === 'error' && this.listenerCount('error') === 0) return;
    try {
      this.emit(event, value);
    } catch (err) {
      this.logger?.warn?.(`'${event}' listener threw`, err);
    }
  }

  _result(job, status) {
    return {
      status,
      bytes: status === 'sent' ? job.png.length + FRAME_HEADER_LENGTH : 0,
      durationMs: performance.now() - job.start,
    };
  }
}
