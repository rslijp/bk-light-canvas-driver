# Architecture: bk-light-canvas-driver

Companion to [feasibility.md](feasibility.md). This document is the reference for
implementation. Where it differs from the Python original, the difference is
stated explicitly.

## 1. Principles

* **One job:** take pixels from a canvas and put them on the panel. No fonts, no scenes, no config files.
* **Layered and testable:** protocol, image and transport code are pure or injectable.
  Only `NobleTransport` touches hardware.
* **Zero mandatory runtime dependencies.** `@stoprocent/noble` is an `optionalDependency`
  loaded lazily. `@napi-rs/canvas` is a `devDependency` used by examples.
* **ESM only** (`"type": "module"`), Node ≥ 20, tests with `node:test` + `node:assert/strict`.
* Plain JavaScript with JSDoc types. A hand-written `index.d.ts` is optional later.

## 2. Module map

```
src/
  index.js                    public exports
  BkLightDisplay.js           facade: connect / sync / close, coalescing, options
  errors.js                   error classes
  log.js                      tiny logger (noop by default, BK_LIGHT_DEBUG=1 → stderr)
  protocol/
    constants.js              UUIDs, handshake bytes, ACK patterns, defaults
    frame.js                  buildFrame(png) → Uint8Array
    ackWatcher.js             AckWatcher: classify notifications, expect(kind, timeout)
  image/
    crc32.js                  crc32(bytes) – zlib.crc32 or table fallback
    png.js                    encodePngRgb(rgb, w, h) → Uint8Array
    transform.js              flattenAlpha, rotateRgb, applyBrightness, fitRgba
    canvasSource.js           readRgba(source) → {width,height,data}
    pipeline.js               renderFrame(source, opts) → png bytes
  transport/
    Transport.js              interface docs + assertTransport() + base class
    MockTransport.js          scriptable fake device (tests, dry-run)
    NobleTransport.js         BLE via @stoprocent/noble (lazy import)
    discovery.js              matchPeripheral(), normaliseAddress(), scan()
  session/
    DisplaySession.js         handshake state machine, sendFrame with retry/reconnect
bin/
  bk-light-scan.js            list LED_BLE_* devices (name, id, address, rssi)
examples/
  hello-canvas.js             draw with @napi-rs/canvas and sync
  clock.js                    animated example (shows coalescing)
  benchmark.js                measure fps on hardware
test/
  *.test.js                   unit tests (no hardware)
  helpers/pngDecode.js        minimal PNG reader used to verify the encoder
  hardware/*.hw.test.js       opt-in, BK_LIGHT_HW=1
```

```mermaid
flowchart TD
  App[User code: draws on canvas] -->|sync canvas| D[BkLightDisplay]
  D --> P[image/pipeline]
  P --> CS[canvasSource] --> T[transform] --> PNG[png + crc32]
  D --> S[session/DisplaySession]
  S --> F[protocol/frame]
  S --> A[protocol/ackWatcher]
  S --> TR{{Transport interface}}
  TR --> N[NobleTransport]
  TR --> M[MockTransport]
  N -.lazy import.-> NOBLE[(@stoprocent/noble)]
  N --> DISC[transport/discovery]
```

Dependency rule: arrows point downward only. `image/` and `protocol/` import nothing from
`session/`, `transport/` or the facade. `session/` knows the `Transport` *interface*, never noble.

## 3. Responsibilities

| Module | Responsibility | Pure? |
|---|---|---|
| `protocol/constants.js` | All magic bytes (frozen plain number arrays, because a `Uint8Array` with elements cannot be frozen; `toBytes()` copies one into a `Uint8Array` for writing) and default timings. Single source of truth. | yes |
| `protocol/frame.js` | `buildFrame(png)`: header + CRC32 + payload. Validates length ≤ 65 520. | yes |
| `protocol/ackWatcher.js` | Receives every notification, classifies it (`stage1`, `stage2`, `frame`, `unknown`), and resolves pending expectations. Records the detected panel variant. | yes (timers injected) |
| `image/crc32.js` | CRC-32 (IEEE, as `binascii.crc32` / zlib). | yes |
| `image/png.js` | Minimal PNG encoder, RGB8. | yes |
| `image/transform.js` | RGBA→RGB flatten, rotation, brightness, size fitting. | yes |
| `image/canvasSource.js` | Duck-typed extraction of RGBA pixels. **Copies** the data, so the caller may keep drawing. | yes |
| `image/pipeline.js` | Composes the above: `source → rgba → fit → flatten → rotate → brightness → png`. | yes |
| `transport/*` | Byte pipe to the device: connect, write, notifications, disconnect events. | no |
| `session/DisplaySession.js` | Protocol state machine on top of a `Transport`: handshake once per connection, frame send + ACK, validation counter, retry + reconnect. Serialises sends. | no |
| `BkLightDisplay.js` | Public API, option validation, coalescing of `sync()` calls, skip-unchanged, events. | no |

