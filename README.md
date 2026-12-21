# bk-light-canvas-driver

Draw on an HTML5-canvas-compatible surface in Node.js and push it to a
BK-Light LED matrix panel (advertised as `LED_BLE_*`, 64×16 ACT1025 or 32×32 ACT1026)
with one call: `await display.sync(canvas)`.

> **Credits.** This is a JavaScript port of
> [**Bk-Light-AppBypass**](https://github.com/Pupariaa/Bk-Light-AppBypass) by
> **Puparia** ([@Pupariaa](https://github.com/Pupariaa)), MIT License.
> Puparia worked out the BLE protocol (handshake, frame format, ACK sequence) that
> this driver uses. All protocol knowledge here comes from that project. Thank you!
> See [Credits and license](#credits-and-license).

> **BLE, not USB.** The panel is driven over Bluetooth Low Energy. Its USB cable
> only supplies power. Bluetooth must be on, and on macOS your terminal app needs
> Bluetooth permission once (no root needed).

Pure JavaScript (ESM, Node ≥ 20). The only runtime dependency is the optional
[`@stoprocent/noble`](https://www.npmjs.com/package/@stoprocent/noble), loaded lazily.
Design documents: [`docs/`](docs/) ([feasibility](docs/feasibility.md),
[architecture](docs/architecture.md), [implementation plan](docs/implementation-plan.md)).

## Status

Verified on a real panel with `examples/clock.js` (macOS). Unit tests run without
hardware against a simulated device.

## Install

The package is not on npm. Install it straight from GitHub:

```sh
npm install github:rslijp/bk-light-canvas-driver @napi-rs/canvas
```

Or clone it to run the examples and tests:

```sh
git clone https://github.com/rslijp/bk-light-canvas-driver.git
cd bk-light-canvas-driver
npm install
```

* `@stoprocent/noble` installs as an optional dependency with prebuilt binaries for
  macOS, Linux and Windows. No compiler or `sudo` is needed. If it is missing, `connect()`
  throws `DependencyMissingError` naming the package to install.
* Any canvas works (duck-typed: `width`, `height`, `getContext('2d').getImageData()`, or an
  `ImageData`-like `{width, height, data}`). `@napi-rs/canvas` is recommended: prebuilt, no system libs.
* **macOS:** on first use, macOS asks for Bluetooth permission for the app running Node
  (Terminal, iTerm2, VS Code…). If it never asks, enable it in
  *System Settings → Privacy & Security → Bluetooth*.
* **Linux / Raspberry Pi (no root):** the driver uses the BlueZ D-Bus binding automatically.
  `dbus-next` is installed as an optional dependency, and the driver sets `NOBLE_BINDINGS=dbus`
  unless you set it yourself. Your user needs to be in the `bluetooth` group, which is the
  default on Raspberry Pi OS. Check with `groups`. Make sure the adapter is on:

  ```bash
  bluetoothctl show        # look for "Powered: yes"
  rfkill list bluetooth    # "Soft blocked: yes" → sudo rfkill unblock bluetooth (once)
  ```

  To use noble's raw HCI binding instead, set `NOBLE_BINDINGS=hci` and run
  `sudo setcap cap_net_raw,cap_net_admin+eip $(readlink -f $(which node))` once.

## Quick start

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

Find your panel (name, id, address, RSSI) and pin it by `id` on macOS, where
CoreBluetooth hides MAC addresses:

```sh
npx bk-light-scan            # --all to list every BLE device, --json for scripts
```

Examples (add `--mock` to dry-run without a panel):

```sh
node examples/hello-canvas.js --brightness 0.3   # corner markers + text
node examples/clock.js                           # animation, coalescing, reconnects
node examples/benchmark.js --frames 30           # fps for flat vs noisy content
```

Every example accepts `--preview out.png`, which also writes each frame as an 8× PNG.
Combine it with `--mock` to design layouts without a panel. The images below were made
that way.

### Panel size (32×32, 64×16, …)

The driver reads the size from the panel's handshake: ACT1026 means 32×32, ACT1025 means 64×16.
Every example lays itself out for the size it gets. To override the detected size, for example
when a panel answers with the wrong variant:

```sh
node examples/f1-countdown.js --size 64x16          # one run
export BK_LIGHT_SIZE=64x16                           # every run, every panel
export BK_LIGHT_SIZE='LED_BLE_A1B2=64x16,LED_BLE_C3D4=32x32'   # per panel, by advertised name
```

The per-panel form matches on the start of the name `npx bk-light-scan` shows, so with two panels
each one gets its own layout. Run with `BK_LIGHT_DEBUG=1` to see which size was picked and why.
With `--mock`, the fake panel reports 64×16, so add `--size 32x32` to preview the square layouts.

## Programs

### URL latency monitor

Polls a URL and shows the response time in ms with a colour, a name, the time and a
sparkline of recent samples.

| Colour | Latency |
|---|---|
| green | < 100 ms |
| lime | 100–200 ms |
| yellow | 200 ms – 1 s |
| orange | ≥ 1 s |
| red (`DOWN`) | no reply (network error or timeout) |

```sh
node examples/latency-monitor.js https://example.com "My site" --interval 2000 --timeout 5000
```

![latency monitor, 57 ms](docs/img/latency-ok.png)
![latency monitor, no reply](docs/img/latency-down.png)

Latency is the time until the response headers arrive. Any HTTP status counts as a reply.
A long name scrolls.

### F1 countdown and live top 3

```sh
node examples/f1-countdown.js                    # next Grand Prix, live
node examples/f1-countdown.js --replay last      # replay the last race at 10x
node examples/f1-countdown.js --replay 11420 --speed 30 --countdown 15
```

1. **Countdown** to the next race from the [OpenF1](https://openf1.org) calendar. Days are shown
   top right, colons blink, and the last minute pulses red.
   ![countdown](docs/img/f1-countdown.png)
2. **Start lights:** ten seconds out the gantry appears, and from T-5 the lights come on one
   per second… then lights out, and *"LIGHTS OUT AND AWAY WE GO!"* scrolls past.
   ![start lights](docs/img/f1-lights.png)
3. **Race:** the top 3 with team colour bar, gold/silver/bronze position, tyre compound dot
   (red soft, yellow medium, white hard, green inter, blue wet), the leader's lap, and each
   chaser's gap to the leader: **green** = closing in, **red** = dropping back.
   Overtakes make the row flash. `SC`, `VSC` and `RED` blink next to the leader.
   ![race](docs/img/f1-race.png)
4. **Chequered flag:** a waving flag, the winner in team colour, and P2/P3.
   ![finish](docs/img/f1-finish.png)

Notes:
* **Start time:** the countdown targets the scheduled session start, which is when the formation
  lap begins. Replays start at the real lights-out moment, the first lap-1 timestamp.
* **Live timing:** OpenF1's free tier serves historical data. Live timing during a session needs an
  [OpenF1 sponsor account](https://openf1.org/auth.html). Set your login in the environment:

  ```bash
  export OPENF1_USERNAME='you@example.com'
  export OPENF1_PASSWORD='...'
  ```

  The app exchanges them for an access token and gets a new one before it expires (tokens
  last an hour), or as soon as the API rejects the old one. Alternatively, put a token you fetched
  yourself in `OPENF1_TOKEN`; that one is not refreshed. Without either, the panel shows
  `NO LIVE DATA` once the race starts, and `--replay` still works.
* **Rate limit:** requests are queued, at most 2.5 per second, and capped per rolling minute at
  OpenF1's limit: 60 when logged in, 30 without an account. If OpenF1 still answers
  `429 Too Many Requests`, the client waits for the time in `Retry-After`. Without that header it
  waits 1 s, 2 s, 4 s and so on, up to 30 s, then retries, up to 5 times.

### Weather

Live weather for a city, a postcode or coordinates, from [Open-Meteo](https://open-meteo.com)
(free, no API key):

```sh
node examples/weather.js Utrecht
node examples/weather.js "3511 AB"                  # Dutch postcode
node examples/weather.js 10115 --country DE         # other postcodes: add the country
node examples/weather.js "New York" --units imperial
node examples/weather.js 52.09,5.12                 # coordinates
```

* **Animated icon:** sun with pulsing rays, or a moon with twinkling stars at night;
  drifting clouds, fog, drizzle, rain, snow, and thunder with lightning flashes.
* **Temperature:** coloured from icy blue (below 0 °C) through green and yellow to red (30 °C and up).
* **Rain bars:** the chance of rain for each of the coming hours, brighter blue for higher chances.
* **Info line:** rotates through the place, today's low/high, wind direction and speed,
  the chance of rain in the next 3 hours, and the local time there.
* **Refresh:** every 10 minutes (`--refresh <seconds>`). After a failed update it keeps
  showing the last data and retries every minute.

![weather 64x16](docs/img/weather.png) ![weather 32x32](docs/img/weather-32.png)

Postcodes are looked up on Open-Meteo first, which knows Dutch 4-digit postcodes. If that
fails, the app asks [Zippopotam.us](https://zippopotam.us), which needs the country (`--country DE`).

### Raffle

A raffle you run with the Enter key. Give it a CSV with a number (1-99), up to three hints and a name:

```csv
number,hints,name
7,colourful optimistic loud,Robin
42,deep thinker,Charlie
```

```sh
node examples/raffle.js raffle.csv
node examples/raffle.js raffle.csv --in-order     # CSV order instead of random
node examples/raffle.js raffle.csv --skip 7,42    # carry on after a restart, without these numbers
node examples/raffle.js --gallery                 # show all 99 pictures
```

![number, hints and name](docs/img/raffle.png)

1. **Enter:** a slot machine of pictures slows down and lands on a number with googly eyes.
2. **Enter:** the hint words pop up one by one.
3. **Enter:** some suspense, then the name with confetti. Enter again starts the next round; `q` quits.

Enter does nothing while the draw is still rolling, and a double press is ignored, so you cannot give
away a name by accident. The terminal only prints what is already on the panel.

* **CSV:** `,`, `;` and tabs all work, and the header row is optional. Hints can share one column
  or have a column each. The file is checked before anything is shown, and mistakes are
  listed with their line number.
* **Names:** accents are dropped (Zoë becomes ZOE). Long names scroll.
* `raffle*.csv` in the project folder is ignored by git, so your list of names is not published by accident.

Every number has its own picture, with a link to the number: 9 is a cat (nine lives), 45 a pizza slice
(a 45 degree cut), 88 a piano (88 keys). They live in `examples/lib/raffleArt.js` as text, so they are easy to change.

![all 99 pictures](docs/img/raffle-pictures.png)

## API

### `BkLightDisplay.connect(options) → Promise<BkLightDisplay>`

Scans, connects, performs the handshake and detects the panel size.

| Option | Default | Notes |
|---|---|---|
| `id` | — | CoreBluetooth UUID (macOS) or noble id. Highest priority. Case and dashes ignored. |
| `address` | `env.BK_LIGHT_ADDRESS` | MAC address, any separator (not on macOS). A UUID here is used as `id`, so a bleak-style `BK_LIGHT_ADDRESS` keeps working. The env var is ignored if `id`, `address` or `name` is passed. |
| `name` | `'LED_BLE_'` | Advertised name prefix, used when no `id`/`address`. |
| `width`, `height` | from variant | Physical size. ACT1025 → 64×16, ACT1026 → 32×32. |
| `size` | `env.BK_LIGHT_SIZE` | Physical size as `"64x16"`. `BK_LIGHT_SIZE` may also list sizes per device-name prefix: `"LED_BLE_A1B2=64x16,LED_BLE_C3=32x32"`. Precedence: `width`/`height` > `size` > `BK_LIGHT_SIZE` > handshake. |
| `brightness` | `1` | `0` black … `1` unchanged; `> 1` brightens and clamps. |
| `rotation` | `0` | `0 \| 90 \| 180 \| 270`, counter-clockwise. |
| `fit` | `'exact'` | `'exact'` rejects a wrong canvas size; `'crop'` crops/pads top-left. |
| `coalesce` | `true` | Latest wins for overlapping `sync()` calls. `false` = FIFO. |
| `skipUnchanged` | `true` | Don't resend identical frames. |
| `transport` | `NobleTransport` | Inject `MockTransport` (tests, dry runs) or your own. |
| `ackTimeoutMs` | `5000` | Per-ACK timeout. |
| `handshakeDelayMs` | `200` | Pause after each handshake step. |
| `frameDelayMs` | `50` | Pause after each frame ACK (Python default: 200). |
| `validationEvery` | `30` | Send the validation packet every N frames (`0` = never). |
| `maxRetries` | `3` | Retries after the first attempt, with reconnect + re-handshake. |
| `reconnectDelayMs` | `2000` | Backoff between attempts. |
| `scanTimeoutMs` | `6000` | Per scan. |
| `writeTimeoutMs` | `10000` | Watchdog per BLE write; a stuck write is retried. |
| `connectTimeoutMs` | `20000` | Watchdog per connect attempt (scan included). |
| `frameWrite` | `'withResponse'` | `'withoutResponse'` is experimental (chunked to MTU − 3, untested on hardware). |
| `logger` | env | `{debug, info, warn}`. `BK_LIGHT_DEBUG=1` logs TX/RX hex to stderr. |

### Instance

| Member | Description |
|---|---|
| `width`, `height` | Logical canvas size for `sync()` (swapped at 90°/270°). |
| `panelWidth`, `panelHeight` | Physical size. |
| `variant` | `'ACT1025' \| 'ACT1026' \| 'unknown'`. |
| `brightness`, `rotation` | Settable at any time. |
| `connected` | Current link state. |
| `sync(canvas)` | Snapshots pixels synchronously, renders and sends. Resolves `{status, bytes, durationMs}` with status `'sent' \| 'superseded' \| 'unchanged'`. |
| `sendPng(png)` | Send PNG bytes as they are (panel orientation, no transforms). |
| `close()` | Disconnect. Idempotent. Later calls reject with `DisplayClosedError`. |
| `BkLightDisplay.scan({timeoutMs, name, all})` | List nearby panels. |
| events | `connect`, `disconnect`, `reconnect` (`{attempt, error}`), `frame`, `error`. |

Errors all extend `BkLightError` and have a `code`: `DependencyMissingError`,
`BluetoothUnavailableError`, `DeviceNotFoundError`, `AckTimeoutError` (`stage`),
`TransportError`, `SizeMismatchError`, `DisplayClosedError`.

Lower-level building blocks are exported too: `DisplaySession`, `MockTransport`,
`NobleTransport`, `Transport`, `buildFrame`, `parseFrame`, `encodePngRgb`, `renderFrame`,
`crc32`, `constants`.

## Differences from the Python original

* **Alpha:** semi-transparent pixels are composited over black. Pillow's
  `convert("RGB")` drops alpha, which would show them at full strength.
* **Rotation on non-square panels:** at 90°/270° you draw on a canvas of the swapped size
  (16×64 for a 64×16 panel), which is rotated losslessly. Pillow's `rotate(expand=False)`
  would crop to a 16×16 centre square. 0°/180° and square panels behave exactly like Pillow.
* **Size mismatch:** a wrong-sized canvas throws `SizeMismatchError` instead of being
  resized (scaling pixel art blurs it). Use `display.width/height` or `fit: 'crop'`.
* Devices are selected by `id`/`name` as well as by address (macOS has no MAC addresses).

## Throughput

Each frame is one acknowledged BLE write of ~100 B–3 kB plus a device ACK. Expect
**a few frames per second** for flat colours and text, and well under that for noisy
images. It is not a video link. Coalescing keeps the panel current under load, and unchanged
frames cost nothing. Flat colours compress best. Measure on your hardware with
`examples/benchmark.js`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `BluetoothUnavailableError` (`unauthorized`) | Grant Bluetooth permission to your terminal app (macOS), or use the D-Bus binding (Linux). |
| `Bluetooth adapter not ready` on Linux / Raspberry Pi | Check `bluetoothctl show` (Powered: yes), `rfkill list bluetooth` (not blocked), and that `groups` lists `bluetooth`. Reinstall with optional deps (`npm install`) so `dbus-next` is present. The error message names the binding in use. |
| `DeviceNotFoundError` | Panel powered? Not connected to the phone app? Run `npx bk-light-scan --all`. If the panel vanishes mid-run, a `sync()` fails after `1 + maxRetries` connection attempts (≈ 30 s with defaults); lower `maxRetries` / `reconnectDelayMs` to fail faster. |
| `AckTimeoutError` (`stage1`) | Unknown firmware variant, or another client holds the panel. Try `BK_LIGHT_DEBUG=1`. |
| Frames time out on long writes | Try a larger `frameDelayMs`, and keep content flat so PNGs stay small. |
| `DependencyMissingError` | `npm install @stoprocent/noble`. |
| "noble was stopped … cannot be restarted" | Closing the last display stops noble so Node can exit. Open the next display before closing the previous one. |

## Development

```sh
npm test                            # unit tests, no hardware, no native deps needed
BK_LIGHT_HW=1 npm run test:hw       # opt-in, talks to a real panel
```

## Credits and license

* **Original project:** [Bk-Light-AppBypass](https://github.com/Pupariaa/Bk-Light-AppBypass)
  by Puparia, <https://github.com/Pupariaa>. It is a Python (bleak + Pillow) toolkit for
  BK-Light panels. Puparia's work made this driver possible.
* **What was ported:** the BLE UUIDs, handshake and ACK byte sequences for ACT1025 and
  ACT1026, the frame layout (length header, CRC32, PNG payload), the validation packet
  cadence and the retry/reconnect behaviour from `bk_light/display_session.py`.
* **What is new here:** a JavaScript implementation for Node.js, a pure-JS PNG encoder,
  the canvas `sync()` API, the pluggable transport and the test suite.

This project is MIT licensed. See [LICENSE](LICENSE), which also includes the original
notice: *Copyright (c) 2025 Puparia (Pupariaa), MIT License*.
If you build on this port, please credit Puparia and link to the
[original repository](https://github.com/Pupariaa/Bk-Light-AppBypass) as well.
