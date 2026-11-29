// Protocol parity with Python BleDisplaySession: write order/flags, timings, ACK variants, retries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DisplaySession } from '../src/session/DisplaySession.js';
import { Transport } from '../src/transport/Transport.js';
import { MockTransport } from '../src/transport/MockTransport.js';
import { buildFrame, parseFrame } from '../src/protocol/frame.js';
import * as C from '../src/protocol/constants.js';
import { AckTimeoutError, TransportError } from '../src/errors.js';
import { setup, FAST } from './helpers/session.js';

const png = (n = 1) => new Uint8Array([n, 2, 3]);
const label = (w) => {
  if (C.bytesEqual(w.bytes, C.HANDSHAKE_FIRST)) return 'H1';
  if (C.bytesEqual(w.bytes, C.HANDSHAKE_SECOND)) return 'H2';
  if (C.bytesEqual(w.bytes, C.FRAME_VALIDATION)) return 'V';
  if (parseFrame(w.bytes)) return 'F';
  return '?';
};

/**
 * Clock that records every requested delay and runs it 100x faster on real timers,
 * so default timings (5000/200/50 ms) stay distinguishable but the test stays fast.
 * Write/connect watchdogs (writeTimeoutMs 10000, connectTimeoutMs 20000) are scheduled
 * but not recorded: they are not part of the Python timing sequence.
 */
function recordingClock() {
  const calls = [];
  return {
    calls,
    setTimeout(fn, ms) {
      const rec = { ms, fired: false, cleared: false };
      if (ms < C.DEFAULTS.writeTimeoutMs) calls.push(rec);
      rec.h = setTimeout(() => { rec.fired = true; fn(); }, ms / 100);
      return rec;
    },
    clearTimeout(rec) {
      if (!rec) return;
      rec.cleared = true;
      clearTimeout(rec.h);
    },
  };
}

function captureLogger() {
  const lines = [];
  const rec = (level) => (...args) => lines.push([level, ...args].join(' '));
  return { lines, debug: rec('debug'), info: rec('info'), warn: rec('warn') };
}

/** Transport whose replies are scripted per write: `respond(bytes) -> notifications[]`. */
class ScriptedTransport extends Transport {
  constructor(respond) {
    super();
    this.respond = respond;
    this.writes = [];
    this._connected = false;
  }
  get connected() { return this._connected; }
  async connect() { this._connected = true; }
  async disconnect() { this._connected = false; }
  async write(bytes, { withResponse }) {
    this.writes.push({ bytes: Uint8Array.from(bytes), withResponse });
    for (const n of this.respond(bytes) ?? []) setImmediate(() => this._connected && this.emitNotify(C.toBytes(n)));
  }
}

const replies = ({ s1 = C.ACK_STAGE_ONE_ALT, s2 = C.ACK_STAGE_TWO_ALT, frame = C.ACK_STAGE_THREE } = {}) => (b) => {
  if (C.bytesEqual(b, C.HANDSHAKE_FIRST)) return s1 ? [s1] : [];
  if (C.bytesEqual(b, C.HANDSHAKE_SECOND)) return s2 ? [s2] : [];
  if (parseFrame(b)) return frame ? [frame] : [];
  return [];
};

test('handshake + frame: exact bytes and write-with/without-response flags as Python', async () => {
  for (const variant of ['ACT1025', 'ACT1026']) {
    const { transport, session } = setup({ variant });
    await session.sendPng(png(1));
    await session.sendPng(png(2));
    // Python: HANDSHAKE_FIRST response=False, HANDSHAKE_SECOND response=False, frame response=True
    assert.deepEqual(transport.writes.map((w) => [label(w), w.withResponse]), [
      ['H1', false], ['H2', false], ['F', true], ['F', true],
    ], variant);
    assert.deepEqual(transport.writes[0].bytes, C.toBytes(C.HANDSHAKE_FIRST));
    assert.deepEqual(transport.writes[1].bytes, C.toBytes(C.HANDSHAKE_SECOND));
    assert.deepEqual(transport.writes[2].bytes, buildFrame(png(1)));
    assert.deepEqual(transport.writes[3].bytes, buildFrame(png(2)));
    assert.equal(session.variant, variant);
    await session.close();
  }
});

