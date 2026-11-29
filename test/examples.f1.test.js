import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pickRace, formatCountdown, formatGap, tyreColor, Timeline, trackStatus,
  compoundAt, standings, lightsOutTime, litLights,
} from '../examples/lib/f1.js';
import { OpenF1Client, RaceFeed, LiveDataUnavailableError } from '../examples/lib/openf1.js';
import { RaceRenderer, drawCountdown, drawStartLights, drawFinish } from '../examples/lib/f1Render.js';

const T = (s) => Date.parse(`2026-11-29T${s}Z`);

test('pickRace: first race not finished, skipping cancelled ones', () => {
  const sessions = [
    { session_key: 3, date_start: '2026-12-06T13:00:00Z' },
    { session_key: 1, date_start: '2026-11-22T04:00:00Z', date_end: '2026-11-22T06:00:00Z' },
    { session_key: 2, date_start: '2026-11-29T16:00:00Z', is_cancelled: true },
  ];
  assert.equal(pickRace(sessions, T('12:00:00')).session_key, 3);
  assert.equal(pickRace(sessions.slice(1, 2), Date.parse('2026-11-22T05:00:00Z')).session_key, 1); // in progress
  assert.equal(pickRace([], 0), null);
  // no date_end: assumed 3 h long
  assert.equal(pickRace([{ date_start: '2026-11-29T16:00:00Z' }], T('18:59:00'))?.date_start, '2026-11-29T16:00:00Z');
  assert.equal(pickRace([{ date_start: '2026-11-29T16:00:00Z' }], T('19:00:01')), null);
});

test('formatCountdown rounds up and splits days', () => {
  assert.deepEqual(formatCountdown(0), { days: 0, clock: '00:00:00', totalSeconds: 0 });
  assert.equal(formatCountdown(1).clock, '00:00:01');
  assert.equal(formatCountdown(3_600_000 + 61_000).clock, '01:01:01');
  const two = formatCountdown(2 * 86_400_000 + 5000);
  assert.equal(two.days, 2);
  assert.equal(two.clock, '00:00:05');
  assert.equal(formatCountdown(-5000).totalSeconds, 0);
});

test('formatGap', () => {
  assert.equal(formatGap(1.2345), '+1.234');
  assert.equal(formatGap(0.5), '+0.500');
  assert.equal(formatGap(12.34), '+12.3');
  assert.equal(formatGap(123.4), '+123');
  assert.equal(formatGap('+1 LAP'), '+1L');
  assert.equal(formatGap('+2 LAPS'), '+2L');
  assert.equal(formatGap('+3.1'), '+3.100');
  assert.equal(formatGap(null), '');
  assert.equal(formatGap(undefined), '');
});

test('tyreColor knows the compounds', () => {
  assert.equal(tyreColor('SOFT'), '#ff2020');
  assert.equal(tyreColor('medium'), '#ffd000');
  assert.equal(tyreColor('UNKNOWN'), '#666666');
});

test('Timeline folds latest value per key as time advances, accepts late data', () => {
  const tl = new Timeline((e) => e.k);
  tl.add([{ k: 'a', v: 2, date: '2026-11-29T12:00:02Z' }, { k: 'a', v: 1, date: '2026-11-29T12:00:01Z' }, { k: 'x', v: 0 }]);
  assert.equal(tl.lastDate, '2026-11-29T12:00:02Z');
  assert.equal(tl.advance(T('12:00:00')).size, 0);
  assert.equal(tl.advance(T('12:00:01')).get('a').v, 1);
  tl.add([{ k: 'b', v: 9, date: '2026-11-29T12:00:01.500Z' }]); // arrives later, still in the future
  const s = tl.advance(T('12:00:05'));
  assert.equal(s.get('a').v, 2);
  assert.equal(s.get('b').v, 9);
  assert.equal(tl.applied().length, 3);
  tl.add([]);
  assert.equal(tl.lastDate, '2026-11-29T12:00:02Z');
});

