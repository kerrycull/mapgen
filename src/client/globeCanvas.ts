import {
  EARTH_RADIUS_M,
  globeCameraDistance,
  verticalHalfAngle,
  GLOBE_FOV_Y_DEG,
} from '../shared/geo.ts'

type EarthPixels = { width: number; height: number; data: Uint8ClampedArray }

const cache = new WeakMap<HTMLImageElement, EarthPixels>()

function pixelsOf(image: HTMLImageElement): EarthPixels {
  const cached = cache.get(image)
  if (cached) return cached
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Could not read the Earth image.')
  context.drawImage(image, 0, 0)
  const data = context.getImageData(0, 0, canvas.width, canvas.height).data
  const packed = { width: canvas.width, height: canvas.height, data }
  cache.set(image, packed)
  return packed
}

/** Orthographic Earth, same aim as the exported globe frames. */
export function drawGlobe(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  latDeg: number,
  lngDeg: number,
  widthMeters: number,
  centerYOffset = 0,
): void {
  const width = canvas.width
  const height = canvas.height
  const context = canvas.getContext('2d')
  if (!context) return
  const earth = pixelsOf(image)
  const distance = globeCameraDistance(widthMeters)
  const tanV = Math.tan(verticalHalfAngle(GLOBE_FOV_Y_DEG))
  const tanH = tanV * (width / Math.max(1, height))
  const camera = llToEcef(latDeg, lngDeg, distance)
  const [cx, cy, cz] = camera
  const cLen = Math.hypot(cx, cy, cz) || 1
  const fx = -cx / cLen
  const fy = -cy / cLen
  const fz = -cz / cLen
  let upx = 0
  let upy = 0
  let upz = 1
  if (Math.abs(fx * upx + fy * upy + fz * upz) > 0.9999) {
    upx = 0
    upy = 1
    upz = 0
  }
  let rx = fy * upz - fz * upy
  let ry = fz * upx - fx * upz
  let rz = fx * upy - fy * upx
  const rLen = Math.hypot(rx, ry, rz) || 1
  rx /= rLen
  ry /= rLen
  rz /= rLen
  const ux = ry * fz - rz * fy
  const uy = rz * fx - rx * fz
  const uz = rx * fy - ry * fx
  const radius = EARTH_RADIUS_M
  const radius2 = radius * radius
  const cDot = cx * cx + cy * cy + cz * cz
  const out = context.createImageData(width, height)
  const dest = out.data

  const centerY = height / 2 + centerYOffset
  for (let y = 0; y < height; y++) {
    const sy = ((centerY - (y + 0.5)) / (height / 2)) * tanV
    for (let x = 0; x < width; x++) {
      const sx = (((x + 0.5) / width) * 2 - 1) * tanH
      let dx = fx + rx * sx + ux * sy
      let dy = fy + ry * sx + uy * sy
      let dz = fz + rz * sx + uz * sy
      const inv = 1 / (Math.hypot(dx, dy, dz) || 1)
      dx *= inv
      dy *= inv
      dz *= inv
      const b = cx * dx + cy * dy + cz * dz
      const disc = b * b - (cDot - radius2)
      const o = (y * width + x) * 4
      if (disc <= 0) {
        dest[o] = 2
        dest[o + 1] = 4
        dest[o + 2] = 10
        dest[o + 3] = 255
        continue
      }
      const t = -b - Math.sqrt(disc)
      const hx = cx + t * dx
      const hy = cy + t * dy
      const hz = cz + t * dz
      const lat = Math.asin(clamp1(hz / radius))
      const lng = Math.atan2(hy, hx)
      const sample = sampleEquirect(earth, lng, lat)
      dest[o] = sample[0]
      dest[o + 1] = sample[1]
      dest[o + 2] = sample[2]
      dest[o + 3] = 255
    }
  }
  context.putImageData(out, 0, 0)
}

function llToEcef(latDeg: number, lngDeg: number, radius: number): [number, number, number] {
  const lat = (latDeg * Math.PI) / 180
  const lng = (lngDeg * Math.PI) / 180
  const cosLat = Math.cos(lat)
  return [radius * cosLat * Math.cos(lng), radius * cosLat * Math.sin(lng), radius * Math.sin(lat)]
}

function sampleEquirect(earth: EarthPixels, lng: number, lat: number): [number, number, number] {
  const u = ((lng + Math.PI) / (2 * Math.PI)) * earth.width
  const v = ((Math.PI / 2 - lat) / Math.PI) * earth.height
  const x = Math.max(0, Math.min(earth.width - 1, Math.floor(u)))
  const y = Math.max(0, Math.min(earth.height - 1, Math.floor(v)))
  const i = (y * earth.width + x) * 4
  return [earth.data[i], earth.data[i + 1], earth.data[i + 2]]
}

function clamp1(n: number): number {
  return Math.max(-1, Math.min(1, n))
}
