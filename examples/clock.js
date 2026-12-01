// A ticking clock with a moving dot. Shows coalescing (latest frame wins) and reconnects.
// Usage: node examples/clock.js [--id <uuid>] [--size 64x16] [--brightness 0.3] [--mock]   (Ctrl+C to stop)
import { createCanvas } from '@napi-rs/canvas';
import { BkLightDisplay } from '../src/index.js';
import { connectOptions, withPreview } from './_args.js';

const { opts, values } = connectOptions();
const display = withPreview(await BkLightDisplay.connect(opts), values.preview);
display.on('reconnect', ({ attempt, error }) => console.log(`reconnecting (attempt ${attempt}): ${error.message}`));
display.on('disconnect', () => console.log('disconnected'));

const canvas = createCanvas(display.width, display.height);
const ctx = canvas.getContext('2d');
let frame = 0;
let stats = { sent: 0, superseded: 0, unchanged: 0 };

const timer = setInterval(() => {
  const text = new Date().toTimeString().slice(0, display.width >= 48 ? 8 : 5);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fa0';
  ctx.font = '9px monospace';
  ctx.textBaseline = 'top';
  ctx.fillText(text, 1, 1);
  ctx.fillStyle = '#0f8';
  ctx.fillRect(frame++ % canvas.width, canvas.height - 2, 2, 2);
  // fire and forget: overlapping calls are coalesced, so the panel never lags behind
  display.sync(canvas).then((r) => stats[r.status]++, (err) => console.error('frame failed:', err.message));
}, 100);

const report = setInterval(() => {
  console.log(stats);
  stats = { sent: 0, superseded: 0, unchanged: 0 };
}, 5000);

process.once('SIGINT', async () => {
  clearInterval(timer);
  clearInterval(report);
  await display.close();
  process.exit(0);
});
