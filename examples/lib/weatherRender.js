// Drawing for the weather example: animated 16x16 icons and full-frame layouts for
// 64x16 and 32x32 panels (anything else falls back to the closest of the two).
import { drawText, drawTextRight, textWidth, marqueeOffset, FONT_HEIGHT } from './pixelFont.js';
import { weatherKind, compass, tempColor, formatTemp } from './weather.js';

const SUN = '#ffd000';
const MOON = '#fff2b0';
const CLOUD = '#c8d0d8';
const DARK_CLOUD = '#707880';
const RAIN = '#3090ff';
const SNOW = '#ffffff';
const BOLT = '#fff060';

function px(ctx, x, y, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, 1, 1);
}

function disc(ctx, cx, cy, r, color) {
  ctx.fillStyle = color;
  for (let y = -r; y <= r; y++) {
    for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r + r * 0.6) ctx.fillRect(cx + x, cy + y, 1, 1);
  }
}

function sun(ctx, cx, cy, r, tick) {
  disc(ctx, cx, cy, r, SUN);
  // eight rays, the diagonal and straight ones taking turns to stretch
  const long = Math.floor(tick / 4) % 2;
  const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
  dirs.forEach(([dx, dy], i) => {
    const diag = i >= 4;
    const len = (diag ? 1 : 2) + ((diag ? 1 : 0) === long ? 1 : 0);
    const start = r + (diag ? 1 : 2);
    for (let k = 0; k < len; k++) px(ctx, cx + dx * (start + k), cy + dy * (start + k), SUN);
  });
}

function moon(ctx, cx, cy, r, tick) {
  disc(ctx, cx, cy, r, MOON);
  disc(ctx, cx + 2, cy - 1, r - 1, '#000');
  const stars = [[2, 2], [13, 4], [12, 12], [4, 13]];
  stars.forEach(([x, y], i) => {
    if ((Math.floor(tick / 3) + i) % 4 !== 0) px(ctx, x, y, i % 2 ? '#8080ff' : '#ffffff');
  });
}

function cloud(ctx, x, y, color) {
  // 14x7 cloud with its top-left at (x, y)
  disc(ctx, x + 4, y + 3, 3, color);
  disc(ctx, x + 9, y + 2, 2, color);
  disc(ctx, x + 9, y + 3, 3, color);
  ctx.fillStyle = color;
  ctx.fillRect(x + 1, y + 4, 13, 3);
}

/**
 * Animated 16x16 weather icon at (x, y).
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} code WMO weather code
 * @param {number} x
 * @param {number} y
 * @param {number} tick frame counter
 * @param {boolean} [isDay=true]
 */
export function drawIcon(ctx, code, x, y, tick, isDay = true) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, 16, 16);
  ctx.clip();
  ctx.translate(x, y);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, 16, 16);
  const kind = weatherKind(code);
  const drift = Math.round(Math.sin(tick / 10)); // clouds bob left/right by a pixel
  switch (kind) {
    case 'clear':
      if (isDay) sun(ctx, 8, 8, 3, tick);
      else moon(ctx, 7, 8, 5, tick);
      break;
    case 'partly':
      if (isDay) sun(ctx, 5, 5, 2, tick);
      else moon(ctx, 5, 5, 4, tick);
      cloud(ctx, 1 + drift, 8, CLOUD);
      break;
    case 'cloudy':
      cloud(ctx, 3 - drift, 2, DARK_CLOUD);
      cloud(ctx, 0 + drift, 7, CLOUD);
      break;
    case 'fog':
      for (let i = 0; i < 5; i++) {
        const shift = ((tick >> 1) + i * 3) % 6;
        ctx.fillStyle = i % 2 ? '#a0a0a0' : '#707070';
        ctx.fillRect(shift - 3, 2 + i * 3, 14, 1);
      }
      break;
    case 'drizzle':
    case 'rain':
    case 'thunder': {
      cloud(ctx, 1 + drift, 0, kind === 'thunder' ? DARK_CLOUD : CLOUD);
      const cols = kind === 'drizzle' ? [3, 8, 12] : [2, 5, 8, 11, 14];
      cols.forEach((cx, i) => {
        const yy = 8 + ((tick + i * 3) % 8);
        px(ctx, cx - ((yy - 8) >> 2), yy, RAIN);
        if (kind !== 'drizzle') px(ctx, cx - ((yy - 8) >> 2), yy - 1, RAIN);
      });
      if (kind === 'thunder' && tick % 16 < 3) {
        ctx.fillStyle = BOLT;
        for (const [bx, by, w] of [[8, 7, 2], [7, 8, 2], [6, 9, 4], [8, 10, 2], [7, 11, 2], [6, 12, 2], [6, 13, 1]]) {
          ctx.fillRect(bx, by, w, 1);
        }
      }
      break;
    }
    case 'snow': {
      cloud(ctx, 1 + drift, 0, CLOUD);
      [2, 6, 10, 13].forEach((cx, i) => {
        const yy = 8 + ((Math.floor(tick / 2) + i * 2) % 8);
        const sway = Math.round(Math.sin((tick + i * 5) / 4));
        px(ctx, cx + sway, yy, SNOW);
      });
      break;
    }
    default:
      cloud(ctx, 1, 5, CLOUD);
  }
  ctx.restore();
}

