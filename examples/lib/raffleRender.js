// Drawing for the raffle. Everything is a function of time, so it looks the same at any frame rate.
// Laid out for 32x32 and 64x16 panels.
import { drawText, drawTextCentered, textWidth, FONT_HEIGHT } from './pixelFont.js';
import { pictureFor, PALETTE, ART_SIZE } from './raffleArt.js';
import { DRAW_MS } from './raffle.js';

const PARTY = ['#ff3030', '#ffd020', '#30e040', '#40c0ff', '#ff60c0', '#a060ff'];
const HINT_COLORS = ['#ffd020', '#40e0ff', '#ff70b0'];
/** Time between hint words appearing. */
export const HINT_STEP_MS = 700;
/** Suspense before the name appears. */
export const SUSPENSE_MS = 1200;

/** Repeatable pseudo-random number in [0, 1) for a pair of integers. */
function noise(a, b) {
  const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return v - Math.floor(v);
}

function clear(ctx, w, h) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
}

/** Replace accents by plain letters, since the pixel font only has A-Z ("Zoë" → "Zoe"). */
export function plain(text) {
  const special = { ß: 'ss', ø: 'o', Ø: 'O', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', '’': "'", '‘': "'", '“': '"', '”': '"' };
  return String(text).replace(/[^\x00-\x7f]/g, (c) => special[c] ?? c).normalize('NFD').replace(/\p{M}/gu, '');
}

/** The picture's most used bright colour, for its number. */
export function themeColor(picture) {
  const count = {};
  for (const c of picture.rows.join('')) if (!'.KWLSMN'.includes(c)) count[c] = (count[c] ?? 0) + 1;
  const best = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
  return PALETTE[best?.[0] ?? 'Y'];
}

const wave = (tMs, periodMs) => Math.sin((tMs / periodMs) * 2 * Math.PI);

/** Offset and horizontal squash of a picture that is `tMs` into its motion. */
export function motionAt(motion, tMs) {
  switch (motion) {
    case 'bounce': return { dx: 0, dy: 1 - Math.round(Math.abs(wave(tMs, 1400)) * 3), squash: 1 };
    case 'sway': return { dx: Math.round(wave(tMs, 2400) * 2), dy: 0, squash: 1 };
    case 'shake': return { dx: tMs % 2000 < 700 ? (Math.floor(tMs / 100) % 2 ? 1 : -1) : 0, dy: 0, squash: 1 };
    case 'fly': return { dx: Math.round(wave(tMs, 2600) * 2), dy: Math.round(wave(tMs, 1300) * 1.4), squash: 1 };
    case 'spin': {
      const phase = tMs % 4000; // mostly face-on, with one turn every four seconds
      return { dx: 0, dy: 0, squash: phase < 1200 ? Math.cos((phase / 1200) * 2 * Math.PI) : 1 };
    }
    default: return { dx: 0, dy: Math.round(wave(tMs, 3000) * 1.4), squash: 1 }; // float
  }
}

/** Draw a picture centred in the 12x12 cell at (x, y), moving in its own way. */
export function drawPicture(ctx, picture, x, y, tMs, { still = false, mirror = false } = {}) {
  const { dx, dy, squash } = still ? { dx: 0, dy: 0, squash: 1 } : motionAt(picture.motion, tMs);
  const w = Math.max(1, Math.round(picture.width * Math.abs(squash)));
  const flip = (squash < 0) !== mirror;
  const left = x + (mirror ? -dx : dx) + Math.floor((ART_SIZE - w) / 2);
  const top = y + dy + Math.floor((ART_SIZE - picture.height) / 2);
  picture.rows.forEach((row, ry) => {
    for (let i = 0; i < w; i++) {
      const col = Math.floor(((i + 0.5) / w) * picture.width);
      const c = row[flip ? picture.width - 1 - col : col];
      if (c === '.') continue;
      ctx.fillStyle = PALETTE[c];
      ctx.fillRect(left + i, top + ry, 1, 1);
    }
  });
}

/** Big 3x digits centred on `cx`, optionally with googly eyes that look around and blink. */
export function drawBigNumber(ctx, number, cx, y, color, tMs, eyes = true) {
  const scale = 3;
  const text = String(number);
  let x = Math.round(cx - textWidth(text, scale) / 2);
  const look = [1, 2, 1, 0, 0][Math.floor(tMs / 700) % 5];
  const blink = tMs % 2700 < 180;
  for (const digit of text) {
    drawText(ctx, digit, x, y, color, scale);
    // Eyes are solid white blocks with a one-pixel pupil, so the digit keeps its shape.
    // A 1 only has room for one eye.
    if (eyes && !blink) {
      for (const col of digit === '1' ? [1] : [0, 2]) {
        ctx.fillStyle = '#fff';
        ctx.fillRect(x + col * scale, y, 3, 3);
        ctx.fillStyle = '#000';
        ctx.fillRect(x + col * scale + look, y + 1, 1, 1);
      }
    }
    x += textWidth(digit, scale) + scale;
  }
}

function confetti(ctx, w, h, tMs, count) {
  for (let i = 0; i < count; i++) {
    const speed = 6 + noise(i, 1) * 10; // pixels per second
    const y = ((tMs / 1000) * speed + noise(i, 2) * h) % h;
    const x = noise(i, 3) * w + wave(tMs + i * 300, 1500);
    ctx.fillStyle = PARTY[i % PARTY.length];
    ctx.fillRect(Math.floor(x), Math.floor(y), 1, 1);
  }
}

function burst(ctx, cx, cy, tMs, lifeMs, seed, reach) {
  if (tMs < 0 || tMs > lifeMs) return;
  const r = (1 - (1 - tMs / lifeMs) ** 2) * reach;
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * 2 * Math.PI + seed;
    const rr = r * (0.6 + noise(i, seed) * 0.4);
    ctx.fillStyle = PARTY[(i + seed) % PARTY.length];
    ctx.fillRect(Math.round(cx + Math.cos(a) * rr), Math.round(cy + Math.sin(a) * rr), 1, 1);
  }
}

