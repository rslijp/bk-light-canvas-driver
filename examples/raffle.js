// Raffle on your LED panel, one Enter at a time.
//
//  1. Enter: a slot machine of funny pictures slows down and lands on a number.
//  2. Enter: up to three hint words pop up.
//  3. Enter: the name, with confetti.
//  Enter again starts the next round. The number stays up until you press Enter.
//
// The CSV has a number (1-99), the hints and a name; see examples/data/raffle-sample.csv.
//
// Usage:
//   node examples/raffle.js raffle.csv
//   node examples/raffle.js raffle.csv --in-order      # CSV order instead of random
//   node examples/raffle.js raffle.csv --skip 7,42     # leave out numbers already drawn
//   node examples/raffle.js --gallery                  # show all 99 pictures
//   (+ --fps 10, and the usual --id --size --brightness --mock --preview)
import { readFileSync } from 'node:fs';
import { emitKeypressEvents } from 'node:readline';
import { createCanvas } from '@napi-rs/canvas';
import { BkLightDisplay } from '../src/index.js';
import { connectOptions, withPreview } from './_args.js';
import { parseRaffle, shuffle, Raffle, DRAW_MS } from './lib/raffle.js';
import { pictureFor } from './lib/raffleArt.js';
import { drawTitle, drawDraw, drawHints, drawName, drawEnd, drawGallery, SUSPENSE_MS } from './lib/raffleRender.js';

const { opts, values, positionals } = connectOptions({
  'in-order': { type: 'boolean', default: false },
  skip: { type: 'string', default: '' },
  gallery: { type: 'boolean', default: false },
  fps: { type: 'string', default: '10' },
});

function fail(message) {
  console.error(message);
  process.exit(1);
}

let raffle;
if (!values.gallery) {
  const file = positionals[0];
  if (!file) fail('usage: node examples/raffle.js <file.csv> [--in-order] [--skip 7,42]   or   --gallery');
  let entries;
  try {
    entries = parseRaffle(readFileSync(file, 'utf8'));
  } catch (err) {
    fail(`Cannot use ${file}:\n${err.message}`);
  }
  const skip = new Set(values.skip.split(',').filter(Boolean).map(Number));
  entries = entries.filter((e) => !skip.has(e.number));
  if (!entries.length) fail('Every number is skipped, nothing left to draw.');
  raffle = new Raffle(values['in-order'] ? entries : shuffle(entries), Date.now());
}

const display = withPreview(await BkLightDisplay.connect(opts), values.preview);
const W = display.width;
const H = display.height;
const canvas = createCanvas(W, H);
const ctx = canvas.getContext('2d');
const started = Date.now();
let closing = false;
let announced = '';

/** Tell the operator what is on the panel, never before the audience can see it. */
function announce(key, text) {
  if (announced === key) return;
  announced = key;
  console.log(text);
}

function frame() {
  const now = Date.now();
  if (values.gallery) {
    const number = (Math.floor((now - started) / 2500) % 99) + 1;
    const p = pictureFor(number);
    announce(`g${number}`, `${number}: ${p.title} (${p.why})`);
    drawGallery(ctx, W, H, number, (now - started) % 2500);
  } else {
    const t = now - raffle.since;
    const { phase, entry } = raffle;
    const round = `Round ${raffle.index + 1}/${raffle.entries.length}`;
    if (phase === 'title') drawTitle(ctx, W, H, t);
    else if (phase === 'draw') {
      drawDraw(ctx, W, H, entry.number, t);
      if (t >= DRAW_MS) {
        const p = pictureFor(entry.number);
        announce(`d${raffle.index}`, `${round}: number ${entry.number}, ${p.title} (${p.why}). Enter for the hints.`);
      }
    } else if (phase === 'hints') {
      drawHints(ctx, W, H, entry, t);
      announce(`h${raffle.index}`, `  hints: ${entry.hints.join(', ')}. Enter for the name.`);
    } else if (phase === 'name') {
      drawName(ctx, W, H, entry.name, t);
      if (t >= SUSPENSE_MS) announce(`n${raffle.index}`, `  name: ${entry.name}. Enter to go on.`);
    } else {
      drawEnd(ctx, W, H, t);
      announce('end', 'That was the last one. Enter or q to quit.');
    }
  }
  display.sync(canvas).catch((err) => { if (!closing) console.error('frame failed:', err.message); });
}

async function quit() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  await display.close();
  process.exit(0);
}

function enter() {
  if (!raffle) return;
  if (raffle.phase === 'end') quit();
  else raffle.next(Date.now());
}

if (process.stdin.isTTY) {
  // Raw mode: react to the key itself, and do not echo empty lines.
  emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.on('keypress', (_, key = {}) => {
    if (key.name === 'return' || key.name === 'enter' || key.name === 'space') enter();
    else if (key.name === 'q' || (key.ctrl && key.name === 'c')) quit();
  });
} else {
  process.stdin.on('data', (chunk) => { if (chunk.includes('\n')) enter(); });
}
process.once('SIGINT', quit);
process.once('SIGTERM', quit);

console.log(raffle ? `${raffle.entries.length} entries loaded. Enter starts the first round, q quits.` : 'All 99 pictures, q quits.');
const timer = setInterval(frame, 1000 / Number(values.fps));
frame();
