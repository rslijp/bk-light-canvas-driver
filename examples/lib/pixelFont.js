// A crisp 3x5 bitmap font for tiny LED panels. Canvas text antialiases into mush
// at 5 px; these glyphs map 1:1 onto LEDs. Optional integer `scale` for big digits.

const GLYPHS = {
  0: ['###', '#.#', '#.#', '#.#', '###'],
  1: ['.#.', '##.', '.#.', '.#.', '###'],
  2: ['###', '..#', '###', '#..', '###'],
  3: ['###', '..#', '.##', '..#', '###'],
  4: ['#.#', '#.#', '###', '..#', '..#'],
  5: ['###', '#..', '###', '..#', '###'],
  6: ['###', '#..', '###', '#.#', '###'],
  7: ['###', '..#', '..#', '..#', '..#'],
  8: ['###', '#.#', '###', '#.#', '###'],
  9: ['###', '#.#', '###', '..#', '###'],
  A: ['.#.', '#.#', '###', '#.#', '#.#'],
  B: ['##.', '#.#', '##.', '#.#', '##.'],
  C: ['.##', '#..', '#..', '#..', '.##'],
  D: ['##.', '#.#', '#.#', '#.#', '##.'],
  E: ['###', '#..', '##.', '#..', '###'],
  F: ['###', '#..', '##.', '#..', '#..'],
  G: ['.##', '#..', '#.#', '#.#', '.##'],
  H: ['#.#', '#.#', '###', '#.#', '#.#'],
  I: ['###', '.#.', '.#.', '.#.', '###'],
  J: ['..#', '..#', '..#', '#.#', '.#.'],
  K: ['#.#', '#.#', '##.', '#.#', '#.#'],
  L: ['#..', '#..', '#..', '#..', '###'],
  M: ['#.#', '###', '###', '#.#', '#.#'],
  N: ['##.', '#.#', '#.#', '#.#', '#.#'],
  O: ['.#.', '#.#', '#.#', '#.#', '.#.'],
  P: ['##.', '#.#', '##.', '#..', '#..'],
  Q: ['###', '#.#', '#.#', '##.', '.##'],
  R: ['##.', '#.#', '##.', '#.#', '#.#'],
  S: ['.##', '#..', '.#.', '..#', '##.'],
  T: ['###', '.#.', '.#.', '.#.', '.#.'],
  U: ['#.#', '#.#', '#.#', '#.#', '###'],
  V: ['#.#', '#.#', '#.#', '#.#', '.#.'],
  W: ['#.#', '#.#', '###', '###', '#.#'],
  X: ['#.#', '#.#', '.#.', '#.#', '#.#'],
  Y: ['#.#', '#.#', '.#.', '.#.', '.#.'],
  Z: ['###', '..#', '.#.', '#..', '###'],
  ' ': ['..', '..', '..', '..', '..'],
  ':': ['.', '#', '.', '#', '.'],
  '.': ['.', '.', '.', '.', '#'],
  ',': ['.', '.', '.', '#', '#'],
  '!': ['#', '#', '#', '.', '#'],
  "'": ['#', '#', '.', '.', '.'],
  '"': ['#.#', '#.#', '...', '...', '...'],
  '&': ['.#.', '#.#', '.#.', '#.#', '.##'],
  '+': ['...', '.#.', '###', '.#.', '...'],
  '-': ['...', '...', '###', '...', '...'],
  '/': ['..#', '..#', '.#.', '#..', '#..'],
  '%': ['#.#', '..#', '.#.', '#..', '#.#'],
  '?': ['##.', '..#', '.#.', '...', '.#.'],
  '>': ['#..', '.#.', '..#', '.#.', '#..'],
  '<': ['..#', '.#.', '#..', '.#.', '..#'],
  '(': ['.#', '#.', '#.', '#.', '.#'],
  ')': ['#.', '.#', '.#', '.#', '#.'],
  '°': ['##', '##', '..', '..', '..'],
  '~': ['....', '.#.#', '#.#.', '....', '....'],
};

const UNKNOWN = GLYPHS['?'];

/** Glyph height in pixels at scale 1. */
export const FONT_HEIGHT = 5;

function glyph(ch) {
  return GLYPHS[ch] ?? GLYPHS[ch.toUpperCase()] ?? UNKNOWN;
}

/**
 * Width in pixels of `text` (1 px letter spacing, scaled).
 * @param {string} text
 * @param {number} [scale=1]
 */
export function textWidth(text, scale = 1) {
  const chars = [...String(text)];
  if (chars.length === 0) return 0;
  const w = chars.reduce((sum, ch) => sum + glyph(ch)[0].length, 0) + (chars.length - 1);
  return w * scale;
}

/**
 * Draw `text` with its top-left corner at (x, y). Returns the x after the text.
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} x
 * @param {number} y
 * @param {string} color CSS colour
 * @param {number} [scale=1] integer pixel scale
 */
export function drawText(ctx, text, x, y, color, scale = 1) {
  ctx.fillStyle = color;
  let cx = Math.round(x);
  for (const ch of String(text)) {
    const rows = glyph(ch);
    rows.forEach((row, ry) => {
      for (let rx = 0; rx < row.length; rx++) {
        if (row[rx] === '#') ctx.fillRect(cx + rx * scale, y + ry * scale, scale, scale);
      }
    });
    cx += (rows[0].length + 1) * scale;
  }
  return cx - scale;
}

/** Draw text so that it ends at `right` (exclusive). */
export function drawTextRight(ctx, text, right, y, color, scale = 1) {
  return drawText(ctx, text, right - textWidth(text, scale), y, color, scale);
}

/** Draw text centred horizontally on `cx`. */
export function drawTextCentered(ctx, text, cx, y, color, scale = 1) {
  return drawText(ctx, text, Math.round(cx - textWidth(text, scale) / 2), y, color, scale);
}

/**
 * Marquee offset for scrolling `text` through a window `boxWidth` wide.
 * Returns 0 (no scroll) when it fits.
 * @param {number} textW width of the text in px
 * @param {number} boxWidth
 * @param {number} tick monotonically increasing frame counter
 * @param {number} [gap=8] blank px between repeats
 */
export function marqueeOffset(textW, boxWidth, tick, gap = 8) {
  if (textW <= boxWidth) return 0;
  return -(tick % (textW + gap));
}
