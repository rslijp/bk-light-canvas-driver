import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertTransport, Transport } from '../src/transport/Transport.js';
import { MockTransport } from '../src/transport/MockTransport.js';
import * as C from '../src/protocol/constants.js';
import { buildFrame } from '../src/protocol/frame.js';
import { TransportError } from '../src/errors.js';

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

function collect(t) {
  const got = [];
  t.onNotify((d) => got.push([...d]));
  return got;
}

test('contract check', () => {
  assert.doesNotThrow(() => assertTransport(new MockTransport()));
  assert.throws(() => assertTransport(null), TypeError);
  assert.throws(() => assertTransport({ connect() {} }), /missing: disconnect, write, onNotify, onDisconnect, connected/);
});

test('base class listener helpers', () => {
  const t = new Transport();
  const seen = [];
  const off = t.onNotify((d) => seen.push(d));
  t.emitNotify(1);
  off();
  t.emitNotify(2);
  assert.deepEqual(seen, [1]);
  const reasons = [];
  t.onDisconnect((r) => reasons.push(r));
  t.emitDisconnect('x');
  assert.deepEqual(reasons, ['x']);
});

for (const [variant, s1, s2] of [
  ['ACT1025', C.ACK_STAGE_ONE_ALT, C.ACK_STAGE_TWO_ALT],
  ['ACT1026', C.ACK_STAGE_ONE, C.ACK_STAGE_TWO],
]) {
  test(`auto-ACK for ${variant}`, async () => {
    const t = new MockTransport({ variant });
    const got = collect(t);
    await t.connect();
    await t.write(C.toBytes(C.HANDSHAKE_FIRST), { withResponse: false });
    await t.write(C.toBytes(C.HANDSHAKE_SECOND), { withResponse: false });
    await t.write(buildFrame(new Uint8Array([1, 2, 3])), { withResponse: true });
    await t.write(C.toBytes(C.FRAME_VALIDATION), { withResponse: false });
    await tick();
    assert.deepEqual(got, [[...s1], [...s2], [...C.ACK_STAGE_THREE]]);
  });
}

test('unknown variant never answers stage 1; bad CRC frame gets no ACK', async () => {
  const t = new MockTransport({ variant: 'unknown' });
  const got = collect(t);
  await t.connect();
  await t.write(C.toBytes(C.HANDSHAKE_FIRST), { withResponse: false });
  const f = buildFrame(new Uint8Array([1, 2, 3]));
  f[20 - 5] ^= 1;
  await t.write(f, { withResponse: true });
  await tick();
  assert.deepEqual(got, []);
});

test('skipStageTwo', async () => {
  const t = new MockTransport({ skipStageTwo: true });
  const got = collect(t);
  await t.connect();
  await t.write(C.toBytes(C.HANDSHAKE_SECOND), { withResponse: false });
  await tick();
  assert.deepEqual(got, []);
});

test('write log and lastPng()', async () => {
  const t = new MockTransport();
  await t.connect();
  assert.equal(t.lastPng(), null);
  await t.write(C.toBytes(C.HANDSHAKE_FIRST), { withResponse: false });
  await t.write(buildFrame(new Uint8Array([9])), { withResponse: true });
  await t.write(buildFrame(new Uint8Array([7, 8])), { withResponse: true });
  assert.deepEqual(t.writes.map((w) => w.withResponse), [false, true, true]);
  assert.deepEqual([...t.lastPng()], [7, 8]);
  assert.equal(t.frames().length, 2);
  assert.equal(t.info.mtu, 185);
});

test('fault injection: dropAckOnce', async () => {
  const t = new MockTransport();
  const got = collect(t);
  await t.connect();
  t.dropAckOnce('frame');
  await t.write(buildFrame(new Uint8Array([1])), { withResponse: true });
  await t.write(buildFrame(new Uint8Array([1])), { withResponse: true });
  await tick();
  assert.equal(got.length, 1);
});

test('fault injection: failNextWrite, failConnect, write when disconnected', async () => {
  const t = new MockTransport();
  t.failConnect(2);
  await assert.rejects(t.connect(), TransportError);
  await assert.rejects(t.connect(), TransportError);
  await t.connect();
  assert.equal(t.connectCount, 1);
  const boom = new Error('boom');
  t.failNextWrite(boom);
  await assert.rejects(t.write(new Uint8Array([1]), { withResponse: false }), (e) => e === boom);
  await t.write(new Uint8Array([1]), { withResponse: false });
  await t.disconnect();
  await assert.rejects(t.write(new Uint8Array([1]), { withResponse: false }), TransportError);
});

test('fault injection: disconnectAfterWrites', async () => {
  const t = new MockTransport();
  const got = collect(t);
  const reasons = [];
  t.onDisconnect((r) => reasons.push(r));
  await t.connect();
  t.disconnectAfterWrites(2);
  await t.write(C.toBytes(C.HANDSHAKE_FIRST), { withResponse: false });
  await t.write(buildFrame(new Uint8Array([1])), { withResponse: true });
  await tick();
  assert.equal(got.length, 1); // the second write was not answered
  assert.equal(t.connected, false);
  assert.equal(reasons.length, 1);
  assert.ok(reasons[0] instanceof TransportError);
});

test('disconnect() does not fire onDisconnect', async () => {
  const t = new MockTransport();
  let fired = 0;
  t.onDisconnect(() => fired++);
  await t.connect();
  await t.disconnect();
  await t.disconnect();
  assert.equal(fired, 0);
});
