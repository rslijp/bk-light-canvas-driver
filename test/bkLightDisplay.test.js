import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BkLightDisplay, resolvePanelSize, parseSize, sizeFromSetting, MockTransport, BkLightError, DisplayClosedError, SizeMismatchError } from '../src/index.js';
import { encodePngRgb } from '../src/image/png.js';
import { decodePng } from './helpers/pngDecode.js';
import { fakeCanvas } from './helpers/fakeCanvas.js';
import { FAST } from './helpers/session.js';

delete process.env.BK_LIGHT_SIZE; // these tests control the size setting themselves

async function open(mockOpts = {}, opts = {}) {
  const transport = new MockTransport(mockOpts);
  const display = await BkLightDisplay.connect({ transport, ...FAST, ...opts });
  return { transport, display };
}
const px = (img, x, y) => [...img.data.subarray((y * img.width + x) * 3, (y * img.width + x) * 3 + 3)];
const solid = (w, h, rgb) => fakeCanvas(w, h, () => [...rgb, 255]);

test('pixels end-to-end through MockTransport', async () => {
  const { transport, display } = await open({}, { brightness: 0.5 });
  const canvas = fakeCanvas(display.width, display.height, (x, y) => (x === 3 && y === 2 ? [200, 100, 50, 255] : [0, 0, 0, 255]));
  const res = await display.sync(canvas);
  assert.equal(res.status, 'sent');
  const png = transport.lastPng();
  assert.equal(res.bytes, png.length + 15);
  const img = decodePng(png);
  assert.deepEqual([img.width, img.height], [64, 16]);
  assert.deepEqual(px(img, 3, 2), [100, 50, 25]);
  assert.deepEqual(px(img, 0, 0), [0, 0, 0]);
  await display.close();
});

test('size auto-detection per variant', async () => {
  for (const [variant, w, h] of [['ACT1025', 64, 16], ['ACT1026', 32, 32]]) {
    const { display } = await open({ variant });
    assert.equal(display.variant, variant);
    assert.deepEqual([display.panelWidth, display.panelHeight, display.width, display.height], [w, h, w, h]);
    assert.equal(display.connected, true);
    await display.close();
  }
  const { display } = await open({ variant: 'ACT1026' }, { width: 16, height: 16 });
  assert.deepEqual([display.width, display.height], [16, 16]);
  await display.close();
});

test('error when the variant is unknown and no size is given', async () => {
  assert.throws(() => resolvePanelSize('unknown', undefined, undefined, { env: {} }),
    (e) => e instanceof BkLightError && /width and height/.test(e.message) && /BK_LIGHT_SIZE/.test(e.message));
  assert.deepEqual(resolvePanelSize('unknown', 8, 8), { width: 8, height: 8, source: 'options' });
  // a panel that never answers stage 1 fails at the handshake (Python behaviour), and the link is closed
  const transport = new MockTransport({ variant: 'unknown' });
  await assert.rejects(BkLightDisplay.connect({ transport, ...FAST, maxRetries: 0 }), /stage1/);
  assert.equal(transport.connected, false);
});

test('parseSize accepts WxH in a few spellings and rejects junk', () => {
  for (const t of ['64x16', '64X16', '64×16', ' 64 * 16 ']) assert.deepEqual(parseSize(t), { width: 64, height: 16 });
  for (const t of ['64', 'x16', '0x16', 'big', '64x16x2']) assert.throws(() => parseSize(t), RangeError);
});

test('sizeFromSetting: one size for all, or per device-name prefix (longest wins)', () => {
  assert.equal(sizeFromSetting(undefined, 'LED_BLE_1'), undefined);
  assert.equal(sizeFromSetting('  ', 'LED_BLE_1'), undefined);
  assert.deepEqual(sizeFromSetting('64x16', 'anything'), { width: 64, height: 16 });
  const v = 'LED_BLE_=32x32, LED_BLE_A1B2=64x16, 16x16';
  assert.deepEqual(sizeFromSetting(v, 'LED_BLE_A1B2C3'), { width: 64, height: 16 });
  assert.deepEqual(sizeFromSetting(v, 'led_ble_ffff'), { width: 32, height: 32 });
  assert.deepEqual(sizeFromSetting(v, 'OTHER'), { width: 16, height: 16 });
  assert.equal(sizeFromSetting('LED_BLE_A1=64x16', 'LED_BLE_B2'), undefined);
  assert.throws(() => sizeFromSetting('LED_BLE_A1=wide', 'LED_BLE_A1'), RangeError);
});

