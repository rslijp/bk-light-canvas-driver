import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, measure, formatMs, History } from '../examples/lib/latency.js';

test('classify: thresholds', () => {
  assert.equal(classify(0).name, 'green');
  assert.equal(classify(99.9).name, 'green');
  assert.equal(classify(100).name, 'lime');
  assert.equal(classify(199).name, 'lime');
  assert.equal(classify(200).name, 'yellow');
  assert.equal(classify(999).name, 'yellow');
  assert.equal(classify(1000).name, 'orange');
  assert.equal(classify(60000).name, 'orange');
  assert.equal(classify(null).name, 'red');
  assert.equal(classify(undefined).name, 'red');
  assert.equal(classify(NaN).name, 'red');
});

test('measure: times until headers with an injected clock', async () => {
  let t = 1000;
  const fetchImpl = async () => { t += 42; return { status: 204, body: null }; };
  const r = await measure('http://x', { fetchImpl, now: () => t });
  assert.deepEqual(r, { ms: 42, status: 204 });
});

test('measure: HTTP errors still count as a reply', async () => {
  const r = await measure('http://x', { fetchImpl: async () => ({ status: 503 }), now: () => 0 });
  assert.equal(r.status, 503);
  assert.equal(r.ms, 0);
});

test('measure: network error and timeout give ms = null', async () => {
  const refused = await measure('http://x', {
    fetchImpl: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); },
  });
  assert.deepEqual(refused, { ms: null, error: 'ECONNREFUSED' });

  const timedOut = await measure('http://x', {
    timeoutMs: 20,
    fetchImpl: (_url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
  });
  assert.equal(timedOut.ms, null);
  assert.equal(timedOut.error, 'timeout 20ms');
});

test('measure: cancels the body stream', async () => {
  let cancelled = false;
  await measure('http://x', { fetchImpl: async () => ({ status: 200, body: { cancel: async () => { cancelled = true; } } }) });
  assert.ok(cancelled);
});

test('formatMs', () => {
  assert.equal(formatMs(87.4), '87');
  assert.equal(formatMs(1234), '1234');
  assert.equal(formatMs(12345), '12S');
  assert.equal(formatMs(null), 'DOWN');
});

test('History keeps the newest N and log-scales bars', () => {
  const h = new History(3);
  for (const ms of [10, 100, 1000, null]) h.push(ms);
  assert.deepEqual(h.samples, [100, 1000, null]);
  const bars = h.bars(10);
  assert.equal(bars[0], 4);   // 100 ms → one third
  assert.equal(bars[1], 7);   // 1 s → two thirds
  assert.equal(bars[2], 10);  // no reply → full height
  const tiny = new History(2);
  tiny.push(1); tiny.push(1e6);
  assert.deepEqual(tiny.bars(10), [1, 10]); // clamped
});
