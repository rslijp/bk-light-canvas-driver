// Error paths, brightness/rotation edge cases, coalescing under concurrency, Transport base class.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BkLightDisplay, MockTransport, Transport, DisplayClosedError } from '../src/index.js';
import { readRgba } from '../src/image/canvasSource.js';
import { renderFrame, renderRgba } from '../src/image/pipeline.js';
import { applyBrightness } from '../src/image/transform.js';
import { AckTimeoutError, SizeMismatchError } from '../src/errors.js';
import { decodePng } from './helpers/pngDecode.js';
import { fakeCanvas } from './helpers/fakeCanvas.js';
import { FAST } from './helpers/session.js';

const px = (img, x, y) => [...img.data.subarray((y * img.width + x) * 3, (y * img.width + x) * 3 + 3)];
const solid = (w, h, rgb) => fakeCanvas(w, h, () => [...rgb, 255]);
const dot = (w, h, at, rgb = [255, 0, 0]) => fakeCanvas(w, h, (x, y) => (x === at[0] && y === at[1] ? [...rgb, 255] : [0, 0, 0, 255]));

async function open(mockOpts = {}, opts = {}) {
  const transport = new MockTransport(mockOpts);
  const display = await BkLightDisplay.connect({ transport, ...FAST, ...opts });
  return { transport, display };
}

// ---------------------------------------------------------------- canvasSource / pipeline errors

test('canvasSource: getImageData errors propagate unchanged', () => {
  const boom = new Error('tainted canvas');
  const canvas = { width: 2, height: 2, getContext: () => ({ getImageData() { throw boom; } }) };
  assert.throws(() => readRgba(canvas), (e) => e === boom);
});

test('canvasSource: malformed getImageData results are TypeErrors', () => {
  const canvasReturning = (result) => ({ width: 2, height: 2, getContext: () => ({ getImageData: () => result }) });
  for (const bad of [
    null,
    { width: 2, height: 2, data: new Uint8Array(15) }, // too short
    { width: 2, height: 2, data: new Float32Array(16) }, // wrong element type
    { width: 2, height: 2, data: Array(16).fill(0) },
    { width: 2, height: 0, data: new Uint8Array(0) },
  ]) {
    assert.throws(() => readRgba(canvasReturning(bad)), TypeError);
  }
  assert.throws(() => readRgba({ width: NaN, height: 2, getContext: () => ({}) }), TypeError);
  assert.throws(() => readRgba({ width: 2, height: 2, getContext: () => ({ getImageData: 1 }) }), TypeError);
  assert.throws(() => readRgba('not a canvas'), TypeError);
});

test('canvasSource: getContext is asked for 2d and getImageData for the full canvas', () => {
  const calls = [];
  const canvas = {
    width: 3,
    height: 2,
    getContext(type) {
      calls.push(['getContext', type]);
      return { getImageData: (...a) => (calls.push(['getImageData', ...a]), { width: 3, height: 2, data: new Uint8ClampedArray(24) }) };
    },
  };
  readRgba(canvas);
  assert.deepEqual(calls, [['getContext', '2d'], ['getImageData', 0, 0, 3, 2]]);
});

test('pipeline: invalid brightness and fit are rejected', () => {
  const c = fakeCanvas(4, 4);
  for (const brightness of [-1, NaN, Infinity, '1']) {
    assert.throws(() => renderFrame(c, { panelWidth: 4, panelHeight: 4, brightness }), RangeError);
  }
  assert.throws(() => renderFrame(fakeCanvas(3, 4), { panelWidth: 4, panelHeight: 4, fit: 'scale' }), RangeError);
  assert.throws(() => renderFrame(fakeCanvas(3, 4), { panelWidth: 4, panelHeight: 4 }), SizeMismatchError);
});