test('resolvePanelSize precedence: width/height > size > BK_LIGHT_SIZE > handshake', () => {
  const env = { BK_LIGHT_SIZE: 'LED_BLE_W=64x16' };
  const more = { deviceName: 'LED_BLE_W1', env };
  assert.equal(resolvePanelSize('ACT1026', 8, 8, { ...more, size: '32x32' }).source, 'options');
  assert.deepEqual(resolvePanelSize('ACT1026', undefined, undefined, { ...more, size: '16x16' }), { width: 16, height: 16, source: 'size' });
  assert.deepEqual(resolvePanelSize('ACT1026', undefined, undefined, more), { width: 64, height: 16, source: 'BK_LIGHT_SIZE' });
  assert.deepEqual(resolvePanelSize('ACT1026', undefined, undefined, { deviceName: 'LED_BLE_X', env }), { width: 32, height: 32, source: 'handshake' });
});

test('connect: size option and BK_LIGHT_SIZE (matched on the device name) override the handshake', async () => {
  let { display } = await open({ variant: 'ACT1026' }, { size: '64x16' });
  assert.deepEqual([display.width, display.height], [64, 16]);
  await display.close();

  process.env.BK_LIGHT_SIZE = 'LED_BLE_MOCK_ACT1026=64x16';
  try {
    ({ display } = await open({ variant: 'ACT1026' }));
    assert.deepEqual([display.width, display.height], [64, 16]);
    await display.close();
    ({ display } = await open({ variant: 'ACT1025' })); // name does not match: handshake size
    assert.deepEqual([display.width, display.height], [64, 16]);
    await display.close();
    process.env.BK_LIGHT_SIZE = 'nonsense';
    await assert.rejects(open({ variant: 'ACT1026' }), RangeError);
  } finally {
    delete process.env.BK_LIGHT_SIZE;
  }
  await assert.rejects(open({}, { size: '64by16' }), RangeError);
});

test('logical size swap at 90°', async () => {
  const { transport, display } = await open({}, { rotation: 90 });
  assert.deepEqual([display.width, display.height], [16, 64]);
  const canvas = fakeCanvas(16, 64, (x, y) => (x === 15 && y === 0 ? [0, 255, 0, 255] : [0, 0, 0, 255]));
  await display.sync(canvas);
  const img = decodePng(transport.lastPng());
  assert.deepEqual([img.width, img.height], [64, 16]);
  assert.deepEqual(px(img, 0, 0), [0, 255, 0]);
  display.rotation = 180;
  assert.deepEqual([display.width, display.height], [64, 16]);
  await assert.rejects(display.sync(canvas), SizeMismatchError);
  await display.close();
});

test('coalescing: 3 rapid syncs → first sent, second superseded, third sent', async () => {
  const { transport, display } = await open({ ackDelayMs: 5 });
  const results = await Promise.all([
    display.sync(solid(64, 16, [1, 0, 0])),
    display.sync(solid(64, 16, [2, 0, 0])),
    display.sync(solid(64, 16, [3, 0, 0])),
  ]);
  assert.deepEqual(results.map((r) => r.status), ['sent', 'superseded', 'sent']);
  assert.equal(results[1].bytes, 0);
  assert.deepEqual(transport.frames().map((p) => decodePng(p).data[0]), [1, 3]);
  await display.close();
});

test('FIFO mode sends every frame', async () => {
  const { transport, display } = await open({ ackDelayMs: 2 }, { coalesce: false });
  const results = await Promise.all([1, 2, 3].map((r) => display.sync(solid(64, 16, [r, 0, 0]))));
  assert.deepEqual(results.map((r) => r.status), ['sent', 'sent', 'sent']);
  assert.deepEqual(transport.frames().map((p) => decodePng(p).data[0]), [1, 2, 3]);
  await display.close();
});

test('sync snapshots synchronously', async () => {
  const { transport, display } = await open();
  const canvas = solid(64, 16, [9, 9, 9]);
  const p = display.sync(canvas);
  canvas.data.fill(0); // redraw immediately
  await p;
  assert.equal(decodePng(transport.lastPng()).data[0], 9);
  await display.close();
});

