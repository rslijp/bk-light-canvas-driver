// Minimal PNG reader used only to verify the encoder (RGB8 / RGBA8, non-interlaced).
import { inflateSync } from 'node:zlib';
import { crc32 } from '../../src/image/crc32.js';

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Walk the chunks, checking every CRC. */
export function readChunks(png) {
  for (let i = 0; i < 8; i++) if (png[i] !== SIG[i]) throw new Error('bad PNG signature');
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks = [];
  let off = 8;
  while (off < png.length) {
    const len = view.getUint32(off);
    const type = String.fromCharCode(...png.subarray(off + 4, off + 8));
    const data = png.subarray(off + 8, off + 8 + len);
    const crc = view.getUint32(off + 8 + len);
    const crcOk = crc === crc32(png.subarray(off + 4, off + 8 + len));
    chunks.push({ type, data, crc, crcOk });
    off += 12 + len;
    if (type === 'IEND') break;
  }
  return chunks;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Decode to {width, height, channels, data, ihdr, chunks}. */
export function decodePng(png) {
  const chunks = readChunks(png);
  for (const c of chunks) if (!c.crcOk) throw new Error(`bad CRC in ${c.type}`);
  const h = chunks[0];
  if (h.type !== 'IHDR') throw new Error('IHDR must be first');
  const hv = new DataView(h.data.buffer, h.data.byteOffset, 13);
  const ihdr = {
    width: hv.getUint32(0), height: hv.getUint32(4), bitDepth: h.data[8], colorType: h.data[9],
    compression: h.data[10], filter: h.data[11], interlace: h.data[12],
  };
  if (ihdr.bitDepth !== 8 || ihdr.interlace !== 0) throw new Error('unsupported PNG');
  const channels = ihdr.colorType === 2 ? 3 : ihdr.colorType === 6 ? 4 : 0;
  if (!channels) throw new Error('unsupported colour type');
  const idat = Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data));
  const raw = inflateSync(idat);
  const { width, height } = ihdr;
  const stride = width * channels;
  const data = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? data[y * stride + x - channels] : 0;
      const b = y > 0 ? data[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? data[(y - 1) * stride + x - channels] : 0;
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : paeth(a, b, c);
      data[y * stride + x] = (line[x] + pred) & 0xff;
    }
  }
  return { width, height, channels, data, ihdr, chunks };
}