test('trackStatus follows SC, VSC, red and chequered flags', () => {
  assert.equal(trackStatus([]), 'GREEN');
  const sc = { category: 'SafetyCar', message: 'SAFETY CAR DEPLOYED' };
  const vsc = { category: 'SafetyCar', message: 'VIRTUAL SAFETY CAR DEPLOYED' };
  const green = { category: 'Flag', flag: 'GREEN', scope: 'Track' };
  const sectorGreen = { category: 'Flag', flag: 'GREEN', scope: 'Sector' };
  assert.equal(trackStatus([sc]), 'SC');
  assert.equal(trackStatus([vsc]), 'VSC');
  assert.equal(trackStatus([sc, sectorGreen]), 'SC');
  assert.equal(trackStatus([sc, green]), 'GREEN');
  assert.equal(trackStatus([{ flag: 'RED' }]), 'RED');
  assert.equal(trackStatus([sc, { flag: 'CHEQUERED' }, green]), 'CHEQUERED');
});

test('compoundAt picks the stint covering the lap', () => {
  const stints = [
    { driver_number: 1, stint_number: 1, lap_start: 1, compound: 'SOFT' },
    { driver_number: 1, stint_number: 2, lap_start: 20, compound: 'MEDIUM' },
    { driver_number: 4, stint_number: 1, lap_start: 1, compound: 'HARD' },
  ];
  assert.equal(compoundAt(stints, 1, 0), 'SOFT');
  assert.equal(compoundAt(stints, 1, 19), 'SOFT');
  assert.equal(compoundAt(stints, 1, 20), 'MEDIUM');
  assert.equal(compoundAt(stints, 4, 50), 'HARD');
  assert.equal(compoundAt(stints, 99, 5), null);
});

test('standings: top N in order with team colour, gaps and laps', () => {
  const rows = standings({
    drivers: new Map([[1, { name_acronym: 'NOR', team_colour: 'F47600' }], [3, { name_acronym: 'VER', team_colour: '4781D7' }]]),
    positions: new Map([[3, { driver_number: 3, position: 1 }], [1, { driver_number: 1, position: 2 }], [7, { driver_number: 7, position: 4 }]]),
    intervals: new Map([[1, { gap_to_leader: 1.5 }], [3, { gap_to_leader: 0 }]]),
    laps: new Map([[3, { lap_number: 12 }], [1, { lap_number: 12 }]]),
    stints: [{ driver_number: 3, stint_number: 1, lap_start: 1, compound: 'SOFT' }],
  }, 2);
  assert.deepEqual(rows, [
    { position: 1, number: 3, acronym: 'VER', color: '#4781D7', gap: null, lap: 12, compound: 'SOFT' },
    { position: 2, number: 1, acronym: 'NOR', color: '#F47600', gap: 1.5, lap: 12, compound: null },
  ]);
});

test('lightsOutTime uses the earliest lap-1 start, else the session start', () => {
  const laps = [
    { lap_number: 1, date_start: '2026-11-22T04:03:47Z' },
    { lap_number: 1, date_start: '2026-11-22T04:03:46Z' },
    { lap_number: 1, date_start: null },
    { lap_number: 2, date_start: '2026-11-22T04:05:30Z' },
  ];
  assert.equal(lightsOutTime(laps, '2026-11-22T04:00:00Z'), Date.parse('2026-11-22T04:03:46Z'));
  assert.equal(lightsOutTime([], '2026-11-22T04:00:00Z'), Date.parse('2026-11-22T04:00:00Z'));
});

test('litLights: one per second from T-5, all out at T-0', () => {
  assert.deepEqual([9, 5.5, 5, 4.2, 3.1, 2, 1.5, 0.01, 0, -1].map(litLights), [0, 0, 1, 1, 2, 4, 4, 5, 0, 0]);
});

// ---- OpenF1 client and feed ----

function fakeFetch(routes, calls = []) {
  return async (url, init) => {
    calls.push({ url, init });
    const path = url.replace('https://api.openf1.org/v1/', '');
    for (const [prefix, reply] of routes) {
      if (path.startsWith(prefix)) {
        const { status = 200, body } = typeof reply === 'function' ? reply(path) : reply;
        return { status, ok: status < 400, json: async () => body };
      }
    }
    return { status: 200, ok: true, json: async () => [] };
  };
}

