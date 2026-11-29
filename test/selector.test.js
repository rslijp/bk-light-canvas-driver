// Regression: BK_LIGHT_ADDRESS / address handling on macOS and id normalisation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSelector, isMacAddress, normaliseId, matchPeripheral } from '../src/transport/discovery.js';

const UUID = '5F2C1A0B-3D4E-4F60-8A9B-0C1D2E3F4A5B';

test('isMacAddress', () => {
  assert.ok(isMacAddress('31:C3:BD:32:14:7A'));
  assert.ok(isMacAddress('31-c3-bd-32-14-7a'));
  assert.ok(isMacAddress('31c3bd32147a'));
  assert.ok(!isMacAddress(UUID));
  assert.ok(!isMacAddress('31:C3:BD:32:14'));
  assert.ok(!isMacAddress(undefined));
});

test('BK_LIGHT_ADDRESS: MAC → address, UUID → id', () => {
  assert.deepEqual(resolveSelector({}, { BK_LIGHT_ADDRESS: '31:C3:BD:32:14:7A' }), { address: '31:C3:BD:32:14:7A' });
  assert.deepEqual(resolveSelector({}, { BK_LIGHT_ADDRESS: UUID }), { id: UUID });
  assert.deepEqual(resolveSelector({}, {}), {});
  assert.deepEqual(resolveSelector({}, { BK_LIGHT_ADDRESS: '' }), {});
});

test('BK_LIGHT_ADDRESS is ignored when an explicit selector is passed', () => {
  const env = { BK_LIGHT_ADDRESS: '31:C3:BD:32:14:7A' };
  assert.deepEqual(resolveSelector({ name: 'LED_BLE_E1' }, env), { name: 'LED_BLE_E1' });
  assert.deepEqual(resolveSelector({ id: 'abc' }, env), { id: 'abc' });
  assert.deepEqual(resolveSelector({ address: '00:11:22:33:44:55' }, env), { address: '00:11:22:33:44:55' });
});

test('an explicit non-MAC address is treated as id (id wins if both given)', () => {
  assert.deepEqual(resolveSelector({ address: UUID }), { id: UUID });
  assert.deepEqual(resolveSelector({ id: 'x', address: UUID }), { id: 'x' });
});

test('ids compare case-insensitively with dashes ignored', () => {
  assert.equal(normaliseId(UUID), '5f2c1a0b3d4e4f608a9b0c1d2e3f4a5b');
  const p = { id: '5f2c1a0b3d4e4f608a9b0c1d2e3f4a5b', advertisement: { localName: 'LED_BLE_1' } };
  assert.ok(matchPeripheral(p, { id: UUID }));
  assert.ok(matchPeripheral({ id: UUID.toLowerCase() }, { id: '5F2C1A0B3D4E4F608A9B0C1D2E3F4A5B' }));
  assert.ok(!matchPeripheral(p, { id: 'other' }));
});
