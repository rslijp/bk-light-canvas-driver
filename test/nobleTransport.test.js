import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NobleTransport, loadNoble, waitForPoweredOn, scanDevices } from '../src/transport/NobleTransport.js';
import { assertTransport } from '../src/transport/Transport.js';
import {
  DependencyMissingError, BluetoothUnavailableError, DeviceNotFoundError, TransportError,
} from '../src/errors.js';
import { FakeNoble, FakePeripheral } from './helpers/fakeNoble.js';

test('loadNoble with a failing importer → DependencyMissingError', async () => {
  const tried = [];
  const importer = async (m) => {
    tried.push(m);
    throw Object.assign(new Error(`Cannot find package '${m}'`), { code: 'ERR_MODULE_NOT_FOUND' });
  };
  await assert.rejects(loadNoble(importer), (e) =>
    e instanceof DependencyMissingError && /@stoprocent\/noble/.test(e.message) && e.cause instanceof Error);
  assert.deepEqual(tried, ['@stoprocent/noble', '@abandonware/noble']);
});

test('loadNoble falls back to the second package name', async () => {
  const fake = new FakeNoble();
  const noble = await loadNoble(async (m) => {
    if (m === '@stoprocent/noble') throw new Error('missing');
    return { default: fake };
  });
  assert.equal(noble, fake);
});

test('waitForPoweredOn: already on, later on, bad states', async () => {
  await waitForPoweredOn(new FakeNoble());
  const later = new FakeNoble({ state: 'unknown' });
  setTimeout(() => later.setState('poweredOn'), 2);
  await waitForPoweredOn(later, 1000);
  assert.equal(later.listenerCount('stateChange'), 0);

  const unauth = new FakeNoble({ state: 'unknown' });
  setTimeout(() => unauth.setState('unauthorized'), 2);
  await assert.rejects(waitForPoweredOn(unauth, 1000), (e) =>
    e instanceof BluetoothUnavailableError && e.state === 'unauthorized' &&
    (process.platform !== 'darwin' || /Privacy & Security → Bluetooth/.test(e.message)));

  await assert.rejects(waitForPoweredOn(new FakeNoble({ state: 'poweredOff' })), /turned off/);
  await assert.rejects(waitForPoweredOn(new FakeNoble({ state: 'unknown' }), 5), BluetoothUnavailableError);
});

function rig({ state, peripherals } = {}) {
  const panel = new FakePeripheral({ id: 'uuid-1', name: 'LED_BLE_1', uuids: ['0000fa02-0000-1000-8000-00805f9b34fb', 'fa03'] });
  const noble = new FakeNoble({ state, peripherals: peripherals ?? [new FakePeripheral({ id: 'x', name: 'TV' }), panel] });
  const transport = new NobleTransport({ name: 'LED_BLE_' }, { noble, scanTimeoutMs: 50, poweredOnTimeoutMs: 50 });
  return { panel, noble, transport };
}

test('unauthorized adapter → BluetoothUnavailableError from connect', async () => {
  const { transport } = rig({ state: 'unauthorized' });
  await assert.rejects(transport.connect(), BluetoothUnavailableError);
});

test('no match → DeviceNotFoundError', async () => {
  const { transport } = rig({ peripherals: [new FakePeripheral({ id: 'x', name: 'TV' })] });
  await assert.rejects(transport.connect(), DeviceNotFoundError);
});

test('connect discovers short/long UUIDs, subscribes, writes with inverted flag', async () => {
  const { panel, transport } = rig();
  assertTransport(transport);
  await transport.connect();
  assert.equal(transport.connected, true);
  assert.deepEqual(panel.calls[1], ['discover', [], ['fa02', 'fa03']]);
  const [write, notify] = panel.chars;
  assert.equal(notify.subscribed, true);
  assert.equal(transport.info.id, 'uuid-1');
  assert.equal(transport.info.mtu, 185);

  await transport.write(new Uint8Array([1, 2]), { withResponse: true });
  await transport.write(new Uint8Array([3]), { withResponse: false });
  assert.equal(write.writes[0].withoutResponse, false);
  assert.equal(write.writes[1].withoutResponse, true);
  assert.ok(Buffer.isBuffer(write.writes[0].data));
  assert.deepEqual([...write.writes[0].data], [1, 2]);

  const got = [];
  transport.onNotify((d) => got.push(d));
  notify.emit('data', Buffer.from([5, 0, 2, 0, 3]));
  assert.ok(got[0] instanceof Uint8Array);
  assert.deepEqual([...got[0]], [5, 0, 2, 0, 3]);

  await transport.disconnect();
  assert.equal(transport.connected, false);
  assert.equal(notify.subscribed, false);
  assert.equal(panel.calls.at(-1), 'disconnect');
  await transport.disconnect(); // idempotent
  await assert.rejects(transport.write(new Uint8Array([1]), { withResponse: false }), TransportError);
});

test('unexpected peripheral disconnect fires onDisconnect; requested one does not', async () => {
  const { panel, transport } = rig();
  const reasons = [];
  transport.onDisconnect((r) => reasons.push(r));
  await transport.connect();
  panel.emit('disconnect');
  assert.equal(transport.connected, false);
  assert.equal(reasons.length, 1);
  assert.ok(reasons[0] instanceof TransportError);
  await transport.connect();
  await transport.disconnect();
  panel.emit('disconnect');
  assert.equal(reasons.length, 1);
});

test('missing characteristics → TransportError and the link is dropped', async () => {
  const panel = new FakePeripheral({ id: 'p', name: 'LED_BLE_2', uuids: ['fa02'] });
  const transport = new NobleTransport({}, { noble: new FakeNoble({ peripherals: [panel] }), scanTimeoutMs: 50 });
  await assert.rejects(transport.connect(), /fa02\/fa03/);
  assert.equal(panel.calls.at(-1), 'disconnect');
  assert.equal(transport.connected, false);
});

test('scanDevices lists matching devices', async () => {
  const noble = new FakeNoble({ peripherals: [
    new FakePeripheral({ id: 'a', name: 'LED_BLE_A', rssi: -80 }),
    new FakePeripheral({ id: 'b', name: 'LED_BLE_B', rssi: -40 }),
    new FakePeripheral({ id: 'c', name: 'TV' }),
  ] });
  const list = await scanDevices({ noble, timeoutMs: 20 });
  assert.deepEqual(list.map((d) => d.id), ['b', 'a']);
  const all = await scanDevices({ noble, timeoutMs: 20, all: true });
  assert.equal(all.length, 3);
});
