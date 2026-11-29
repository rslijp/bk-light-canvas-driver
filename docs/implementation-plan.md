# Implementation plan

Small, ordered commits on `main`. After every commit, `npm test` passes with no
native dependency installed (`npm install --omit=optional` must also work). References:
[feasibility.md](feasibility.md), [architecture.md](architecture.md).

Conventions: ESM, Node ≥ 20, `node:test` + `node:assert/strict`, JSDoc on all exports,
no runtime dependencies other than the optional noble. Test files live in `test/<module>.test.js`.

---

### 1. `chore: scaffold project`
* **Files:** `package.json`, `.gitignore`, `LICENSE`, `README.md`, `.editorconfig`,
  `test/smoke.test.js`, `docs/*.md` (these three planning docs)
* `package.json`: `"name": "bk-light-canvas-driver"`, `"type": "module"`,
  `"engines": {"node": ">=20"}`, `"exports": "./src/index.js"`, `"bin": {"bk-light-scan": "bin/bk-light-scan.js"}`
  (the file arrives in commit 12; npm ignores a missing bin until publish), scripts
  `test: node --test test/*.test.js`, `test:hw: BK_LIGHT_HW=1 node --test test/hardware/*.hw.test.js`
  (shell globs: Node ≥ 22 no longer accepts a bare directory argument to `--test`, and Node 20
  has no built-in glob support, so the shell expands the pattern).
  `optionalDependencies: {"@stoprocent/noble": "^2.8.0"}`, `devDependencies: {"@napi-rs/canvas": "^1.2.1"}`.
  `"files": ["src","bin","README.md","LICENSE"]`.
* `LICENSE`: MIT, copyright the port's author, plus an attribution section that includes the
  original notice: "Based on Bk-Light-AppBypass, Copyright (c) 2025 Puparia (Pupariaa), MIT License".
* `README.md`: stub with purpose, the "BLE, not USB" note, and a link to `docs/`.
* `src/index.js`: empty export placeholder.
* **Tests:** `smoke.test.js` imports `src/index.js`.

### 2. `feat(image): add CRC32 with zlib fast path and table fallback`
* **Files:** `src/image/crc32.js`, `test/crc32.test.js`
* Exports `crc32(bytes, [initial])` and `crc32Table(bytes)` (always pure JS, exported for tests).
* **Tests:** `"123456789"` → `0xCBF43926`, empty → 0, fallback equals `zlib.crc32` on random buffers, unsigned result.

### 3. `feat(image): add minimal RGB PNG encoder`
* **Files:** `src/image/png.js`, `test/helpers/pngDecode.js`, `test/png.test.js`
* `encodePngRgb(rgb: Uint8Array, width, height) → Uint8Array` (RGB8, filter 0, one IDAT).
* **Tests:** signature, IHDR fields, every chunk's CRC valid, pixel round-trip (1×1, 32×32, 64×16), argument validation.

### 4. `feat: add error classes and logger`
* **Files:** `src/errors.js`, `src/log.js`, `test/errors.test.js`
* **Tests:** `instanceof BkLightError`, `code` values, `cause` kept; logger is noop unless `BK_LIGHT_DEBUG` is set; `hex()` formatting `08-00-01-80`.

### 5. `feat(image): add pixel transforms (flatten, rotate, brightness, fit)`
* **Files:** `src/image/transform.js`, `test/transform.test.js`
* `flattenAlpha(rgba) → rgb`, `rotateRgb(rgb, w, h, deg) → {data,width,height}` (CCW),
  `applyBrightness(rgb, factor)`, `fitRgba(img, w, h, mode)`.
* **Tests:** as in architecture §10.1 (labelled 2×3 grid, identity after 4 rotations, clamp, crop padding, mismatch error).

### 6. `feat(image): add canvas source extraction and render pipeline`
* **Files:** `src/image/canvasSource.js`, `src/image/pipeline.js`, `test/canvasSource.test.js`, `test/pipeline.test.js`
* `readRgba(source)` (duck-typed, copies), `logicalSize(panelW, panelH, rotation)`,
  `renderFrame(source, opts) → Uint8Array png`.
* **Tests:** fake canvas object, ImageData-like, copy semantics, `TypeError`s, end-to-end pixel check through rotation + brightness via `pngDecode`.

### 7. `feat(protocol): add constants and frame builder`
* **Files:** `src/protocol/constants.js`, `src/protocol/frame.js`, `test/frame.test.js`
* Frozen byte constants, UUIDs (long and short), defaults. `buildFrame(png)`, plus `parseFrame(frame)` (used by MockTransport and tests).
* **Tests:** hand-computed header for a 3-byte payload, LE fields, `0x00 0x65` marker, CRC field, `parseFrame(buildFrame(x))` round-trip, `RangeError` above 65 520 bytes, constants match the Python hex strings.

