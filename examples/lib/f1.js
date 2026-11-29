// Pure Formula 1 helpers: countdown and gap formatting, a time-indexed state store,
// race-control (flag) reduction and top-N standings. No I/O, fully unit-tested.

const HOUR = 3600_000;

/**
 * Pick the race to show: the first one that has not finished yet.
 * A race without `date_end` is assumed to last 3 hours.
 * @param {Array<{date_start: string, date_end?: string}>} sessions
 * @param {number} nowMs
 */
export function pickRace(sessions, nowMs) {
  const sorted = [...sessions].sort((a, b) => Date.parse(a.date_start) - Date.parse(b.date_start));
  return sorted.find((s) => {
    if (s.is_cancelled) return false;
    const end = s.date_end ? Date.parse(s.date_end) : Date.parse(s.date_start) + 3 * HOUR;
    return end > nowMs;
  }) ?? null;
}

/**
 * Split a remaining duration into days and a HH:MM:SS clock (rounded up to whole seconds).
 * @param {number} ms
 * @returns {{days: number, clock: string, totalSeconds: number}}
 */
export function formatCountdown(ms) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const rest = totalSeconds % 86400;
  const pad = (n) => String(n).padStart(2, '0');
  const clock = `${pad(Math.floor(rest / 3600))}:${pad(Math.floor((rest % 3600) / 60))}:${pad(rest % 60)}`;
  return { days, clock, totalSeconds };
}

/**
 * Gap to the leader, compact enough for a 64 px row.
 * 1.2345 → "+1.235", 12.34 → "+12.3", 123.4 → "+123", "+1 LAP" → "+1L".
 * @param {number|string|null|undefined} gap
 */
export function formatGap(gap) {
  if (gap == null || gap === '') return '';
  if (typeof gap === 'string') {
    const laps = gap.match(/(\d+)\s*LAP/i);
    if (laps) return `+${laps[1]}L`;
    const n = Number(gap.replace('+', ''));
    return Number.isFinite(n) ? formatGap(n) : gap.toUpperCase();
  }
  if (gap < 10) return `+${gap.toFixed(3)}`;
  if (gap < 100) return `+${gap.toFixed(1)}`;
  return `+${Math.round(gap)}`;
}

/** Panel colour for a tyre compound. */
export function tyreColor(compound) {
  return {
    SOFT: '#ff2020',
    MEDIUM: '#ffd000',
    HARD: '#f0f0f0',
    INTERMEDIATE: '#20d040',
    WET: '#2080ff',
  }[String(compound).toUpperCase()] ?? '#666666';
}

/**
 * Time-ordered entries that are folded into "latest value per key" as a clock advances.
 * Works for both replay (all data up front) and live (data appended as it arrives).
 */
export class Timeline {
  /**
   * @param {(entry: object) => string|number} keyOf
   * @param {string} [dateField='date']
   */
  constructor(keyOf, dateField = 'date') {
    this.keyOf = keyOf;
    this.dateField = dateField;
    this.entries = [];
    this.cursor = 0;
    this.state = new Map();
    this.lastDate = null; // ISO string of the newest entry seen, for incremental fetches
  }

  /** Add entries (any order). Entries without a date are ignored. */
  add(entries) {
    const fresh = entries
      .filter((e) => e && e[this.dateField])
      .map((e) => ({ t: Date.parse(e[this.dateField]), e }));
    if (fresh.length === 0) return;
    // Only the not-yet-applied tail needs sorting; earlier entries are already folded in.
    const tail = this.entries.slice(this.cursor).concat(fresh).sort((a, b) => a.t - b.t);
    this.entries = this.entries.slice(0, this.cursor).concat(tail);
    const newest = tail[tail.length - 1];
    if (!this.lastDate || newest.t > Date.parse(this.lastDate)) this.lastDate = newest.e[this.dateField];
  }

