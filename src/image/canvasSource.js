/**
 * Duck-typed pixel extraction from canvas-like or ImageData-like objects.
 * @module image/canvasSource
 */

/**
 * @typedef {object} CanvasLike
 * @property {number} width
 * @property {number} height
 * @property {(type: '2d') => {getImageData(x: number, y: number, w: number, h: number): ImageDataLike}} getContext
 */

/**
 * @typedef {object} ImageDataLike
 * @property {number} width
 * @property {number} height
 * @property {Uint8Array|Uint8ClampedArray} data RGBA, non-premultiplied
 */

function isSize(n) {
  return Number.isInteger(n) && n > 0;
}

function fromImageData(img, what) {
  if (!img || !isSize(img.width) || !isSize(img.height)) {
    throw new TypeError(`${what} must have positive integer width and height`);
  }
  const { data } = img;
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) {
    throw new TypeError(`${what}.data must be a Uint8Array or Uint8ClampedArray`);
  }
  if (data.length !== img.width * img.height * 4) {
    throw new TypeError(`${what}.data length ${data.length} does not match ${img.width}x${img.height} RGBA`);
  }
  return { width: img.width, height: img.height, data: Uint8Array.from(data) };
}

/**
 * Snapshot the RGBA pixels of `source`. The result is always a fresh copy, so the caller
 * may keep drawing on the source immediately.
 * @param {CanvasLike|ImageDataLike} source
 * @returns {{width: number, height: number, data: Uint8Array}}
 * @throws {TypeError} if `source` is neither canvas-like nor ImageData-like
 */
export function readRgba(source) {
  if (source && typeof source.getContext === 'function') {
    if (!isSize(source.width) || !isSize(source.height)) {
      throw new TypeError('canvas must have positive integer width and height');
    }
    const ctx = source.getContext('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') {
      throw new TypeError("canvas.getContext('2d') must provide getImageData()");
    }
    return fromImageData(ctx.getImageData(0, 0, source.width, source.height), 'getImageData() result');
  }
  if (source && typeof source === 'object' && 'data' in source) return fromImageData(source, 'ImageData');
  throw new TypeError('expected a canvas (with getContext) or an ImageData-like {width, height, data}');
}
