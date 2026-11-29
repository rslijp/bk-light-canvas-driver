// Regression: a transport call that never settles must not hang sendFrame() or close().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DisplaySession } from '../src/session/DisplaySession.js';
import { MockTransport } from '../src/transport/MockTransport.js';
import { TransportError, DisplayClosedError } from '../src/errors.js';
import { setup, FAST } from './helpers/session.js';

const png = (n = 1) => new Uint8Array([n, 2, 3]);

test('a frame write that never settles times out and is retried', async () => {
  const { transport, session } = setup({}, { writeTimeoutMs: 20 });
  await session.open();
  transport.hangNextWrite();
  const reconnects = [];
  session.on('reconnect', (e) => reconnects.push(e.error));
  await session.sendPng(png());
  assert.equal(reconnects.length, 1);
  assert.ok(reconnects[0] instanceof TransportError);
  assert.match(reconnects[0].message, /write did not finish within 20 ms/);
  assert.equal(transport.connectCount, 2);
  await session.close();
});

test('a hanging write gives up after 1 + maxRetries with TransportError', async () => {
  const { transport, session } = setup({}, { writeTimeoutMs: 10, maxRetries: 0 });
  await session.open();
  transport.hangNextWrite();
  await assert.rejects(session.sendPng(png()), TransportError);
  await session.close();
});

test('close() during a never-settling write resolves promptly', async () => {
  const { transport, session } = setup({}, { writeTimeoutMs: 60_000 });
  await session.open();
  transport.hangNextWrite();
  const p = session.sendPng(png());
  await new Promise((r) => setTimeout(r, 5));
  const t0 = Date.now();
  await session.close();
  await assert.rejects(p, DisplayClosedError);
  assert.ok(Date.now() - t0 < 500);
  assert.equal(transport.connected, false);
});

test('a connect that never settles times out (connectTimeoutMs) and is retried', async () => {
  const transport = new MockTransport();
  let signal;
  const real = transport.connect.bind(transport);
  transport.connect = (opts) => { signal ??= opts?.signal; return real(opts); };
  transport.hangNextConnect();
  const session = new DisplaySession(transport, { ...FAST, connectTimeoutMs: 20 });
  await session.open();
  assert.equal(transport.connectCount, 1);
  assert.ok(signal.aborted, 'the timed-out connect attempt was aborted');
  assert.ok(signal.reason instanceof TransportError);
  await session.close();
});

test('close() during a never-settling connect resolves promptly', async () => {
  const transport = new MockTransport();
  transport.hangNextConnect();
  const session = new DisplaySession(transport, { ...FAST, connectTimeoutMs: 60_000 });
  const p = session.open();
  await new Promise((r) => setTimeout(r, 5));
  const t0 = Date.now();
  await session.close();
  await assert.rejects(p, DisplayClosedError);
  assert.ok(Date.now() - t0 < 500);
});

test('the ACK timer starts after the write resolves (slow long write)', async () => {
  const transport = new MockTransport();
  const real = transport.write.bind(transport);
  transport.write = async (bytes, opts) => {
    await real(bytes, opts);
    if (opts.withResponse) await new Promise((r) => setTimeout(r, 40)); // a slow long write
  };
  const session = new DisplaySession(transport, { ...FAST, ackTimeoutMs: 30, maxRetries: 0 });
  await session.open();
  // ACK lands 50 ms after the write started: past 30 ms from the start of the write,
  // but within 30 ms of the write resolving (40 ms), so it must be accepted.
  transport.ackDelayMs = 50;
  await session.sendPng(png());
  assert.equal(transport.connectCount, 1);
  await session.close();
});

test('an ACK that arrives during the write is not lost', async () => {
  const transport = new MockTransport();
  const real = transport.write.bind(transport);
  transport.write = async (bytes, opts) => {
    await real(bytes, opts);
    if (opts.withResponse) await new Promise((r) => setTimeout(r, 20));
  };
  const session = new DisplaySession(transport, { ...FAST, ackTimeoutMs: 30, maxRetries: 0 });
  await session.sendPng(png());
  await session.close();
});

test('constructor validates the new timeout options', () => {
  assert.throws(() => setup({}, { writeTimeoutMs: -1 }), RangeError);
  assert.throws(() => setup({}, { connectTimeoutMs: NaN }), RangeError);
});
