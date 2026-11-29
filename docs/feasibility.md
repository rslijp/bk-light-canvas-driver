# Feasibility study: BK-Light LED matrix driver for Node.js

Status: accepted · Date: 2026-11-29

## 1. Goal

Port the low-level part of the Python project *Bk-Light-AppBypass* (by Puparia, MIT) to
Node.js (JavaScript, ESM) so that a program can draw on an HTML5-canvas-compatible
surface and push it to the panel with a single call:

```js
await display.sync(canvas);
```

Constraints from the user: default installations only, **no root/admin rights**, a small,
structured codebase with unit tests and documentation.

## 2. Key finding: the panel is driven over Bluetooth LE, not USB

The user expected the panel to be "connected on USB". The evidence says otherwise:

| Evidence | Observation |
|---|---|
| Reference code | `bk_light/display_session.py` uses only `bleak` (a BLE library). There is no serial, HID or libusb code in the project. |
| Device identity | The panel advertises over BLE as `LED_BLE_*` and is addressed by a BLE MAC (`config.yaml`: `31:C3:BD:32:14:7A`). |
| Serial ports on this Mac | `/dev/cu.*` lists only `Bluetooth-Incoming-Port` and `debug-console`. No USB-serial adapter is present. |
| USB tree on this Mac | `system_profiler SPUSBDataType` / `ioreg -p IOUSB` list only a VIA Labs hub and a Realtek LAN adapter. No device that could be the panel enumerates. |

**Conclusion:** the USB cable powers the panel. It carries no data. The driver
therefore talks **Bluetooth Low Energy (GATT)**. To leave room for other links, the
driver works through a small **`Transport` interface** (see `architecture.md`). That
way a USB/serial or WebSocket-bridge transport could be added later without touching
the protocol or image code, if a firmware variant ever offers one.

> User action to confirm: with the panel powered from a plain USB charger (not the Mac),
> run the scan tool. If `LED_BLE_…` appears, the panel works without the Mac's USB port.

## 3. What has to be ported

| Python piece | Node.js replacement | Difficulty |
|---|---|---|
| `bleak` BLE client | `@stoprocent/noble` (see §4) behind a `Transport` interface | medium (native addon, but prebuilt) |
| Pillow decode → RGB → rotate → brightness → PNG encode | Pure-JS transforms on RGBA buffers + tiny PNG encoder (`node:zlib` deflate + CRC32) | low |
| `build_frame` (15-byte header + CRC32 + PNG) | `buildFrame()` with `Uint8Array`/`DataView` | trivial |
| `AckWatcher` (asyncio Events) | Promise-based ack matcher with timeouts | low |
| `BleDisplaySession` (handshake, retries, reconnect, validation every 30 frames) | `DisplaySession` state machine | medium |
| `PanelManager` (multi-panel slicing) | Not in v1. The design allows a `PanelGroup` later (architecture §9). | — |

Not ported, because they are out of scope for a "sync a canvas" driver: fonts, text
rendering, the clock/counter scripts, config.yaml loading and the native text-scroll
protocol. Canvas covers drawing.

## 4. BLE library choice (no root)

### 4.1 Candidates

| Library | Platforms | Root needed? | Native build at install? | Maintenance | Verdict |
|---|---|---|---|---|---|
| **`@stoprocent/noble` 2.8.x** | macOS (CoreBluetooth), Linux (HCI socket **or BlueZ D-Bus**), Windows 10+ (WinRT) | macOS: no. Linux: no with the D-Bus binding; HCI binding needs a one-time `setcap`. Windows: no | **No.** It ships N-API prebuilds for darwin x64+arm64 (universal), linux x64/arm64/arm (glibc+musl), win32 x64/ia32 | Active (published 2026-11). Promise API (`connectAsync`, `writeAsync`, `waitForPoweredOnAsync`, …) | **Chosen** |
| `@abandonware/noble` 1.9.2-26 | macOS, Linux (HCI), Windows | as above, but Linux HCI only (needs `setcap` or root) | **Yes.** The npm tarball has no `prebuilds/` folder, so `node-gyp` must compile (Xcode CLT on macOS, build-essential on Linux) | Last publish 2025-02 | Fallback only (same API surface) |
| `node-ble` | Linux only (BlueZ D-Bus) | no (user in `bluetooth` group / polkit) | no | moderate | Rejected: no macOS |
| Web Bluetooth (`navigator.bluetooth`) | Chromium browsers (macOS/Win/Linux/Android) | no | n/a | n/a | Not for Node. The canvas-duck-typing design keeps a future `WebBluetoothTransport` possible |