test('timings with default options: ack timeout 5000, handshake delay 200, frame delay 50', async () => {
  const clock = recordingClock();
  const transport = new MockTransport();
  const session = new DisplaySession(transport, { clock });
  await session.sendPng(png(1));
  await session.sendPng(png(2));
  assert.deepEqual(clock.calls.map((c) => c.ms), [5000, 200, 5000, 200, 5000, 50, 5000, 50]);
  // every ACK wait was satisfied (cleared), every sleep ran to completion
  assert.deepEqual(clock.calls.map((c) => (c.ms === 5000 ? c.cleared : c.fired)), Array(8).fill(true));
  await session.close();
});

test('stage-two timeout is skipped: one ackTimeout wait, then a single handshake delay', async () => {
  const clock = recordingClock();
  const logger = captureLogger();
  const transport = new MockTransport({ skipStageTwo: true });
  const session = new DisplaySession(transport, { clock, logger });
  await session.sendPng(png());
  assert.deepEqual(clock.calls.map((c) => c.ms), [5000, 200, 5000, 200, 5000, 50]);
  assert.equal(clock.calls[2].fired, true, 'stage-2 ACK wait timed out');
  assert.equal(clock.calls[2].cleared, true, 'and was cleaned up');
  assert.deepEqual(transport.writes.map(label), ['H1', 'H2', 'F']);
  assert.equal(transport.connectCount, 1, 'no reconnect for a missing stage-2 ACK');
  assert.ok(logger.lines.some((l) => /stage two skipped/.test(l)));
  assert.equal(session.primed, true);
  await session.close();
});

test('stage-two skip happens on every (re)connection, never on primed frames', async () => {
  const { transport, session } = setup({ skipStageTwo: true }, { ackTimeoutMs: 15 });
  await session.sendPng(png(1));
  transport.dropAckOnce('frame');
  await session.sendPng(png(2));
  assert.deepEqual(transport.writes.map(label), ['H1', 'H2', 'F', 'F', 'H1', 'H2', 'F']);
  await session.close();
});

test('ACT1025 alt ACKs, mixed with ACT1026 ACKs, are all accepted (Python accepts either)', async () => {
  const combos = [
    [C.ACK_STAGE_ONE_ALT, C.ACK_STAGE_TWO_ALT, 'ACT1025'],
    [C.ACK_STAGE_ONE_ALT, C.ACK_STAGE_TWO, 'ACT1025'],
    [C.ACK_STAGE_ONE, C.ACK_STAGE_TWO_ALT, 'ACT1026'],
    [C.ACK_STAGE_ONE, C.ACK_STAGE_TWO, 'ACT1026'],
  ];
  for (const [s1, s2, variant] of combos) {
    const t = new ScriptedTransport(replies({ s1, s2 }));
    const session = new DisplaySession(t, { ...FAST, maxRetries: 0 });
    await session.sendPng(png());
    assert.equal(session.variant, variant);
    assert.deepEqual(t.writes.map(label), ['H1', 'H2', 'F']);
    await session.close();
  }
});

test('near-miss ACKs are not accepted (exact byte equality)', async () => {
  const cases = [
    { s1: [...C.ACK_STAGE_ONE_ALT, 0x01], stage: 'stage1' }, // ALT with ACT1026 trailing byte
    { s1: C.ACK_STAGE_ONE.slice(0, 11), stage: 'stage1' },
    { s1: C.ACK_STAGE_TWO, stage: 'stage1' }, // wrong stage
    { frame: [5, 0, 2, 0, 4], stage: 'frame' },
    { frame: C.ACK_STAGE_THREE.slice(0, 4), stage: 'frame' },
  ];
  for (const { stage, ...r } of cases) {
    const t = new ScriptedTransport(replies(r));
    const session = new DisplaySession(t, { ...FAST, ackTimeoutMs: 5, maxRetries: 0 });
    await assert.rejects(session.sendPng(png()), (e) => e instanceof AckTimeoutError && e.stage === stage);
    await session.close();
  }
});