  /**
   * Apply every entry up to and including `tMs`; returns the state map (key → latest entry).
   * Time must not go backwards.
   */
  advance(tMs) {
    while (this.cursor < this.entries.length && this.entries[this.cursor].t <= tMs) {
      const { e } = this.entries[this.cursor++];
      this.state.set(this.keyOf(e), e);
    }
    return this.state;
  }

  /** Entries applied so far, in order (for reducers such as race control). */
  applied() {
    return this.entries.slice(0, this.cursor).map((x) => x.e);
  }
}

/**
 * Track status from race-control messages, in order.
 * @param {Array<{flag?: string|null, category?: string, message?: string, scope?: string|null}>} messages
 * @returns {'GREEN'|'SC'|'VSC'|'RED'|'CHEQUERED'}
 */
export function trackStatus(messages) {
  let status = 'GREEN';
  for (const m of messages) {
    const msg = String(m.message ?? '').toUpperCase();
    if (m.flag === 'CHEQUERED') return 'CHEQUERED';
    if (m.flag === 'RED') status = 'RED';
    else if (m.category === 'SafetyCar' && msg.includes('VIRTUAL SAFETY CAR DEPLOYED')) status = 'VSC';
    else if (m.category === 'SafetyCar' && msg.includes('SAFETY CAR DEPLOYED')) status = 'SC';
    else if (m.flag === 'GREEN' && (m.scope === 'Track' || m.scope == null)) status = 'GREEN';
  }
  return status;
}

/**
 * The compound a driver is on at `lap`: the latest stint that started on or before it.
 * @param {Array<{driver_number: number, stint_number: number, lap_start: number, compound: string}>} stints
 */
export function compoundAt(stints, driverNumber, lap) {
  let best = null;
  for (const s of stints) {
    if (s.driver_number !== driverNumber || s.lap_start > Math.max(lap ?? 1, 1)) continue;
    if (!best || s.stint_number > best.stint_number) best = s;
  }
  return best?.compound ?? null;
}

/**
 * Top-N rows sorted by position.
 * @param {{drivers: Map<number, object>, positions: Map<number, {position: number}>,
 *          intervals: Map<number, {gap_to_leader: any, interval: any}>,
 *          laps: Map<number, {lap_number: number}>, stints: object[]}} s
 * @param {number} [n=3]
 */
export function standings({ drivers, positions, intervals, laps, stints }, n = 3) {
  const rows = [...positions.values()]
    .filter((p) => Number.isFinite(p.position))
    .sort((a, b) => a.position - b.position)
    .slice(0, n)
    .map((p) => {
      const d = drivers.get(p.driver_number) ?? {};
      const lap = laps.get(p.driver_number)?.lap_number ?? 0;
      return {
        position: p.position,
        number: p.driver_number,
        acronym: d.name_acronym ?? String(p.driver_number),
        color: d.team_colour ? `#${d.team_colour}` : '#888888',
        gap: p.position === 1 ? null : (intervals.get(p.driver_number)?.gap_to_leader ?? null),
        lap,
        compound: compoundAt(stints, p.driver_number, lap),
      };
    });
  return rows;
}

/**
 * Lights-out instant of a race: the earliest lap-1 start time, else the session start.
 * @param {Array<{lap_number: number, date_start?: string|null}>} laps
 * @param {string} sessionStart ISO
 */
export function lightsOutTime(laps, sessionStart) {
  const starts = laps
    .filter((l) => l.lap_number === 1 && l.date_start)
    .map((l) => Date.parse(l.date_start));
  return starts.length ? Math.min(...starts) : Date.parse(sessionStart);
}

/**
 * How many of the five start lights are lit, given seconds until lights out.
 * One light per second from T-5; all off at T-0.
 */
export function litLights(secondsLeft) {
  if (secondsLeft <= 0 || secondsLeft > 5) return 0;
  return Math.min(5, 6 - Math.ceil(secondsLeft));
}
