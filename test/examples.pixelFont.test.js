import test from 'node:test';
import assert from 'node:assert/strict';
import { textWidth, drawText, drawTextRight, marqueeOffset, FONT_HEIGHT } from '../examples/lib/pixelFont.js';

/** Minimal ctx that records lit pixels. */
function recorder() {
  const lit = new Map();
  return {
    lit,
    fillStyle: '',
    fillRect(x, y, w, h) {
      for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) lit.set(`${x + i},${y + j}`, this.fillStyle);
    },
  };
}

test('textWidth: 3 px glyphs, 1 px spacing, narrow punctuation', () => {
  assert.equal(textWidth(''), 0);
  assert.equal(textWidth('8'), 3);
  assert.equal(textWidth('88'), 7);
  assert.equal(textWidth('12:34'), 3 + 1 + 3 + 1 + 1 + 1 + 3 + 1 + 3);
  assert.equal(textWidth('88', 2), 14);
});

test('drawText lights the right pixels for "1"', () => {
  const ctx = recorder();
  const end = drawText(ctx, '1', 10, 2, '#fff');
  assert.equal(end, 13);
  assert.ok(ctx.lit.has('11,2'));   // top of the stem
  assert.ok(ctx.lit.has('10,3'));   // flag
  assert.ok(!ctx.lit.has('10,2'));
  for (let x = 10; x < 13; x++) assert.ok(ctx.lit.has(`${x},${2 + FONT_HEIGHT - 1}`)); // base
  assert.equal(ctx.lit.get('11,2'), '#fff');
});

test('drawText is case-insensitive and draws unknown chars as ?', () => {
  const a = recorder(); drawText(a, 'ab', 0, 0, '#f00');
  const b = recorder(); drawText(b, 'AB', 0, 0, '#f00');
  assert.deepEqual([...a.lit.keys()].sort(), [...b.lit.keys()].sort());
  const q = recorder(); drawText(q, '?', 0, 0, '#f00');
  const u = recorder(); drawText(u, '@', 0, 0, '#f00');
  assert.deepEqual([...u.lit.keys()].sort(), [...q.lit.keys()].sort());
});

test('scale multiplies pixels', () => {
  const ctx = recorder();
  drawText(ctx, '.', 0, 0, '#fff', 2);
  assert.deepEqual([...ctx.lit.keys()].sort(), ['0,8', '0,9', '1,8', '1,9']);
});

test('drawTextRight ends exactly at the right edge', () => {
  const ctx = recorder();
  drawTextRight(ctx, '7', 64, 0, '#fff');
  assert.ok(ctx.lit.has('63,0'));
  assert.ok(![...ctx.lit.keys()].some((k) => Number(k.split(',')[0]) >= 64));
});

test('marqueeOffset scrolls only when the text is too wide', () => {
  assert.equal(marqueeOffset(20, 30, 99), 0);
  assert.equal(marqueeOffset(40, 30, 0), -0);
  assert.equal(marqueeOffset(40, 30, 5), -5);
  assert.equal(marqueeOffset(40, 30, 48, 8), -0); // wraps after text + gap
});
