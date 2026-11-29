// Regression: event emission must not misreport frames or leak unhandled rejections.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BkLightDisplay, MockTransport, DisplayClosedError } from '../src/index.js';
import { fakeCanvas } from './helpers/fakeCanvas.js';
import { FAST } from './helpers/session.js';

const solid = (v) => fakeCanvas(64, 16, () => [v, v, v, 255]);
const quiet = { debug() {}, info() {}, warn() {} };

async function open(mockOpts = {}, opts = {}) {
  const transport = new MockTransport(mockOpts);
  const display = await BkLightDisplay.connect({ transport, ...FAST, logger: quiet, ...opts });
  return { transport, display };
}

test('close() during an in-flight frame does not emit error', async () => {
  const { transport, display } = await open({}, { ackTimeoutMs: 10_000 });
  const errors = [];
  display.on('error', (e) => errors.push(e));
  transport.dropAckOnce('frame');
  const p = display.sync(solid(1));
  await new Promise((r) => setTimeout(r, 5));
  await display.close();
  await assert.rejects(p, DisplayClosedError);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(errors, []);
});

test("a throwing 'frame' listener does not fail the sync or stop later frames", async () => {
  const warnings = [];
  const { transport, display } = await open({}, { logger: { ...quiet, warn: (...a) => warnings.push(a[0]) } });
  display.on('frame', () => { throw new Error('listener bug'); });
  const r1 = await display.sync(solid(1));
  const r2 = await display.sync(solid(2));
  assert.equal(r1.status, 'sent');
  assert.equal(r2.status, 'sent');
  assert.equal(transport.frames().length, 2);
  assert.ok(warnings.some((w) => /'frame' listener threw/.test(w)));
  await display.close();
});

test("a throwing 'error' listener does not cause an unhandled rejection", async () => {
  let unhandled = 0;
  const onUnhandled = () => unhandled++;
  process.on('unhandledRejection', onUnhandled);
  try {
    const { transport, display } = await open({}, { maxRetries: 0 });
    display.on('error', () => { throw new Error('listener bug'); });
    transport.dropAckOnce('frame');
    await assert.rejects(display.sync(solid(1)), /frame/);
    assert.equal((await display.sync(solid(2))).status, 'sent');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(unhandled, 0);
    await display.close();
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
