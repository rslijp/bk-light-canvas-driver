import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRgba } from '../src/image/canvasSource.js';
import { fakeCanvas } from './helpers/fakeCanvas.js';

test('reads a duck-typed canvas', () => {
  const c = fakeCanvas(2, 1, (x) => [x * 10, 1, 2, 255]);
  const img = readRgba(c);
  assert.equal(img.width, 2);
  assert.equal(img.height, 1);
  assert.ok(img.data instanceof Uint8Array);
  assert.deepEqual([...img.data], [0, 1, 2, 255, 10, 1, 2, 255]);
});

test('reads an ImageData-like object', () => {
  const data = new Uint8ClampedArray([1, 2, 3, 4]);
  const img = readRgba({ width: 1, height: 1, data });
  assert.deepEqual([...img.data], [1, 2, 3, 4]);
});

test('copy semantics: later mutation does not change the snapshot', () => {
  const c = fakeCanvas(1, 1, () => [9, 9, 9, 255]);
  const snap = readRgba(c);
  c.data[0] = 0;
  assert.equal(snap.data[0], 9);

  const data = new Uint8Array([5, 5, 5, 5]);
  const snap2 = readRgba({ width: 1, height: 1, data });
  data[0] = 0;
  assert.equal(snap2.data[0], 5);
});

test('bad inputs throw TypeError', () => {
  for (const bad of [
    null,
    undefined,
    42,
    {},
    { width: 1, height: 1, data: [1, 2, 3, 4] },
    { width: 1, height: 1, data: new Uint8Array(3) },
    { width: 0, height: 1, data: new Uint8Array(0) },
    { width: 1, height: 1, getContext: () => null },
    { width: 1.5, height: 1, getContext: () => ({ getImageData() {} }) },
  ]) {
    assert.throws(() => readRgba(bad), TypeError);
  }
});
