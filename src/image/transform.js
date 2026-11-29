/**
 * Pure pixel transforms on packed RGBA / RGB buffers. None of them mutate their input.
 * @module image/transform
 */
import { SizeMismatchError } from '../errors.js';

/**
 * @typedef {object} RgbaImage
 * @property {number} width
 * @property {number} height
 * @property {Uint8Array|Uint8ClampedArray} data RGBA, `width * height * 4` bytes
 */

/**
 * Composite RGBA over black and drop alpha: `c' = round(c * a / 255)`.
 * (Deviation from Pillow `convert("RGB")`, which ignores alpha; see architecture §6.)
 * @param {Uint8Array|Uint8ClampedArray} rgba
 * @returns {Uint8Array} RGB, 3/4 of the input length
 */
export function flattenAlpha(rgba) {
  if (rgba.length % 4 !== 0) throw new RangeError('RGBA length must be a multiple of 4');
  const n = rgba.length / 4;
  const rgb = new Uint8Array(n * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    const a = rgba[i + 3];
    if (a === 255) {
      rgb[j] = rgba[i];
      rgb[j + 1] = rgba[i + 1];
      rgb[j + 2] = rgba[i + 2];
    } else if (a !== 0) {
      rgb[j] = Math.round((rgba[i] * a) / 255);
      rgb[j + 1] = Math.round((rgba[i + 1] * a) / 255);
      rgb[j + 2] = Math.round((rgba[i + 2] * a) / 255);
    }
  }
  return rgb;
}

/**
 * Rotate packed RGB pixels counter-clockwise (like Pillow `Image.rotate`) by 0/90/180/270.
 * At 90/270 the output dimensions are swapped (lossless, no cropping).
 * @param {Uint8Array} rgb
 * @param {number} width
 * @param {number} height
 * @param {0|90|180|270} degrees
 * @returns {{data: Uint8Array, width: number, height: number}}
 */
export function rotateRgb(rgb, width, height, degrees) {
  if (![0, 90, 180, 270].includes(degrees)) {
    throw new RangeError(`rotation must be 0, 90, 180 or 270, got ${degrees}`);
  }
  if (rgb.length !== width * height * 3) throw new RangeError('RGB length does not match size');
  if (degrees === 0) return { data: Uint8Array.from(rgb), width, height };
  const swap = degrees !== 180;
  const ow = swap ? height : width;
  const oh = swap ? width : height;
  const out = new Uint8Array(rgb.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let nx, ny;
      if (degrees === 90) [nx, ny] = [y, width - 1 - x];
      else if (degrees === 180) [nx, ny] = [width - 1 - x, height - 1 - y];
      else [nx, ny] = [height - 1 - y, x];
      const s = (y * width + x) * 3;
      const d = (ny * ow + nx) * 3;
      out[d] = rgb[s];
      out[d + 1] = rgb[s + 1];
      out[d + 2] = rgb[s + 2];
    }
  }
  return { data: out, width: ow, height: oh };
}

/**
 * Scale every channel: `c' = min(255, trunc(c * factor))`, exactly as Pillow
 * `ImageEnhance.Brightness` (an `Image.blend` with black, which computes in float32 and
 * truncates with a `(UINT8)` cast), e.g. 255 × 0.5 → 127.
 * @param {Uint8Array} rgb
 * @param {number} factor `>= 0`; values above 1 brighten and clamp
 * @returns {Uint8Array} a new buffer
 */
export function applyBrightness(rgb, factor) {
  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0) {
    throw new RangeError(`brightness must be a finite number >= 0, got ${factor}`);
  }
  if (factor === 1) return Uint8Array.from(rgb);
  const f = Math.fround(factor);
  const out = new Uint8Array(rgb.length);
  for (let i = 0; i < rgb.length; i++) out[i] = Math.min(255, Math.trunc(Math.fround(rgb[i] * f)));
  return out;
}

/**
 * Bring an RGBA image to exactly `width x height`.
 * `'exact'` throws {@link SizeMismatchError} on any difference; `'crop'` keeps the
 * top-left region and pads missing pixels with transparent black. No scaling.
 * @param {RgbaImage} img
 * @param {number} width
 * @param {number} height
 * @param {'exact'|'crop'} [mode='exact']
 * @returns {RgbaImage}
 */
export function fitRgba(img, width, height, mode = 'exact') {
  if (img.width === width && img.height === height) return img;
  if (mode === 'exact') {
    throw new SizeMismatchError(
      `canvas is ${img.width}x${img.height}, expected ${width}x${height} (use display.width/height, or fit: 'crop')`,
    );
  }
  if (mode !== 'crop') throw new RangeError(`fit must be 'exact' or 'crop', got ${mode}`);
  const data = new Uint8Array(width * height * 4);
  const cw = Math.min(width, img.width);
  const ch = Math.min(height, img.height);
  for (let y = 0; y < ch; y++) {
    const s = y * img.width * 4;
    data.set(img.data.subarray(s, s + cw * 4), y * width * 4);
  }
  return { width, height, data };
}