## 4. Public API

```js
import { BkLightDisplay } from 'bk-light-canvas-driver';
```

### 4.1 `BkLightDisplay.connect(options) → Promise<BkLightDisplay>`

| Option | Type | Default | Notes |
|---|---|---|---|
| `id` | string | — | CoreBluetooth UUID (macOS) or noble id. Exact, case-insensitive, dashes ignored. |
| `address` | string | `env.BK_LIGHT_ADDRESS` | MAC, any separator. Not available on macOS. A value that is not 12 hex digits (a CoreBluetooth UUID, as bleak users on macOS have) is used as `id`. The env var is ignored when `id`, `address` or `name` is passed. |
| `name` | string | `'LED_BLE_'` | Advertised local name **prefix**. Used if no `id`/`address`. |
| `width`, `height` | number | from detected variant | Physical panel size. If omitted: ACT1026 → 32×32, ACT1025 → 64×16. If omitted and the variant is unknown, `connect` throws a `BkLightError`. In practice an unknown panel already fails the stage-1 handshake (exact-match ACKs, as in Python). |
| `brightness` | number 0..1 | `1` | Settable later via `display.brightness = x`. Values > 1 are allowed (Pillow semantics) but clamp per channel. |
| `rotation` | 0 \| 90 \| 180 \| 270 | `0` | Counter-clockwise, like Pillow `Image.rotate`. Settable later. |
| `fit` | `'exact'` \| `'crop'` | `'exact'` | See §6.4. |
| `coalesce` | boolean | `true` | Latest-wins for overlapping `sync()` calls. |
| `skipUnchanged` | boolean | `true` | Do not resend byte-identical PNGs. |
| `transport` | Transport | `new NobleTransport(selector)` | Inject `MockTransport` for tests and dry runs. |
| `ackTimeoutMs` | number | `5000` | Python: 5 s. |
| `handshakeDelayMs` | number | `200` | Python `delay` default 0.2 s after handshake steps. |
| `frameDelayMs` | number | `50` | Pause after each frame ACK. Python default 0.2 s; config uses 0.05 s. Tune on hardware. |
| `validationEvery` | number | `30` | Send `FRAME_VALIDATION` every N frames. `0` disables. |
| `maxRetries` | number | `3` | Retries after the first attempt (total attempts = 1 + maxRetries), as in Python. |
| `reconnectDelayMs` | number | `2000` | |
| `scanTimeoutMs` | number | `6000` | |
| `writeTimeoutMs` | number | `10000` | Watchdog per GATT write. A write that never settles fails with a retryable `TransportError` instead of hanging. |
| `connectTimeoutMs` | number | `20000` | Watchdog per `transport.connect()` (adapter wait + scan + GATT connect). On expiry the attempt is aborted (`peripheral.cancelConnect()`) and retried. |
| `frameWrite` | `'withResponse'` \| `'withoutResponse'` | `'withResponse'` | **Experimental** escape hatch (feasibility R3). `NobleTransport` splits unacknowledged writes into `MTU − 3`-byte chunks (20 when the MTU is unknown); whether the panel reassembles chunked frames is untested. |
| `logger` | `{debug,info,warn}` | noop / env | `BK_LIGHT_DEBUG=1` logs TX/RX hex like Python `log_notifications`. |

### 4.2 Instance

