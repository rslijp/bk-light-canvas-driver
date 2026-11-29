// Golden bytes: frame layout vs Python `build_frame`, and PNG decodability.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { buildFrame, parseFrame } from '../src/protocol/frame.js';
import { encodePngRgb } from '../src/image/png.js';
import { renderFrame } from '../src/image/pipeline.js';
import { decodePng, readChunks } from './helpers/pngDecode.js';
import { fakeCanvas } from './helpers/fakeCanvas.js';

const fromHex = (h) => Uint8Array.from(Buffer.from(h.replace(/\s+/g, ''), 'hex'));

// 2x1 RGB PNG: red, green. Frozen literal so the golden frame does not depend on zlib output.
const GOLDEN_PNG = fromHex(
  '89504e470d0a1a0a 0000000d49484452 0000000200000001 08020000007b40e8 dd' +
  '0000000f49444154 789c63f8cfc0c0f0 9f010007ff01ff01 7f89a7' +
  '0000000049454e44 ae426082',
);

// Header worked out by hand from Python build_frame (and cross-checked with stdlib binascii.crc32):
//   total_len = 72 + 15 = 87  -> 57 00
//   0x02, 00 00
//   data_len  = 72            -> 48 00
//   00 00
//   crc32(png) = 0x2628CC53   -> 53 CC 28 26
//   00 65
const GOLDEN_HEADER = fromHex('5700 02 0000 4800 0000 53cc2826 0065');

/** Independent re-statement of Python build_frame (byte concatenation, no DataView). */
function pythonBuildFrame(png, crc) {
  const le16 = (n) => [n & 0xff, (n >> 8) & 0xff];
  const le32 = (n) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
  return Uint8Array.from([
    ...le16(png.length + 15), 0x02, 0x00, 0x00, ...le16(png.length), 0x00, 0x00, ...le32(crc), 0x00, 0x65, ...png,
  ]);
}

/** Bitwise CRC-32 (IEEE, reflected), independent of src/image/crc32.js. */
function slowCrc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

test('golden PNG literal is what encodePngRgb produces and decodes to red, green', () => {
  assert.equal(GOLDEN_PNG.length, 72);
  assert.deepEqual(encodePngRgb(new Uint8Array([255, 0, 0, 0, 255, 0]), 2, 1), GOLDEN_PNG);
  const img = decodePng(GOLDEN_PNG);
  assert.deepEqual([img.width, img.height, img.channels], [2, 1, 3]);
  assert.deepEqual([...img.data], [255, 0, 0, 0, 255, 0]);
});

test('buildFrame(golden PNG) matches the hand-computed Python build_frame bytes', () => {
  const frame = buildFrame(GOLDEN_PNG);
  assert.equal(frame.length, 87);
  assert.deepEqual(frame.subarray(0, 15), GOLDEN_HEADER);
  assert.deepEqual(frame.subarray(15), GOLDEN_PNG);
  assert.equal(slowCrc32(GOLDEN_PNG), 0x2628cc53);
});

test('buildFrame matches the Python algorithm on rendered panel PNGs', () => {
  const sizes = [[1, 1], [32, 32], [64, 16]];
  for (const [w, h] of sizes) {
    const png = renderFrame(fakeCanvas(w, h, (x, y) => [(x * 37) & 255, (y * 91) & 255, (x ^ y) & 255, 255]), {
      panelWidth: w, panelHeight: h,
    });
    assert.deepEqual(buildFrame(png), pythonBuildFrame(png, slowCrc32(png)), `${w}x${h}`);
  }
});

test('length fields straddling a byte boundary (255/256 payload) are little-endian', () => {
  for (const n of [240, 241, 255, 256, 65520]) {
    const png = new Uint8Array(n).map((_, i) => i * 13);
    assert.deepEqual(buildFrame(png), pythonBuildFrame(png, slowCrc32(png)), `n=${n}`);
  }
});

test('frame of a CRC with the top bit set encodes as unsigned', () => {
  // find a tiny payload whose CRC has bit 31 set, to catch signed-int encoding bugs
  let png;
  for (let i = 0; ; i++) {
    png = new Uint8Array([i & 255, i >> 8]);
    if (slowCrc32(png) & 0x80000000) break;
  }
  const f = buildFrame(png);
  assert.deepEqual(f, pythonBuildFrame(png, slowCrc32(png)));
  assert.equal(parseFrame(f).crc, slowCrc32(png));
  assert.equal(parseFrame(f).crcOk, true);
});

test('pipeline PNGs inflate with node:zlib to filter-0 rows of the expected pixels', () => {
  const cases = [
    { w: 1, h: 1, opts: {} },
    { w: 32, h: 32, opts: {} },
    { w: 64, h: 16, opts: {} },
    { w: 16, h: 64, opts: { rotation: 270 }, panel: [64, 16] },
  ];
  for (const { w, h, opts, panel = [w, h] } of cases) {
    const fill = (x, y) => [(x * 7 + y) & 255, (y * 5) & 255, (x * y) & 255, 255];
    const png = renderFrame(fakeCanvas(w, h, fill), { panelWidth: panel[0], panelHeight: panel[1], ...opts });
    const chunks = readChunks(png);
    assert.deepEqual(chunks.map((c) => c.type), ['IHDR', 'IDAT', 'IEND']);
    assert.ok(chunks.every((c) => c.crcOk));
    const [pw, ph] = panel;
    const raw = inflateSync(chunks[1].data);
    assert.equal(raw.length, (pw * 3 + 1) * ph);
    for (let y = 0; y < ph; y++) assert.equal(raw[y * (pw * 3 + 1)], 0, `row ${y} filter`);
    // pixels: identity, or 270° CCW = logical (x, y) -> panel (h-1-y, x)
    const img = decodePng(png);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const [px, py] = opts.rotation === 270 ? [h - 1 - y, x] : [x, y];
        const o = (py * pw + px) * 3;
        assert.deepEqual([...img.data.subarray(o, o + 3)], fill(x, y).slice(0, 3));
      }
    }
  }
});
