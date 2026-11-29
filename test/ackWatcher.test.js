import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AckWatcher, classifyAck } from '../src/protocol/ackWatcher.js';
import * as C from '../src/protocol/constants.js';
import { AckTimeoutError, TransportError } from '../src/errors.js';

const b = (seq) => C.toBytes(seq);

test('classification of all patterns', () => {
  assert.deepEqual(classifyAck(C.ACK_STAGE_ONE), { kind: 'stage1', variant: 'ACT1026' });
  assert.deepEqual(classifyAck(C.ACK_STAGE_ONE_ALT), { kind: 'stage1', variant: 'ACT1025' });
  assert.deepEqual(classifyAck(C.ACK_STAGE_TWO), { kind: 'stage2', variant: 'ACT1026' });
  assert.deepEqual(classifyAck(C.ACK_STAGE_TWO_ALT), { kind: 'stage2', variant: 'ACT1025' });
  assert.deepEqual(classifyAck(C.ACK_STAGE_THREE), { kind: 'frame' });
  assert.deepEqual(classifyAck([5, 0, 2, 0, 4]), { kind: 'unknown' });
  assert.deepEqual(classifyAck([]), { kind: 'unknown' });
});

test('variant detection from stage 1', () => {
  const w = new AckWatcher();
  assert.equal(w.variant, 'unknown');
  w.handle(b(C.ACK_STAGE_ONE_ALT));
  assert.equal(w.variant, 'ACT1025');
  w.handle(b(C.ACK_STAGE_ONE));
  assert.equal(w.variant, 'ACT1026');
  w.handle(b(C.ACK_STAGE_TWO_ALT)); // stage 2 does not change it
  assert.equal(w.variant, 'ACT1026');
});

test('expect resolves on matching ACK only', async () => {
  const w = new AckWatcher();
  const { promise } = w.expect('frame', 1000);
  w.handle(b(C.ACK_STAGE_TWO));
  w.handle(new Uint8Array([1, 2, 3]));
  assert.equal(w.pending, 1);
  w.handle(b(C.ACK_STAGE_THREE));
  assert.deepEqual([...(await promise)], [...C.ACK_STAGE_THREE]);
  assert.equal(w.pending, 0);
});

test('timeout rejects with AckTimeoutError and stage', async () => {
  const w = new AckWatcher();
  const { promise } = w.expect('stage1', 5);
  await assert.rejects(promise, (e) => e instanceof AckTimeoutError && e.stage === 'stage1');
  assert.equal(w.pending, 0);
});

test('timeout with mock timers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = new AckWatcher();
  const { promise } = w.expect('frame', 5000);
  t.mock.timers.tick(4999);
  assert.equal(w.pending, 1);
  t.mock.timers.tick(1);
  await assert.rejects(promise, AckTimeoutError);
});

test('cancel leaves no unhandled rejection and no waiter', async () => {
  const w = new AckWatcher();
  const { cancel } = w.expect('frame', 1);
  cancel();
  assert.equal(w.pending, 0);
  await new Promise((r) => setTimeout(r, 10)); // would surface an unhandled rejection
});

test('rejection before await does not crash', async () => {
  const w = new AckWatcher();
  const { promise } = w.expect('frame', 1);
  await new Promise((r) => setTimeout(r, 10));
  await assert.rejects(promise, AckTimeoutError);
});

test('abort signal rejects with its reason', async () => {
  const w = new AckWatcher();
  const ac = new AbortController();
  const { promise } = w.expect('frame', 1000, ac.signal);
  const reason = new Error('closing');
  ac.abort(reason);
  await assert.rejects(promise, (e) => e === reason);
  assert.equal(w.pending, 0);

  const pre = w.expect('frame', 1000, ac.signal);
  await assert.rejects(pre.promise, (e) => e === reason);
});

test('ACK arriving before expect is not counted', async () => {
  const w = new AckWatcher();
  w.handle(b(C.ACK_STAGE_THREE));
  const { promise } = w.expect('frame', 10);
  await assert.rejects(promise, AckTimeoutError);
});

test('failAll rejects every waiter', async () => {
  const w = new AckWatcher();
  const a = w.expect('frame', 1000);
  const c = w.expect('stage1', 1000);
  const err = new TransportError('gone');
  w.failAll(err);
  await assert.rejects(a.promise, (e) => e === err);
  await assert.rejects(c.promise, (e) => e === err);
  assert.equal(w.pending, 0);
});

test('logger receives RX hex', () => {
  const lines = [];
  const w = new AckWatcher({ logger: { debug: (...a) => lines.push(a.join(' ')), info() {}, warn() {} } });
  w.handle(b(C.ACK_STAGE_THREE));
  assert.deepEqual(lines, ['RX 05-00-02-00-03 frame']);
});
