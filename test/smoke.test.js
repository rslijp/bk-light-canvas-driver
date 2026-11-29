import { test } from 'node:test';
import assert from 'node:assert/strict';

test('package entry point can be imported', async () => {
  const mod = await import('../src/index.js');
  assert.equal(typeof mod, 'object');
});
