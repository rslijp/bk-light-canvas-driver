// Formula 1 on your LED panel.
//
//  1. Counts down to the next Grand Prix (data: OpenF1, https://openf1.org).
//  2. Ten seconds out the five start lights appear and light up one per second.
//  3. Lights out: "LIGHTS OUT AND AWAY WE GO!".
//  4. During the race: the top 3 with team colour, tyre compound, the leader's lap and the
//     gap to the leader (green = closing in, red = dropping back). Overtakes flash;
//     SC / VSC / RED flags show next to the leader.
//  5. Chequered flag: the winner, waving flag, P2 and P3.
//
// Usage:
//   node examples/f1-countdown.js                     # next race, live
//   node examples/f1-countdown.js --replay last       # replay the last race at 10x
//   node examples/f1-countdown.js --replay 11420 --speed 30 --countdown 15
//   node examples/f1-countdown.js --at 2026-11-29T16:00:00Z   # override the start time
//   (+ the usual --id <uuid> --brightness 0.3 --mock --preview out.png)
//
// Live timing needs an OpenF1 account: set OPENF1_USERNAME and OPENF1_PASSWORD (the token is
// fetched and refreshed for you), or OPENF1_TOKEN with a token of your own.
import { createCanvas } from '@napi-rs/canvas';
import { BkLightDisplay } from '../src/index.js';
import { connectOptions, withPreview } from './_args.js';
import { pickRace, lightsOutTime } from './lib/f1.js';
import { OpenF1Client, RaceFeed, LiveDataUnavailableError } from './lib/openf1.js';
import { drawCountdown, drawStartLights, drawLightsOut, drawFinish, RaceRenderer } from './lib/f1Render.js';
import { drawTextCentered } from './lib/pixelFont.js';

const { opts, values } = connectOptions({
  session: { type: 'string' },
  replay: { type: 'string' },
  speed: { type: 'string', default: '10' },
  countdown: { type: 'string', default: '12' },
  at: { type: 'string' },
  fps: { type: 'string', default: '8' },
  poll: { type: 'string', default: '5000' },
});

const client = new OpenF1Client();

async function raceSessions(year) {
  return client.get('sessions', [['year', '=', year], ['session_type', '=', 'Race']]);
}

// ---- choose the race and the clock ----
let race;
let startMs;            // real time of lights out (countdown target)
let raceTime;           // real time → race data time
const isReplay = values.replay != null;
const now = Date.now();

if (isReplay) {
  if (values.replay === 'last') {
    const year = new Date().getUTCFullYear();
    const done = [...await raceSessions(year - 1), ...await raceSessions(year)]
      .filter((s) => !s.is_cancelled && s.date_end && Date.parse(s.date_end) + 3600_000 < now);
    race = done.sort((a, b) => Date.parse(a.date_start) - Date.parse(b.date_start)).at(-1);
  } else {
    [race] = await client.get('sessions', [['session_key', '=', values.replay]]);
  }
  if (!race) throw new Error(`race session ${values.replay} not found`);
} else if (values.session) {
  [race] = await client.get('sessions', [['session_key', '=', values.session]]);
} else {
  const year = new Date().getUTCFullYear();
  race = pickRace(await raceSessions(year), now) ?? pickRace(await raceSessions(year + 1), now);
}
if (!race) {
  console.error('No upcoming race found in the OpenF1 calendar. Try --replay last.');
  process.exit(1);
}

const title = `${race.country_name} GP`.toUpperCase();
const feed = new RaceFeed({ client, sessionKey: race.session_key });

if (isReplay) {
  console.log(`replay: ${title} ${race.date_start} (session ${race.session_key}), loading race data...`);
  await feed.refresh();
  const lightsOut = lightsOutTime(feed.lapEntries, race.date_start);
  const speed = Number(values.speed);
  startMs = Date.now() + Number(values.countdown) * 1000;
  raceTime = (t) => lightsOut + (t - startMs) * speed;
  console.log(`loaded ${feed.drivers.size} drivers, ${feed.positions.entries.length} position updates; lights out in ${values.countdown}s at ${speed}x`);
} else {
  startMs = values.at ? Date.parse(values.at) : Date.parse(race.date_start);
  raceTime = (t) => t;
  console.log(`next race: ${title} at ${new Date(startMs).toISOString()} (session ${race.session_key})`);
}

// ---- live polling (starts a minute before the start so the grid is known) ----
let liveError = null;
let polling = false;
async function poll() {
  if (polling || isReplay || Date.now() < startMs - 60_000) return;
  polling = true;
  try {
    await feed.refresh();
    liveError = null;
  } catch (err) {
    if (!liveError) {
      console.error(err instanceof LiveDataUnavailableError
        ? `${err.message}\n  Live timing needs an OpenF1 account: set OPENF1_USERNAME and OPENF1_PASSWORD. Or try --replay last.`
        : `OpenF1 poll failed: ${err.message}`);
    }
    liveError = err;
  } finally {
    polling = false;
  }
}

// ---- panel ----
const display = withPreview(await BkLightDisplay.connect(opts), values.preview);
const W = display.width;
const H = display.height;
const canvas = createCanvas(W, H);
const ctx = canvas.getContext('2d');
const renderer = new RaceRenderer();
let tick = 0;
let phase = '';
let closing = false;

function setPhase(p) {
  if (p !== phase) console.log(`phase: ${p}`);
  phase = p;
}

function frame() {
  tick++;
  const t = Date.now();
  const msLeft = startMs - t;
  if (msLeft > 10_000) {
    setPhase('countdown');
    drawCountdown(ctx, W, H, { title, msLeft, tick });
  } else if (msLeft > 0) {
    setPhase('start lights');
    drawStartLights(ctx, W, H, { secondsLeft: msLeft / 1000 });
  } else if (msLeft > -6000) {
    setPhase('lights out');
    drawLightsOut(ctx, W, H, { tick });
  } else {
    const snap = feed.snapshot(raceTime(t));
    if (snap.status === 'CHEQUERED') {
      setPhase('chequered flag');
      drawFinish(ctx, W, H, { rows: snap.rows, tick });
    } else if (!snap.hasData && liveError) {
      setPhase('no live data');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      drawTextCentered(ctx, 'NO LIVE', W / 2, 2, '#ff5050');
      drawTextCentered(ctx, 'DATA', W / 2, 9, '#ff5050');
    } else {
      setPhase(`racing${isReplay ? ' (replay)' : ''}`);
      renderer.update(snap.rows, t);
      renderer.draw(ctx, W, H, { ...snap, tick, nowMs: t });
    }
  }
  display.sync(canvas).catch((err) => { if (!closing) console.error('frame failed:', err.message); });
}

const timers = [
  setInterval(frame, 1000 / Number(values.fps)),
  setInterval(poll, Number(values.poll)),
];
frame();
poll();

process.once('SIGINT', async () => {
  closing = true;
  timers.forEach(clearInterval);
  await display.close();
  process.exit(0);
});
