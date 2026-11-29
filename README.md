# bk-light-canvas-driver

Draw on an HTML5-canvas-compatible surface in Node.js and push it to a
BK-Light LED matrix panel (advertised as `LED_BLE_*`) with one call:
`await display.sync(canvas)`.

> **BLE, not USB.** The panel is driven over Bluetooth Low Energy. Its USB cable
> only supplies power. Bluetooth must be on, and on macOS your terminal app needs
> Bluetooth permission once (no root needed).

Status: work in progress. See [`docs/`](docs/) for the feasibility study,
architecture and implementation plan.

Port of [Bk-Light-AppBypass](https://github.com/Pupariaa/Bk-Light-AppBypass)
by Puparia, MIT License.