test('a stray frame ACK during the handshake does not satisfy the later frame wait', async () => {
  const t = new ScriptedTransport((b) => {
    if (C.bytesEqual(b, C.HANDSHAKE_FIRST)) return [C.ACK_STAGE_ONE_ALT, C.ACK_STAGE_THREE];
    if (C.bytesEqual(b, C.HANDSHAKE_SECOND)) return [C.ACK_STAGE_TWO_ALT, C.ACK_STAGE_THREE];
    return []; // panel never ACKs the frame
  });
  const session = new DisplaySession(t, { ...FAST, ackTimeoutMs: 10, maxRetries: 0 });
  await assert.rejects(session.sendPng(png()), (e) => e instanceof AckTimeoutError && e.stage === 'frame');
  await session.close();
});

test('duplicate ACKs are harmless and leave no pending waiters', async () => {
  const t = new ScriptedTransport((b) => replies()(b).flatMap((n) => [n, n]));
  const session = new DisplaySession(t, { ...FAST, maxRetries: 0 });
  await session.sendPng(png(1));
  await session.sendPng(png(2));
  assert.equal(session.watcher.pending, 0);
  assert.deepEqual(t.writes.map(label), ['H1', 'H2', 'F', 'F']);
  await session.close();
});

test('ACKs injected via MockTransport.notify() with autoAck off', async () => {
  const transport = new MockTransport({ autoAck: false });
  const session = new DisplaySession(transport, { ...FAST, ackTimeoutMs: 1000 });
  const p = session.open();
  const until = async (n) => { while (transport.writes.length < n) await new Promise((r) => setImmediate(r)); };
  await until(1);
  transport.notify(C.ACK_STAGE_ONE_ALT);
  await until(2);
  transport.notify(C.ACK_STAGE_TWO);
  await p;
  assert.equal(session.variant, 'ACT1025');
  const f = session.sendPng(png());
  await until(3);
  transport.notify(C.ACK_STAGE_THREE);
  await f;
  await session.close();
});

test('validation frame after every 30 frames by default, without response, after the frame ACK', async () => {
  const { transport, session } = setup();
  assert.equal(session.options.validationEvery, 30);
  for (let i = 0; i < 61; i++) await session.sendPng(png(i));
  const labels = transport.writes.map(label);
  const vAt = labels.flatMap((l, i) => (l === 'V' ? [i] : []));
  // H1 H2 F*30 V F*30 V F
  assert.deepEqual(vAt, [32, 63]);
  assert.equal(labels.length, 2 + 61 + 2);
  for (const i of vAt) {
    assert.deepEqual(transport.writes[i].bytes, C.toBytes(C.FRAME_VALIDATION));
    assert.equal(transport.writes[i].withResponse, false);
    assert.equal(labels[i - 1], 'F');
  }
  assert.equal(session.framesSinceValidation, 1);
  await session.close();
});

test('validation counter persists across idle time but restarts on a new connection', async () => {
  const { transport, session } = setup({}, { validationEvery: 3 });
  await session.sendPng(png());
  await session.sendPng(png());
  transport.simulateDisconnect();
  assert.equal(session.framesSinceValidation, 0);
  for (let i = 0; i < 3; i++) await session.sendPng(png());
  assert.deepEqual(transport.writes.map(label), ['H1', 'H2', 'F', 'F', 'H1', 'H2', 'F', 'F', 'F', 'V']);
  await session.close();
});

