// Drawing for the F1 app. Every function paints a full frame onto a 2D context.
// Designed for 64x16 panels, with a usable fallback for 32x32.
import { drawText, drawTextRight, drawTextCentered, textWidth, marqueeOffset, FONT_HEIGHT } from './pixelFont.js';
import { formatCountdown, formatGap, tyreColor, litLights } from './f1.js';

const PODIUM = ['#ffd700', '#d0d0d0', '#cd7f32'];

function clear(ctx, w, h) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
}

/** A 2x2-square chequered flag that waves (columns bob up and down). */
export function drawChequered(ctx, x, y, w, h, tick, square = 2) {
  for (let cx = 0; cx < w; cx += square) {
    const bob = Math.round(Math.sin((cx / square + tick / 2) / 1.5));
    for (let cy = 0; cy < h; cy += square) {
      const black = ((cx + cy) / square) % 2 === 0;
      ctx.fillStyle = black ? '#202020' : '#ffffff';
      const py = y + cy + bob;
      if (py >= y && py + square <= y + h + 1) ctx.fillRect(x + cx, py, square, square);
    }
  }
}

/** Text clipped to a box, scrolling when it does not fit. */
function marquee(ctx, text, x, y, boxW, color, tick, scale = 1) {
  const w = textWidth(text, scale);
  const off = marqueeOffset(w, boxW, tick);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, boxW, FONT_HEIGHT * scale);
  ctx.clip();
  drawText(ctx, text, x + off, y, color, scale);
  if (off !== 0) drawText(ctx, text, x + off + w + 8, y, color, scale);
  ctx.restore();
}

/**
 * Countdown to the race: name on top, big HH:MM:SS below, colons blinking.
 * @param {{title: string, msLeft: number, tick: number}} p
 */
export function drawCountdown(ctx, w, h, { title, msLeft, tick }) {
  clear(ctx, w, h);
  const { days, clock, totalSeconds } = formatCountdown(msLeft);
  const wide = w >= 2 * h;
  const urgent = days === 0 && totalSeconds <= 60;
  const color = urgent ? (tick % 4 < 2 ? '#ff3000' : '#ff9000') : '#ffffff';
  const blink = Math.floor(msLeft / 500) % 2 === 0; // colons on for half of every second

  if (wide) {
    const right = days > 0 ? `${days}D` : null;
    const rightW = right ? textWidth(right) : 7;
    marquee(ctx, title, 0, 0, w - rightW - 3, '#ff1e1e', tick);
    if (right) drawTextRight(ctx, right, w, 0, '#ffd000');
    else drawChequered(ctx, w - 6, 0, 6, 5, tick, 1);
    const scale = 2;
    const x = Math.round((w - textWidth(clock, scale)) / 2);
    drawText(ctx, clock, x, h - FONT_HEIGHT * scale, color, scale);
    if (!blink) { // hide colons by painting over them
      ctx.fillStyle = '#000';
      let cx = x;
      for (const ch of clock) {
        const cw = textWidth(ch, scale);
        if (ch === ':') ctx.fillRect(cx, h - FONT_HEIGHT * scale, cw, FONT_HEIGHT * scale);
        cx += cw + scale;
      }
    }
  } else {
    marquee(ctx, title, 0, 0, w, '#ff1e1e', tick);
    drawTextCentered(ctx, clock, w / 2, 10, color);
    if (days > 0) drawTextCentered(ctx, `${days} DAYS`, w / 2, 18, '#ffd000');
    drawChequered(ctx, 0, h - 6, w, 6, tick, 2);
  }
}

/**
 * The five F1 start lights. They light one per second from T-5 and all go out at T-0.
 * @param {{secondsLeft: number}} p
 */
export function drawStartLights(ctx, w, h, { secondsLeft }) {
  clear(ctx, w, h);
  const lit = litLights(secondsLeft);
  // Five units filling the width; lamps as big as the unit allows, stacked up to 4 high.
  const gap = w >= 64 ? 2 : 1;
  const unitW = Math.floor((w - 4 * gap) / 5);
  const left = Math.floor((w - (unitW * 5 + gap * 4)) / 2);
  const lamp = Math.min(unitW, Math.floor((h - 1) / 2));
  const rows = Math.min(4, Math.floor(h / (lamp + 1)));
  const stackH = rows * (lamp + 1) - 1;
  const top = Math.floor((h - stackH) / 2);
  for (let i = 0; i < 5; i++) {
    const x = left + i * (unitW + gap);
    ctx.fillStyle = '#1a1a1a';
    ctx.fillRect(x, Math.max(0, top - 1), unitW, Math.min(h, stackH + 2));
    const lx = x + Math.floor((unitW - lamp) / 2);
    ctx.fillStyle = i < lit ? '#ff0000' : '#3a0000';
    for (let row = 0; row < rows; row++) {
      const ly = top + row * (lamp + 1);
      ctx.fillRect(lx + 1, ly, lamp - 2, lamp);  // rounded lamp: a plus of two rects
      ctx.fillRect(lx, ly + 1, lamp, lamp - 2);
    }
  }
}