function fireworks(ctx, w, h, tMs) {
  for (let i = 0; i < 2; i++) {
    const t = tMs + i * 550;
    const n = Math.floor(t / 1100);
    burst(ctx, noise(n, i + 5) * w, noise(n, i + 8) * h, t % 1100, 900, n + i, 9);
  }
}

/** The picture and its number: side by side on wide panels, stacked on square ones. */
function drawScene(ctx, w, h, number, tMs, { still = false, dy = 0 } = {}) {
  const picture = pictureFor(number);
  const color = themeColor(picture);
  if (w >= 2 * h) {
    const y = Math.floor((h - ART_SIZE) / 2) + dy;
    drawPicture(ctx, picture, 3, y, tMs, { still });
    drawPicture(ctx, picture, w - ART_SIZE - 3, y, tMs, { still, mirror: true });
    drawBigNumber(ctx, number, w / 2, dy, color, tMs, !still);
  } else {
    drawPicture(ctx, picture, Math.floor((w - ART_SIZE) / 2), 2 + dy, tMs, { still });
    drawBigNumber(ctx, number, w / 2, h - 16 + dy, color, tMs, !still);
  }
}

const SPINS = 26;

/** The number shown `tMs` into the draw: decoys that slow down, then the real one. */
export function rollingNumber(number, tMs) {
  if (tMs >= DRAW_MS) return number;
  const step = Math.floor(SPINS * (1 - (1 - Math.max(0, tMs) / DRAW_MS) ** 2.4));
  const decoy = 1 + Math.floor(noise(step, number) * 99);
  return decoy === number ? (number % 99) + 1 : decoy;
}

/** Slot-machine draw, a flash, then the picture with its number. */
export function drawDraw(ctx, w, h, number, tMs) {
  clear(ctx, w, h);
  if (tMs < DRAW_MS) {
    const slowing = tMs > DRAW_MS * 0.6;
    drawScene(ctx, w, h, rollingNumber(number, tMs), tMs, { still: true, dy: slowing ? 0 : (Math.floor(tMs / 100) % 3) - 1 });
    return;
  }
  const t = tMs - DRAW_MS;
  if (t < 120) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    return;
  }
  burst(ctx, w / 2, h / 2, t - 120, 1300, number, w * 0.6);
  drawScene(ctx, w, h, number, t);
}

/** Text at x, or scrolling back and forth inside the box when it is too wide. */
function drawFitted(ctx, text, x, y, boxW, color, tMs, scale = 1) {
  const over = textWidth(text, scale) - boxW;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, boxW, FONT_HEIGHT * scale);
  ctx.clip();
  if (over <= 0) drawTextCentered(ctx, text, x + boxW / 2, y, color, scale);
  else {
    const hold = 900;
    const travel = (over / (10 * scale)) * 1000;
    const t = tMs % (2 * (hold + travel));
    const back = t >= hold + travel;
    const p = Math.min(1, Math.max(0, ((back ? t - hold - travel : t) - hold) / travel));
    drawText(ctx, text, x - Math.round(over * (back ? 1 - p : p)), y, color, scale);
  }
  ctx.restore();
}

/** The hint words, popping up one after the other next to (or under) the picture. */
export function drawHints(ctx, w, h, { number, hints }, tMs) {
  clear(ctx, w, h);
  const wide = w >= 2 * h;
  const boxX = wide ? ART_SIZE + 5 : 0;
  const top = wide ? 0 : ART_SIZE + 2;
  const ys = { 1: wide ? [5] : [8], 2: wide ? [2, 9] : [4, 11], 3: wide ? [0, 6, 11] : [0, 6, 12] }[hints.length];
  drawPicture(ctx, pictureFor(number), wide ? 2 : Math.floor((w - ART_SIZE) / 2), wide ? 2 : 1, tMs, { still: !wide });
  hints.forEach((hint, i) => {
    const t = tMs - i * HINT_STEP_MS;
    if (t < 0) return;
    drawFitted(ctx, plain(hint), boxX, top + ys[i], w - boxX, t < 150 ? '#ffffff' : HINT_COLORS[i], t);
  });
}

