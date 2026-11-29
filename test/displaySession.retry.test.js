import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/protocol/constants.js';
import { AckTimeoutError, TransportError, DisplayClosedError, BluetoothUnavailableError } from '../src/errors.js';
import { setup } from './helpers/session.js';

const png = (n = 1) => new Uint8Array([n, 2, 3]);
const count = (t, seq) => t.writes.filter((w) => C.bytesEqual(w.bytes, seq)).length;

test('dropped ACK → reconnect + re-handshake + success', async () => {
  const { transport, session } = setup();
  const reconnects = [];
  session.on('reconnect', (e) => reconnects.push(e));
  await session.sendPng(png(1));
  transport.dropAckOnce('frame');
  await session.sendPng(png(2));
  assert.equal(transport.connectCount, 2);
  assert.equal(count(transport, C.HANDSHAKE_FIRST), 2);
  assert.deepEqual(transport.frames().map((p) => p[0]), [1, 2, 2]);
  assert.equal(reconnects.length, 1);
  assert.equal(reconnects[0].attempt, 1);
  assert.ok(reconnects[0].error instanceof AckTimeoutError);
  assert.equal(reconnects[0].error.stage, 'frame');
  await session.close();
});

test('give up after 1 + maxRetries attempts', async () => {
  const { transport, session } = setup({}, { maxRetries: 2 });
  await session.open();
  transport.dropAckOnce('frame', 100);
  await assert.rejects(session.sendPng(png()), (e) => e instanceof AckTimeoutError && e.stage === 'frame');
  assert.equal(transport.frames().length, 3);
  assert.equal(transport.connected, false);
  await session.close();
});

test('stage-1 timeout is retried like Python', async () => {
  const { transport, session } = setup({}, { maxRetries: 1 });
  transport.dropAckOnce('stage1');
  await session.open();
  assert.equal(count(transport, C.HANDSHAKE_FIRST), 2);
  assert.equal(session.primed, true);
  await session.close();
});

test('connect failures are retried', async () => {
  const { transport, session } = setup({}, { maxRetries: 3 });
  transport.failConnect(2);
  await session.sendPng(png());
  assert.equal(transport.connectCount, 1);
  assert.equal(transport.frames().length, 1);
  await session.close();
});

test('connect gives up eventually with TransportError', async () => {
  const { transport, session } = setup({}, { maxRetries: 1 });
  transport.failConnect(1000);
  await assert.rejects(session.open(), TransportError);
  await session.close();
});

test('disconnect mid-frame fails fast and retries', async () => {
  const { transport, session } = setup({}, { ackTimeoutMs: 10_000 });
  const events = [];
  session.on('disconnect', () => events.push('disconnect'));
  session.on('reconnect', () => events.push('reconnect'));
  await session.open();
  transport.disconnectAfterWrites(1);
  const t0 = Date.now();
  await session.sendPng(png(7));
  assert.ok(Date.now() - t0 < 1000, 'did not wait for the ACK timeout');
  assert.deepEqual(events, ['disconnect', 'reconnect']);
  assert.equal(transport.connectCount, 2);
  assert.equal(count(transport, C.HANDSHAKE_FIRST), 2);
  await session.close();
});

test('idle disconnect resets primed; next frame reconnects', async () => {
  const { transport, session } = setup();
  await session.sendPng(png());
  transport.simulateDisconnect();
  assert.equal(session.primed, false);
  await session.sendPng(png());
  assert.equal(transport.connectCount, 2);
  assert.equal(count(transport, C.HANDSHAKE_FIRST), 2);
  await session.close();
});

test('validation counter resets after a retry', async () => {
  const { transport, session } = setup({}, { validationEvery: 3 });
  await session.sendPng(png());
  await session.sendPng(png());
  transport.dropAckOnce('frame');
  await session.sendPng(png()); // fails once, reconnects, counter restarts
  assert.equal(count(transport, C.FRAME_VALIDATION), 0);
  assert.equal(session.framesSinceValidation, 1);
  await session.close();
});

test('non-retryable errors pass through without retry', async () => {
  const { transport, session } = setup();
  await session.open();
  const boom = new BluetoothUnavailableError('adapter powered off', { state: 'poweredOff' });
  transport.failNextWrite(boom);
  await assert.rejects(session.sendPng(png()), (e) => e === boom);
  assert.equal(transport.connectCount, 1);
  await session.close();
});

test('plain write errors are wrapped as TransportError and retried', async () => {
  const { transport, session } = setup();
  await session.open();
  transport.failNextWrite(new Error('ATT error'));
  // a foreign error from the transport is treated as a link problem
  await session.sendPng(png());
  assert.equal(transport.connectCount, 2);
  await session.close();
});

test('close() during backoff resolves promptly', async () => {
  const { transport, session } = setup({}, { reconnectDelayMs: 10_000 });
  await session.open();
  transport.dropAckOnce('frame');
  let reconnecting;
  const backoff = new Promise((r) => (reconnecting = r));
  session.on('reconnect', reconnecting);
  const p = session.sendPng(png());
  await backoff;
  const t0 = Date.now();
  await session.close();
  await assert.rejects(p, DisplayClosedError);
  assert.ok(Date.now() - t0 < 1000);
});
