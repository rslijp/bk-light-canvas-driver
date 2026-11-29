# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-11-29

First release: a Node.js (ESM) port of the low-level BLE driver from
Bk-Light-AppBypass (Puparia, MIT).

### Added
- `BkLightDisplay.connect()` / `sync(canvas)` / `sendPng()` / `close()` facade with
  latest-wins coalescing, skip-unchanged frames, brightness and rotation, and size
  auto-detection from the panel variant (ACT1025 64×16, ACT1026 32×32).
- `DisplaySession`: handshake (stage 2 optional), frame ACKs, validation packet every 30
  frames, retry/reconnect like Python, write/connect watchdogs (`writeTimeoutMs`,
  `connectTimeoutMs`), prompt `close()`.
- `NobleTransport` over the optional `@stoprocent/noble` (lazy import, prebuilt binaries),
  with name / id / address matching, platform-specific Bluetooth help, chunked
  write-without-response, and `noble.stop()` after the last transport closes so Node can exit.
- `MockTransport` with fault injection, the `Transport` contract for custom links.
- Pure-JS PNG encoder (RGB8, filter 0), CRC-32 with zlib fast path, pixel transforms.
- `bk-light-scan` CLI, examples (`hello-canvas`, `clock`, `benchmark`, all with `--mock`),
  opt-in hardware test (`BK_LIGHT_HW=1 npm run test:hw`).

### Differences from the Python original
- Semi-transparent pixels are composited over black; 90°/270° on non-square panels
  rotate a swapped-size canvas losslessly; a wrong canvas size throws instead of scaling.
- Connection attempts inside the send retry loop are not nested, so a vanished panel fails
  after `1 + maxRetries` attempts instead of `(1 + maxRetries)²`.
- A CoreBluetooth UUID in `BK_LIGHT_ADDRESS` (as used with bleak on macOS) is accepted as an id.

### Known limitations
- Not yet verified on hardware: PNG acceptance by the firmware, long writes on each OS,
  throughput figures. `frameWrite: 'withoutResponse'` is experimental.
- After the last display closes, noble is stopped and cannot be restarted in the same process.

[0.1.0]: #010---2026-11-29