test('retry exhaustion with default maxRetries=3: 4 attempts, 3 reconnect events, link left down', async () => {
  const { transport, session } = setup({}, { ackTimeoutMs: 15 });
  const events = [];
  session.on('reconnect', (e) => events.push(e.attempt));
  transport.dropAckOnce('frame', 4); // exactly one per attempt
  await assert.rejects(session.sendPng(png()), (e) => e instanceof AckTimeoutError && e.stage === 'frame');
  assert.deepEqual(events, [1, 2, 3]);
  assert.equal(transport.frames().length, 4);
  assert.equal(transport.writes.filter((w) => label(w) === 'H1').length, 4);
  assert.equal(transport.connectCount, 4);
  assert.equal(transport.connected, false);
  assert.equal(session.primed, false);
  // the session is still usable afterwards
  await session.sendPng(png(9));
  assert.equal(transport.connectCount, 5);
  await session.close();
});

test('maxRetries 0: a single attempt and no reconnect event', async () => {
  const { transport, session } = setup({}, { maxRetries: 0 });
  let reconnects = 0;
  session.on('reconnect', () => reconnects++);
  transport.dropAckOnce('frame');
  await assert.rejects(session.sendPng(png()), AckTimeoutError);
  assert.equal(reconnects, 0);
  assert.equal(transport.frames().length, 1);
  await session.close();
});

// Deliberate deviation: Python nests _connect's retry loop inside send_frame's, giving
// (1+maxRetries)^2 attempts; we make 1+maxRetries in both cases (bounded time-to-fail).
test('connect attempts: open() and sendFrame both make 1+maxRetries', async () => {
  for (const [method, expected] of [['open', 2], ['send', 2]]) {
    const transport = new MockTransport();
    let attempts = 0;
    const real = transport.connect.bind(transport);
    transport.connect = (o) => { attempts++; return real(o); };
    transport.failConnect(1000);
    const session = new DisplaySession(transport, { ...FAST, maxRetries: 1 });
    const p = method === 'open' ? session.open() : session.sendPng(png());
    await assert.rejects(p, TransportError);
    assert.equal(attempts, expected, method);
    await session.close();
  }
});

test('reconnect backoff uses reconnectDelayMs from the injected clock', async () => {
  const clock = recordingClock();
  const transport = new MockTransport();
  const session = new DisplaySession(transport, {
    clock, ackTimeoutMs: 300, handshakeDelayMs: 0, frameDelayMs: 0, reconnectDelayMs: 700, maxRetries: 1,
  });
  await session.open();
  clock.calls.length = 0;
  transport.dropAckOnce('frame');
  await session.sendPng(png());
  // frame wait (times out) -> backoff 700 -> stage1, 0, stage2, 0 -> frame wait (ACKed), 0
  assert.deepEqual(clock.calls.map((c) => c.ms), [300, 700, 300, 0, 300, 0, 300, 0]);
  assert.equal(clock.calls[0].fired, true);
  await session.close();
});

test('errors from transport.disconnect() are swallowed (retry and close still work)', async () => {
  const transport = new MockTransport();
  const real = transport.disconnect.bind(transport);
  let calls = 0;
  transport.disconnect = async () => { calls++; await real(); throw new Error('disconnect boom'); };
  const logger = captureLogger();
  const session = new DisplaySession(transport, { ...FAST, logger });
  await session.sendPng(png());
  transport.dropAckOnce('frame');
  await session.sendPng(png());
  await session.close();
  assert.ok(calls >= 2);
  assert.ok(logger.lines.some((l) => /disconnect error ignored/.test(l)));
});

test('open() failure on a silent panel: stage1 timeout after 1+maxRetries handshakes', async () => {
  const { transport, session } = setup({ variant: 'unknown' }, { ackTimeoutMs: 5, maxRetries: 2 });
  await assert.rejects(session.open(), (e) => e instanceof AckTimeoutError && e.stage === 'stage1');
  assert.equal(transport.writes.filter((w) => label(w) === 'H1').length, 3);
  assert.equal(transport.writes.filter((w) => label(w) === 'H2').length, 0, 'stage 2 never attempted');
  await session.close();
});
