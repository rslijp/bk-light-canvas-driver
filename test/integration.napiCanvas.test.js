import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BkLightDisplay, MockTransport } from '../src/index.js';
import { decodePng } from './helpers/pngDecode.js';
import { FAST } from './helpers/session.js';

let napi = null;
try {
  napi = await import('@napi-rs/canvas');
} catch {
  // optional dev dependency not installed
}

test('real @napi-rs/canvas → sync → MockTransport → decoded pixels', { skip: !napi && '@napi-rs/canvas not available' }, async () => {
  const transport = new MockTransport({ variant: 'ACT1026' });
  const display = await BkLightDisplay.connect({ transport, ...FAST });
  const canvas = napi.createCanvas(display.width, display.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, 32, 32);
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(0, 0, 1, 1);
  ctx.fillStyle = '#00ff00';
  ctx.fillRect(31, 31, 1, 1);
  ctx.fillStyle = '#123456';
  ctx.fillRect(10, 5, 4, 4);

  assert.equal((await display.sync(canvas)).status, 'sent');
  const img = decodePng(transport.lastPng());
  const px = (x, y) => [...img.data.subarray((y * 32 + x) * 3, (y * 32 + x) * 3 + 3)];
  assert.deepEqual([img.width, img.height], [32, 32]);
  assert.deepEqual(px(0, 0), [255, 0, 0]);
  assert.deepEqual(px(31, 31), [0, 255, 0]);
  assert.deepEqual(px(11, 6), [0x12, 0x34, 0x56]);
  assert.deepEqual(px(20, 20), [0, 0, 0]);
  await display.close();
});