/** Text clipped to a box, scrolling when it does not fit. */
function marquee(ctx, text, x, y, boxW, color, tick) {
  const w = textWidth(text);
  const off = marqueeOffset(w, boxW, tick);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, boxW, FONT_HEIGHT);
  ctx.clip();
  drawText(ctx, text, x + off, y, color);
  if (off !== 0) drawText(ctx, text, x + off + w + 8, y, color);
  ctx.restore();
}

/** Bars for the chance of rain over the next hours (one bar per hour). */
function rainBars(ctx, x, y, w, h, chances) {
  const n = Math.min(chances.length, Math.floor((w + 1) / 2));
  for (let i = 0; i < n; i++) {
    const p = chances[i];
    const bh = p > 0 ? Math.max(1, Math.round((p / 100) * h)) : 0;
    ctx.fillStyle = '#101820';
    ctx.fillRect(x + i * 2, y, 1, h);
    if (bh) {
      ctx.fillStyle = p >= 60 ? '#3090ff' : p >= 30 ? '#2060c0' : '#204070';
      ctx.fillRect(x + i * 2, y + h - bh, 1, bh);
    }
  }
}

/** Local "HH:MM" at the forecast location. */
function localClock(nowMs, utcOffsetSeconds) {
  const d = new Date(nowMs + utcOffsetSeconds * 1000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/**
 * The rotating info line: place, high/low, wind, rain chance, local time.
 * @returns {{text: string, color: string}[]}
 */
export function infoPages(place, wx, nowMs) {
  const pages = [{ text: place.toUpperCase(), color: '#ffffff' }];
  if (wx.hi != null && wx.lo != null) {
    pages.push({ text: `${formatTemp(wx.lo)}/${formatTemp(wx.hi)}`, color: '#ffb060' });
  }
  pages.push({ text: `${compass(wx.windDir)} ${Math.round(wx.wind)}`, color: '#a0e0ff' });
  const nextRain = Math.max(0, ...wx.rainChance.slice(0, 3));
  pages.push({ text: `RAIN ${nextRain}%`, color: '#3090ff' });
  pages.push({ text: localClock(nowMs, wx.utcOffsetSeconds), color: '#ffffff' });
  return pages;
}

/**
 * Which info page shows at `tick`. Each page stays ~4 s (32 frames at 8 fps), or long
 * enough to scroll through once when it does not fit `boxW`.
 */
export function currentPage(pages, tick, boxW, minTicks = 32) {
  const lengths = pages.map((p) => {
    const w = textWidth(p.text);
    return w <= boxW ? minTicks : Math.max(minTicks, w + 8 + 8);
  });
  let t = tick % lengths.reduce((a, b) => a + b, 0);
  for (let i = 0; i < pages.length; i++) {
    if (t < lengths[i]) return { page: pages[i], pageTick: t, index: i };
    t -= lengths[i];
  }
  return { page: pages[0], pageTick: 0, index: 0 };
}

/** Celsius for colouring, whatever unit the data is in. */
function asCelsius(t, units) {
  return units === 'imperial' ? ((t - 32) * 5) / 9 : t;
}

/**
 * One full frame of the weather screen.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 * @param {{place: string, wx: object|null, tick: number, nowMs: number, units?: string, error?: string}} p
 */
export function drawWeather(ctx, w, h, { place, wx, tick, nowMs, units = 'metric', error }) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  const wide = w >= 2 * h;
  if (!wx) {
    drawText(ctx, error ? 'NO DATA' : 'LOADING', 1, 1, error ? '#ff5050' : '#888');
    marquee(ctx, place.toUpperCase(), 1, wide ? 9 : 9, w - 2, '#888', tick);
    return;
  }
  const temp = formatTemp(wx.temp);
  const color = tempColor(asCelsius(wx.temp, units));
  const { page, pageTick } = currentPage(infoPages(place, wx, nowMs), tick, wide ? w - 18 : w);

  if (wide) {
    // 64x16: icon | big temperature | feels-like over the info line, rain bars on the right
    drawIcon(ctx, wx.code, 0, 0, tick, wx.isDay);
    const barsW = w >= 64 ? 17 : 0; // 9 hours of rain chance
    const scale = textWidth(temp, 2) <= w - 18 - barsW - 1 ? 2 : 1;
    drawText(ctx, temp, 18, 0, color, scale);
    if (barsW) rainBars(ctx, w - barsW, 0, barsW, 9, wx.rainChance);
    marquee(ctx, page.text, 18, h - FONT_HEIGHT, w - 18, page.color, pageTick);
  } else {
    // 32x32: info line on top, icon + temperature, rain bars along the bottom
    marquee(ctx, page.text, 0, 0, w, page.color, pageTick);
    drawIcon(ctx, wx.code, 0, 7, tick, wx.isDay);
    const scale = textWidth(temp, 2) <= w - 17 ? 2 : 1;
    drawTextRight(ctx, temp, w, 8, color, scale);
    const feels = `~${formatTemp(wx.feels)}`;
    if (textWidth(feels) <= w - 17) drawTextRight(ctx, feels, w, 19, '#909090');
    rainBars(ctx, 0, h - 6, w, 6, wx.rainChance);
  }
}
