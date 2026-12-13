import sharp from 'sharp'
import {
  ASPECT,
  DEFAULT_TILE_SIZE,
  OUTPUT_HEIGHT,
  OUTPUT_WIDTH,
  PLATE_MAX_PX,
  framePixelRect,
  metersPerPixel,
  plateZoomForArea,
  projectPixel,
} from '../shared/geo.ts'
import { tileStore } from './tiles.ts'

export type MapLevel = {
  coverMeters: number
  width: number
  height: number
  /** Pin location inside this photograph, in pixels. */
  pinX: number
  pinY: number
  rgb: Buffer
}

export async function buildMapPyramid(
  lat: number,
  lng: number,
  closeMeters: number,
  widestMeters: number,
  onLevel: (done: number, total: number) => void,
): Promise<MapLevel[]> {
  void closeMeters
  onLevel(0, 1)
  const zoom = plateZoomForArea(lat, widestMeters)
  const level = await stitchLevel(lat, lng, zoom, PLATE_MAX_PX)
  onLevel(1, 1)
  if (!level) throw new Error('Could not build a map for this pin.')
  return [level]
}

/** 0 keeps the sharper photo, 1 the wider one. The fade covers one zoom step, not every step between photos. */
export function coarseBlend(fineCover: number, widthMeters: number, coarseCover = fineCover * 2): number {
  const span = coarseCover / fineCover
  if (!(span > 1)) return 0
  const fade = Math.min(span, 2)
  const inner = fineCover / fade
  if (widthMeters <= inner) return 0
  if (widthMeters >= fineCover) return 1
  return Math.log(widthMeters / inner) / Math.log(fineCover / inner)
}

export async function frameFromPyramid(
  levels: MapLevel[],
  widthMeters: number,
  outW = OUTPUT_WIDTH,
  outH = OUTPUT_HEIGHT,
): Promise<Buffer> {
  const sorted = levels.slice().sort((a, b) => a.coverMeters - b.coverMeters)
  const plate = sorted.find((level) => level.coverMeters >= widthMeters * 0.995) ?? sorted[sorted.length - 1]
  return cropLevel(plate, widthMeters, outW, outH)
}

async function stitchLevel(lat: number, lng: number, zoom: number, pixelWidth: number): Promise<MapLevel | null> {
  const mpp = metersPerPixel(lat, zoom, DEFAULT_TILE_SIZE)
  const rect = framePixelRect(lat, lng, mpp * pixelWidth, zoom, DEFAULT_TILE_SIZE)
  const minX = Math.floor(rect.left / DEFAULT_TILE_SIZE)
  const maxX = Math.floor((rect.left + rect.width - 1e-6) / DEFAULT_TILE_SIZE)
  const world = 2 ** zoom
  const minY = Math.max(0, Math.floor(rect.top / DEFAULT_TILE_SIZE))
  const maxY = Math.min(world - 1, Math.floor((rect.top + rect.height - 1e-6) / DEFAULT_TILE_SIZE))
  if (minY > maxY) return null
  const tilesX = maxX - minX + 1
  const tilesY = maxY - minY + 1
  const store = tileStore('sentinel')
  const cells: { x: number; y: number }[] = []
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) cells.push({ x, y })
  }
  const fetched: Array<Buffer | null> = new Array(cells.length)
  let cursor = 0
  async function worker() {
    while (cursor < cells.length) {
      const index = cursor++
      fetched[index] = await store.get(zoom, cells[index].x, cells[index].y)
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, cells.length) }, () => worker()))
  if (fetched.some((tile) => !tile)) return null

  const canvasW = tilesX * DEFAULT_TILE_SIZE
  const canvasH = tilesY * DEFAULT_TILE_SIZE
  const composites = []
  for (let index = 0; index < cells.length; index++) {
    const cell = cells[index]
    const bytes = fetched[index] as Buffer
    const meta = await sharp(bytes).metadata()
    const fitted =
      meta.width === DEFAULT_TILE_SIZE && meta.height === DEFAULT_TILE_SIZE
        ? bytes
        : await sharp(bytes).resize(DEFAULT_TILE_SIZE, DEFAULT_TILE_SIZE, { fit: 'fill' }).toBuffer()
    composites.push({
      input: fitted,
      left: (cell.x - minX) * DEFAULT_TILE_SIZE,
      top: (cell.y - minY) * DEFAULT_TILE_SIZE,
    })
  }
  const pin = projectPixel(lng, lat, zoom, DEFAULT_TILE_SIZE)
  const originX = minX * DEFAULT_TILE_SIZE
  const originY = minY * DEFAULT_TILE_SIZE
  let width = Math.round(rect.width)
  let height = Math.round(width / ASPECT)
  let left = Math.round(pin.x - originX - width / 2)
  let top = Math.round(pin.y - originY - height / 2)
  left = Math.max(0, Math.min(canvasW - 2, left))
  top = Math.max(0, Math.min(canvasH - 2, top))
  width = Math.max(2, Math.min(canvasW - left, width))
  height = Math.max(2, Math.min(canvasH - top, height))
  const pinX = pin.x - originX - left
  const pinY = pin.y - originY - top
  const extracted = await compositeThenExtract(canvasW, canvasH, composites, { left, top, width, height })
  return {
    coverMeters: extracted.info.width * mpp,
    width: extracted.info.width,
    height: extracted.info.height,
    pinX,
    pinY,
    rgb: extracted.data,
  }
}

