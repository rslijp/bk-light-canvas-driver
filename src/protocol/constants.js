/**
 * Protocol constants, copied byte for byte from Bk-Light-AppBypass
 * `bk_light/display_session.py`. Single source of truth.
 *
 * Byte sequences are frozen plain arrays (a `Uint8Array` with elements cannot be
 * frozen in JavaScript). Use {@link toBytes} to get a fresh `Uint8Array` for writing.
 * @module protocol/constants
 */

const bytes = (hexString) => Object.freeze(hexString.split(' ').map((h) => parseInt(h, 16)));

/** GATT characteristic for host → device writes. */
export const UUID_WRITE = '0000fa02-0000-1000-8000-00805f9b34fb';
/** GATT characteristic for device → host notifications (ACKs). */
export const UUID_NOTIFY = '0000fa03-0000-1000-8000-00805f9b34fb';
/** noble's short form of {@link UUID_WRITE}. */
export const UUID_WRITE_SHORT = 'fa02';
/** noble's short form of {@link UUID_NOTIFY}. */
export const UUID_NOTIFY_SHORT = 'fa03';

/** Host → device, first handshake step (write without response). */
export const HANDSHAKE_FIRST = bytes('08 00 01 80 0E 06 32 00');
/** Host → device, second handshake step (write without response). */
export const HANDSHAKE_SECOND = bytes('04 00 05 80');
/** Stage-1 ACK of the ACT1026 (32×32) variant. */
export const ACK_STAGE_ONE = bytes('0C 00 01 80 81 06 32 00 00 01 00 01');
/** Stage-1 ACK of the ACT1025 (64×16) variant. */
export const ACK_STAGE_ONE_ALT = bytes('0B 00 01 80 83 06 32 00 00 01 00');
/** Stage-2 ACK of the ACT1026 variant. */
export const ACK_STAGE_TWO = bytes('08 00 05 80 0B 03 07 02');
/** Stage-2 ACK of the ACT1025 variant. */
export const ACK_STAGE_TWO_ALT = bytes('08 00 05 80 0E 03 07 01');
/** Frame ACK (both variants). */
export const ACK_STAGE_THREE = bytes('05 00 02 00 03');
/** Sent every N frames without awaiting an ACK; purpose undocumented upstream. */
export const FRAME_VALIDATION = bytes('05 00 00 01 00');

/** Frame header length in bytes. */
export const FRAME_HEADER_LENGTH = 15;
/** Largest PNG that fits the uint16 total-length field. */
export const MAX_PNG_LENGTH = 0xffff - FRAME_HEADER_LENGTH;

/** Known panel variants, keyed by the name used in the Python comments. */
export const VARIANTS = Object.freeze({
  ACT1026: Object.freeze({ width: 32, height: 32 }),
  ACT1025: Object.freeze({ width: 64, height: 16 }),
});

/** Default advertised-name prefix. */
export const DEFAULT_NAME_PREFIX = 'LED_BLE_';

/** Default timings and counters (milliseconds where applicable). */
export const DEFAULTS = Object.freeze({
  ackTimeoutMs: 5000,
  handshakeDelayMs: 200,
  frameDelayMs: 50,
  validationEvery: 30,
  maxRetries: 3,
  reconnectDelayMs: 2000,
  scanTimeoutMs: 6000,
  writeTimeoutMs: 10000,
  connectTimeoutMs: 20000,
  disconnectSettleMs: 100,
});

/**
 * Copy a constant byte sequence into a new `Uint8Array`.
 * @param {ArrayLike<number>} seq
 * @returns {Uint8Array}
 */
export function toBytes(seq) {
  return Uint8Array.from(seq);
}

/**
 * Byte-wise equality of two array-likes.
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 * @returns {boolean}
 */
export function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