/** "LIGHTS OUT AND AWAY WE GO!" scrolling in big green letters. */
export function drawLightsOut(ctx, w, h, { tick }) {
  clear(ctx, w, h);
  const scale = h >= 16 ? 2 : 1;
  const text = 'LIGHTS OUT AND AWAY WE GO!';
  const tw = textWidth(text, scale);
  const x = w - ((tick * 3) % (tw + w));
  drawText(ctx, text, x, Math.floor((h - FONT_HEIGHT * scale) / 2), tick % 6 < 3 ? '#00ff50' : '#80ff80', scale);
}

/**
 * Remembers previous gaps and positions to colour trends and flash overtakes.
 */
export class RaceRenderer {
  constructor({ flashMs = 2000 } = {}) {
    this.flashMs = flashMs;
    this.prevGap = new Map();   // driver → last numeric gap
    this.trend = new Map();     // driver → -1 closing, +1 dropping back, 0 steady
    this.prevAt = new Map();    // position → driver number
    this.flashUntil = new Map(); // driver → ms timestamp
  }

  /** Update gap trends and overtake flashes from a new set of rows. */
  update(rows, nowMs) {
    for (const r of rows) {
      const g = typeof r.gap === 'number' ? r.gap : null;
      const prev = this.prevGap.get(r.number);
      if (g != null && prev != null && Math.abs(g - prev) >= 0.05) this.trend.set(r.number, g < prev ? -1 : 1);
      if (g != null) this.prevGap.set(r.number, g);
      const before = this.prevAt.get(r.position);
      if (before != null && before !== r.number) {
        // someone new at this position: flash them if they gained it
        const theirOld = [...this.prevAt].find(([, n]) => n === r.number)?.[0];
        if (theirOld == null || theirOld > r.position) this.flashUntil.set(r.number, nowMs + this.flashMs);
      }
    }
    this.prevAt = new Map(rows.map((r) => [r.position, r.number]));
  }

  /**
   * Top three, one row each: team bar, position, acronym, tyre, and the leader's lap
   * or the gap to the leader (green = closing in, red = dropping back).
   * @param {{rows: object[], status: string, leaderLap: number, tick: number, nowMs: number}} p
   */
  draw(ctx, w, h, { rows, status, leaderLap, tick, nowMs }) {
    clear(ctx, w, h);
    const wide = w >= 2 * h;
    // Wide: 5-px rows with the blank line at the bottom, since some panels drop the last row.
    const ys = wide ? [0, 5, 10] : [0, 11, 22];
    rows.slice(0, 3).forEach((r, i) => {
      const y = ys[i];
      const flashing = (this.flashUntil.get(r.number) ?? 0) > nowMs;
      if (flashing && tick % 2 === 0) {
        ctx.fillStyle = '#404040';
        ctx.fillRect(0, y, w, FONT_HEIGHT);
      }
      ctx.fillStyle = r.color;
      ctx.fillRect(0, y, 2, FONT_HEIGHT);
      drawText(ctx, String(r.position), 3, y, PODIUM[i] ?? '#fff');
      drawText(ctx, r.acronym, 8, y, flashing ? '#ffff00' : '#ffffff');
      if (r.compound) {
        ctx.fillStyle = tyreColor(r.compound);
        ctx.fillRect(21, y + 2, 3, 1);
        ctx.fillRect(22, y + 1, 1, 3);
      }
      const ry = wide ? y : y + 5; // 32x32: lap/gap directly under the name so the last one fits
      if (i === 0) {
        const label = status === 'SC' || status === 'VSC' || status === 'RED' ? status : null;
        if (label && tick % 4 < 3) drawText(ctx, label, 25, y, status === 'RED' ? '#ff0000' : '#ffd000');
        drawTextRight(ctx, leaderLap > 0 ? `LAP ${leaderLap}` : 'GRID', w, ry, '#00d0ff');
      } else {
        const t = this.trend.get(r.number) ?? 0;
        drawTextRight(ctx, formatGap(r.gap), w, ry, t < 0 ? '#40ff60' : t > 0 ? '#ff5050' : '#ffffff');
      }
    });
    if (rows.length === 0) {
      drawTextCentered(ctx, 'WAITING', w / 2, 2, '#888');
      drawTextCentered(ctx, 'FOR DATA', w / 2, 9, '#888');
    }
  }
}

/** Chequered flag waving next to the winner, with P2 and P3 small. */
export function drawFinish(ctx, w, h, { rows, tick }) {
  clear(ctx, w, h);
  const flagW = h >= 16 && w >= 2 * h ? 16 : w;
  drawChequered(ctx, 0, 0, flagW, w >= 2 * h ? h : 8, tick, 2);
  const winner = rows[0];
  if (!winner) return;
  if (w >= 2 * h) {
    const x = flagW + 3;
    drawText(ctx, 'WINNER', x, 0, tick % 4 < 2 ? '#ffd700' : '#fff3a0');
    drawText(ctx, winner.acronym, x, 6, winner.color, 2);
    if (rows[1]) drawTextRight(ctx, rows[1].acronym, w, 6, PODIUM[1]);
    if (rows[2]) drawTextRight(ctx, rows[2].acronym, w, 11, PODIUM[2]);
  } else {
    drawTextCentered(ctx, 'WINNER', w / 2, 11, '#ffd700');
    drawTextCentered(ctx, winner.acronym, w / 2, 18, winner.color, 2);
  }
}
