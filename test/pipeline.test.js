import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderFrame, logicalSize } from '../src/image/pipeline.js';
import { SizeMismatchError } from '../src/errors.js';
import { decodePng } from './helpers/pngDecode.js';
import { fakeCanvas } from './helpers/fakeCanvas.js';

const px = (img, x, y) => [...img.data.subarray((y * img.width + x) * 3, (y * img.width + x) * 3 + 3)];

test('logicalSize swaps at 90/270', () => {
  assert.deepEqual(logicalSize(64, 16, 0), { width: 64, height: 16 });
  assert.deepEqual(logicalSize(64, 16, 90), { width: 16, height: 64 });
  assert.deepEqual(logicalSize(64, 16, 180), { width: 64, height: 16 });
  assert.deepEqual(logicalSize(64, 16, 270), { width: 16, height: 64 });
});

test('identity render keeps pixels', () => {
  const c = fakeCanvas(64, 16, (x, y) => [x * 4, y * 16, 7, 255]);
  const out = decodePng(renderFrame(c, { panelWidth: 64, panelHeight: 16 }));
  assert.deepEqual([out.width, out.height], [64, 16]);
  assert.deepEqual(px(out, 10, 3), [40, 48, 7]);
});

test('end-to-end: 90° rotation + brightness + alpha on a 64x16 panel', () => {
  // logical canvas is 16 wide x 64 high; mark its top-left red and top-right green
  const c = fakeCanvas(16, 64, (x, y) => {
    if (x === 0 && y === 0) return [200, 0, 0, 255];
    if (x === 15 && y === 0) return [0, 200, 0, 255];
    if (x === 0 && y === 63) return [0, 0, 200, 128];
    return [0, 0, 0, 255];
  });
  const out = decodePng(renderFrame(c, { panelWidth: 64, panelHeight: 16, rotation: 90, brightness: 0.5 }));
  assert.deepEqual([out.width, out.height], [64, 16]);
  // CCW: logical top-left → panel bottom-left; top-right → panel top-left; bottom-left → bottom-right
  assert.deepEqual(px(out, 0, 15), [100, 0, 0]);
  assert.deepEqual(px(out, 0, 0), [0, 100, 0]);
  assert.deepEqual(px(out, 63, 15), [0, 0, 50]); // 200*128/255 ≈ 100, then * 0.5
});

test('exact fit rejects wrong size, crop accepts it', () => {
  const c = fakeCanvas(10, 10);
  assert.throws(() => renderFrame(c, { panelWidth: 32, panelHeight: 32 }), SizeMismatchError);
  const out = decodePng(renderFrame(c, { panelWidth: 32, panelHeight: 32, fit: 'crop' }));
  assert.deepEqual([out.width, out.height], [32, 32]);
});

test('invalid rotation throws RangeError', () => {
  assert.throws(() => renderFrame(fakeCanvas(32, 32), { panelWidth: 32, panelHeight: 32, rotation: 45 }), RangeError);
});