Verification done for this study: `npm pack --dry-run` showed the file lists of both
noble packages. `@stoprocent/noble` contains `prebuilds/darwin-x64+arm64/node.napi.node`
and others. `@abandonware/noble` has only `binding.gyp`. This Mac happens to have
Xcode Command Line Tools, so either package would install here. But "default installation,
no root" argues for prebuilt binaries: installing CLT on a fresh Mac needs an admin
password.

**Decision:** `@stoprocent/noble` is an **`optionalDependency`**. It is loaded lazily with
`await import()` inside `NobleTransport` only. The core library, the PNG and protocol code,
`MockTransport` and the whole test suite run without it. If it is missing, or its
install failed, `NobleTransport.connect()` throws a `DependencyMissingError` that names the
package to install. The loader also tries `@abandonware/noble` when
`@stoprocent/noble` is absent, because the two share the callback and event API used here.

### 4.2 No-root analysis per OS

| OS | What works without root | One-time caveat |
|---|---|---|
| **macOS** (target machine) | CoreBluetooth, a normal user process. | macOS asks for **Bluetooth permission (TCC)** for the *host app* (Terminal, iTerm2, VS Code…) on first use. Until granted, noble reports state `unauthorized`. Fix: System Settings → Privacy & Security → Bluetooth → enable the terminal app. No sudo involved. The driver maps `unauthorized` to a clear `BluetoothUnavailableError` message. |
| **Linux** | `NOBLE_BINDINGS=dbus` + `npm i dbus-next` uses the system BlueZ daemon (user must be allowed by polkit/`bluetooth` group, the default on desktop distros). | The default HCI binding needs `sudo setcap cap_net_raw,cap_net_admin+eip $(readlink -f $(which node))` **once**. That needs admin rights, so we document D-Bus as the no-root path. |
| **Windows 10 1703+** | WinRT binding, a normal user process. | Needs a BLE 4.0+ adapter supported by the Windows stack. Not tested by us. |

## 5. Canvas

The driver does not depend on any canvas package. It accepts, by duck typing:

1. any object with `width`, `height` and `getContext('2d').getImageData(0,0,w,h)`.
   This covers `@napi-rs/canvas`, `canvas` (node-canvas), `OffscreenCanvas` and a browser `HTMLCanvasElement`;
2. an `ImageData`-like object `{ width, height, data: Uint8ClampedArray|Uint8Array }` in RGBA order.

**Recommendation for examples:** `@napi-rs/canvas` (Skia, prebuilt binaries for all
major platforms via per-platform optional deps, no compiler, no system libs, no root).
It is a `devDependency`, so it is used only by examples and one integration test. `canvas`
(node-canvas) also works but may need Cairo/Pango system packages on some systems.

## 6. Image pipeline and PNG