### 8. `feat(protocol): add ACK watcher`
* **Files:** `src/protocol/ackWatcher.js`, `test/ackWatcher.test.js`
* `new AckWatcher({ clock, logger })`, `.handle(bytes)`, `.expect(kind, timeoutMs, signal) → {promise, cancel}`,
  `.failAll(error)`, `.variant`.
* **Tests:** classification of all patterns, variant detection, resolve, timeout → `AckTimeoutError` with `stage`, cancel without unhandled rejection, abort signal, ACKs arriving before `expect` are not counted.

### 9. `feat(transport): add Transport contract and MockTransport`
* **Files:** `src/transport/Transport.js`, `src/transport/MockTransport.js`, `test/mockTransport.test.js`
* `assertTransport()`, a base class with listener helpers, and a scripted fake device (architecture §8).
* **Tests:** contract check, auto-ACK per variant, `skipStageTwo`, fault injection hooks, `lastPng()`, write log.

### 10. `feat(session): add DisplaySession handshake and frame sending`
* **Files:** `src/session/DisplaySession.js`, `test/displaySession.test.js`
* Connect/subscribe, handshake (stage-2 tolerant), `sendFrame(frame)` with ACK3, validation counter, serialised sends, `close()`. **No retries yet.**
* **Tests:** exact write sequence and write modes, handshake once per connection, validation after 30 frames (`validationEvery: 3` in the test), variant exposed, stage-2 skip.

### 11. `feat(session): add retry and reconnect strategy`
* **Files:** `src/session/DisplaySession.js`, `test/displaySession.retry.test.js`
* Retry loop per architecture §7.2, `onDisconnect` handling, abortable sleeps, `reconnect` callback hook.
* **Tests:** dropped ACK → reconnect + re-handshake + success; give up after `1 + maxRetries`; connect failures retried; disconnect mid-frame fails fast and retries; non-retryable errors pass through; `close()` during backoff resolves promptly.

### 12. `feat(transport): add NobleTransport, discovery and scan CLI`
* **Files:** `src/transport/discovery.js`, `src/transport/NobleTransport.js`, `bin/bk-light-scan.js`,
  `test/discovery.test.js`, `test/nobleTransport.test.js`
* Lazy `loadNoble(importer = (m) => import(m))`, poweredOn wait + state mapping, scan mutex,
  name/id/address matching, characteristic discovery by short/long UUID, inverted noble write flag.
* **Tests (no real noble):** address normalisation and match priority; `loadNoble` with a failing importer → `DependencyMissingError`; fallback to the second package name; fake noble object: `unauthorized` → `BluetoothUnavailableError` with macOS hint, no match → `DeviceNotFoundError`, write passes `withoutResponse = !withResponse`.

### 13. `feat: add BkLightDisplay facade with coalescing`
* **Files:** `src/BkLightDisplay.js`, `src/index.js`, `test/bkLightDisplay.test.js`
* `connect(options)` (default transport `NobleTransport`, size from variant), `sync`, `sendPng`,
  `close`, `scan`, brightness/rotation setters, `skipUnchanged`, latest-wins coalescing, events.
* **Tests:** pixels end-to-end through MockTransport, size auto-detection and the error when unknown,
  logical size swap at 90°, coalescing (superseded status), FIFO mode, unchanged skip and cache reset after reconnect,
  closed-state errors, option validation (`rotation: 45` → `RangeError`).

### 14. `docs: add examples, README usage and hardware test`
* **Files:** `README.md`, `examples/hello-canvas.js`, `examples/clock.js`, `examples/benchmark.js`,
  `test/hardware/display.hw.test.js`, `test/integration.napiCanvas.test.js`
* README: install (`npm install`; on macOS grant Bluetooth permission to the terminal; Linux D-Bus note),
  quick start, API table, rotation/alpha deviations from Python, throughput expectations, troubleshooting, attribution.
* **Tests:** `integration.napiCanvas.test.js` (skips if `@napi-rs/canvas` cannot load); the hardware test
  is skipped unless `BK_LIGHT_HW=1`.

---

## Definition of done (v1)

* `npm install --omit=optional && npm test` is green on macOS/Linux with no compiler.
* `npm install` on this Mac installs the `@stoprocent/noble` prebuild with no compile step and no sudo.
* `node bin/bk-light-scan.js` lists the panel. `node examples/hello-canvas.js` lights it.
* Benchmark figures are recorded in `docs/feasibility.md` §7.