/** Wrap words into lines that fit `w`, or null when they do not fit `w` x `h` at this scale. */
export function wrapText(text, w, h, scale) {
  const lines = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const joined = lines.length ? `${lines.at(-1)} ${word}` : word;
    if (lines.length && textWidth(joined, scale) <= w) lines[lines.length - 1] = joined;
    else lines.push(word);
  }
  const height = lines.length * (FONT_HEIGHT + 1) * scale - scale;
  return height <= h && lines.every((l) => textWidth(l, scale) <= w) ? lines : null;
}

/** Text on a black outline, so confetti behind it does not eat the letters. */
function drawLines(ctx, lines, w, top, scale, color) {
  lines.forEach((line, i) => {
    const y = top + i * (FONT_HEIGHT + 1) * scale;
    const tw = textWidth(line, scale);
    ctx.fillStyle = '#000';
    ctx.fillRect(Math.round(w / 2 - tw / 2) - 1, y - 1, tw + 2, FONT_HEIGHT * scale + 2);
    drawTextCentered(ctx, line, w / 2, y, color, scale);
  });
}

/** A moment of suspense, then the name as large as it fits, with confetti and fireworks. */
export function drawName(ctx, w, h, name, tMs) {
  clear(ctx, w, h);
  if (tMs < SUSPENSE_MS) {
    const n = 1 + Math.floor((tMs / SUSPENSE_MS) * 3);
    drawTextCentered(ctx, '?'.repeat(n), w / 2, Math.floor((h - 10) / 2), '#ffd020', 2);
    return;
  }
  const t = tMs - SUSPENSE_MS;
  confetti(ctx, w, h, t, Math.round((w * h) / 45));
  fireworks(ctx, w, h, t);
  const text = plain(name);
  const color = PARTY[Math.floor(t / 500) % PARTY.length];
  for (const scale of [3, 2]) {
    const lines = wrapText(text, w - 1, h, scale);
    if (!lines) continue;
    drawLines(ctx, lines, w, Math.floor((h - (lines.length * (FONT_HEIGHT + 1) * scale - scale)) / 2), scale, color);
    return;
  }
  // Too long for big letters: scroll it, with the whole name small underneath if there is room.
  const small = h >= 24 ? wrapText(text, w, h - 14, 1) : null;
  const y = small ? 1 : Math.floor((h - 10) / 2);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, y - 1, w, 12);
  drawFitted(ctx, text, 0, y, w, color, t, 2);
  if (small) drawLines(ctx, small, w, 14, 1, '#ffffff');
}

function drawWavyText(ctx, text, w, y, scale, tMs) {
  let x = Math.round(w / 2 - textWidth(text, scale) / 2);
  [...text].forEach((ch, i) => {
    const color = PARTY[(i + Math.floor(tMs / 250)) % PARTY.length];
    drawText(ctx, ch, x, y + Math.round(wave(tMs - i * 120, 1200) * 1.4), color, scale);
    x += textWidth(ch, scale) + scale;
  });
}

/** Before the first round: a wavy title with a parade of pictures where there is room. */
export function drawTitle(ctx, w, h, tMs) {
  clear(ctx, w, h);
  if (w >= 2 * h) {
    drawWavyText(ctx, 'RAFFLE', w, 3, 2, tMs);
    return;
  }
  drawWavyText(ctx, 'RAFFLE', w, 3, 1, tMs);
  const gap = ART_SIZE + 3;
  const scroll = tMs / 80;
  for (let i = Math.floor((scroll - w) / gap); i <= scroll / gap; i++) {
    const number = ((((i * 7) % 99) + 99) % 99) + 1;
    drawPicture(ctx, pictureFor(number), Math.round(scroll - i * gap) - ART_SIZE, 15, tMs + i * 400);
  }
}

/** After the last round. */
export function drawEnd(ctx, w, h, tMs) {
  clear(ctx, w, h);
  fireworks(ctx, w, h, tMs);
  if (w >= 2 * h) drawWavyText(ctx, 'THE END', w, 3, 2, tMs);
  else {
    drawWavyText(ctx, 'THE', w, 4, 2, tMs);
    drawWavyText(ctx, 'END', w, 18, 2, tMs);
  }
}

/** One picture with its number, for the gallery. */
export function drawGallery(ctx, w, h, number, tMs) {
  clear(ctx, w, h);
  drawScene(ctx, w, h, number, tMs);
}