test('unchanged skip and cache reset after reconnect', async () => {
  const { transport, display } = await open();
  const canvas = solid(64, 16, [5, 5, 5]);
  assert.equal((await display.sync(canvas)).status, 'sent');
  assert.equal((await display.sync(canvas)).status, 'unchanged');
  assert.equal(transport.frames().length, 1);
  transport.simulateDisconnect();
  assert.equal((await display.sync(canvas)).status, 'sent');
  assert.equal(transport.frames().length, 2);
  assert.equal(transport.connectCount, 2);
  await display.close();

  const off = await open({}, { skipUnchanged: false });
  await off.display.sync(canvas);
  assert.equal((await off.display.sync(canvas)).status, 'sent');
  await off.display.close();
});

test('unchanged is judged against the frame actually on the panel', async () => {
  const { transport, display } = await open({ ackDelayMs: 5 }, { coalesce: false });
  const a = solid(64, 16, [1, 1, 1]);
  const b = solid(64, 16, [2, 2, 2]);
  await display.sync(a);
  const r = await Promise.all([display.sync(b), display.sync(a)]);
  assert.deepEqual(r.map((x) => x.status), ['sent', 'sent']);
  assert.equal(transport.frames().length, 3);
  await display.close();
});

test('events: frame, reconnect, disconnect, error', async () => {
  const { transport, display } = await open({}, { maxRetries: 0 });
  const seen = [];
  for (const e of ['frame', 'reconnect', 'disconnect', 'error']) display.on(e, () => seen.push(e));
  await display.sync(solid(64, 16, [1, 2, 3]));
  transport.simulateDisconnect();
  transport.dropAckOnce('frame');
  await assert.rejects(display.sync(solid(64, 16, [3, 2, 1])), /frame/);
  assert.deepEqual(seen, ['frame', 'disconnect', 'error']);
  await display.close();
});

test('sendPng bypasses transforms', async () => {
  const { transport, display } = await open({}, { brightness: 0, rotation: 180 });
  const png = encodePngRgb(new Uint8Array(64 * 16 * 3).fill(200), 64, 16);
  await display.sendPng(png);
  assert.deepEqual(transport.lastPng(), png);
  await assert.rejects(display.sendPng('nope'), TypeError);
  await display.close();
});

test('closed-state errors and idempotent close', async () => {
  const { transport, display } = await open();
  await display.close();
  await display.close();
  assert.equal(display.connected, false);
  assert.equal(transport.connected, false);
  await assert.rejects(display.sync(solid(64, 16, [0, 0, 0])), DisplayClosedError);
  await assert.rejects(display.sendPng(new Uint8Array(1)), DisplayClosedError);
});

test('close() rejects queued frames', async () => {
  const { display } = await open({ ackDelayMs: 20 }, { coalesce: false });
  const p1 = display.sync(solid(64, 16, [1, 0, 0]));
  const p2 = display.sync(solid(64, 16, [2, 0, 0]));
  await new Promise((r) => setTimeout(r, 2));
  await display.close();
  await assert.rejects(p1, DisplayClosedError);
  await assert.rejects(p2, DisplayClosedError);
});

test('option validation', async () => {
  const t = () => new MockTransport();
  await assert.rejects(BkLightDisplay.connect({ transport: t(), rotation: 45 }), RangeError);
  await assert.rejects(BkLightDisplay.connect({ transport: t(), brightness: -0.1 }), RangeError);
  await assert.rejects(BkLightDisplay.connect({ transport: t(), fit: 'scale' }), RangeError);
  await assert.rejects(BkLightDisplay.connect({ transport: t(), width: 32 }), RangeError);
  await assert.rejects(BkLightDisplay.connect({ transport: t(), width: 0, height: 4 }), RangeError);
  await assert.rejects(BkLightDisplay.connect({ transport: t(), coalesce: 'yes' }), TypeError);
  await assert.rejects(BkLightDisplay.connect({ transport: {} }), TypeError);
  const { display } = await open();
  assert.throws(() => (display.rotation = 45), RangeError);
  assert.throws(() => (display.brightness = NaN), RangeError);
  display.brightness = 2;
  assert.equal(display.brightness, 2);
  await assert.rejects(display.sync({}), TypeError);
  await display.close();
});
