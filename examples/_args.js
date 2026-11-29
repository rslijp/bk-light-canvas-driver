// Shared CLI parsing for the examples: --id, --address, --name, --brightness, --rotation, --mock.
import { parseArgs } from 'node:util';
import { MockTransport } from '../src/index.js';

export function connectOptions(extra = {}) {
  const { values } = parseArgs({
    options: {
      id: { type: 'string' },
      address: { type: 'string' },
      name: { type: 'string' },
      brightness: { type: 'string', default: '0.5' },
      rotation: { type: 'string', default: '0' },
      mock: { type: 'boolean', default: false },
      ...extra,
    },
    allowPositionals: true,
  });
  const opts = {
    id: values.id,
    address: values.address,
    name: values.name,
    brightness: Number(values.brightness),
    rotation: Number(values.rotation),
  };
  // --mock: dry run against the in-memory fake panel (no Bluetooth)
  if (values.mock) opts.transport = new MockTransport({ variant: 'ACT1025', ackDelayMs: 30 });
  return { opts, values };
}
