import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { crc32, crc32Table } from '../src/image/crc32.js';

const vector = new TextEncoder().encode('123456789');

test('standard check vector', () => {
  assert.equal(crc32(vector), 0xcbf43926);
  assert.equal(crc32Table(vector), 0xcbf43926);
});

test('empty input gives 0', () => {
  assert.equal(crc32(new Uint8Array(0)), 0);
  assert.equal(crc32Table(new Uint8Array(0)), 0);
});

test('table fallback equals zlib.crc32 on random buffers', { skip: typeof zlib.crc32 !== 'function' }, () => {
  for (const len of [1, 7, 64, 1000, 4096]) {
    const buf = randomBytes(len);
    assert.equal(crc32Table(buf), zlib.crc32(buf) >>> 0);
  }
});

test('running CRC with initial value', () => {
  const a = vector.subarray(0, 4);
  const b = vector.subarray(4);
  assert.equal(crc32Table(b, crc32Table(a)), 0xcbf43926);
  assert.equal(crc32(b, crc32(a)), 0xcbf43926);
});

test('result is unsigned', () => {
  const v = crc32Table(new Uint8Array([0xff, 0xff, 0xff, 0xff]));
  assert.ok(v >= 0 && v <= 0xffffffff);
  assert.equal(v, 0xffffffff);
});
