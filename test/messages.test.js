// Regression: error messages give platform-appropriate, actionable help.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stateHelp, loadNoble, chooseLinuxBinding } from '../src/transport/NobleTransport.js';
import { DependencyMissingError } from '../src/errors.js';

test('unauthorized help is platform-specific', () => {
  assert.match(stateHelp('unauthorized', 'darwin'), /Privacy & Security → Bluetooth/);
  assert.match(stateHelp('unauthorized', 'win32'), /Settings → Privacy & security/);
  const linux = stateHelp('unauthorized', 'linux');
  assert.match(linux, /NOBLE_BINDINGS=dbus/);
  assert.match(linux, /cap_net_raw,cap_net_admin\+eip/); // same capabilities as the README
  assert.doesNotMatch(linux, /Privacy/);
});

test('a macOS timeout in state unknown mentions the permission prompt', () => {
  assert.match(stateHelp('unknown', 'darwin'), /not ready \(state: unknown\).*Bluetooth permission/);
  assert.doesNotMatch(stateHelp('unknown', 'linux'), /permission/);
  assert.match(stateHelp('resetting', 'darwin'), /state: resetting/);
});

test('DependencyMissingError: not installed', async () => {
  const notFound = async (m) => { throw Object.assign(new Error(`Cannot find package '${m}'`), { code: 'ERR_MODULE_NOT_FOUND' }); };
  await assert.rejects(loadNoble(notFound), (e) =>
    e instanceof DependencyMissingError && /not installed/.test(e.message) && /npm install @stoprocent\/noble/.test(e.message));
});

test('DependencyMissingError: installed but the native binding failed to load', async () => {
  const dlopen = new Error('dlopen(...node.napi.node): incompatible architecture');
  const importer = async (m) => {
    if (m === '@stoprocent/noble') throw dlopen;
    throw Object.assign(new Error('missing'), { code: 'ERR_MODULE_NOT_FOUND' });
  };
  await assert.rejects(loadNoble(importer), (e) =>
    e instanceof DependencyMissingError && e.cause === dlopen &&
    /@stoprocent\/noble is installed but failed to load/.test(e.message) && /incompatible architecture/.test(e.message));
});

test('Linux timeouts and power problems list the Raspberry Pi checks', () => {
  for (const state of ['unknown', 'poweredOff', 'unsupported']) {
    const help = stateHelp(state, 'linux');
    assert.match(help, /bluetoothctl show/);
    assert.match(help, /rfkill unblock bluetooth/);
    assert.match(help, /npm install dbus-next/);
    assert.match(help, /bluetooth` group/);
  }
  assert.doesNotMatch(stateHelp('poweredOff', 'darwin'), /bluetoothctl/);
});

test('chooseLinuxBinding prefers D-Bus on Linux unless the user picked a binding', () => {
  const env = {};
  assert.equal(chooseLinuxBinding({ platform: 'linux', env, hasDbus: () => true }), 'dbus');
  assert.equal(env.NOBLE_BINDINGS, 'dbus');

  const noDbus = {};
  assert.equal(chooseLinuxBinding({ platform: 'linux', env: noDbus, hasDbus: () => false }), 'hci');
  assert.equal(noDbus.NOBLE_BINDINGS, undefined);

  const chosen = { NOBLE_BINDINGS: 'HCI' };
  assert.equal(chooseLinuxBinding({ platform: 'linux', env: chosen, hasDbus: () => true }), 'hci');
  assert.equal(chosen.NOBLE_BINDINGS, 'HCI');

  const mac = {};
  assert.equal(chooseLinuxBinding({ platform: 'darwin', env: mac, hasDbus: () => true }), undefined);
  assert.equal(mac.NOBLE_BINDINGS, undefined);
});