test('OpenF1Client: encodes filters, sends token, maps no-results and auth errors', async () => {
  const calls = [];
  const client = new OpenF1Client({
    token: 'abc',
    username: undefined,
    minIntervalMs: 0,
    fetchImpl: fakeFetch([
      ['position', { body: [{ x: 1 }] }],
      ['laps', { status: 404, body: { detail: 'No results found.' } }],
      ['stints', { status: 200, body: { detail: 'No results found.' } }],
      ['intervals', { status: 401, body: { detail: 'live session in progress' } }],
      ['drivers', { status: 500, body: { detail: 'boom' } }],
    ], calls),
  });
  assert.deepEqual(await client.get('position', [['session_key', '=', 9], ['date', '>', '2026-11-29T12:00:00+00:00']]), [{ x: 1 }]);
  assert.equal(calls[0].url, 'https://api.openf1.org/v1/position?session_key=9&date>2026-11-29T12%3A00%3A00%2B00%3A00');
  assert.equal(calls[0].init.headers.authorization, 'Bearer abc');
  assert.deepEqual(await client.get('laps'), []);
  assert.deepEqual(await client.get('stints'), []);
  await assert.rejects(client.get('intervals'), LiveDataUnavailableError);
  await assert.rejects(client.get('drivers'), /HTTP 500 boom/);
});

test('OpenF1Client spaces requests to respect the rate limit', async () => {
  let clock = 0;
  const sleeps = [];
  const client = new OpenF1Client({
    token: undefined,
    username: undefined,
    minIntervalMs: 400,
    now: () => clock,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    fetchImpl: fakeFetch([]),
  });
  await Promise.all([client.get('a'), client.get('b'), client.get('c')]);
  assert.deepEqual(sleeps, [400, 400]);
});

test('OpenF1Client logs in with username/password and refreshes the token before it expires', async () => {
  let clock = 0;
  const calls = [];
  let issued = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url === 'https://api.openf1.org/token') {
      issued++;
      return { status: 200, ok: true, json: async () => ({ expires_in: '3600', access_token: `tok${issued}`, token_type: 'bearer' }) };
    }
    return { status: 200, ok: true, json: async () => [] };
  };
  const client = new OpenF1Client({ fetchImpl, token: undefined, username: 'me@x', password: 'p&w=', minIntervalMs: 0, now: () => clock });
  assert.ok(client.hasCredentials);
  assert.ok(!JSON.stringify(client).includes('p&w='), 'password must not be serialisable');

  await client.get('drivers');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(calls[0].init.body, 'username=me%40x&password=p%26w%3D');
  assert.equal(calls[1].init.headers.authorization, 'Bearer tok1');

  clock = 30 * 60_000; // half an hour later: token still good
  await client.get('drivers');
  assert.equal(issued, 1);
  assert.equal(calls.at(-1).init.headers.authorization, 'Bearer tok1');

  clock = 59 * 60_000; // inside the 2-minute margin before expiry: fetch a new one
  await client.get('drivers');
  assert.equal(issued, 2);
  assert.equal(calls.at(-1).init.headers.authorization, 'Bearer tok2');
});

test('OpenF1Client logs in again once when the API answers 401, and reports a failed login', async () => {
  let issued = 0;
  let rejectNext = false;
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/token')) {
      issued++;
      return { status: 200, ok: true, json: async () => ({ expires_in: '3600', access_token: `tok${issued}` }) };
    }
    if (rejectNext && init.headers.authorization === 'Bearer tok1') return { status: 401, ok: false, json: async () => ({ detail: 'expired' }) };
    return { status: 200, ok: true, json: async () => [{ ok: init.headers.authorization }] };
  };
  const client = new OpenF1Client({ fetchImpl, token: undefined, username: 'u', password: 'p', minIntervalMs: 0 });
  await client.get('position');
  rejectNext = true;
  assert.deepEqual(await client.get('position'), [{ ok: 'Bearer tok2' }]);
  assert.equal(issued, 2);

  const bad = new OpenF1Client({
    token: undefined, username: 'u', password: 'wrong', minIntervalMs: 0,
    fetchImpl: async () => ({ status: 401, ok: false, json: async () => ({ detail: 'Incorrect username or password' }) }),
  });
  await assert.rejects(bad.get('position'), (err) => err instanceof LiveDataUnavailableError && /login failed: Incorrect/.test(err.message));
});

