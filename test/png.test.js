import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePngRgb, PNG_SIGNATURE } from '../src/image/png.js';
import { decodePng, readChunks } from './helpers/pngDecode.js';

function pattern(w, h) {
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < rgb.length; i++) rgb[i] = (i * 37 + (i >> 3)) & 0xff;
  return rgb;
}

test('signature', () => {
  const png = encodePngRgb(new Uint8Array(3), 1, 1);
  assert.deepEqual([...png.subarray(0, 8)], [...PNG_SIGNATURE]);
});

test('IHDR fields', () => {
  const { ihdr } = decodePng(encodePngRgb(pattern(64, 16), 64, 16));
  assert.deepEqual(ihdr, { width: 64, height: 16, bitDepth: 8, colorType: 2, compression: 0, filter: 0, interlace: 0 });
});

test('chunk layout and every CRC valid', () => {
  const chunks = readChunks(encodePngRgb(pattern(32, 32), 32, 32));
  assert.deepEqual(chunks.map((c) => c.type), ['IHDR', 'IDAT', 'IEND']);
  for (const c of chunks) assert.ok(c.crcOk, c.type);
});

test('every row uses filter 0', async () => {
  const { inflateSync } = await import('node:zlib');
  const idat = readChunks(encodePngRgb(pattern(5, 4), 5, 4))[1].data;
  const raw = inflateSync(idat);
  for (let y = 0; y < 4; y++) assert.equal(raw[y * 16], 0);
});

for (const [w, h] of [[1, 1], [32, 32], [64, 16]]) {
  test(`pixel round-trip ${w}x${h}`, () => {
    const rgb = pattern(w, h);
    const out = decodePng(encodePngRgb(rgb, w, h));
    assert.equal(out.width, w);
    assert.equal(out.height, h);
    assert.deepEqual(out.data, rgb);
  });
}

test('argument validation', () => {
  assert.throws(() => encodePngRgb(new Uint8Array(3), 0, 1), RangeError);
  assert.throws(() => encodePngRgb(new Uint8Array(3), 1.5, 1), RangeError);
  assert.throws(() => encodePngRgb(new Uint8Array(4), 1, 1), RangeError);
  assert.throws(() => encodePngRgb([1, 2, 3], 1, 1), TypeError);
});
