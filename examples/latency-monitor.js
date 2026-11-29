// Poll a URL and show its latency on the panel, colour coded, with a name, a clock
// and a sparkline of recent samples.
//
//   green < 100 ms · lime 100–200 ms · yellow 200 ms–1 s · orange ≥ 1 s · red = no reply
//
// Usage: node examples/latency-monitor.js <url> <name> [--interval 2000] [--timeout 5000]
//                                         [--brightness 0.3] [--id <uuid>] [--mock] [--preview out.png]
import { createCanvas } from '@napi-rs/canvas';
import { BkLightDisplay } from '../src/index.js';
import { connectOptions, withPreview } from './_args.js';
import { classify, measure, formatMs, History } from './lib/latency.js';
import { drawText, drawTextRight, textWidth, marqueeOffset, FONT_HEIGHT } from './lib/pixelFont.js';

const { opts, values, positionals } = connectOptions({
  interval: { type: 'string', default: '2000' },
  timeout: { type: 'string', default: '5000' },
});
const [url, name = url && new URL(url).hostname] = positionals;
if (!url) {
  console.error('usage: node examples/latency-monitor.js <url> <name> [--interval ms] [--timeout ms] [--mock]');
  process.exit(2);
}
const intervalMs = Number(values.interval);
const timeoutMs = Number(values.timeout);

const display = withPreview(await BkLightDisplay.connect(opts), values.preview);
console.log(`connected: ${display.variant} ${display.width}x${display.height}, polling ${url} every ${intervalMs} ms`);

const W = display.width;
const H = display.height;
const wide = W >= 2 * H; // 64x16 vs 32x32 layout
const canvas = createCanvas(W, H);
const ctx = canvas.getContext('2d');

const sparkW = wide ? 24 : W;
const history = new History(sparkW);
let last = null; // {ms, status, error}
let tick = 0;

function render() {
  const now = new Date();
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);

  const clock = now.toTimeString().slice(0, wide ? 8 : 5);
  const clockW = textWidth(clock);
  const level = classify(last ? last.ms : undefined);
  const color = last ? level.color : '#555';
  const value = last ? formatMs(last.ms) : '...';

  // row 1: name (marquee if too long) + clock
  const nameBox = wide ? W - clockW - 2 : W;
  const nameW = textWidth(name);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, nameBox, FONT_HEIGHT);
  ctx.clip();
  const off = marqueeOffset(nameW, nameBox, tick);
  drawText(ctx, name, off, 0, '#7fd4ff');
  if (off !== 0) drawText(ctx, name, off + nameW + 8, 0, '#7fd4ff');
  ctx.restore();
  if (wide) drawTextRight(ctx, clock, W, 0, '#ffffff');
  else drawText(ctx, clock, 0, 6, '#ffffff');

  // big latency value + unit
  const big = value.length <= 4 ? 2 : 1;
  const vy = wide ? 6 : 13;
  const endX = drawText(ctx, value, 0, vy, color, big);
  if (last?.ms != null && !value.endsWith('S')) drawText(ctx, 'MS', endX + 2, vy + big * FONT_HEIGHT - FONT_HEIGHT, color);

  // sparkline: one column per sample, newest on the right, colour per sample
  const sparkH = wide ? 10 : 8;
  const sx = W - sparkW;
  const sy = H - sparkH;
  const bars = history.bars(sparkH);
  const offset = sparkW - bars.length;
  bars.forEach((h, i) => {
    ctx.fillStyle = classify(history.samples[i]).color;
    ctx.globalAlpha = i === bars.length - 1 ? 1 : 0.55;
    ctx.fillRect(sx + offset + i, sy + sparkH - h, 1, h);
  });
  ctx.globalAlpha = 1;

  display.sync(canvas).catch((err) => console.error('frame failed:', err.message));
}

let stopped = false;
async function poll() {
  while (!stopped) {
    const started = Date.now();
    last = await measure(url, { timeoutMs });
    history.push(last.ms);
    const level = classify(last.ms);
    console.log(`${new Date().toISOString()} ${level.name.padEnd(6)} ${last.ms == null ? last.error : `${Math.round(last.ms)} ms (HTTP ${last.status})`}`);
    render();
    await new Promise((r) => setTimeout(r, Math.max(0, intervalMs - (Date.now() - started))));
  }
}

// redraw for the clock (and the marquee when the name is long)
const fps = textWidth(name) > (wide ? W - 30 : W) ? 8 : 1;
const timer = setInterval(() => { tick++; render(); }, 1000 / fps);
render();
poll();

process.once('SIGINT', async () => {
  stopped = true;
  clearInterval(timer);
  await display.close();
  process.exit(0);
});