test('pipeline: crop of a larger canvas keeps the top-left region', () => {
  const c = fakeCanvas(10, 10, (x, y) => [x * 10, y * 10, 0, 255]);
  const img = decodePng(renderFrame(c, { panelWidth: 4, panelHeight: 3, fit: 'crop' }));
  assert.deepEqual([img.width, img.height], [4, 3]);
  assert.deepEqual(px(img, 3, 2), [30, 20, 0]);
});

test('pipeline: renderRgba does not mutate its input', () => {
  const rgba = { width: 2, height: 2, data: new Uint8Array(16).fill(200) };
  const copy = Uint8Array.from(rgba.data);
  renderRgba(rgba, { panelWidth: 2, panelHeight: 2, rotation: 90, brightness: 0.5 });
  assert.deepEqual(rgba.data, copy);
});

test('display.sync: render errors reject (never throw) and do not disturb queued frames', async () => {
  const { transport, display } = await open({ ackDelayMs: 5 });
  const p1 = display.sync(solid(64, 16, [1, 0, 0]));
  const p2 = display.sync(solid(64, 16, [2, 0, 0]));
  let bad;
  assert.doesNotThrow(() => (bad = display.sync(fakeCanvas(10, 10))));
  await assert.rejects(bad, SizeMismatchError);
  const tainted = { width: 64, height: 16, getContext: () => ({ getImageData() { throw new Error('tainted'); } }) };
  await assert.rejects(display.sync(tainted), /tainted/);
  const r = await Promise.all([p1, p2]);
  assert.deepEqual(r.map((x) => x.status), ['sent', 'sent'], 'a failed render does not supersede p2');
  assert.deepEqual(transport.frames().map((p) => decodePng(p).data[0]), [1, 2]);
  await display.close();
});

// ---------------------------------------------------------------- brightness edge cases

test('brightness 0 sends an all-black frame, even from white', async () => {
  const { transport, display } = await open({}, { brightness: 0 });
  await display.sync(solid(64, 16, [255, 255, 255]));
  assert.ok(decodePng(transport.lastPng()).data.every((v) => v === 0));
  // a different source that also renders black is "unchanged"
  assert.equal((await display.sync(solid(64, 16, [10, 20, 30]))).status, 'unchanged');
  await display.close();
});

test('brightness 1 is an exact pass-through of every channel value', async () => {
  const { transport, display } = await open({}, { brightness: 1 });
  const canvas = fakeCanvas(64, 16, (x, y) => [(y * 64 + x) & 255, (x * 3) & 255, 255 - x, 255]);
  await display.sync(canvas);
  const img = decodePng(transport.lastPng());
  for (let y = 0; y < 16; y++) for (let x = 0; x < 64; x++) assert.deepEqual(px(img, x, y), [(y * 64 + x) & 255, (x * 3) & 255, 255 - x]);
  await display.close();
});

test('applyBrightness 0 and 1 return fresh buffers', () => {
  const src = new Uint8Array([1, 128, 255]);
  const one = applyBrightness(src, 1);
  const zero = applyBrightness(src, 0);
  assert.deepEqual([...one], [1, 128, 255]);
  assert.notEqual(one, src);
  assert.deepEqual([...zero], [0, 0, 0]);
});

test('changing brightness between syncs re-renders the same canvas', async () => {
  const { transport, display } = await open();
  const canvas = solid(64, 16, [200, 100, 50]);
  await display.sync(canvas);
  display.brightness = 0.5;
  assert.equal((await display.sync(canvas)).status, 'sent');
  assert.deepEqual(px(decodePng(transport.lastPng()), 0, 0), [100, 50, 25]);
  await display.close();
});

test('brightness matches Pillow ImageEnhance.Brightness (truncating Image.blend)', {
  todo: 'BUG: src/image/transform.js:86 rounds (Math.round) but Pillow ImageEnhance.Brightness uses Image.blend, '
    + 'which truncates via a (UINT8) cast in libImaging/Blend.c; e.g. 255*0.5 -> Pillow 127, JS 128 (docs/architecture.md §6 step 5 claims a match)',
}, () => {
  assert.deepEqual([...applyBrightness(new Uint8Array([255, 101, 3]), 0.5)], [127, 50, 1]);
  assert.deepEqual([...applyBrightness(new Uint8Array([101, 3]), 1.5)], [151, 4]);
});

