import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFrame, parseFrame } from '../src/protocol/frame.js';
import * as C from '../src/protocol/constants.js';
import { hex } from '../src/log.js';

test('header for a known 3-byte payload', () => {
  const png = new Uint8Array([0x01, 0x02, 0x03]);
  // CRC32(01 02 03) = 0x55BC801D
  assert.deepEqual(
    [...buildFrame(png)],
    [0x12, 0x00, 0x02, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00, 0x1d, 0x80, 0xbc, 0x55, 0x00, 0x65, 0x01, 0x02, 0x03],
  );
});

test('length and CRC fields are little-endian', () => {
  const png = new Uint8Array(300).fill(7);
  const f = buildFrame(png);
  const v = new DataView(f.buffer);
  assert.equal(v.getUint16(0, true), 315);
  assert.equal(v.getUint16(5, true), 300);
  assert.equal(f[0], 315 & 0xff);
  assert.equal(f[1], 315 >> 8);
  assert.deepEqual([f[13], f[14]], [0x00, 0x65]);
  const parsed = parseFrame(f);
  assert.equal(v.getUint32(9, true), parsed.crc);
});

test('parseFrame(buildFrame(x)) round-trip', () => {
  const png = Uint8Array.from({ length: 1000 }, (_, i) => i * 7);
  const p = parseFrame(buildFrame(png));
  assert.deepEqual(p.png, png);
  assert.equal(p.pngLength, 1000);
  assert.equal(p.totalLength, 1015);
  assert.equal(p.crcOk, true);
});

test('parseFrame rejects non-frames and flags bad CRC', () => {
  assert.equal(parseFrame(C.toBytes(C.HANDSHAKE_FIRST)), null);
  assert.equal(parseFrame(new Uint8Array(3)), null);
  const f = buildFrame(new Uint8Array([1, 2, 3]));
  f[16] ^= 0xff;
  assert.equal(parseFrame(f).crcOk, false);
  const g = buildFrame(new Uint8Array([1, 2, 3]));
  g[14] = 0x66;
  assert.equal(parseFrame(g), null);
});

test('RangeError above 65 520 bytes', () => {
  assert.equal(C.MAX_PNG_LENGTH, 65520);
  assert.equal(buildFrame(new Uint8Array(65520)).length, 65535);
  assert.throws(() => buildFrame(new Uint8Array(65521)), RangeError);
  assert.throws(() => buildFrame([1, 2]), TypeError);
});

test('constants match the Python hex strings', () => {
  const py = {
    HANDSHAKE_FIRST: '08 00 01 80 0E 06 32 00',
    HANDSHAKE_SECOND: '04 00 05 80',
    ACK_STAGE_ONE: '0C 00 01 80 81 06 32 00 00 01 00 01',
    ACK_STAGE_ONE_ALT: '0B 00 01 80 83 06 32 00 00 01 00',
    ACK_STAGE_TWO: '08 00 05 80 0B 03 07 02',
    ACK_STAGE_TWO_ALT: '08 00 05 80 0E 03 07 01',
    ACK_STAGE_THREE: '05 00 02 00 03',
    FRAME_VALIDATION: '05 00 00 01 00',
  };
  for (const [name, h] of Object.entries(py)) {
    assert.equal(hex(C[name]), h.replaceAll(' ', '-'), name);
    assert.ok(Object.isFrozen(C[name]), `${name} frozen`);
    // every message starts with its own length (uint16 LE)
    assert.equal(C[name][0] | (C[name][1] << 8), C[name].length, `${name} length prefix`);
  }
  assert.equal(C.UUID_WRITE, '0000fa02-0000-1000-8000-00805f9b34fb');
  assert.equal(C.UUID_NOTIFY, '0000fa03-0000-1000-8000-00805f9b34fb');
  assert.equal(C.UUID_WRITE_SHORT, 'fa02');
  assert.equal(C.UUID_NOTIFY_SHORT, 'fa03');
  assert.deepEqual(C.VARIANTS.ACT1025, { width: 64, height: 16 });
  assert.deepEqual(C.VARIANTS.ACT1026, { width: 32, height: 32 });
  assert.ok(Object.isFrozen(C.DEFAULTS));
});

test('toBytes copies and bytesEqual compares', () => {
  const b = C.toBytes(C.ACK_STAGE_THREE);
  assert.ok(b instanceof Uint8Array);
  assert.ok(C.bytesEqual(b, C.ACK_STAGE_THREE));
  assert.ok(!C.bytesEqual(b, C.FRAME_VALIDATION));
  assert.ok(!C.bytesEqual(b, [5, 0, 2, 0]));
});