```ts
class BkLightDisplay extends EventEmitter {
  readonly width: number;          // logical canvas width expected by sync()
  readonly height: number;         // logical canvas height (swapped for 90/270)
  readonly panelWidth: number;     // physical
  readonly panelHeight: number;
  readonly variant: 'ACT1026' | 'ACT1025' | 'unknown';
  brightness: number;
  rotation: 0 | 90 | 180 | 270;
  readonly connected: boolean;

  sync(source: CanvasLike | ImageDataLike): Promise<SyncResult>;
  sendPng(png: Uint8Array): Promise<SyncResult>;   // low level; no transforms
  close(): Promise<void>;                          // idempotent

  static scan(opts?: { timeoutMs?: number; name?: string; all?: boolean }): Promise<DeviceInfo[]>;  // all: every BLE device
  // events: 'connect', 'disconnect', 'reconnect' (attempt), 'frame' (SyncResult), 'error'
}

type SyncResult = {
  status: 'sent' | 'superseded' | 'unchanged';
  bytes: number;         // frame length on the wire (0 if not sent)
  durationMs: number;
};
type DeviceInfo = { id: string; address: string | null; name: string; rssi: number };
```

`sync()` snapshots the pixels **synchronously** before returning its promise, so the
caller can redraw immediately. It rejects with typed errors (§7). After `close()`, it rejects
with `DisplayClosedError`.

### 4.3 Usage example

```js
import { createCanvas } from '@napi-rs/canvas';
import { BkLightDisplay } from 'bk-light-canvas-driver';

const display = await BkLightDisplay.connect({ name: 'LED_BLE_', brightness: 0.3 });
const canvas = createCanvas(display.width, display.height);
const ctx = canvas.getContext('2d');

ctx.fillStyle = '#000';
ctx.fillRect(0, 0, canvas.width, canvas.height);
ctx.fillStyle = '#0fa';
ctx.font = '12px sans-serif';
ctx.fillText('Hi!', 2, 12);

await display.sync(canvas);
await display.close();
```

Lower-level pieces are exported for advanced use and tests: `DisplaySession`,
`MockTransport`, `NobleTransport`, `buildFrame`, `encodePngRgb`, `renderFrame`,
`crc32`, the error classes and `constants`.

## 5. Protocol

All values come from `bk_light/display_session.py`.

### 5.1 GATT

| Role | UUID | noble short form | Use |
|---|---|---|---|
| Write | `0000fa02-0000-1000-8000-00805f9b34fb` | `fa02` | handshake, frames, validation |
| Notify | `0000fa03-0000-1000-8000-00805f9b34fb` | `fa03` | ACKs |

noble reports SIG-base UUIDs in short, lower-case, dash-less form. `NobleTransport`
normalises both forms before comparing.

### 5.2 Messages

Every message starts with its own total length as uint16 little-endian (e.g. `08 00` = 8 bytes).
This is an observation from the constants, and the frame header follows it too.

| Name | Direction | Bytes (hex) | Write mode |
|---|---|---|---|
| `HANDSHAKE_FIRST` | host→dev | `08 00 01 80 0E 06 32 00` | without response |
| `ACK_STAGE_ONE` (ACT1026, 32×32) | dev→host | `0C 00 01 80 81 06 32 00 00 01 00 01` | notify |
| `ACK_STAGE_ONE_ALT` (ACT1025, 64×16) | dev→host | `0B 00 01 80 83 06 32 00 00 01 00` | notify |
| `HANDSHAKE_SECOND` | host→dev | `04 00 05 80` | without response |
| `ACK_STAGE_TWO` (ACT1026) | dev→host | `08 00 05 80 0B 03 07 02` | notify |
| `ACK_STAGE_TWO_ALT` (ACT1025) | dev→host | `08 00 05 80 0E 03 07 01` | notify |
| frame | host→dev | see 5.3 | **with response** |
| `ACK_STAGE_THREE` | dev→host | `05 00 02 00 03` | notify |
| `FRAME_VALIDATION` | host→dev | `05 00 00 01 00` | without response, no ACK awaited |

ACKs are matched by **exact byte equality**, as in Python. Anything else is classified
`unknown` and logged at debug level. The stage-one variant sets `variant`.

### 5.3 Frame layout

```
offset size  value
0      2     totalLength = pngLength + 15      (uint16 LE)
2      1     0x02
3      2     0x00 0x00
5      2     pngLength                         (uint16 LE)
7      2     0x00 0x00
9      4     CRC32(png)                        (uint32 LE, IEEE / zlib)
13     1     0x00
14     1     0x65
15     n     PNG file bytes
```

Constraint: `pngLength ≤ 65535 − 15`. `buildFrame` throws `RangeError` otherwise.

