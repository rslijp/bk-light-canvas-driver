// Weather data for the weather example: location lookup (city, postcode or coordinates)
// and the current forecast from Open-Meteo (https://open-meteo.com, free, no API key).
// Postcodes that Open-Meteo does not know fall back to Zippopotam.us (https://zippopotam.us).

export const GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
export const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
export const ZIPPO_URL = 'https://api.zippopotam.us';

/**
 * Work out what the user typed.
 * - `"52.09,5.12"` → coordinates
 * - `"3511 AB"` / `"3511AB"` → Dutch postcode (only the 4 digits are used, country NL)
 * - `"10115"`, `"SW1A"`, `"90210"` → postcode (digits, 3–10 chars, or with `country`)
 * - anything else → city name
 * @param {string} text
 * @param {string} [country] ISO 3166-1 alpha-2, e.g. 'NL'
 * @returns {{kind: 'coords', lat: number, lon: number} | {kind: 'postcode', code: string, country?: string} |
 *           {kind: 'city', name: string, country?: string}}
 */
export function parseLocation(text, country) {
  const q = String(text ?? '').trim();
  if (!q) throw new RangeError('give a city, postcode or "lat,lon"');
  const cc = country ? country.trim().toUpperCase() : undefined;
  const coords = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(q);
  if (coords) {
    const lat = Number(coords[1]);
    const lon = Number(coords[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { kind: 'coords', lat, lon };
  }
  const dutch = /^(\d{4})\s?([A-Za-z]{2})$/.exec(q);
  if (dutch && (!cc || cc === 'NL')) return { kind: 'postcode', code: dutch[1], country: 'NL' };
  if (/^\d{3,10}$/.test(q) || (cc && /^[A-Za-z0-9][A-Za-z0-9 -]{1,9}$/.test(q) && /\d/.test(q))) {
    return { kind: 'postcode', code: q.toUpperCase(), country: cc };
  }
  return { kind: 'city', name: q, country: cc };
}

async function getJson(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${new URL(url).host}: HTTP ${res.status}`);
  return res.json();
}

/**
 * Resolve a location to coordinates.
 * @param {string} text city, postcode or "lat,lon"
 * @param {{country?: string, fetchImpl?: typeof fetch}} [opts]
 * @returns {Promise<{name: string, lat: number, lon: number, country?: string}>}
 */
export async function geocode(text, { country, fetchImpl = fetch } = {}) {
  const loc = parseLocation(text, country);
  if (loc.kind === 'coords') return { name: `${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}`, lat: loc.lat, lon: loc.lon };

  const search = loc.kind === 'city' ? loc.name : loc.code;
  const url = new URL(GEOCODE_URL);
  url.search = new URLSearchParams({ name: search, count: '1', language: 'en', format: 'json',
    ...(loc.country ? { countryCode: loc.country } : {}) }).toString();
  const body = await getJson(fetchImpl, url.toString());
  const hit = body?.results?.[0];
  if (hit) return { name: hit.name, lat: hit.latitude, lon: hit.longitude, country: hit.country_code };

  if (loc.kind === 'postcode' && loc.country) {
    const zip = await getJson(fetchImpl, `${ZIPPO_URL}/${loc.country.toLowerCase()}/${encodeURIComponent(loc.code)}`);
    const place = zip?.places?.[0];
    if (place) {
      return { name: place['place name'], lat: Number(place.latitude), lon: Number(place.longitude), country: loc.country };
    }
  }
  const hint = loc.kind === 'postcode' && !loc.country ? ' (add --country, e.g. --country DE)' : '';
  throw new Error(`location "${text}" not found${hint}`);
}

/**
 * Current weather plus the next hours and today's range.
 * @param {{lat: number, lon: number}} place
 * @param {{units?: 'metric'|'imperial', hours?: number, fetchImpl?: typeof fetch}} [opts]
 */
export async function fetchWeather({ lat, lon }, { units = 'metric', hours = 12, fetchImpl = fetch } = {}) {
  const url = new URL(FORECAST_URL);
  url.search = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m,precipitation,is_day',
    hourly: 'precipitation_probability,temperature_2m',
    daily: 'temperature_2m_max,temperature_2m_min',
    forecast_hours: String(hours),
    forecast_days: '1',
    timezone: 'auto',
    ...(units === 'imperial' ? { temperature_unit: 'fahrenheit', wind_speed_unit: 'mph' } : { wind_speed_unit: 'kmh' }),
  }).toString();
  const b = await getJson(fetchImpl, url.toString());
  if (!b?.current) throw new Error('Open-Meteo returned no current weather');
  const c = b.current;
  return {
    temp: c.temperature_2m,
    feels: c.apparent_temperature,
    code: c.weather_code,
    isDay: c.is_day !== 0,
    wind: c.wind_speed_10m,
    windDir: c.wind_direction_10m,
    precip: c.precipitation,
    hi: b.daily?.temperature_2m_max?.[0],
    lo: b.daily?.temperature_2m_min?.[0],
    rainChance: (b.hourly?.precipitation_probability ?? []).map((p) => p ?? 0),
    windUnit: units === 'imperial' ? 'MPH' : 'KMH',
    utcOffsetSeconds: b.utc_offset_seconds ?? 0,
  };
}

/**
 * Icon family for a WMO weather code (Open-Meteo `weather_code`).
 * @param {number} code
 * @returns {'clear'|'partly'|'cloudy'|'fog'|'drizzle'|'rain'|'snow'|'thunder'}
 */
export function weatherKind(code) {
  if (code === 0) return 'clear';
  if (code === 1 || code === 2) return 'partly';
  if (code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 51 && code <= 57) return 'drizzle';
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 95 && code <= 99) return 'thunder';
  return 'cloudy';
}

/** 16-point compass label for a wind direction in degrees ("blowing from"). */
export function compass(deg) {
  const points = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return points[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

/** Colour for a temperature in °C: icy blue → cyan → green → yellow → orange → red. */
export function tempColor(celsius) {
  if (celsius < 0) return '#a0c8ff';
  if (celsius < 10) return '#40e0ff';
  if (celsius < 18) return '#60ff80';
  if (celsius < 25) return '#ffe040';
  if (celsius < 30) return '#ff9020';
  return '#ff3020';
}

/** Rounded temperature with a degree sign, e.g. "-3°". */
export function formatTemp(t) {
  const r = Math.round(t);
  return `${Object.is(r, -0) ? 0 : r}°`;
}
