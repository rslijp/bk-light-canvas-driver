import { test } from 'node:test';
import assert from 'node:assert/strict';

test('package entry point exports the public API', async () => {
  const mod = await import('../src/index.js');
  for (const name of [
    'BkLightDisplay', 'DisplaySession', 'MockTransport', 'NobleTransport', 'buildFrame', 'encodePngRgb',
    'renderFrame', 'crc32', 'BkLightError', 'DisplayClosedError', 'constants',
  ]) {
    assert.ok(mod[name], name);
  }
  assert.equal(mod.constants.UUID_WRITE_SHORT, 'fa02');
});

