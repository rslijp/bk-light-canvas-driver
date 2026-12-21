import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCsv, parseRaffle, shuffle, Raffle, DRAW_MS, GUARD_MS } from '../examples/lib/raffle.js';
import { pictureFor, PALETTE, ART_SIZE } from '../examples/lib/raffleArt.js';
import {
  plain, wrapText, rollingNumber, drawTitle, drawDraw, drawHints, drawName, drawEnd, drawGallery,
} from '../examples/lib/raffleRender.js';
import { createCanvas } from '@napi-rs/canvas';

test('parseCsv: quotes, separators, BOM, CRLF and blank lines', () => {
  const cells = (t) => parseCsv(t).map((r) => r.cells);
  assert.deepEqual(cells('1,"a, b","say ""hi"""\r\n\r\n2,c,d'), [['1', 'a, b', 'say "hi"'], ['2', 'c', 'd']]);
  assert.deepEqual(cells('\uFEFF1;a,b;c\n'), [['1', 'a,b', 'c']]);
  assert.deepEqual(cells('1\ta b\tc'), [['1', 'a b', 'c']]);
  assert.equal(parseCsv('1,a,b\n\n2,c,d')[1].line, 3);
  assert.throws(() => parseCsv('1,"a,b'), /never closed/);
});

test('parseRaffle: hints in one column or several, header optional', () => {
  const want = [{ number: 7, hints: ['red', 'fast', 'loud'], name: 'Jan de Vries' }];
  assert.deepEqual(parseRaffle('number,hints,name\n7,red fast loud,Jan de Vries'), want);
  assert.deepEqual(parseRaffle('7,red,fast,loud,Jan de Vries'), want);
  assert.deepEqual(parseRaffle('Nummer;Hints;Naam\n7;red, fast, loud;Jan de Vries\n'), want);
  assert.deepEqual(parseRaffle('7,tall,,,Bo'), [{ number: 7, hints: ['tall'], name: 'Bo' }]);
});

test('parseRaffle reports every problem with its line number', () => {
  assert.throws(() => parseRaffle('number,hints,name\n0,a,B\n5,a b c d,C\n5,a,D\n6,,E\n8,a,\n9,x'), (e) => {
    assert.deepEqual(e.message.split('\n'), [
      'line 2: "0" is not a number from 1 to 99',
      'line 3: has 4 hints, the maximum is 3',
      'line 4: number 5 is already used on line 3',
      'line 5: has no hints',
      'line 6: has no name',
      'line 7: needs a number, hints and a name',
    ]);
    return true;
  });
  assert.throws(() => parseRaffle('number,hints,name\n'), /no entries/);
});

test('the sample CSV is valid', () => {
  assert.equal(parseRaffle(readFileSync(new URL('../examples/data/raffle-sample.csv', import.meta.url), 'utf8')).length, 5);
});

test('shuffle keeps every entry and leaves the input alone', () => {
  const input = [1, 2, 3, 4, 5];
  const out = shuffle(input, () => 0);
  assert.notDeepEqual(out, input);
  assert.deepEqual([...out].sort(), [1, 2, 3, 4, 5]);
  assert.deepEqual(input, [1, 2, 3, 4, 5]);
});

test('Raffle: Enter steps number, hints, name, and ignores early presses', () => {
  const r = new Raffle([{ number: 1 }, { number: 2 }], 0);
  assert.equal(r.next(GUARD_MS - 1), false);
  let t = GUARD_MS;
  assert.equal(r.next(t), true);
  assert.deepEqual([r.phase, r.entry.number], ['draw', 1]);
  assert.equal(r.next(t + DRAW_MS - 1), false, 'cannot skip the draw');
  const seen = [];
  while (r.phase !== 'end') {
    t += DRAW_MS;
    r.next(t);
    seen.push(r.phase + (r.entry?.number ?? ''));
    assert.equal(r.next(t + 10), false, 'double press is ignored');
  }
  assert.deepEqual(seen, ['hints1', 'name1', 'draw2', 'hints2', 'name2', 'end']);
  assert.equal(r.next(t + 1e6), false);
});

// ---- pictures and screens ----

test('there are 99 different pictures of at most 12x12 in known colours', () => {
  const art = new Set();
  const titles = new Set();
  for (let n = 1; n <= 99; n++) {
    const p = pictureFor(n);
    assert.ok(p.width <= ART_SIZE && p.height <= ART_SIZE, `${n} is ${p.width}x${p.height}`);
    assert.ok(p.title && p.why);
    for (const c of p.rows.join('')) assert.ok(c === '.' || PALETTE[c], `${n} uses unknown colour ${c}`);
    art.add(p.rows.join('\n'));
    titles.add(p.title);
  }
  assert.equal(art.size, 99);
  assert.equal(titles.size, 99);
  assert.throws(() => pictureFor(0), RangeError);
  assert.throws(() => pictureFor(100), RangeError);
});

test('the draw rolls through decoys and only lands on the number at the end', () => {
  for (let n = 1; n <= 99; n++) {
    for (let t = 0; t < DRAW_MS; t += 50) {
      const shown = rollingNumber(n, t);
      assert.ok(shown >= 1 && shown <= 99 && shown !== n, `${n} at ${t} showed ${shown}`);
    }
    assert.equal(rollingNumber(n, DRAW_MS), n);
  }
});

test('plain strips accents the pixel font does not have', () => {
  assert.equal(plain('Zoë Müller-Łukasz Søren’s'), "Zoe Muller-Lukasz Soren's");
});

test('wrapText wraps to the box or gives up', () => {
  assert.deepEqual(wrapText('Jan de Vries', 31, 18, 1), ['Jan de', 'Vries']);
  assert.equal(wrapText('Jan de Vries', 31, 10, 1), null);
  assert.equal(wrapText('Christopher', 31, 32, 1), null);
});

test('every screen draws at both panel sizes, at any time', () => {
  const entry = { number: 42, hints: ['deep', 'thinker', 'extraordinary'], name: 'Zoë van den Berg' };
  for (const [w, h] of [[32, 32], [64, 16]]) {
    for (let t = 0; t < 9000; t += 370) {
      for (const draw of [
        (c) => drawTitle(c, w, h, t), (c) => drawDraw(c, w, h, 42, t), (c) => drawHints(c, w, h, entry, t),
        (c) => drawName(c, w, h, entry.name, t), (c) => drawEnd(c, w, h, t), (c) => drawGallery(c, w, h, 1 + (t % 99), t),
      ]) {
        const canvas = createCanvas(w, h);
        draw(canvas.getContext('2d'));
        const { data } = canvas.getContext('2d').getImageData(0, 0, w, h);
        assert.ok(data.some((v, i) => i % 4 !== 3 && v > 0), `blank ${w}x${h} at ${t}: ${draw}`);
      }
    }
  }
});
