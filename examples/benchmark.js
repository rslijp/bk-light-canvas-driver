// Measure frame rate for flat vs noisy content. Record results in docs/feasibility.md §7.
// Usage: node examples/benchmark.js [--id <uuid>] [--frames 30] [--frameDelay 50] [--mock]
import { BkLightDisplay } from '../src/index.js';
import { connectOptions } from './_args.js';

const { opts, values } = connectOptions({
  frames: { type: 'string', default: '30' },
  frameDelay: { type: 'string', default: '50' },
});
const frames = Number(values.frames);
const display = await BkLightDisplay.connect({
  ...opts,
  brightness: 1,
  rotation: 0,
  frameDelayMs: Number(values.frameDelay),
  coalesce: false,
  skipUnchanged: false,
});
const { width, height } = display;
console.log(`panel ${display.variant} ${width}x${height}`, display.session.transport.info);

const flat = (i) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < width * height; p++) data.set([i % 2 ? 255 : 0, 64, i % 2 ? 0 : 255, 255], p * 4);
  return { width, height, data };
};
const noisy = () => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < data.length; p++) data[p] = p % 4 === 3 ? 255 : (Math.random() * 256) | 0;
  return { width, height, data };
};

for (const [label, make] of [['flat', flat], ['noisy', noisy]]) {
  let bytes = 0;
  const t0 = performance.now();
  for (let i = 0; i < frames; i++) bytes += (await display.sync(make(i))).bytes;
  const s = (performance.now() - t0) / 1000;
  console.log(`${label.padEnd(6)} ${frames} frames in ${s.toFixed(2)} s → ${(frames / s).toFixed(2)} fps, avg ${Math.round(bytes / frames)} B/frame`);
}
await display.close();
// close() stops noble when it was the last BLE user, so the process exits on its own.
// Safety net in case a native handle lingers (unref'd: never delays a clean exit).
setTimeout(() => process.exit(0), 2000).unref();