/** Paste tiles, then crop. One sharp pipeline crops first and shifts the photo. */
export async function compositeThenExtract(
  canvasW: number,
  canvasH: number,
  composites: sharp.OverlayOptions[],
  crop: { left: number; top: number; width: number; height: number },
): Promise<{ data: Buffer; info: sharp.OutputInfo }> {
  const composed = await sharp({
    create: { width: canvasW, height: canvasH, channels: 3, background: '#071018' },
  })
    .composite(composites)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return sharp(composed.data, {
    raw: {
      width: composed.info.width,
      height: composed.info.height,
      channels: composed.info.channels,
    },
  })
    .extract(crop)
    .raw()
    .toBuffer({ resolveWithObject: true })
}

/**
 * Sub-pixel affine transform parameters that keep the pin locked to the exact
 * output center `(OUTPUT_WIDTH / 2, OUTPUT_HEIGHT / 2)` as `cropW` shrinks.
 */
export function frameCrop(
  pinX: number,
  pinY: number,
  imageW: number,
  imageH: number,
  cropW: number,
  cropH: number,
  outW = OUTPUT_WIDTH,
  outH = OUTPUT_HEIGHT,
): {
  left: number
  top: number
  width: number
  height: number
  scale: number
  odx: number
  ody: number
  outLeft: number
  outTop: number
} {
  const pad = 4
  const left = Math.max(0, Math.floor(pinX - cropW / 2) - pad)
  const top = Math.max(0, Math.floor(pinY - cropH / 2) - pad)
  const right = Math.min(imageW, Math.ceil(pinX + cropW / 2) + pad)
  const bottom = Math.min(imageH, Math.ceil(pinY + cropH / 2) + pad)
  const width = Math.max(2, right - left)
  const height = Math.max(2, bottom - top)
  const scale = outW / cropW
  const px = pinX - left
  const py = pinY - top
  const ix = Math.ceil(scale * px)
  const iy = Math.ceil(scale * py)
  const odx = ix - scale * px
  const ody = iy - scale * py
  const outLeft = Math.max(0, ix - outW / 2)
  const outTop = Math.max(0, iy - outH / 2)
  return { left, top, width, height, scale, odx, ody, outLeft, outTop }
}

async function cropLevel(
  level: MapLevel,
  widthMeters: number,
  outW = OUTPUT_WIDTH,
  outH = OUTPUT_HEIGHT,
): Promise<Buffer> {
  const fraction = Math.min(1, Math.max(1e-4, widthMeters / level.coverMeters))
  let cropW = Math.max(32, level.width * fraction)
  let cropH = cropW / ASPECT
  if (cropH > level.height) {
    cropH = level.height
    cropW = cropH * ASPECT
  }
  if (cropW > level.width) {
    cropW = level.width
    cropH = cropW / ASPECT
  }
  const crop = frameCrop(level.pinX, level.pinY, level.width, level.height, cropW, cropH, outW, outH)
  const sub = await sharp(level.rgb, { raw: { width: level.width, height: level.height, channels: 3 } })
    .extract({ left: crop.left, top: crop.top, width: crop.width, height: crop.height })
    .raw()
    .toBuffer()
  const aff = await sharp(sub, { raw: { width: crop.width, height: crop.height, channels: 3 } })
    .affine([crop.scale, 0, 0, crop.scale], {
      odx: crop.odx,
      ody: crop.ody,
      interpolator: sharp.interpolators.bicubic,
    })
    .raw()
    .toBuffer({ resolveWithObject: true })
  if (aff.info.width < outW || aff.info.height < outH) {
    return sharp(aff.data, { raw: { width: aff.info.width, height: aff.info.height, channels: 3 } })
      .resize(outW, outH, { fit: 'fill', kernel: 'lanczos3' })
      .jpeg({ quality: 92 })
      .toBuffer()
  }
  const outLeft = Math.max(0, Math.min(aff.info.width - outW, crop.outLeft))
  const outTop = Math.max(0, Math.min(aff.info.height - outH, crop.outTop))
  return sharp(aff.data, { raw: { width: aff.info.width, height: aff.info.height, channels: 3 } })
    .extract({ left: outLeft, top: outTop, width: outW, height: outH })
    .jpeg({ quality: 92 })
    .toBuffer()
}
