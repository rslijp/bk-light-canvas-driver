/**
 * Image frame framing: 15-byte header + PNG, as Python `build_frame`.
 *
 * ```
 * 0  u16 LE  totalLength = pngLength + 15
 * 2  u8      0x02
 * 3  2 bytes 0x00 0x00
 * 5  u16 LE  pngLength
 * 7  2 bytes 0x00 0x00
 * 9  u32 LE  CRC32(png)
 * 13 2 bytes 0x00 0x65
 * 15 ...     PNG bytes
 * ```
 * @module protocol/frame
 */
import { crc32 } from '../image/crc32.js';
import { FRAME_HEADER_LENGTH, MAX_PNG_LENGTH } from './constants.js';

/**
 * Wrap PNG bytes into a panel frame.
 * @param {Uint8Array} png
 * @returns {Uint8Array}
 * @throws {RangeError} if the PNG is longer than {@link MAX_PNG_LENGTH}
 */
export function buildFrame(png) {
  if (!(png instanceof Uint8Array)) throw new TypeError('png must be a Uint8Array');
  if (png.length > MAX_PNG_LENGTH) {
    throw new RangeError(`PNG is ${png.length} bytes, the frame limit is ${MAX_PNG_LENGTH}`);
  }
  const frame = new Uint8Array(FRAME_HEADER_LENGTH + png.length);
  const view = new DataView(frame.buffer);
  view.setUint16(0, frame.length, true);
  frame[2] = 0x02;
  view.setUint16(5, png.length, true);
  view.setUint32(9, crc32(png), true);
  frame[13] = 0x00;
  frame[14] = 0x65;
  frame.set(png, FRAME_HEADER_LENGTH);
  return frame;
}

/**
 * Parse a frame produced by {@link buildFrame}. Returns `null` when the bytes are not
 * structurally a frame (wrong length fields or markers); `crcOk` reports the checksum.
 * @param {Uint8Array} frame
 * @returns {{png: Uint8Array, totalLength: number, pngLength: number, crc: number, crcOk: boolean} | null}
 */
export function parseFrame(frame) {
  if (!(frame instanceof Uint8Array) || frame.length < FRAME_HEADER_LENGTH) return null;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const totalLength = view.getUint16(0, true);
  const pngLength = view.getUint16(5, true);
  if (
    totalLength !== frame.length ||
    pngLength + FRAME_HEADER_LENGTH !== totalLength ||
    frame[2] !== 0x02 || frame[3] !== 0 || frame[4] !== 0 || frame[7] !== 0 || frame[8] !== 0 ||
    frame[13] !== 0x00 || frame[14] !== 0x65
  ) {
    return null;
  }
  const png = frame.slice(FRAME_HEADER_LENGTH);
  const crc = view.getUint32(9, true);
  return { png, totalLength, pngLength, crc, crcOk: crc === crc32(png) };
}
