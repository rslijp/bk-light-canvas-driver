import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../src/errors.js';
import { createLogger, noopLogger, hex } from '../src/log.js';

const expected = {
  DependencyMissingError: 'ERR_BKLIGHT_DEPENDENCY',
  BluetoothUnavailableError: 'ERR_BKLIGHT_BLUETOOTH',
  DeviceNotFoundError: 'ERR_BKLIGHT_NOT_FOUND',
  AckTimeoutError: 'ERR_BKLIGHT_ACK_TIMEOUT',
  TransportError: 'ERR_BKLIGHT_TRANSPORT',
  SizeMismatchError: 'ERR_BKLIGHT_SIZE',
  DisplayClosedError: 'ERR_BKLIGHT_CLOSED',
};

for (const [name, code] of Object.entries(expected)) {
  test(`${name} has code ${code}`, () => {
    const err = new E[name]('boom');
    assert.ok(err instanceof E.BkLightError);
    assert.ok(err instanceof Error);
    assert.equal(err.name, name);
    assert.equal(err.code, code);
    assert.equal(err.message, 'boom');
  });
}

test('cause is kept', () => {
  const cause = new Error('inner');
  const err = new E.TransportError('outer', { cause });
  assert.equal(err.cause, cause);
});

test('extra properties', () => {
  assert.equal(new E.AckTimeoutError('t', { stage: 'frame' }).stage, 'frame');
  assert.equal(new E.BluetoothUnavailableError('b', { state: 'unauthorized' }).state, 'unauthorized');
  assert.equal(new E.DisplayClosedError().message, 'display is closed');
});

test('logger is noop unless BK_LIGHT_DEBUG is set', (t) => {
  assert.equal(createLogger({}), noopLogger);
  assert.equal(createLogger({ BK_LIGHT_DEBUG: '0' }), noopLogger);
  const spy = t.mock.method(console, 'error', () => {});
  const log = createLogger({ BK_LIGHT_DEBUG: '1' });
  assert.notEqual(log, noopLogger);
  log.debug('TX', '01');
  assert.equal(spy.mock.callCount(), 1);
  assert.deepEqual(spy.mock.calls[0].arguments, ['[bk-light] debug', 'TX', '01']);
});

test('hex formatting', () => {
  assert.equal(hex(new Uint8Array([0x08, 0x00, 0x01, 0x80])), '08-00-01-80');
  assert.equal(hex([0xab, 0x0e]), 'AB-0E');
  assert.equal(hex(new Uint8Array(0)), '');
});
