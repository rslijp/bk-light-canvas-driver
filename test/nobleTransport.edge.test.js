// NobleTransport error branches and a session-over-noble wire check (fake noble, no Bluetooth).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NobleTransport } from '../src/transport/NobleTransport.js';
import { DisplaySession } from '../src/session/DisplaySession.js';
import { buildFrame, parseFrame } from '../src/protocol/frame.js';
import * as C from '../src/protocol/constants.js';
import { TransportError } from '../src/errors.js';
import { FakeNoble, FakePeripheral } from './helpers/fakeNoble.js';
import { FAST } from './helpers/session.js';

function rig(peripheralPatch = {}) {
  const panel = Object.assign(new FakePeripheral({ id: 'p1', name: 'LED_BLE_1' }), peripheralPatch);
  const noble = new FakeNoble({ peripherals: [panel] });
  const transport = new NobleTransport({ name: 'LED_BLE_' }, { noble, scanTimeoutMs: 50, poweredOnTimeoutMs: 50 });
  return { panel, noble, transport };
}

test('disconnect swallows unsubscribe and disconnectAsync errors', async () => {
  const { panel, transport } = rig({
    async disconnectAsync() { this.calls.push('disconnect'); throw new Error('hci gone'); },
  });
  await transport.connect();
  panel.chars[1].unsubscribeAsync = async () => { throw new Error('unsubscribe failed'); };
  await transport.disconnect();
  assert.equal(transport.connected, false);
  assert.equal(panel.calls.at(-1), 'disconnect');
});

test('connectAsync failure is wrapped as TransportError with cause, and torn down', async () => {
  const cause = new Error('connection timed out');
  const { panel, transport } = rig({ async connectAsync() { this.calls.push('connect'); throw cause; } });
  await assert.rejects(transport.connect(), (e) => e instanceof TransportError && e.cause === cause && /connect failed/.test(e.message));
  assert.equal(transport.connected, false);
  assert.equal(panel.calls.at(-1), 'disconnect');
});

test('connect with an already-aborted signal rejects with the abort reason', async () => {
  const { transport, noble } = rig();
  const reason = new Error('stop');
  await assert.rejects(transport.connect({ signal: AbortSignal.abort(reason) }), (e) => e === reason);
  assert.equal(noble.scanning, false);
});

test('DisplaySession over NobleTransport: noble withoutResponse flags match Python response=False/True', async () => {
  const panel = new FakePeripheral({ id: 'p2', name: 'LED_BLE_2' });
  const [write, notify] = panel.chars;
  write.writeAsync = async function (data, withoutResponse) {
    this.writes.push({ data, withoutResponse });
    let reply = null;
    if (C.bytesEqual(data, C.HANDSHAKE_FIRST)) reply = C.ACK_STAGE_ONE;
    else if (C.bytesEqual(data, C.HANDSHAKE_SECOND)) reply = C.ACK_STAGE_TWO;
    else if (parseFrame(Uint8Array.from(data))) reply = C.ACK_STAGE_THREE;
    if (reply) setImmediate(() => notify.emit('data', Buffer.from(reply)));
  };
  const transport = new NobleTransport({ id: 'p2' }, { noble: new FakeNoble({ peripherals: [panel] }), scanTimeoutMs: 50, poweredOnTimeoutMs: 50 });
  const session = new DisplaySession(transport, { ...FAST, ackTimeoutMs: 500 });
  const png = new Uint8Array([9, 8, 7]);
  await session.sendPng(png);
  assert.equal(session.variant, 'ACT1026');
  assert.deepEqual(write.writes.map((w) => w.withoutResponse), [true, true, false]);
  assert.deepEqual([...write.writes[0].data], [...C.HANDSHAKE_FIRST]);
  assert.deepEqual([...write.writes[1].data], [...C.HANDSHAKE_SECOND]);
  assert.deepEqual(Uint8Array.from(write.writes[2].data), buildFrame(png));
  await session.close();
  assert.equal(transport.connected, false);
});

test('aborting a pending connectAsync calls cancelConnect and rejects with the reason', async () => {
  const panel = new FakePeripheral({ id: 'p', name: 'LED_BLE_1' });
  panel.connectAsync = () => new Promise(() => {}); // never connects
  const transport = new NobleTransport({}, { noble: new FakeNoble({ peripherals: [panel] }), scanTimeoutMs: 50 });
  const ac = new AbortController();
  const p = transport.connect({ signal: ac.signal });
  await new Promise((r) => setTimeout(r, 10));
  const reason = new Error('timeout');
  ac.abort(reason);
  await assert.rejects(p, /timeout/);
  assert.ok(panel.calls.includes('cancelConnect'));
  assert.equal(panel.calls.at(-1), 'disconnect');
  assert.equal(transport.connected, false);
});

test('withoutResponse writes are chunked to MTU - 3; withResponse writes are not', async () => {
  const panel = new FakePeripheral({ id: 'p', name: 'LED_BLE_1' });
  const transport = new NobleTransport({}, { noble: new FakeNoble({ peripherals: [panel] }), scanTimeoutMs: 50 });
  await transport.connect();
  const write = panel.chars[0];
  const data = Uint8Array.from({ length: 400 }, (_, i) => i & 0xff);

  panel.mtu = 185;
  assert.equal(transport.chunkSize, 182);
  await transport.write(data, { withResponse: false });
  assert.deepEqual(write.writes.map((w) => w.data.length), [182, 182, 36]);
  assert.ok(write.writes.every((w) => w.withoutResponse === true));
  assert.deepEqual([...Buffer.concat(write.writes.map((w) => w.data))], [...data]);

  write.writes.length = 0;
  panel.mtu = null; // unknown MTU → safe 20-byte default
  await transport.write(data.subarray(0, 45), { withResponse: false });
  assert.deepEqual(write.writes.map((w) => w.data.length), [20, 20, 5]);

  write.writes.length = 0;
  await transport.write(new Uint8Array(5), { withResponse: false });
  assert.equal(write.writes.length, 1);

  write.writes.length = 0;
  await transport.write(data, { withResponse: true });
  assert.deepEqual(write.writes.map((w) => [w.data.length, w.withoutResponse]), [[400, false]]);
  await transport.close();
});