### 5.4 PNG produced

`89 50 4E 47 0D 0A 1A 0A`, `IHDR` (width, height, bit depth 8, colour type 2 RGB,
compression 0, filter 0, interlace 0), one `IDAT` = `deflateSync(rows)` where every row
is `0x00` (filter None) + `width*3` bytes, then `IEND`. Python sends Pillow output of an
`RGB` image, so the colour type matches.

### 5.5 Sequence

```mermaid
sequenceDiagram
  participant H as Host (DisplaySession)
  participant D as Panel
  Note over H,D: connect, subscribe fa03 (once per connection)
  H->>D: HANDSHAKE_FIRST (no rsp)
  D-->>H: ACK_STAGE_ONE | _ALT  (timeout 5 s → error)
  Note over H: sleep handshakeDelayMs
  H->>D: HANDSHAKE_SECOND (no rsp)
  alt ACK within 5 s
    D-->>H: ACK_STAGE_TWO | _ALT
  else timeout
    Note over H: tolerated: stage two skipped
  end
  Note over H: sleep handshakeDelayMs, primed = true
  loop each frame
    H->>D: frame (write with response, long write if > MTU)
    D-->>H: ACK_STAGE_THREE (timeout 5 s → error)
    opt every 30th frame
      H->>D: FRAME_VALIDATION (no rsp)
    end
    Note over H: sleep frameDelayMs
  end
```

**Race avoidance:** the session calls `watcher.expect(kind, timeoutMs, signal, {deferTimer:true})`
*before* issuing the write (so an ACK that arrives during the write is kept), awaits the
write, then starts the ACK timer and awaits the expectation. Python does the same: it clears
the events, awaits the write, then waits 5 s. The write itself is bounded by `writeTimeoutMs`. If the write throws, the expectation is
cancelled so that no unhandled rejection is left behind.

## 6. Image pipeline

`renderFrame(source, { panelWidth, panelHeight, rotation, brightness, fit })`:

1. **readRgba(source):** canvas-like → `getContext('2d').getImageData(0,0,w,h)`.
   ImageData-like → used directly. The result is always copied into a fresh `Uint8Array`.
   It throws `TypeError` for anything else.
2. **fit:** the logical size is `panelW×panelH`, or `panelH×panelW` for rotation 90/270.
   * `'exact'` (default): a size mismatch throws `SizeMismatchError`, naming expected vs got.
     Rationale: scaling pixel art silently produces blur. Users size their canvas from
     `display.width/height`.
   * `'crop'`: take the top-left region and pad missing pixels with black. No scaling.
3. **flattenAlpha → RGB:** `c' = round(c·a/255)` (composite over black). *Deviation:*
   Pillow's `convert("RGB")` drops alpha without compositing. Canvas data is
   non-premultiplied, so with Pillow semantics semi-transparent pixels would show at full
   strength. Compositing over black is the visually expected result. Fully transparent pixels
   give black either way.
4. **rotate (counter-clockwise):** 0/90/180/270 only (other values → `RangeError`).
   * Square panels: identical to Pillow `rotate(angle, expand=False)`.
   * Non-square panels (64×16): Pillow with `expand=False` rotates about the centre and
     crops, so only a 16×16 centre region survives at 90/270. That output is useless.
     *Deviation:* we instead expect a canvas of the swapped size (16×64) and rotate it
     losslessly onto 64×16. 0° and 180° behave exactly like Pillow.
5. **applyBrightness:** `c' = min(255, trunc(c·b))` in float32, which matches `ImageEnhance.Brightness`
   (`Image.blend` with black truncates with a `(UINT8)` cast: 255 × 0.5 → 127).
   Python applies rotate before brightness. Both are per-pixel operations, so the order does not matter.
6. **encodePngRgb.**

`sendPng(png)` bypasses steps 1–5. It is for callers who already have PNG bytes in the
panel's native orientation.

## 7. Errors, retries and concurrency

### 7.1 Error classes (`src/errors.js`)

All errors extend `BkLightError` (`name`, `code`, optional `cause`).

