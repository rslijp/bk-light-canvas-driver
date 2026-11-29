import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flattenAlpha, rotateRgb, applyBrightness, fitRgba } from '../src/image/transform.js';
import { SizeMismatchError } from '../src/errors.js';

// 2 wide x 3 high grid, each pixel labelled by its value in R (G/B derived).
//   a b
//   c d
//   e f
const L = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 };
function grid(rows) {
  const flat = rows.flat();
  const rgb = new Uint8Array(flat.length * 3);
  flat.forEach((ch, i) => rgb.set([L[ch], L[ch] + 10, L[ch] + 20], i * 3));
  return rgb;
}
const src = grid([['a', 'b'], ['c', 'd'], ['e', 'f']]);

test('flattenAlpha composites over black', () => {
  const rgba = new Uint8Array([200, 100, 50, 0, 200, 100, 50, 128, 200, 100, 50, 255]);
  assert.deepEqual([...flattenAlpha(rgba)], [0, 0, 0, 100, 50, 25, 200, 100, 50]);
  assert.throws(() => flattenAlpha(new Uint8Array(3)), RangeError);
});

test('rotate 90 is counter-clockwise with swapped dims', () => {
  const r = rotateRgb(src, 2, 3, 90);
  assert.equal(r.width, 3);
  assert.equal(r.height, 2);
  assert.deepEqual(r.data, grid([['b', 'd', 'f'], ['a', 'c', 'e']]));
});

test('rotate 180', () => {
  const r = rotateRgb(src, 2, 3, 180);
  assert.deepEqual([r.width, r.height], [2, 3]);
  assert.deepEqual(r.data, grid([['f', 'e'], ['d', 'c'], ['b', 'a']]));
});

test('rotate 270', () => {
  const r = rotateRgb(src, 2, 3, 270);
  assert.deepEqual([r.width, r.height], [3, 2]);
  assert.deepEqual(r.data, grid([['e', 'c', 'a'], ['f', 'd', 'b']]));
});

test('rotate 0 copies; 4 x 90 is identity; bad angle throws', () => {
  const r0 = rotateRgb(src, 2, 3, 0);
  assert.notEqual(r0.data, src);
  assert.deepEqual(r0.data, src);
  let r = { data: src, width: 2, height: 3 };
  for (let i = 0; i < 4; i++) r = rotateRgb(r.data, r.width, r.height, 90);
  assert.deepEqual([r.width, r.height], [2, 3]);
  assert.deepEqual(r.data, src);
  assert.throws(() => rotateRgb(src, 2, 3, 45), RangeError);
});

test('brightness 0, 0.5, 1, 2 (clamp, truncating like Pillow)', () => {
  const px = new Uint8Array([0, 1, 100, 200, 255]);
  assert.deepEqual([...applyBrightness(px, 0)], [0, 0, 0, 0, 0]);
  assert.deepEqual([...applyBrightness(px, 0.5)], [0, 0, 50, 100, 127]);
  assert.deepEqual([...applyBrightness(px, 1)], [...px]);
  assert.notEqual(applyBrightness(px, 1), px);
  assert.deepEqual([...applyBrightness(px, 2)], [0, 2, 200, 255, 255]);
  assert.throws(() => applyBrightness(px, -1), RangeError);
  assert.throws(() => applyBrightness(px, NaN), RangeError);
});

test('fit exact: same size passes through, mismatch throws', () => {
  const img = { width: 2, height: 2, data: new Uint8Array(16) };
  assert.equal(fitRgba(img, 2, 2), img);
  assert.throws(() => fitRgba(img, 3, 2, 'exact'), (e) => e instanceof SizeMismatchError && /2x2.*3x2/.test(e.message));
});

test('fit crop takes top-left and pads black', () => {
  const big = { width: 3, height: 2, data: Uint8Array.from({ length: 24 }, (_, i) => i + 1) };
  const c = fitRgba(big, 2, 3, 'crop');
  assert.deepEqual([c.width, c.height], [2, 3]);
  assert.deepEqual([...c.data], [1, 2, 3, 4, 5, 6, 7, 8, 13, 14, 15, 16, 17, 18, 19, 20, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.throws(() => fitRgba(big, 2, 2, 'scale'), RangeError);
});