* PNG encoder in pure JS: signature + `IHDR` (8-bit, colour type 2 = RGB, no interlace)
  + one `IDAT` (`zlib.deflateSync` of scanlines with filter byte 0) + `IEND`. About 80 lines.
  CRC32 uses `zlib.crc32` when it exists (Node ≥ 20.15 / 22.2; present on this
  machine's Node 24.6). Otherwise a 256-entry table implementation is used. Both are tested against
  the standard vector `crc32("123456789") = 0xCBF43926`.
* Transforms (on RGBA `Uint8Array`): alpha flatten onto black, rotate 0/90/180/270,
  brightness scale (`v * b`, same as Pillow `ImageEnhance.Brightness`, which blends with black).
* No Pillow or `sharp` dependency is needed.

## 7. Throughput: honest expectations

Each frame is a single GATT **write-with-response** of `15 + pngLength` bytes, followed by a
wait for the device's `ACK_STAGE_THREE` notification. The Python author notes that the
acknowledged write is "slower but much more stable on ACT1025". We keep it.

A write larger than the ATT MTU becomes a *long write* (prepare-write × N + execute).
Each prepare-write waits for a response, so this costs about one connection interval
(≈ 15–30 ms on macOS) per `MTU − 5` bytes.

| Content (64×16 or 32×32) | Typical PNG size | Chunks @ MTU 185 | Chunks @ MTU 23 | Rough frame time | Rough rate |
|---|---|---|---|---|---|
| Flat colours, text, clock | 100–400 B | 1–3 | 6–20 | 60–250 ms | **4–10 fps** |
| Gradients / anti-aliased art | 0.6–1.5 kB | 4–9 | 30–80 | 0.15–1.5 s | 1–5 fps |
| Noise / photos (incompressible) | ~3.1 kB (raw is 3 088 B) | ~17 | ~155 | 0.4–3 s+ | 0.3–2 fps |

Add the configurable post-frame delay (`frameDelayMs`, default 50 ms) and the
device's own PNG decode time. **Expect a few frames per second for typical UI content.
It is not a video link.** Mitigations built into the design:

* **Frame coalescing (latest wins):** a `sync()` call made while a frame is in flight
  replaces any older pending frame instead of queueing, so the panel never lags behind.
* **Skip unchanged frames:** identical PNG bytes are not resent (opt-out).
* Content guidance in the README: flat colours compress best.

Real numbers must be measured on hardware (`examples/benchmark.js`, see the implementation plan).

## 8. Device discovery

* On macOS, CoreBluetooth **does not expose MAC addresses**. noble reports
  `peripheral.address` as empty or `unknown`, and `peripheral.id` is a per-Mac UUID.
  The MAC in the Python `config.yaml` therefore cannot be used on macOS.
* The driver matches on (in priority order) `id` (exact, case-insensitive), `address`
  (normalised: lower-case, separators removed; Linux/Windows), and `name` (advertised local
  name **prefix**, default `LED_BLE_`). With no selector, the first `LED_BLE_*` device is used.
* A `bk-light-scan` CLI (`bin/`) lists matching devices with name, id, address and RSSI, so
  the user can pin an `id` on macOS.

## 9. Risks and unknowns

| # | Risk / unknown | Impact | Mitigation |
|---|---|---|---|
| R1 | The firmware's PNG decoder may be picky about chunk layout or filter types (the Python code always sends Pillow output). | Frames rejected (no stage-3 ACK) | Emit the most conservative PNG (RGB8, filter 0, single IDAT, no ancillary chunks). The first hardware test compares behaviour. A `pngFilter` option is a cheap later addition. |
| R2 | Real MTU of the panel's BLE chip is unknown (Python requests 512/2048, which is capped at 517). | Throughput only | Log the negotiated MTU when the binding exposes it. Rely on long-write. |
| R3 | Long writes with response: CoreBluetooth handles them. noble's HCI binding implements prepare/execute. The D-Bus binding delegates to BlueZ. Not verified on hardware with this panel. | Frame failure on some OS | Hardware smoke test per OS. Keep the write mode as an option (`frameWrite: 'withResponse' \| 'withoutResponse'`). |
| R4 | Panel variant detection: only two ACK variants are known (ACT1026 32×32, ACT1025 64×16). | Unknown panels fail at handshake | Accept both. Report the variant. Log unknown notifications in debug mode. An unknown stage-2 reply is tolerated, as in Python (stage 2 is optional). |
| R5 | macOS Bluetooth permission prompt is not shown for some hosts (e.g. launched from IDE helpers). | `unauthorized` state | Clear error text with the System Settings path. |
| R6 | noble is a process-wide singleton; parallel scans for several panels conflict. | Multi-panel only | Serialise scanning inside `NobleTransport` (module-level mutex). |
| R7 | Purpose of `FRAME_VALIDATION` (sent every 30 frames, no ACK awaited) is undocumented. | Possible stalls on long runs if omitted | Port it as is (configurable `validationEvery`, default 30). |
| R8 | Behaviour of the protocol at the 16-bit length limit (`pngLength + 15 ≤ 65535`). | Irrelevant at 64×16/32×32 (max ~3.2 kB) | `buildFrame` throws `RangeError` beyond the limit. |

## 10. Verdict

**Feasible**, with these caveats:

1. The transport is **BLE, not USB**. The Mac must have Bluetooth on, and the terminal app
   must be granted Bluetooth permission once (no root).
2. Device selection on macOS works by advertised name or CoreBluetooth `id`, not by MAC.
3. Throughput is a few fps for typical content, limited by acknowledged BLE writes.
4. Linux without root needs the BlueZ D-Bus binding (`NOBLE_BINDINGS=dbus`, `dbus-next`).
5. Final protocol confidence needs a hardware smoke test. Every other part can be fully
   unit-tested with a mock transport.

Expected size: about 800–1 000 lines of library code plus tests. There are zero mandatory runtime
dependencies.
