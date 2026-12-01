/**
 * bk-light-canvas-driver: push canvas pixels to BK-Light LED panels over Bluetooth LE.
 *
 * ```js
 * import { BkLightDisplay } from 'bk-light-canvas-driver';
 * const display = await BkLightDisplay.connect({ name: 'LED_BLE_' });
 * await display.sync(canvas);
 * await display.close();
 * ```
 * @module bk-light-canvas-driver
 */
export { BkLightDisplay, resolvePanelSize, parseSize, sizeFromSetting } from './BkLightDisplay.js';
export { DisplaySession } from './session/DisplaySession.js';
export { Transport, assertTransport } from './transport/Transport.js';
export { MockTransport } from './transport/MockTransport.js';
export { NobleTransport, loadNoble, scanDevices } from './transport/NobleTransport.js';
export { matchPeripheral, normaliseAddress, resolveSelector } from './transport/discovery.js';
export { AckWatcher, classifyAck } from './protocol/ackWatcher.js';
export { buildFrame, parseFrame } from './protocol/frame.js';
export { encodePngRgb } from './image/png.js';
export { renderFrame, logicalSize } from './image/pipeline.js';
export { readRgba } from './image/canvasSource.js';
export { crc32 } from './image/crc32.js';
export * from './errors.js';
export * as constants from './protocol/constants.js';
