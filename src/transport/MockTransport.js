/**
 * Scripted fake panel for tests and dry runs. Answers the handshake and frames like the
 * real device and supports fault injection.
 * @module transport/MockTransport
 */
import { Transport } from './Transport.js';
import {
  HANDSHAKE_FIRST, HANDSHAKE_SECOND, ACK_STAGE_ONE, ACK_STAGE_ONE_ALT, ACK_STAGE_TWO,
  ACK_STAGE_TWO_ALT, ACK_STAGE_THREE, bytesEqual, toBytes,
} from '../protocol/constants.js';
import { parseFrame } from '../protocol/frame.js';
import { TransportError } from '../errors.js';

const REPLIES = {
  ACT1026: { stage1: ACK_STAGE_ONE, stage2: ACK_STAGE_TWO },
  ACT1025: { stage1: ACK_STAGE_ONE_ALT, stage2: ACK_STAGE_TWO_ALT },
  unknown: { stage1: null, stage2: null },
};

/**
 * @typedef {object} MockOptions
 * @property {'ACT1026'|'ACT1025'|'unknown'} [variant='ACT1025'] `unknown` never answers stage 1
 * @property {number} [ackDelayMs=0] delay before each auto-ACK
 * @property {boolean} [skipStageTwo=false] stay silent after HANDSHAKE_SECOND
 * @property {boolean} [autoAck=true] answer writes automatically
 * @property {number} [mtu=185]
 */

/** In-memory device implementing the Transport contract. */
export class MockTransport extends Transport {
  /** @param {MockOptions} [options] */
  constructor({ variant = 'ACT1025', ackDelayMs = 0, skipStageTwo = false, autoAck = true, mtu = 185 } = {}) {
    super();
    if (!(variant in REPLIES)) throw new RangeError(`unknown variant ${variant}`);
    this.variant = variant;
    this.ackDelayMs = ackDelayMs;
    this.skipStageTwo = skipStageTwo;
    this.autoAck = autoAck;
    this.mtu = mtu;
    /** Every successful write, in order. @type {{bytes: Uint8Array, withResponse: boolean}[]} */
    this.writes = [];
    /** Number of successful connects. */
    this.connectCount = 0;
    this._connected = false;
    this._drop = new Map();
    this._failWrite = null;
    this._hangWrite = false;
    this._hangConnect = false;
    this._failConnect = 0;
    this._disconnectAfter = -1;
    this._timers = new Set();
  }

  get connected() {
    return this._connected;
  }

  get info() {
    return { id: 'mock', address: null, name: `LED_BLE_MOCK_${this.variant}`, mtu: this.mtu };
  }

  async connect() {
    if (this._hangConnect) {
      this._hangConnect = false;
      return new Promise(() => {});
    }
    if (this._failConnect > 0) {
      this._failConnect--;
      throw new TransportError('mock connect failure');
    }
    this._connected = true;
    this.connectCount++;
  }

  async disconnect() {
    this._connected = false;
    for (const t of this._timers) clearTimeout(t);
    this._timers.clear();
  }

  /**
   * @param {Uint8Array} bytes
   * @param {{withResponse: boolean}} opts
   */
  async write(bytes, { withResponse } = { withResponse: false }) {
    if (!this._connected) throw new TransportError('mock not connected');
    if (this._hangWrite) {
      this._hangWrite = false;
      return new Promise(() => {}); // never settles, like a stuck BLE stack
    }
    if (this._failWrite) {
      const err = this._failWrite;
      this._failWrite = null;
      throw err;
    }
    this.writes.push({ bytes: Uint8Array.from(bytes), withResponse: !!withResponse });
    if (this._disconnectAfter > 0 && --this._disconnectAfter === 0) {
      this._disconnectAfter = -1;
      this._later(() => this.simulateDisconnect());
      return;
    }
    if (this.autoAck) {
      const reply = this._replyFor(bytes);
      if (reply) this._later(() => this._connected && this.emitNotify(toBytes(reply)));
    }
  }

  _replyFor(bytes) {
    const r = REPLIES[this.variant];
    let kind, reply;
    if (bytesEqual(bytes, HANDSHAKE_FIRST)) [kind, reply] = ['stage1', r.stage1];
    else if (bytesEqual(bytes, HANDSHAKE_SECOND)) [kind, reply] = ['stage2', this.skipStageTwo ? null : r.stage2];
    else if (parseFrame(bytes)?.crcOk) [kind, reply] = ['frame', ACK_STAGE_THREE];
    else return null;
    const drops = this._drop.get(kind) ?? 0;
    if (drops > 0) {
      this._drop.set(kind, drops - 1);
      return null;
    }
    return reply;
  }

  _later(fn) {
    const t = setTimeout(() => {
      this._timers.delete(t);
      fn();
    }, this.ackDelayMs);
    this._timers.add(t);
  }

  /** Stay silent the next `times` times an ACK of `kind` would be sent. */
  dropAckOnce(kind, times = 1) {
    this._drop.set(kind, (this._drop.get(kind) ?? 0) + times);
    return this;
  }

  /** Make the next write reject with `error`. */
  failNextWrite(error = new TransportError('mock write failure')) {
    this._failWrite = error;
    return this;
  }

  /** Make the next write never settle. */
  hangNextWrite() {
    this._hangWrite = true;
    return this;
  }

  /** Make the next connect never settle. */
  hangNextConnect() {
    this._hangConnect = true;
    return this;
  }

  /** Drop the link right after the `n`-th next write (that write gets no ACK). */
  disconnectAfterWrites(n) {
    this._disconnectAfter = n;
    return this;
  }

  /** Make the next `times` connects reject with {@link TransportError}. */
  failConnect(times = 1) {
    this._failConnect = times;
    return this;
  }

  /** Simulate an unexpected link loss. */
  simulateDisconnect(reason = new TransportError('mock link lost')) {
    if (!this._connected) return;
    this._connected = false;
    this.emitDisconnect(reason);
  }

  /** Inject a raw notification. @param {ArrayLike<number>} bytes */
  notify(bytes) {
    this.emitNotify(Uint8Array.from(bytes));
  }

  /** PNG payloads of all frame writes, in order. @returns {Uint8Array[]} */
  frames() {
    return this.writes.map((w) => parseFrame(w.bytes)).filter(Boolean).map((f) => f.png);
  }

  /** PNG payload of the most recent frame write, or `null`. @returns {Uint8Array|null} */
  lastPng() {
    const all = this.frames();
    return all.length ? all[all.length - 1] : null;
  }
}
