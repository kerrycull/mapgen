import { describe, expect, it } from 'vitest'
import { GLOBE_WIDTH_M } from '../src/shared/geo.ts'
import { renderGlobeRgb, type RgbImage } from '../src/server/globe.ts'
import { finishFrame } from '../src/server/overlay.ts'
import sharp from 'sharp'

function imagePaintedAt(lat: number, lng: number): RgbImage {
  const width = 64
  const height = 32
  const data = Buffer.alloc(width * height * 3, 30)
  const u = (lng * Math.PI) / 180
  const v = Math.PI / 2 - (lat * Math.PI) / 180
  const cx = Math.round(((u + Math.PI) / (2 * Math.PI)) * (width - 1))
  const cy = Math.round((v / Math.PI) * (height - 1))
  for (let y = cy - 1; y <= cy + 1; y++) {
    for (let x = cx - 1; x <= cx + 1; x++) {
      const xx = (x + width) % width
      const yy = Math.max(0, Math.min(height - 1, y))
      const i = (yy * width + xx) * 3
      data[i] = 220
      data[i + 1] = 30
      data[i + 2] = 30
    }
  }
  return { width, height, data }
}

describe('globe renderer', () => {
  it('looks at the pin and leaves the corners in space when framed on the full disk', () => {
    const lat = -33.86
    const lng = 151.21
    const earth = imagePaintedAt(lat, lng)
    const frame = renderGlobeRgb(earth, lat, lng, GLOBE_WIDTH_M, 48, 27)
    const center = (13 * 48 + 23) * 3
    const corner = 0
    expect(frame[center]).toBeGreaterThan(frame[center + 2])
    expect(frame[center]).toBeGreaterThan(80)
    expect(frame[corner]).toBeLessThan(40)
    expect(frame[corner + 2]).toBeLessThan(50)
  })
})

describe('spotlight grade', () => {
  it('keeps the center and darkens the outside', async () => {
    const jpeg = await sharp({
      create: { width: 64, height: 36, channels: 3, background: '#f2f2f2' },
    })
      .jpeg()
      .toBuffer()
    const graded = await finishFrame(jpeg, { spotlight: 1, radiusPx: 8, vignette: 0 }, 'credit')
    const { data, info } = await sharp(graded).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const center = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 3
    const corner = 0
    expect(data[center]).toBeGreaterThan(200)
    expect(data[corner]).toBeLessThan(data[center] - 30)
  })
})
