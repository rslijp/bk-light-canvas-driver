import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLocation, geocode, fetchWeather, weatherKind, compass, tempColor, formatTemp,
} from '../examples/lib/weather.js';
import { textWidth } from '../examples/lib/pixelFont.js';

function fakeFetch(routes, calls = []) {
  return async (url) => {
    calls.push(url);
    for (const [match, reply] of routes) {
      if (url.includes(match)) {
        const { status = 200, body } = reply;
        return { status, ok: status < 400, json: async () => body };
      }
    }
    return { status: 404, ok: false, json: async () => ({}) };
  };
}

test('parseLocation: coordinates, Dutch postcode, other postcodes, city', () => {
  assert.deepEqual(parseLocation('52.09, 5.12'), { kind: 'coords', lat: 52.09, lon: 5.12 });
  assert.deepEqual(parseLocation('3511 AB'), { kind: 'postcode', code: '3511', country: 'NL' });
  assert.deepEqual(parseLocation('3511ab'), { kind: 'postcode', code: '3511', country: 'NL' });
  assert.deepEqual(parseLocation('10115', 'de'), { kind: 'postcode', code: '10115', country: 'DE' });
  assert.deepEqual(parseLocation('90210'), { kind: 'postcode', code: '90210', country: undefined });
  assert.deepEqual(parseLocation('SW1A 1AA', 'GB'), { kind: 'postcode', code: 'SW1A 1AA', country: 'GB' });
  assert.deepEqual(parseLocation('Utrecht'), { kind: 'city', name: 'Utrecht', country: undefined });
  assert.deepEqual(parseLocation('New York', 'us'), { kind: 'city', name: 'New York', country: 'US' });
  assert.throws(() => parseLocation('  '), RangeError);
});

test('geocode: city and postcode via Open-Meteo, postcode fallback to Zippopotam', async () => {
  const calls = [];
  const fetchImpl = fakeFetch([
    ['name=Utrecht', { body: { results: [{ name: 'Utrecht', latitude: 52.09, longitude: 5.12, country_code: 'NL' }] } }],
    ['name=3511', { body: { results: [{ name: 'Utrecht', latitude: 52.09, longitude: 5.12, country_code: 'NL' }] } }],
    ['geocoding-api.open-meteo.com', { body: { generationtime_ms: 0.1 } }],
    ['zippopotam.us/de/10115', { body: { places: [{ 'place name': 'Berlin', latitude: '52.532', longitude: '13.3922' }] } }],
  ], calls);
  assert.deepEqual(await geocode('Utrecht', { fetchImpl }), { name: 'Utrecht', lat: 52.09, lon: 5.12, country: 'NL' });
  assert.equal((await geocode('3511 AB', { fetchImpl })).name, 'Utrecht');
  assert.match(calls[1], /name=3511&.*countryCode=NL/);
  assert.deepEqual(await geocode('10115', { country: 'DE', fetchImpl }), { name: 'Berlin', lat: 52.532, lon: 13.3922, country: 'DE' });
  await assert.rejects(geocode('99999', { fetchImpl }), /not found \(add --country/);
  await assert.rejects(geocode('Nowhere', { fetchImpl }), /"Nowhere" not found$/);
  assert.deepEqual(await geocode('1.5,2.5', { fetchImpl }), { name: '1.50,2.50', lat: 1.5, lon: 2.5 });
});

test('fetchWeather maps the Open-Meteo reply and asks for imperial units when told', async () => {
  const calls = [];
  const fetchImpl = fakeFetch([['api.open-meteo.com/v1/forecast', { body: {
    utc_offset_seconds: 3600,
    current: { temperature_2m: 8.7, apparent_temperature: 6.3, weather_code: 61, wind_speed_10m: 12.2, wind_direction_10m: 197, precipitation: 0.4, is_day: 0 },
    hourly: { precipitation_probability: [0, 10, null, 80] },
    daily: { temperature_2m_max: [9.3], temperature_2m_min: [5.2] },
  } }]], calls);
  const wx = await fetchWeather({ lat: 52, lon: 5 }, { fetchImpl });
  assert.deepEqual(wx, {
    temp: 8.7, feels: 6.3, code: 61, isDay: false, wind: 12.2, windDir: 197, precip: 0.4,
    hi: 9.3, lo: 5.2, rainChance: [0, 10, 0, 80], windUnit: 'KMH', utcOffsetSeconds: 3600,
  });
  assert.match(calls[0], /wind_speed_unit=kmh/);
  await fetchWeather({ lat: 52, lon: 5 }, { fetchImpl, units: 'imperial' });
  assert.match(calls[1], /temperature_unit=fahrenheit/);
  assert.match(calls[1], /wind_speed_unit=mph/);
  await assert.rejects(fetchWeather({ lat: 0, lon: 0 }, { fetchImpl: fakeFetch([]) }), /no current weather/);
});

test('weatherKind, compass, tempColor, formatTemp', () => {
  assert.deepEqual([0, 2, 3, 45, 53, 63, 81, 73, 86, 95, 99, 42].map(weatherKind),
    ['clear', 'partly', 'cloudy', 'fog', 'drizzle', 'rain', 'rain', 'snow', 'snow', 'thunder', 'thunder', 'cloudy']);
  assert.deepEqual([0, 22, 45, 197, 350, -10, 720].map(compass), ['N', 'NNE', 'NE', 'SSW', 'N', 'N', 'N']);
  assert.notEqual(tempColor(-5), tempColor(28));
  assert.deepEqual([8.7, -0.4, -3.5, 21].map(formatTemp), ['9°', '0°', '-3°', '21°']);
  assert.equal(textWidth('°'), 2);
});
