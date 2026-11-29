/**
 * Canvas → panel PNG: `readRgba → fit → flattenAlpha → rotate → brightness → encodePngRgb`.
 * @module image/pipeline
 */
import { readRgba } from './canvasSource.js';
import { fitRgba, flattenAlpha, rotateRgb, applyBrightness } from './transform.js';
import { encodePngRgb } from './png.js';

/**
 * Logical (canvas) size for a physical panel size and rotation: swapped at 90/270.
 * @param {number} panelWidth
 * @param {number} panelHeight
 * @param {0|90|180|270} [rotation=0]
 * @returns {{width: number, height: number}}
 */
export function logicalSize(panelWidth, panelHeight, rotation = 0) {
  return rotation === 90 || rotation === 270
    ? { width: panelHeight, height: panelWidth }
    : { width: panelWidth, height: panelHeight };
}

/**
 * @typedef {object} RenderOptions
 * @property {number} panelWidth physical width
 * @property {number} panelHeight physical height
 * @property {0|90|180|270} [rotation=0] counter-clockwise
 * @property {number} [brightness=1]
 * @property {'exact'|'crop'} [fit='exact']
 */

/**
 * Render a canvas-like or ImageData-like source to PNG bytes in the panel's native orientation.
 * @param {import('./canvasSource.js').CanvasLike|import('./canvasSource.js').ImageDataLike} source
 * @param {RenderOptions} opts
 * @returns {Uint8Array} PNG file bytes
 */
export function renderFrame(source, opts) {
  return renderRgba(readRgba(source), opts);
}

/**
 * Like {@link renderFrame}, but from an already-snapshotted RGBA image.
 * @param {{width: number, height: number, data: Uint8Array}} rgba
 * @param {RenderOptions} opts
 * @returns {Uint8Array}
 */
export function renderRgba(rgba, { panelWidth, panelHeight, rotation = 0, brightness = 1, fit = 'exact' }) {
  if (![0, 90, 180, 270].includes(rotation)) {
    throw new RangeError(`rotation must be 0, 90, 180 or 270, got ${rotation}`);
  }
  const { width, height } = logicalSize(panelWidth, panelHeight, rotation);
  const fitted = fitRgba(rgba, width, height, fit);
  const rotated = rotateRgb(flattenAlpha(fitted.data), width, height, rotation);
  return encodePngRgb(applyBrightness(rotated.data, brightness), rotated.width, rotated.height);
}