| Class | `code` | Thrown when |
|---|---|---|
| `DependencyMissingError` | `ERR_BKLIGHT_DEPENDENCY` | noble cannot be imported |
| `BluetoothUnavailableError` | `ERR_BKLIGHT_BLUETOOTH` | adapter state `poweredOff`, `unauthorized` (message explains the macOS permission), `unsupported` |
| `DeviceNotFoundError` | `ERR_BKLIGHT_NOT_FOUND` | scan timed out without a match |
| `AckTimeoutError` | `ERR_BKLIGHT_ACK_TIMEOUT` | an expected ACK did not arrive (`stage` property) |
| `TransportError` | `ERR_BKLIGHT_TRANSPORT` | write, subscribe or connect failed, or unexpected disconnect |
| `SizeMismatchError` | `ERR_BKLIGHT_SIZE` | canvas size ≠ logical size with `fit:'exact'` |
| `DisplayClosedError` | `ERR_BKLIGHT_CLOSED` | use after `close()` |

### 7.2 Retry strategy (`DisplaySession.sendFrame`)

Mirrors Python:

```
attempt = 0
loop:
  attempt++
  try:
    ensureConnected()            // connect + subscribe; resets primed=false
    if !primed: handshake()      // stage 2 timeout tolerated
    send frame, await ACK3
    validation counter++ → maybe send FRAME_VALIDATION
    sleep frameDelayMs; return
  catch (retryable: AckTimeoutError | TransportError | DeviceNotFoundError):
    primed = false; framesSinceValidation = 0
    disconnect (safe, swallow errors)
    if attempt > maxRetries: throw last error
    emit 'reconnect'; sleep reconnectDelayMs
```

* *Deviation:* Python's `_connect` has its own retry loop nested inside `send_frame`'s, so a
  vanished panel costs `(1 + maxRetries)²` scans (≈ 2 min with defaults) before an error.
  Here `ensureConnected` retries on its own only in `open()`; inside the loop above it makes a
  single attempt, so every operation gives up after `1 + maxRetries` connection attempts
  (≈ 4 × (scan 6 s + backoff 2 s) ≈ 30 s with defaults).
* `DeviceNotFoundError` is retryable: Python raises `BleakError("... was not found")` from
  `_connect`, which both retry loops catch. This is what lets a power-cycled panel recover.
* `session.open()` (used by `BkLightDisplay.connect`) mirrors Python `__aenter__`: it runs
  `ensureConnected` (with its retries) first, then the handshake under the retry loop.
* Errors thrown by a transport's `connect`/`write` that are not `BkLightError`s are wrapped in
  `TransportError` (with `cause`) and therefore retried. This is close to Python, whose generic
  `except Exception` branch retries everything. A transport can opt out by throwing a
  non-retryable `BkLightError` (e.g. `BluetoothUnavailableError`).
* Non-retryable errors (`SizeMismatchError`, `RangeError`, `DependencyMissingError`,
  `BluetoothUnavailableError`, `DisplayClosedError`) are thrown immediately.
* An unexpected disconnect (transport `onDisconnect`) sets `primed = false` and fails
  any pending ACK expectation with `TransportError`, so the retry happens at once instead of
  after a 5 s timeout.
* `close()` aborts sleeps, pending waits, writes and connects (an `AbortController` is
  threaded through `sleep`/`expect`/`write`/`connect`), disconnects, and only then awaits the
  in-flight operation, so shutdown is quick even if the BLE stack never answers.
* Timers come from an injectable `clock` (`{ setTimeout, clearTimeout }`), so tests can run with
  millisecond timeouts or `node:test` mock timers.

### 7.3 Concurrency

* `DisplaySession` processes one frame at a time (internal promise chain).
* `BkLightDisplay` coalescing (`coalesce: true`), latest wins:
  * State: `inFlight` (frame being sent) and `pending` (at most one frame waiting).
  * `sync()` renders the PNG eagerly (cheap, under 1 ms for 64×16). If nothing is in flight, it sends.
    Otherwise it replaces `pending`. The replaced frame's promise resolves with
    `{status:'superseded'}`, not a rejection, because dropping stale frames is expected.
  * When the in-flight frame finishes, `pending` (if any) is sent next.
  * Errors reject only the promise of the frame that failed. The next pending frame still
    gets its own attempt.
* `coalesce: false` queues every frame (FIFO), which is useful for deterministic tests.
* `skipUnchanged`: if the PNG bytes equal the last successfully sent PNG, resolve
  `{status:'unchanged'}` without I/O. The cache is cleared on reconnect, so the first frame
  after a reconnect is always sent.
  The comparison is made when a frame is dispatched (not when `sync()` is called), so it is
  always against what the panel is actually showing. The cache is also cleared on disconnect
  and after a failed frame.
