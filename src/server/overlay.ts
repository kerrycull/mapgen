import sharp from 'sharp'
import { OUTPUT_HEIGHT, OUTPUT_WIDTH } from '../shared/geo.ts'

export type GradeOptions = {
  spotlight: number
  radiusPx: number
  vignette: number
}

export async function finishFrame(jpeg: Buffer, options: GradeOptions, credit = ''): Promise<Buffer> {
  const meta = await sharp(jpeg).metadata()
  const width = meta.width ?? OUTPUT_WIDTH
  const height = meta.height ?? OUTPUT_HEIGHT
  const spot = clamp01(options.spotlight)
  if (spot <= 0.001 && options.vignette <= 0.001 && !credit.trim()) return jpeg

  const overlays: sharp.OverlayOptions[] = []
  if (options.vignette > 0.001) overlays.push({ input: Buffer.from(vignetteSvg(width, height, options.vignette)) })
  if (credit.trim()) overlays.push({ input: Buffer.from(creditSvg(width, height, credit)) })

  if (spot > 0.001) {
    const gradedRaw = await spotlightRaw(jpeg, width, height, Math.max(0, options.radiusPx))
    const combined =
      spot >= 0.999
        ? gradedRaw
        : await blendRawWithJpeg(jpeg, gradedRaw, spot)
    const pipeline = sharp(combined.data, {
      raw: { width: combined.width, height: combined.height, channels: 3 },
    })
    return (overlays.length > 0 ? pipeline.composite(overlays) : pipeline).jpeg({ quality: 92 }).toBuffer()
  }

  return sharp(jpeg).composite(overlays).jpeg({ quality: 92 }).toBuffer()
}

async function spotlightRaw(
  jpeg: Buffer,
  width: number,
  height: number,
  radiusPx: number,
): Promise<{ data: Buffer; width: number; height: number }> {
  const dark = await sharp(jpeg).modulate({ brightness: 0.62, saturation: 0.45 }).removeAlpha().raw().toBuffer()
  const layers: sharp.OverlayOptions[] = []
  if (radiusPx > 1) {
    const cut = await sharp(jpeg)
      .ensureAlpha()
      .composite([{ input: Buffer.from(maskSvg(width, height, radiusPx)), blend: 'dest-in' }])
      .png()
      .toBuffer()
    layers.push({ input: cut })
  }
  layers.push({ input: Buffer.from(ringSvg(width, height, radiusPx)) })
  const out = await sharp(dark, { raw: { width, height, channels: 3 } })
    .composite(layers)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { data: out.data, width: out.info.width, height: out.info.height }
}

async function blendRawWithJpeg(
  baseJpeg: Buffer,
  over: { data: Buffer; width: number; height: number },
  amount: number,
): Promise<{ data: Buffer; width: number; height: number }> {
  const base = await sharp(baseJpeg).removeAlpha().raw().toBuffer()
  const out = Buffer.alloc(base.length)
  const t = clamp01(amount)
  const inv = 1 - t
  for (let i = 0; i < base.length; i++) out[i] = base[i] * inv + over.data[i] * t
  return { data: out, width: over.width, height: over.height }
}

export async function blendJpegs(base: Buffer, over: Buffer, amount: number): Promise<Buffer> {
  const [a, b] = await Promise.all([
    sharp(base).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(over).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
  ])
  const out = Buffer.alloc(a.data.length)
  const t = clamp01(amount)
  const inv = 1 - t
  for (let i = 0; i < a.data.length; i++) out[i] = a.data[i] * inv + b.data[i] * t
  return sharp(out, { raw: { width: a.info.width, height: a.info.height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer()
}

function maskSvg(width: number, height: number, radius: number): string {
  const cx = width / 2
  const cy = height / 2
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <defs>
    <radialGradient id="g" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy}" r="${radius}">
      <stop offset="0" stop-color="#fff" stop-opacity="1"/>
      <stop offset="0.82" stop-color="#fff" stop-opacity="1"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#g)"/>
</svg>`
}

function ringSvg(width: number, height: number, radius: number): string {
  const cx = width / 2
  const cy = height / 2
  const glow = Math.max(6, Math.min(48, radius * 0.035))
  const outer =
    radius >= 8
      ? `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="white" stroke-opacity="0.28" stroke-width="${glow}"/>
  <circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="white" stroke-opacity="0.92" stroke-width="${Math.max(2, width / 900)}"/>`
      : ''
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  ${outer}
  <circle cx="${cx}" cy="${cy}" r="${Math.max(10, width / 180)}" fill="white" fill-opacity="0.35"/>
  <circle cx="${cx}" cy="${cy}" r="${Math.max(4, width / 420)}" fill="white"/>
</svg>`
}

function vignetteSvg(width: number, height: number, amount: number): string {
  const opacity = (0.5 * clamp01(amount)).toFixed(3)
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <defs>
    <radialGradient id="v" cx="50%" cy="50%" r="72%">
      <stop offset="58%" stop-color="#000" stop-opacity="0"/>
      <stop offset="100%" stop-color="#000" stop-opacity="${opacity}"/>
    </radialGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#v)"/>
</svg>`
}

function creditSvg(width: number, height: number, credit: string): string {
  const escaped = credit
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  const size = Math.max(16, Math.round(width / 170))
  const x = width - Math.round(width * 0.012)
  const y = height - Math.round(height * 0.018)
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <text x="${x}" y="${y}" text-anchor="end" font-family="Helvetica, Arial, sans-serif" font-size="${size}" fill="white" fill-opacity="0.82" stroke="black" stroke-opacity="0.55" stroke-width="${Math.max(2, size / 7)}" paint-order="stroke">${escaped}</text>
</svg>`
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n))
}
