#!/usr/bin/env node
// List nearby BK-Light panels (name, id, address, RSSI) so an id can be pinned on macOS.
import { parseArgs } from 'node:util';
import { scanDevices } from '../src/transport/NobleTransport.js';
import { BkLightError } from '../src/errors.js';

const { values } = parseArgs({
  options: {
    timeout: { type: 'string', short: 't', default: '6000' },
    name: { type: 'string', short: 'n', default: 'LED_BLE_' },
    all: { type: 'boolean', short: 'a', default: false },
    json: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(`Usage: bk-light-scan [--timeout ms] [--name prefix] [--all] [--json]

  -t, --timeout  scan duration in ms (default 6000)
  -n, --name     advertised name prefix (default LED_BLE_)
  -a, --all      list every BLE device, not only matching ones
      --json     print JSON`);
  process.exit(0);
}

try {
  const timeoutMs = Number(values.timeout);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('--timeout must be a positive number');
  if (!values.json) console.error(`Scanning for ${values.all ? 'all devices' : `"${values.name}*"`} (${timeoutMs} ms)…`);
  const devices = await scanDevices({ timeoutMs, name: values.name, all: values.all });
  if (values.json) {
    console.log(JSON.stringify(devices, null, 2));
  } else if (devices.length === 0) {
    console.log('No devices found.');
  } else {
    for (const d of devices) {
      console.log(`${d.name || '(no name)'}\tid=${d.id}\taddress=${d.address ?? '-'}\trssi=${Number.isNaN(d.rssi) ? '?' : d.rssi}`);
    }
    console.error('\nPin a device with BkLightDisplay.connect({ id: "<id>" }).');
  }
  process.exit(0);
} catch (err) {
  console.error(err instanceof BkLightError ? `${err.name}: ${err.message}` : err);
  process.exit(1);
}
