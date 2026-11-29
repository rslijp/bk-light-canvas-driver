/**
 * CRC-32 (IEEE 802.3, the same as zlib / Python `binascii.crc32`).
 * Uses `zlib.crc32` when the running Node has it (≥ 20.15 / 22.2),
 * otherwise a 256-entry table implementation.
 * @module image/crc32
 */
import zlib from 'node:zlib';

let table;

function getTable() {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  return table;
}

/**
 * Pure-JS table implementation. Always available; exported for tests.
 * @param {Uint8Array} bytes
 * @param {number} [initial=0] running CRC from a previous call
 * @returns {number} unsigned 32-bit CRC
 */
export function crc32Table(bytes, initial = 0) {
  const t = getTable();
  let c = (initial ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = t[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const native = typeof zlib.crc32 === 'function' ? zlib.crc32 : null;

/**
 * CRC-32 of `bytes`, using `zlib.crc32` when available.
 * @param {Uint8Array} bytes
 * @param {number} [initial=0] running CRC from a previous call
 * @returns {number} unsigned 32-bit CRC
 */
export function crc32(bytes, initial = 0) {
  return native ? native(bytes, initial) >>> 0 : crc32Table(bytes, initial);
}