test('OpenF1Client caps requests per rolling minute (30 anonymous, 60 logged in)', async () => {
  let clock = 0;
  const sent = [];
  const fetchImpl = async () => { sent.push(clock); return { status: 200, ok: true, json: async () => [] }; };
  const opts = { fetchImpl, username: undefined, minIntervalMs: 0, now: () => clock, sleep: async (ms) => { clock += ms; } };
  assert.equal(new OpenF1Client({ ...opts, token: undefined }).maxPerMinute, 30);
  assert.equal(new OpenF1Client({ ...opts, token: 't' }).maxPerMinute, 60);

  const client = new OpenF1Client({ ...opts, token: undefined, maxPerMinute: 3 });
  await Promise.all([1, 2, 3, 4, 5].map(() => client.get('x')));
  assert.deepEqual(sent, [0, 0, 0, 60_000, 60_000]);
});

test('OpenF1Client backs off on 429: Retry-After first, else exponential, then gives up', async () => {
  const sleeps = [];
  let replies = [];
  const fetchImpl = async () => {
    const r = replies.shift() ?? { status: 200 };
    return {
      status: r.status, ok: r.status < 400,
      headers: { get: (h) => (h === 'retry-after' ? r.retryAfter ?? null : null) },
      json: async () => (r.status < 400 ? [{ ok: true }] : { detail: 'Too many requests' }),
    };
  };
  const client = new OpenF1Client({ fetchImpl, token: undefined, username: undefined, minIntervalMs: 0, maxRetries: 3,
    sleep: async (ms) => { sleeps.push(ms); } });

  replies = [{ status: 429, retryAfter: '7' }, { status: 429 }, { status: 429 }];
  assert.deepEqual(await client.get('x'), [{ ok: true }]);
  assert.deepEqual(sleeps, [7000, 2000, 4000]);

  sleeps.length = 0;
  replies = [{ status: 429 }, { status: 429 }, { status: 429 }, { status: 429 }];
  await assert.rejects(client.get('x'), /HTTP 429 Too many requests/);
  assert.deepEqual(sleeps, [1000, 2000, 4000]);
});

test('RaceFeed: refresh fetches incrementally and snapshot builds standings', async () => {
  const calls = [];
  const fetchImpl = fakeFetch([
    ['drivers', { body: [{ driver_number: 1, name_acronym: 'NOR', team_colour: 'F47600' }, { driver_number: 3, name_acronym: 'VER', team_colour: '4781D7' }] }],
    ['stints', { body: [{ driver_number: 3, stint_number: 1, lap_start: 1, compound: 'HARD' }] }],
    ['position', (p) => ({ body: p.includes('date>') ? [{ driver_number: 1, position: 1, date: '2026-11-29T16:10:00Z' }, { driver_number: 3, position: 2, date: '2026-11-29T16:10:00Z' }]
      : [{ driver_number: 3, position: 1, date: '2026-11-29T16:00:00Z' }, { driver_number: 1, position: 2, date: '2026-11-29T16:00:00Z' }] })],
    ['intervals', { body: [{ driver_number: 1, gap_to_leader: 2.5, date: '2026-11-29T16:05:00Z' }] }],
    ['laps', { body: [{ driver_number: 3, lap_number: 7, date_start: '2026-11-29T16:04:00Z' }] }],
    ['race_control', { body: [{ category: 'SafetyCar', message: 'SAFETY CAR DEPLOYED', date: '2026-11-29T16:06:00Z' }] }],
  ], calls);
  const feed = new RaceFeed({ client: new OpenF1Client({ fetchImpl, minIntervalMs: 0, token: undefined, username: undefined }), sessionKey: 42 });
  await feed.refresh();
  assert.ok(calls.every((c) => c.url.includes('session_key=42')));
  assert.ok(!calls.some((c) => c.url.includes('date>')), 'first refresh loads everything');

  const s1 = feed.snapshot(T('16:05:30'));
  assert.equal(s1.hasData, true);
  assert.deepEqual(s1.rows.map((r) => [r.position, r.acronym, r.gap, r.compound]), [[1, 'VER', null, 'HARD'], [2, 'NOR', 2.5, null]]);
  assert.equal(s1.leaderLap, 7);
  assert.equal(s1.status, 'GREEN');
  assert.equal(feed.snapshot(T('16:06:30')).status, 'SC');

  calls.length = 0;
  await feed.refresh();
  assert.ok(calls.find((c) => c.url.startsWith('https://api.openf1.org/v1/position')).url.includes('date>2026-11-29T16%3A00%3A00Z'));
  assert.ok(calls.find((c) => c.url.includes('/laps')).url.includes('date_start>'));
  assert.ok(!calls.some((c) => c.url.includes('/drivers')), 'drivers are not refetched every time');
  assert.equal(feed.snapshot(T('16:10:00')).rows[0].acronym, 'NOR');
});

