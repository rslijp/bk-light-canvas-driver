// Opt-in hardware smoke test: BK_LIGHT_HW=1 npm run test:hw
// Optional: BK_LIGHT_ID=<CoreBluetooth uuid> or BK_LIGHT_ADDRESS=<mac> to pin a panel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BkLightDisplay } from '../../src/index.js';

const skip = process.env.BK_LIGHT_HW !== '1' && 'set BK_LIGHT_HW=1 to run hardware tests';

test('scan finds at least one LED_BLE_ panel', { skip, timeout: 30_000 }, async () => {
  const devices = await BkLightDisplay.scan({ timeoutMs: 6000 });
  console.log(devices);
  assert.ok(devices.length > 0, 'no LED_BLE_* device found');
});

test('connect, handshake, draw corners, noisy frame, close', { skip, timeout: 120_000 }, async () => {
  const display = await BkLightDisplay.connect({ id: process.env.BK_LIGHT_ID, brightness: 0.3 });
  try {
    assert.notEqual(display.variant, 'unknown');
    const { width, height } = display;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    for (const [x, y] of [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]]) {
      data.set([255, 0, 0, 255], (y * width + x) * 4);
    }
    const r1 = await display.sync({ width, height, data });
    assert.equal(r1.status, 'sent');
    console.log('corners', r1);

    // noisy frame, larger than one MTU: exercises the long write (feasibility R3)
    const noise = new Uint8ClampedArray(width * height * 4).map((_, i) => (i % 4 === 3 ? 255 : (Math.random() * 64) | 0));
    const r2 = await display.sync({ width, height, data: noise });
    assert.equal(r2.status, 'sent');
    console.log('noisy', r2);
  } finally {
    await display.close();
  }
});
