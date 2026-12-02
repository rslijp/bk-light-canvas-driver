// Live weather on your LED panel, for a city, a postcode or coordinates.
//
// An animated icon (sun, moon, clouds, fog, drizzle, rain, snow, thunder), the temperature
// coloured from icy blue to red, the chance of rain for the coming hours as bars, and a
// rotating line with the place, today's low/high, the wind and the local time.
//
// Data: Open-Meteo (https://open-meteo.com), free and without an API key. Postcodes that
// Open-Meteo does not know are looked up on Zippopotam.us (pass --country for those).
//
// Usage:
//   node examples/weather.js Utrecht
//   node examples/weather.js "3511 AB"                 # Dutch postcode
//   node examples/weather.js 10115 --country DE        # other postcodes: add the country
//   node examples/weather.js "New York" --units imperial
//   node examples/weather.js 52.09,5.12                 # coordinates
//   (+ --refresh 600 seconds, --fps 8, and the usual --id --size --brightness --mock --preview)
import { createCanvas } from '@napi-rs/canvas';
import { BkLightDisplay } from '../src/index.js';
import { connectOptions, withPreview } from './_args.js';
import { geocode, fetchWeather } from './lib/weather.js';
import { drawWeather } from './lib/weatherRender.js';

const { opts, values, positionals } = connectOptions({
  country: { type: 'string' },
  units: { type: 'string', default: 'metric' },
  refresh: { type: 'string', default: '600' },
  fps: { type: 'string', default: '8' },
});

const query = positionals.join(' ').trim();
if (!query) {
  console.error('usage: node examples/weather.js <city | postcode | lat,lon> [--country NL] [--units imperial]');
  process.exit(1);
}
if (values.units !== 'metric' && values.units !== 'imperial') {
  console.error('--units must be metric or imperial');
  process.exit(1);
}

let place;
try {
  place = await geocode(query, { country: values.country });
} catch (err) {
  console.error(`Could not find "${query}": ${err.message}`);
  process.exit(1);
}
console.log(`weather for ${place.name}${place.country ? ` (${place.country})` : ''} at ${place.lat}, ${place.lon}`);

let wx = null;
let lastError = null;
let fetching = false;
async function update() {
  if (fetching) return;
  fetching = true;
  try {
    wx = await fetchWeather(place, { units: values.units });
    if (lastError) console.log('weather data back');
    lastError = null;
    console.log(`now ${wx.temp}°, code ${wx.code}, wind ${wx.wind} ${wx.windUnit}`);
  } catch (err) {
    if (!lastError) console.error(`weather update failed: ${err.message} (keeping the last data, retrying)`);
    lastError = err;
  } finally {
    fetching = false;
  }
}

const display = withPreview(await BkLightDisplay.connect(opts), values.preview);
const canvas = createCanvas(display.width, display.height);
const ctx = canvas.getContext('2d');
let tick = 0;
let closing = false;

function frame() {
  drawWeather(ctx, display.width, display.height, {
    place: place.name, wx, tick: tick++, nowMs: Date.now(), units: values.units, error: lastError?.message,
  });
  display.sync(canvas).catch((err) => { if (!closing) console.error('frame failed:', err.message); });
}

await update();
const timers = [
  setInterval(frame, 1000 / Number(values.fps)),
  // retry sooner after a failure
  setInterval(() => { if (lastError) update(); }, 60_000),
  setInterval(update, Number(values.refresh) * 1000),
];
frame();

process.once('SIGINT', async () => {
  closing = true;
  timers.forEach(clearInterval);
  await display.close();
  process.exit(0);
});
