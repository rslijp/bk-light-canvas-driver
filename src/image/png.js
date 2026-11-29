/**
 * Minimal PNG encoder: RGB8, filter type 0 on every row, one IDAT, no ancillary chunks.
 * This is the most conservative layout for the panel's firmware decoder (feasibility R1).
 * @module image/png
 */
import { deflateSync } from 'node:zlib';
import { crc32 } from './crc32.js';

/** The 8-byte PNG file signature. */
export const PNG_SIGNATURE = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/**
 * Encode packed RGB pixels as a PNG file.
 * @param {Uint8Array} rgb `width * height * 3` bytes, row-major
 * @param {number} width positive integer
 * @param {number} height positive integer
 * @returns {Uint8Array} PNG file bytes
 */
export function encodePngRgb(rgb, width, height) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(`invalid PNG size ${width}x${height}`);
  }
  if (!(rgb instanceof Uint8Array) && !(rgb instanceof Uint8ClampedArray)) {
    throw new TypeError('rgb must be a Uint8Array');
  }
  const stride = width * 3;
  if (rgb.length !== stride * height) {
    throw new RangeError(`rgb length ${rgb.length} does not match ${width}x${height}x3`);
  }

  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width);
  iv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  // compression 0, filter 0, interlace 0

  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }

  const parts = [
    Uint8Array.from(PNG_SIGNATURE),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
