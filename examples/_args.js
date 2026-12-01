// Shared CLI parsing for the examples: --id, --address, --name, --size, --brightness, --rotation, --mock, --preview.
import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import { createCanvas } from '@napi-rs/canvas';
import { MockTransport } from '../src/index.js';

export function connectOptions(extra = {}) {
  const { values, positionals } = parseArgs({
    options: {
      id: { type: 'string' },
      address: { type: 'string' },
      name: { type: 'string' },
      size: { type: 'string' }, // e.g. 64x16; default: BK_LIGHT_SIZE, then what the panel reports
      brightness: { type: 'string', default: '0.5' },
      rotation: { type: 'string', default: '0' },
      mock: { type: 'boolean', default: false },
      preview: { type: 'string' },
      ...extra,
    },
    allowPositionals: true,
  });
  const opts = {
    id: values.id,
    address: values.address,
    name: values.name,
    size: values.size,
    brightness: Number(values.brightness),
    rotation: Number(values.rotation),
  };
  // --mock: dry run against the in-memory fake panel (no Bluetooth)
  // (it reports itself as 64x16; --size or BK_LIGHT_SIZE=32x32 previews the square layout)
  if (values.mock) opts.transport = new MockTransport({ variant: 'ACT1025', ackDelayMs: 30 });
  return { opts, values, positionals };
}

/**
 * --preview <file.png>: also write every synced frame as an 8x upscaled PNG
 * (LED-style, with a 1 px gap between pixels), to design layouts without a panel.
 */
export function withPreview(display, file, scale = 8) {
  if (!file) return display;
  const sync = display.sync.bind(display);
  const out = createCanvas(display.width * scale, display.height * scale);
  const octx = out.getContext('2d');
  display.sync = (canvas) => {
    const { data, width, height } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    octx.fillStyle = '#111';
    octx.fillRect(0, 0, out.width, out.height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        octx.fillStyle = `rgb(${data[i]},${data[i + 1]},${data[i + 2]})`;
        octx.fillRect(x * scale, y * scale, scale - 1, scale - 1);
      }
    }
    writeFileSync(file, out.toBuffer('image/png'));
    return sync(canvas);
  };
  return display;
}
