import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { coarseBlend, compositeThenExtract, frameCrop } from '../src/server/pyramid.ts'
import { zoomBlur } from '../src/server/zoomBlur.ts'
import { ASPECT, OUTPUT_RESOLUTIONS, OUTPUT_WIDTH } from '../src/shared/geo.ts'

describe('coarseBlend', () => {
  it('eases from the sharper photo to the wider one across one zoom doubling', () => {
    expect(coarseBlend(1000, 500)).toBe(0)
    expect(coarseBlend(1000, 1000)).toBeCloseTo(1, 5)
    expect(coarseBlend(1000, Math.sqrt(500 * 1000))).toBeCloseTo(0.5, 5)
    expect(coarseBlend(1000, 200)).toBe(0)
    expect(coarseBlend(1000, 250, 4000)).toBe(0)
    expect(coarseBlend(1000, 500, 4000)).toBe(0)
    expect(coarseBlend(1000, 1000, 4000)).toBeCloseTo(1, 5)
    expect(coarseBlend(1000, Math.sqrt(500 * 1000), 4000)).toBeCloseTo(0.5, 5)
  })
})

describe('plate assembly', () => {
  it('keeps a tile on its geographic pixel when the crop is offset', async () => {
    const tile = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 220, g: 30, b: 40 } },
    })
      .png()
      .toBuffer()
    const extracted = await compositeThenExtract(40, 30, [{ input: tile, left: 8, top: 4 }], {
      left: 6,
      top: 2,
      width: 20,
      height: 16,
    })
    const at = (x: number, y: number) => {
      const i = (y * extracted.info.width + x) * extracted.info.channels
      return [extracted.data[i], extracted.data[i + 1], extracted.data[i + 2]]
    }
    expect(at(2, 2)).toEqual([220, 30, 40])
    expect(at(0, 0)).not.toEqual([220, 30, 40])
  })
})

describe('frameCrop', () => {
  it('holds the pin on the exact sub-pixel frame center while the crop tightens (1080p and 4K)', () => {
    const pinX = 4095.9
    const pinY = 2303.74
    for (const spec of Object.values(OUTPUT_RESOLUTIONS)) {
      for (let cropW = 7600; cropW >= OUTPUT_WIDTH; cropW -= 107) {
        const cropH = cropW / ASPECT
        const crop = frameCrop(pinX, pinY, 8192, 4608, cropW, cropH, spec.width, spec.height)
        const center = (pinX - crop.left) * crop.scale + crop.odx - crop.outLeft
        const vertical = (pinY - crop.top) * crop.scale + crop.ody - crop.outTop
        expect(Math.abs(center - spec.width / 2)).toBeLessThan(1e-6)
        expect(Math.abs(vertical - spec.height / 2)).toBeLessThan(1e-6)
      }
    }
  })
})
describe('zoomBlur', () => {
  it('leaves a still frame unchanged and streaks a fast zoom outward', async () => {
    const width = 160
    const height = 90
    const raw = Buffer.alloc(width * height * 3)
    for (let y = 30; y < 60; y++) {
      for (let x = 100; x < 120; x++) raw[(y * width + x) * 3] = 255
    }
    const jpeg = await sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 95 }).toBuffer()
    expect(await zoomBlur(jpeg, 0)).toBe(jpeg)
    expect(await zoomBlur(jpeg, Math.log(1.01))).toBe(jpeg)

    const blurred = await zoomBlur(jpeg, Math.log(1.25))
    const pixels = await sharp(blurred).removeAlpha().raw().toBuffer()
    const at = (x: number, y: number) => pixels[(y * width + x) * 3]
    expect(at(126, 45)).toBeGreaterThan(40)
    expect(at(20, 45)).toBeLessThan(8)
    expect(at(110, 45)).toBeGreaterThan(at(150, 45))
  })
})
