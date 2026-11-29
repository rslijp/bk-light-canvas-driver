// Duck-typed canvas stand-in: width, height, getContext('2d').getImageData().
export function fakeCanvas(width, height, fill) {
  const data = new Uint8ClampedArray(width * height * 4);
  if (fill) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) data.set(fill(x, y), (y * width + x) * 4);
    }
  }
  return {
    width,
    height,
    data,
    getContext(type) {
      if (type !== '2d') return null;
      return {
        getImageData: (sx, sy, w, h) => {
          const out = new Uint8ClampedArray(w * h * 4);
          for (let y = 0; y < h; y++) {
            out.set(data.subarray(((sy + y) * width + sx) * 4, ((sy + y) * width + sx + w) * 4), y * w * 4);
          }
          return { width: w, height: h, data: out };
        },
      };
    },
  };
}