// ---- rendering ----

function recorder(w = 64, h = 16) {
  const px = new Map();
  return {
    px, w, h,
    fillStyle: '#000', globalAlpha: 1,
    fillRect(x, y, rw, rh) {
      for (let i = 0; i < rw; i++) for (let j = 0; j < rh; j++) {
        const X = x + i; const Y = y + j;
        if (X >= 0 && Y >= 0 && X < w && Y < h) px.set(`${X},${Y}`, this.fillStyle);
      }
    },
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
  };
}
const litCount = (ctx, color) => [...ctx.px.values()].filter((c) => !color || c === color).length;

test('RaceRenderer tracks gap trends and flashes overtakes', () => {
  const r = new RaceRenderer({ flashMs: 1000 });
  const row = (position, number, gap) => ({ position, number, gap, acronym: String(number), color: '#fff', lap: 1 });
  r.update([row(1, 1, null), row(2, 2, 3.0), row(3, 3, 5.0)], 0);
  r.update([row(1, 1, null), row(2, 2, 2.0), row(3, 3, 6.0)], 100);
  assert.equal(r.trend.get(2), -1); // closing in
  assert.equal(r.trend.get(3), 1);  // dropping back
  r.update([row(1, 1, null), row(2, 3, 2.0), row(3, 2, 2.1)], 200); // 3 passes 2
  assert.ok(r.flashUntil.get(3) > 200);
  assert.ok(!r.flashUntil.has(2), 'the overtaken car does not flash');
});

test('render functions paint inside the panel', () => {
  const ctx = recorder();
  drawCountdown(ctx, 64, 16, { title: 'QATAR GP', msLeft: 3 * 3600_000, tick: 0 });
  assert.ok(litCount(ctx, '#ffffff') > 40, 'big white clock');
  assert.ok(litCount(ctx, '#ff1e1e') > 10, 'red title');

  const lights = recorder();
  drawStartLights(lights, 64, 16, { secondsLeft: 2.5 });
  const red = litCount(lights, '#ff0000');
  const dark = litCount(lights, '#3a0000');
  assert.ok(red > 0 && dark > 0);
  assert.ok(Math.abs(red / (red + dark) - 3 / 5) < 0.01, 'three of five lights on');

  const race = recorder();
  new RaceRenderer().draw(race, 64, 16, {
    rows: [{ position: 1, number: 1, acronym: 'VER', color: '#4781D7', gap: null, lap: 3, compound: 'SOFT' }],
    status: 'SC', leaderLap: 3, tick: 0, nowMs: 0,
  });
  assert.ok(litCount(race, '#4781D7') === 10, 'team colour bar 2x5');
  assert.ok(litCount(race, '#ffd000') > 0, 'SC label');
  assert.ok(litCount(race, '#00d0ff') > 0, 'leader lap');

  const fin = recorder();
  drawFinish(fin, 64, 16, { rows: [{ acronym: 'VER', color: '#4781D7' }, { acronym: 'NOR' }, { acronym: 'PIA' }], tick: 0 });
  assert.ok(litCount(fin, '#4781D7') > 20, 'winner in team colour');
});