* `'error'` events are emitted only when a listener is attached (an unhandled `'error'`
  would throw); the failing `sync()` promise always rejects.

## 8. Transport interface

```js
/** @interface */
class Transport {
  /** @returns {Promise<void>} connect + discover characteristics + subscribe notify */
  async connect() {}
  /** @returns {Promise<void>} idempotent, never throws */
  async disconnect() {}
  /** @param {Uint8Array} bytes  @param {{withResponse: boolean}} opts */
  async write(bytes, opts) {}
  /** @param {(data: Uint8Array) => void} cb  @returns {() => void} unsubscribe */
  onNotify(cb) {}
  /** Unexpected link loss only; a requested disconnect() does not fire it.
   *  @param {(reason?: Error) => void} cb  @returns {() => void} unsubscribe */
  onDisconnect(cb) {}
  /** @type {boolean} */ get connected() {}
  /** @type {{id?:string,address?:string,name?:string,mtu?:number}} */ get info() {}
}
```

`assertTransport(obj)` checks the shape at runtime, so custom transports (serial,
WebSocket bridge, Web Bluetooth) can be injected.

**`NobleTransport(selector, { scanTimeoutMs, logger })`**
1. `const noble = await loadNoble()`: `import('@stoprocent/noble')`, falling back to
   `import('@abandonware/noble')`, else `DependencyMissingError`. The result is cached.
2. Wait for `poweredOn` via the `stateChange` event, with a timeout (noble's
   `waitForPoweredOnAsync` ignores `unauthorized` and would only time out). `unauthorized` / `poweredOff` / `unsupported` → `BluetoothUnavailableError`.
3. Scan (module-level mutex, no service filter because the advertised services are unknown).
   `allowDuplicates` is `true` and results are deduplicated by id: the local name often
   arrives only in the scan response, so a single de-duplicated advertisement may lack it. Stop when `matchPeripheral(p, selector)` is true or on
   `scanTimeoutMs` → `DeviceNotFoundError`.
4. `peripheral.connectAsync()`, `discoverSomeServicesAndCharacteristicsAsync([], ['fa02','fa03'])`,
   `notifyChar.subscribeAsync()`, and `notifyChar.on('data', …)`. Listen for `peripheral.once('disconnect')`.
5. `write(bytes, {withResponse})` calls `writeChar.writeAsync(Buffer.from(bytes), !withResponse)`.
   Note noble's inverted flag (`withoutResponse`). Unacknowledged writes larger than
   `MTU − 3` are split into chunks of that size (20 bytes when the MTU is unknown).
6. `disconnect()` unsubscribes (ignoring errors), waits 100 ms (as Python does), then calls `disconnectAsync()`.
   It is used by the retry path and keeps noble running.
7. `close()` (called once by `DisplaySession.close()`) disconnects and releases the
   transport's hold on noble. noble's native binding keeps the process alive, so when the
   last live user (open `NobleTransport` or running `scanDevices()`) goes away, `noble.stop()`
   is called (if present). **A stopped noble cannot be restarted in the same process**: open
   the next display before closing the previous one if a program needs several in sequence.

**`MockTransport({ variant = 'ACT1025', ackDelayMs = 0, skipStageTwo = false, autoAck = true, mtu = 185 })`**
is a scripted device (`variant: 'unknown'` never answers stage 1; `autoAck: false` answers nothing,
use `notify(bytes)` to inject notifications):
* It records every write (`writes: {bytes, withResponse}[]`).
* It auto-responds like the real panel: `HANDSHAKE_FIRST` → stage-1 ACK of the configured
  variant. `HANDSHAKE_SECOND` → stage-2 ACK (or silence if `skipStageTwo`). A frame write
  whose header and CRC are valid → `ACK_STAGE_THREE`.
* Fault injection: `dropAckOnce(kind, times?)`, `failNextWrite(error)`, `hangNextWrite()`,
  `hangNextConnect()`, `disconnectAfterWrites(n)`, `failConnect(times)`, `simulateDisconnect()`.
* It can parse received frames back into PNG bytes (`lastPng()`, `frames()`) for end-to-end
  assertions, and counts connections (`connectCount`).