// ---------------------------------------------------------------- rotation with non-square panels

test('rotation 270 on a 64x16 panel: logical 16x64, clockwise mapping', async () => {
  const { transport, display } = await open({}, { rotation: 270 });
  assert.deepEqual([display.width, display.height, display.rotation], [16, 64, 270]);
  // logical (x, y) -> panel (63 - y, x)
  for (const [[lx, ly], [ox, oy]] of [[[0, 0], [63, 0]], [[15, 63], [0, 15]], [[0, 63], [0, 0]], [[15, 0], [63, 15]]]) {
    await display.sync(dot(16, 64, [lx, ly]));
    const img = decodePng(transport.lastPng());
    assert.deepEqual([img.width, img.height], [64, 16]);
    assert.deepEqual(px(img, ox, oy), [255, 0, 0], `(${lx},${ly}) -> (${ox},${oy})`);
  }
  await display.close();
});

test('rotation 180 on a 64x16 panel keeps size and maps corners', async () => {
  const { transport, display } = await open({}, { rotation: 180 });
  assert.deepEqual([display.width, display.height], [64, 16]);
  await display.sync(dot(64, 16, [1, 2]));
  assert.deepEqual(px(decodePng(transport.lastPng()), 62, 13), [255, 0, 0]);
  await display.close();
});

test('rotation on a square 32x32 panel never swaps the logical size', async () => {
  const { display } = await open({ variant: 'ACT1026' });
  for (const r of [0, 90, 180, 270]) {
    display.rotation = r;
    assert.deepEqual([display.width, display.height], [32, 32]);
  }
  await display.close();
});

test('rotation 90 on a custom non-square 8x4 panel with crop', async () => {
  const { transport, display } = await open({}, { width: 8, height: 4, rotation: 90, fit: 'crop' });
  assert.deepEqual([display.width, display.height], [4, 8]);
  // a 2x2 canvas is padded to 4x8; 90 CCW maps logical (x, y) in 4x8 -> panel (y, 4-1-x),
  // so its top-right pixel (1, 0) lands on panel (0, 2)
  await display.sync(dot(2, 2, [1, 0], [0, 0, 255]));
  const img = decodePng(transport.lastPng());
  assert.deepEqual([img.width, img.height], [8, 4]);
  assert.deepEqual(px(img, 0, 2), [0, 0, 255]);
  assert.equal(img.data.filter((v) => v !== 0).length, 1, 'padding is black');
  await display.close();
});

// ---------------------------------------------------------------- coalescing under concurrency

test('coalescing: 5 concurrent syncs -> first and last sent, middle superseded', async () => {
  const { transport, display } = await open({ ackDelayMs: 3 });
  const frames = [];
  display.on('frame', (r) => frames.push(r.status));
  const r = await Promise.all([1, 2, 3, 4, 5].map((n) => display.sync(solid(64, 16, [n, 0, 0]))));
  assert.deepEqual(r.map((x) => x.status), ['sent', 'superseded', 'superseded', 'superseded', 'sent']);
  assert.ok(r.every((x) => x.durationMs >= 0));
  assert.deepEqual(r.map((x) => x.bytes > 0), [true, false, false, false, true]);
  assert.deepEqual(transport.frames().map((p) => decodePng(p).data[0]), [1, 5]);
  assert.deepEqual(frames, ['sent', 'sent'], "'frame' only fires for frames on the wire");
  await display.close();
});

