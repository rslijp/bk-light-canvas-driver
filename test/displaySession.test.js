import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DisplaySession } from '../src/session/DisplaySession.js';
import * as C from '../src/protocol/constants.js';
import { buildFrame, parseFrame } from '../src/protocol/frame.js';
import { DisplayClosedError } from '../src/errors.js';
import { setup } from './helpers/session.js';

const png = (n = 1) => new Uint8Array([n, 2, 3]);
const label = (w) => {
  if (C.bytesEqual(w.bytes, C.HANDSHAKE_FIRST)) return 'H1';
  if (C.bytesEqual(w.bytes, C.HANDSHAKE_SECOND)) return 'H2';
  if (C.bytesEqual(w.bytes, C.FRAME_VALIDATION)) return 'V';
  if (parseFrame(w.bytes)) return 'F';
  return '?';
};

test('exact write sequence and write modes', async () => {
  const { transport, session } = setup();
  await session.sendPng(png());
  assert.deepEqual(transport.writes.map(label), ['H1', 'H2', 'F']);
  assert.deepEqual(transport.writes.map((w) => w.withResponse), [false, false, true]);
  assert.deepEqual([...transport.writes[0].bytes], [...C.HANDSHAKE_FIRST]);
  assert.deepEqual([...transport.writes[1].bytes], [...C.HANDSHAKE_SECOND]);
  assert.deepEqual(transport.writes[2].bytes, buildFrame(png()));
  assert.equal(session.primed, true);
  await session.close();
});

test('handshake once per connection', async () => {
  const { transport, session } = setup();
  await session.sendPng(png(1));
  await session.sendPng(png(2));
  await session.sendPng(png(3));
  assert.deepEqual(transport.writes.map(label), ['H1', 'H2', 'F', 'F', 'F']);
  assert.equal(transport.connectCount, 1);
  await session.close();
});

test('validation after every N frames, counter reset', async () => {
  const { transport, session } = setup({}, { validationEvery: 3 });
  for (let i = 0; i < 7; i++) await session.sendPng(png(i));
  assert.deepEqual(transport.writes.map(label), ['H1', 'H2', 'F', 'F', 'F', 'V', 'F', 'F', 'F', 'V', 'F']);
  const v = transport.writes[5];
  assert.equal(v.withResponse, false);
  assert.equal(session.framesSinceValidation, 1);
  await session.close();
});

test('validationEvery 0 disables validation', async () => {
  const { transport, session } = setup({}, { validationEvery: 0 });
  for (let i = 0; i < 5; i++) await session.sendPng(png(i));
  assert.ok(!transport.writes.map(label).includes('V'));
  await session.close();
});

for (const variant of ['ACT1025', 'ACT1026']) {
  test(`variant ${variant} exposed after open()`, async () => {
    const { session } = setup({ variant });
    assert.equal(session.variant, 'unknown');
    await session.open();
    assert.equal(session.variant, variant);
    await session.close();
  });
}

test('stage-2 skip is tolerated', async () => {
  const { transport, session } = setup({ skipStageTwo: true });
  await session.sendPng(png());
  assert.deepEqual(transport.writes.map(label), ['H1', 'H2', 'F']);
  assert.equal(session.primed, true);
  await session.close();
});

test('frameWrite withoutResponse escape hatch', async () => {
  const { transport, session } = setup({}, { frameWrite: 'withoutResponse' });
  await session.sendPng(png());
  assert.equal(transport.writes[2].withResponse, false);
  await session.close();
  assert.throws(() => setup({}, { frameWrite: 'maybe' }), RangeError);
});

test('sends are serialised', async () => {
  const { transport, session } = setup({ ackDelayMs: 2 });
  await Promise.all([1, 2, 3].map((n) => session.sendPng(png(n))));
  assert.deepEqual(transport.frames().map((p) => p[0]), [1, 2, 3]);
  await session.close();
});

test('close() disconnects, is idempotent, and rejects later sends', async () => {
  const { transport, session } = setup();
  await session.open();
  await session.close();
  await session.close();
  assert.equal(transport.connected, false);
  await assert.rejects(session.sendPng(png()), DisplayClosedError);
});

test('close() during an ACK wait resolves promptly', async () => {
  const { transport, session } = setup({}, { ackTimeoutMs: 10_000 });
  await session.open();
  transport.dropAckOnce('frame');
  const p = session.sendPng(png());
  await new Promise((r) => setTimeout(r, 5));
  const t0 = Date.now();
  await session.close();
  await assert.rejects(p, DisplayClosedError);
  assert.ok(Date.now() - t0 < 1000);
});

test('constructor validates transport and options', () => {
  assert.throws(() => new DisplaySession({}), TypeError);
  assert.throws(() => setup({}, { ackTimeoutMs: -1 }), RangeError);
});
