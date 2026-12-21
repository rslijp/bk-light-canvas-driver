// Raffle data and round logic: reads the CSV, checks it, and steps through the rounds.
// No drawing and no I/O here, so all of it is unit tested.

export const MAX_HINTS = 3;

/**
 * Split CSV text into rows of trimmed cells. Handles quoted cells, doubled quotes, CRLF, a BOM,
 * and `;` or tab as separator (Excel writes `;` in many European locales).
 * @param {string} text
 * @returns {{line: number, cells: string[]}[]} non-empty rows with their 1-based line number
 */
export function parseCsv(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const firstLine = src.split(/\r?\n/).find((l) => l.trim()) ?? '';
  const unquoted = firstLine.replace(/"[^"]*"/g, '');
  const sep = [';', '\t', ','].find((s) => unquoted.includes(s)) ?? ',';
  const rows = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let startLine = 1;
  const endRow = () => {
    cells.push(cell.trim());
    if (cells.some((c) => c !== '')) rows.push({ line: startLine, cells });
    cells = [];
    cell = '';
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\n') line++;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (ch === '"' && cell.trim() === '') {
      cell = '';
      quoted = true;
    } else if (ch === sep) {
      cells.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      endRow();
      startLine = line;
    } else if (ch !== '\r') cell += ch;
  }
  if (quoted) throw new Error(`the quote opened in the row at line ${startLine} is never closed`);
  endRow();
  return rows;
}

/**
 * Read raffle entries: first column the number (1-99), last column the name, and the hints in
 * between, either in one column ("red fast loud") or in one column per hint. A first row that does
 * not start with a number is a header. Every problem is reported at once, with its line number.
 * @param {string} text
 * @returns {{number: number, hints: string[], name: string}[]}
 */
export function parseRaffle(text) {
  const rows = parseCsv(text);
  if (rows.length && !/^\d+$/.test(rows[0].cells[0])) rows.shift();
  const problems = [];
  const seen = new Map();
  const entries = [];
  for (const { line, cells } of rows) {
    const bad = (msg) => problems.push(`line ${line}: ${msg}`);
    if (cells.length < 3) {
      bad('needs a number, hints and a name');
      continue;
    }
    const number = /^\d+$/.test(cells[0]) ? Number(cells[0]) : NaN;
    const name = cells.at(-1);
    const middle = cells.slice(1, -1).filter(Boolean);
    const hints = middle.length === 1 ? middle[0].split(/[\s,;|/]+/).filter(Boolean) : middle;
    if (!(number >= 1 && number <= 99)) bad(`"${cells[0]}" is not a number from 1 to 99`);
    else if (seen.has(number)) bad(`number ${number} is already used on line ${seen.get(number)}`);
    else seen.set(number, line);
    if (hints.length === 0) bad('has no hints');
    if (hints.length > MAX_HINTS) bad(`has ${hints.length} hints, the maximum is ${MAX_HINTS}`);
    if (!name) bad('has no name');
    entries.push({ number, hints, name });
  }
  if (problems.length) throw new Error(problems.join('\n'));
  if (!entries.length) throw new Error('no entries found');
  return entries;
}

/** A shuffled copy (Fisher-Yates). `random` returns [0, 1). */
export function shuffle(list, random = Math.random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** How long the draw animation runs before the picture lands. */
export const DRAW_MS = 4000;
/** Enter is ignored this long after a step, so a double press cannot give the name away. */
export const GUARD_MS = 600;

/**
 * Steps through the raffle: title → (draw → hints → name) per entry → end.
 * `next()` is what Enter does.
 */
export class Raffle {
  constructor(entries, nowMs = 0) {
    this.entries = entries;
    this.index = -1;
    this.phase = 'title';
    this.since = nowMs;
  }

  /** The entry being drawn, or undefined on the title and end screens. */
  get entry() {
    return this.phase === 'title' || this.phase === 'end' ? undefined : this.entries[this.index];
  }

  /** Move on. Returns false when it is too early (draw still running, or a double press). */
  next(nowMs) {
    if (this.phase === 'end') return false;
    if (nowMs - this.since < (this.phase === 'draw' ? DRAW_MS : GUARD_MS)) return false;
    if (this.phase === 'draw') this.phase = 'hints';
    else if (this.phase === 'hints') this.phase = 'name';
    else {
      this.index++;
      this.phase = this.index < this.entries.length ? 'draw' : 'end';
    }
    this.since = nowMs;
    return true;
  }
}
