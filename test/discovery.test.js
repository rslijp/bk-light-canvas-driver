import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseAddress, normaliseUuid, matchPeripheral, toDeviceInfo, scan } from '../src/transport/discovery.js';
import { FakeNoble, FakePeripheral } from './helpers/fakeNoble.js';

test('address normalisation', () => {
  assert.equal(normaliseAddress('31:C3:BD:32:14:7A'), '31c3bd32147a');
  assert.equal(normaliseAddress('31-c3-bd-32-14-7a'), '31c3bd32147a');
  assert.equal(normaliseAddress('31C3BD32147A'), '31c3bd32147a');
  assert.equal(normaliseAddress(''), '');
  assert.equal(normaliseAddress('unknown'), '');
  assert.equal(normaliseAddress(null), '');
});

test('uuid normalisation', () => {
  assert.equal(normaliseUuid('0000fa02-0000-1000-8000-00805f9b34fb'), 'fa02');
  assert.equal(normaliseUuid('0000FA03-0000-1000-8000-00805F9B34FB'), 'fa03');
  assert.equal(normaliseUuid('fa02'), 'fa02');
  assert.equal(normaliseUuid('12345678-1234-1234-1234-1234567890ab'), '123456781234123412341234567890ab');
});

const p = { id: 'ABCDEF01-2345', address: '31:c3:bd:32:14:7a', advertisement: { localName: 'LED_BLE_E1B2' } };

test('match by name prefix (default LED_BLE_)', () => {
  assert.ok(matchPeripheral(p));
  assert.ok(matchPeripheral(p, { name: 'LED_BLE_E1' }));
  assert.ok(!matchPeripheral(p, { name: 'OTHER' }));
  assert.ok(!matchPeripheral({ id: 'x', advertisement: {} }));
});

test('id beats address beats name', () => {
  assert.ok(matchPeripheral(p, { id: 'abcdef01-2345', name: 'NOPE' }));
  assert.ok(!matchPeripheral(p, { id: 'other', address: '31:C3:BD:32:14:7A' }));
  assert.ok(matchPeripheral(p, { address: '31-C3-BD-32-14-7A', name: 'NOPE' }));
  assert.ok(!matchPeripheral(p, { address: '00:00:00:00:00:00' }));
});

test('macOS-style empty address never matches an address selector', () => {
  const mac = { id: 'uuid', address: '', advertisement: { localName: 'LED_BLE_1' } };
  assert.ok(!matchPeripheral({ ...mac, address: 'unknown' }, { address: '31:C3:BD:32:14:7A' }));
  assert.equal(toDeviceInfo(mac).address, null);
  assert.deepEqual(toDeviceInfo(p), { id: 'ABCDEF01-2345', address: '31:c3:bd:32:14:7a', name: 'LED_BLE_E1B2', rssi: NaN });
});

test('scan collects matches until timeout, deduplicated', async () => {
  const a = new FakePeripheral({ id: 'a', name: 'LED_BLE_A' });
  const b = new FakePeripheral({ id: 'b', name: 'Speaker' });
  const noble = new FakeNoble({ peripherals: [a, b, a] });
  const found = await scan(noble, { timeoutMs: 20, filter: (x) => matchPeripheral(x) });
  assert.deepEqual(found.map((x) => x.id), ['a']);
  assert.equal(noble.scanning, false);
  assert.equal(noble.listenerCount('discover'), 0);
});

test('scan stopOnFirst and mutex serialises concurrent scans', async () => {
  const a = new FakePeripheral({ id: 'a', name: 'LED_BLE_A' });
  const noble = new FakeNoble({ peripherals: [a] });
  const t0 = Date.now();
  const [r1, r2] = await Promise.all([
    scan(noble, { timeoutMs: 5000, stopOnFirst: true }),
    scan(noble, { timeoutMs: 5000, stopOnFirst: true }),
  ]);
  assert.equal(r1[0], a);
  assert.equal(r2[0], a);
  assert.equal(noble.scans, 2); // FakeNoble throws on overlapping scans
  assert.ok(Date.now() - t0 < 1000);
});

test('scan honours an abort signal', async () => {
  const noble = new FakeNoble();
  const ac = new AbortController();
  const p = scan(noble, { timeoutMs: 5000, signal: ac.signal });
  setTimeout(() => ac.abort(new Error('stop')), 5);
  await assert.rejects(p, /stop/);
  assert.equal(noble.scanning, false);
});

test('scan finishing before startScanningAsync settles still stops scanning afterwards', async () => {
  const noble = new FakeNoble();
  noble.startScanningAsync = async function () {
    await new Promise((r) => setTimeout(r, 20));
    this.scanning = true;
  };
  const ac = new AbortController();
  const p = scan(noble, { timeoutMs: 5000, signal: ac.signal });
  setTimeout(() => ac.abort(new Error('stop')), 2);
  await assert.rejects(p, /stop/);
  assert.equal(noble.scanning, false, 'adapter left scanning');
});

test('a failing startScanningAsync rejects with TransportError', async () => {
  const noble = new FakeNoble();
  noble.startScanningAsync = async () => { throw new Error('adapter busy'); };
  await assert.rejects(scan(noble, { timeoutMs: 5000 }), /scan failed: adapter busy/);
});