**`discovery.js`** (pure, unit-tested): `normaliseAddress('31:C3:BD:32:14:7A') → '31c3bd32147a'`.
`matchPeripheral({id,address,advertisement:{localName}}, selector)` applies the priority
id > address > name-prefix.

## 9. Extension points (not in v1)

* **PanelGroup** (port of `PanelManager`): `PanelGroup.connect({ tile:{w,h}, columns, rows,
  panels:[{id|address, x, y, rotation?, brightness?}] })` slices one large canvas into
  per-panel RGBA regions (a crop in `transform.js`) and calls `session.sendFrame` on all panels
  in parallel. Connections are made sequentially because of the noble scan mutex.
* Other transports: `SerialTransport`, `WebBluetoothTransport` (browser build: the same
  `image/` and `protocol/` code with `CompressionStream('deflate')` replacing `zlib`).
* PNG filter heuristics (Sub/Up) for better compression, if hardware shows throughput gains.

## 10. Testing strategy

### 10.1 Unit tests (`npm test` → `node --test`, no hardware, no native deps)

| Area | Tests |
|---|---|
| `crc32` | standard vector `"123456789"` → `0xCBF43926`; empty input → 0; the table fallback equals `zlib.crc32` over random buffers |
| `png` | decode with `test/helpers/pngDecode.js` (chunk walk + CRC check + `inflateSync` + unfilter): signature, IHDR fields, chunk CRCs, round-trip of pixels for 1×1, 32×32 and 64×16 |
| `frame` | header bytes for a known 3-byte payload (hand-computed expected array); length/CRC little-endian; `RangeError` over limit |
| `transform` | flatten (a = 0, 128, 255); rotate 90/180/270 on a 2×3 labelled grid (CCW, swapped dims); 4 × 90° = identity; brightness 0, 0.5, 1, 2 (clamp); fit exact mismatch throws; crop pads black |
| `canvasSource` | a fake canvas object (duck-typed); ImageData-like; copy semantics (mutating the source after the call does not change the snapshot); bad inputs → `TypeError` |
| `ackWatcher` | classification of all 5 ACK patterns + unknown; variant detection; `expect` resolves and times out; cancel; ACK arriving before `expect` is ignored (no stale satisfaction) |
| `discovery` | address normalisation; id/address/name-prefix priority; macOS-style empty address |
| `DisplaySession` (with `MockTransport`) | full handshake byte sequence; stage-2 timeout tolerated; frame written with `withResponse:true`; validation sent after the 30th frame and counter reset; handshake only once per connection; ACK timeout → reconnect → re-handshake → success; give up after `1 + maxRetries` attempts with `AckTimeoutError`; disconnect mid-frame triggers an immediate retry; non-retryable errors are not retried |
| `BkLightDisplay` (with `MockTransport`) | `sync(fakeCanvas)` sends a PNG whose pixels match after rotation/brightness; size from detected variant; logical size swapped at 90°; coalescing: 3 rapid syncs → first sent, second superseded, third sent; `skipUnchanged`; `close()` idempotent and rejects later syncs; `sendPng` bypasses transforms |
| `NobleTransport` | `loadNoble` error path with an injected importer (no real noble); state mapping (`unauthorized` → error text) using a fake noble object |
| integration (optional, skipped if `@napi-rs/canvas` is missing) | a real `@napi-rs/canvas` canvas → `sync` → MockTransport → decoded PNG equals the drawn pixels |

Timing: every test injects small timeouts (`ackTimeoutMs: 20`, `reconnectDelayMs: 0`,
`handshakeDelayMs: 0`), so the suite runs in under 2 s.

### 10.2 Needs hardware (`BK_LIGHT_HW=1 npm run test:hw`, manual)

* Discovery on macOS by name prefix, then by pinned `id`.
* Handshake on ACT1025 (64×16) and, if available, ACT1026 (32×32): variant detection.
* PNG acceptance by the firmware (R1); colours, rotation and brightness verified visually
  (`examples/hello-canvas.js` draws corner markers like the Python `red_corners.py`).
* Long write over MTU (noisy frame, ~3 kB) on each OS (R3).
* Reconnect: power-cycle the panel during `examples/clock.js`. It must recover without a restart.
* Throughput: `examples/benchmark.js` reports fps for flat vs noisy content. Write the
  results back into feasibility §7.
