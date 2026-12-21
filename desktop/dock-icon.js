// Electron uses the entire bitmap for a live Dock replacement. Match the
// packaged Stamp's 822 visible pixels on a 1024 px canvas without resampling.
const MAC_CANVAS = 1024
const MAC_ARTWORK = 822
const BYTES_PER_PIXEL = 4
// Transparent margins already in the 512 px picker artwork, per side.
const SOURCE_INSET = new Map([
  ['stamp', 8],
  ['geode', 14],
])

export function dockIcon(nativeImage, image, id) {
  const { width, height } = image.getSize()
  const artwork = width - 2 * (SOURCE_INSET.get(id) ?? 0)
  const inset = Math.round(((artwork * MAC_CANVAS) / MAC_ARTWORK - width) / 2)
  if (inset <= 0) return image

  const size = width + 2 * inset
  const pixels = image.toBitmap()
  const canvas = Buffer.alloc(size * size * BYTES_PER_PIXEL)
  const stride = width * BYTES_PER_PIXEL
  for (let row = 0; row < height; row++) {
    const start = row * stride
    const target = ((inset + row) * size + inset) * BYTES_PER_PIXEL
    pixels.copy(canvas, target, start, start + stride)
  }
  return nativeImage.createFromBitmap(canvas, { width: size, height: size })
}
