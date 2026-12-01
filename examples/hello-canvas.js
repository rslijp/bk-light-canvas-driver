// Draw corner markers and a greeting, then push it to the panel.
// Usage: node examples/hello-canvas.js [--id <uuid>] [--brightness 0.3] [--rotation 90] [--size 64x16] [--mock]
import { createCanvas } from '@napi-rs/canvas';
import { BkLightDisplay } from '../src/index.js';
import { connectOptions, withPreview } from './_args.js';

const { opts, values } = connectOptions();
const display = withPreview(await BkLightDisplay.connect(opts), values.preview);
console.log(`connected: ${display.variant}, canvas ${display.width}x${display.height}`);

const canvas = createCanvas(display.width, display.height);
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#000';
ctx.fillRect(0, 0, canvas.width, canvas.height);

// red corners, like the Python red_corners.py: check orientation at a glance
ctx.fillStyle = '#f00';
for (const [x, y] of [[0, 0], [canvas.width - 1, 0], [0, canvas.height - 1], [canvas.width - 1, canvas.height - 1]]) {
  ctx.fillRect(x, y, 1, 1);
}
// green next to the top-left corner makes the rotation unambiguous
ctx.fillStyle = '#0f0';
ctx.fillRect(1, 0, 2, 1);

ctx.fillStyle = '#0af';
ctx.font = 'bold 10px sans-serif';
ctx.textBaseline = 'middle';
ctx.fillText('Hi!', 3, canvas.height / 2);

const result = await display.sync(canvas);
console.log(result);
await display.close();
// close() stops noble when it was the last BLE user, so the process exits on its own.
// Safety net in case a native handle lingers (unref'd: never delays a clean exit).
setTimeout(() => process.exit(0), 2000).unref();
