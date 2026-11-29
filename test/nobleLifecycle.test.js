// Regression: noble's native binding keeps the process alive until noble.stop().
// Each test imports a fresh copy of the module so the live-user counter starts at zero.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DisplaySession } from '../src/session/DisplaySession.js';
import { FakeNoble, FakePeripheral } from './helpers/fakeNoble.js';
import { FAST } from './helpers/session.js';

let n = 0;
const fresh = () => import(`../src/transport/NobleTransport.js?lifecycle=${n++}`);
const tick = () => new Promise((r) => setImmediate(r));

function fakeNoble() {
  return new FakeNoble({ peripherals: [new FakePeripheral({ id: 'p', name: 'LED_BLE_1' })] });
}

test('noble.stop() runs once the last transport closes', async () => {
  const { NobleTransport } = await fresh();
  const noble = fakeNoble();
  const a = new NobleTransport({}, { noble, scanTimeoutMs: 50 });
  const b = new NobleTransport({}, { noble, scanTimeoutMs: 50 });
  await a.connect();
  await a.close();
  await tick();
  assert.equal(noble.stopped, undefined, 'b is still alive');
  await b.close();
  await b.close(); // idempotent: released once
  await tick();
  assert.equal(noble.stopped, 1);
  await assert.rejects(new NobleTransport({}, { noble }).connect(), /cannot be restarted/);
});

test('a retry-path disconnect() does not stop noble; DisplaySession.close() does', async () => {
  const { NobleTransport } = await fresh();
  const noble = fakeNoble();
  const t = new NobleTransport({}, { noble, scanTimeoutMs: 50 });
  await t.connect();
  await t.disconnect();
  await tick();
  assert.equal(noble.stopped, undefined);
  await t.connect(); // reconnect still works
  const session = new DisplaySession(t, FAST);
  await session.close();
  await tick();
  assert.equal(noble.stopped, 1);
});

test('scanDevices releases noble afterwards, but scan-then-connect in the same tick works', async () => {
  const { NobleTransport, scanDevices } = await fresh();
  const noble = fakeNoble();
  const found = await scanDevices({ noble, timeoutMs: 20 });
  const t = new NobleTransport({ id: found[0].id }, { noble, scanTimeoutMs: 50 });
  await tick();
  assert.equal(noble.stopped, undefined);
  await t.connect();
  await t.close();
  await tick();
  assert.equal(noble.stopped, 1);
});

test('noble without stop() is tolerated', async () => {
  const { NobleTransport } = await fresh();
  const noble = fakeNoble();
  noble.stop = undefined;
  const t = new NobleTransport({}, { noble, scanTimeoutMs: 50 });
  await t.connect();
  await t.close();
  await tick();
});