test('coalescing: sync while a frame is in flight waits, then later ones supersede it', async () => {
  const { transport, display } = await open({ ackDelayMs: 5 });
  const p1 = display.sync(solid(64, 16, [1, 0, 0]));
  await new Promise((r) => setTimeout(r, 1));
  const p2 = display.sync(solid(64, 16, [2, 0, 0]));
  await new Promise((r) => setTimeout(r, 1));
  const raw = renderFrame(solid(64, 16, [3, 0, 0]), { panelWidth: 64, panelHeight: 16 });
  const p3 = display.sendPng(raw); // sendPng shares the coalescing queue with sync
  const r = await Promise.all([p1, p2, p3]);
  assert.deepEqual(r.map((x) => x.status), ['sent', 'superseded', 'sent']);
  assert.deepEqual(transport.frames().map((p) => decodePng(p).data[0]), [1, 3]);
  await display.close();
});

test('coalescing + skipUnchanged: a duplicate of the in-flight frame resolves unchanged', async () => {
  const { transport, display } = await open({ ackDelayMs: 3 });
  const a = solid(64, 16, [7, 7, 7]);
  const r = await Promise.all([display.sync(a), display.sync(a)]);
  assert.deepEqual(r.map((x) => x.status), ['sent', 'unchanged']);
  assert.equal(transport.frames().length, 1);
  await display.close();
});

test('coalescing: a failing in-flight frame does not lose the queued latest frame', async () => {
  const { transport, display } = await open({}, { maxRetries: 0, ackTimeoutMs: 15 });
  transport.dropAckOnce('frame');
  const p1 = display.sync(solid(64, 16, [1, 0, 0]));
  const p2 = display.sync(solid(64, 16, [2, 0, 0]));
  const p3 = display.sync(solid(64, 16, [3, 0, 0]));
  await assert.rejects(p1, AckTimeoutError);
  assert.equal((await p2).status, 'superseded');
  assert.equal((await p3).status, 'sent');
  assert.equal(decodePng(transport.lastPng()).data[0], 3);
  await display.close();
});

test('coalescing: after a failure the same frame is resent (cache cleared)', async () => {
  const { transport, display } = await open({}, { maxRetries: 0, ackTimeoutMs: 15 });
  const a = solid(64, 16, [4, 4, 4]);
  await display.sync(a);
  transport.dropAckOnce('frame');
  await assert.rejects(display.sync(solid(64, 16, [5, 5, 5])), AckTimeoutError);
  assert.equal((await display.sync(a)).status, 'sent');
  await display.close();
});

test('close() during coalesced syncs: in-flight and queued reject, superseded resolve', async () => {
  const { display } = await open({ ackDelayMs: 10 }, { ackTimeoutMs: 1000 });
  const p1 = display.sync(solid(64, 16, [1, 0, 0]));
  const p2 = display.sync(solid(64, 16, [2, 0, 0]));
  const p3 = display.sync(solid(64, 16, [3, 0, 0]));
  await new Promise((r) => setTimeout(r, 2));
  await display.close();
  await assert.rejects(p1, DisplayClosedError);
  assert.equal((await p2).status, 'superseded');
  await assert.rejects(p3, DisplayClosedError);
});

// ---------------------------------------------------------------- Transport base class

test('Transport base: abstract methods reject, defaults are inert, listeners unsubscribe', async () => {
  const t = new Transport();
  await assert.rejects(t.connect(), /not implemented/);
  await assert.rejects(t.write(new Uint8Array(1), { withResponse: false }), /not implemented/);
  await t.disconnect();
  assert.equal(t.connected, false);
  assert.deepEqual(t.info, {});
  const got = [];
  const off = t.onNotify((d) => got.push(['n', d[0]]));
  const offD = t.onDisconnect((r) => got.push(['d', r?.message]));
  t.emitNotify(new Uint8Array([9]));
  t.emitDisconnect(new Error('x'));
  off();
  offD();
  t.emitNotify(new Uint8Array([8]));
  t.emitDisconnect();
  assert.deepEqual(got, [['n', 9], ['d', 'x']]);
});
