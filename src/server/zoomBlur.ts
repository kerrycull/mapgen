import sharp from 'sharp'

/**
 * Motion blur for a zoom. `zoomNats` is how far the ground width moved during
 * this frame, ln(previous / current). The center stays put; the edges streak
 * along the zoom. A still frame is returned unchanged.
 */
export async function zoomBlur(jpeg: Buffer, zoomNats: number): Promise<Buffer> {
  // The slow zoom is about 1% a frame. Blurring that, at a reduced size, is what
  // made the approach look soft and unsteady. Only the fast whoosh is streaked.
  if (!(zoomNats > 0.03)) return jpeg
  const maxScale = Math.min(3.6, Math.exp(zoomNats))
  const taps = Math.min(16, Math.max(6, Math.round((maxScale - 1) * 8)))
  const decoded = await sharp(jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const srcW = decoded.info.width
  const srcH = decoded.info.height
  const width = Math.min(srcW, zoomNats > 0.15 ? 1280 : 1920)
  const height = Math.max(2, Math.round((width * srcH) / srcW))
  const base =
    width === srcW
      ? decoded.data
      : await sharp(decoded.data, { raw: { width: srcW, height: srcH, channels: 3 } })
          .resize(width, height, { fit: 'fill', kernel: 'cubic' })
          .raw()
          .toBuffer()
  const acc = new Uint16Array(width * height * 3)
  addPixels(acc, base)
  for (let tap = 1; tap < taps; tap++) {
    const scale = 1 + ((maxScale - 1) * tap) / (taps - 1)
    addPixels(acc, await scaledCenter(base, width, height, scale))
  }
  const blended = Buffer.alloc(acc.length)
  for (let i = 0; i < acc.length; i++) blended[i] = Math.round(acc[i] / taps)
  return sharp(blended, { raw: { width, height, channels: 3 } })
    .resize(srcW, srcH, { fit: 'fill', kernel: 'cubic' })
    .jpeg({ quality: 86 })
    .toBuffer()
}

function addPixels(acc: Uint16Array, pixels: Buffer) {
  for (let i = 0; i < pixels.length; i++) acc[i] += pixels[i]
}

async function scaledCenter(pixels: Buffer, width: number, height: number, scale: number): Promise<Buffer> {
  const scaledW = Math.max(width + 2, Math.round(width * scale))
  const scaledH = Math.max(height + 2, Math.round(height * scale))
  const left = Math.max(0, Math.round((scaledW - width) / 2))
  const top = Math.max(0, Math.round((scaledH - height) / 2))
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .resize(scaledW, scaledH, { fit: 'fill', kernel: 'cubic' })
    .extract({
      left,
      top,
      width: Math.min(width, scaledW - left),
      height: Math.min(height, scaledH - top),
    })
    .raw()
    .toBuffer()
}
