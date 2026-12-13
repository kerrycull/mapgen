import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import {
  EARTH_RADIUS_M,
  GLOBE_FOV_Y_DEG,
  globeCameraDistance,
  horizontalHalfAngle,
  verticalHalfAngle,
} from '../shared/geo.ts'
import { projectRoot } from './env.ts'

export type RgbImage = { width: number; height: number; data: Buffer }

const BLUE_MARBLE_PATH = path.join(projectRoot, 'data', 'blue-marble.jpg')

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const SOURCES = [
  'https://cdn.jsdelivr.net/npm/three-globe/example/img/earth-blue-marble.jpg',
  'https://unpkg.com/three-globe/example/img/earth-blue-marble.jpg',
  'https://eoimages.gsfc.nasa.gov/images/imagerecords/73000/73909/world.topo.bathy.200412.3x5400x2700.jpg',
]

let cached: Promise<RgbImage> | null = null

export function renderGlobeRgb(
  earth: RgbImage,
  latDeg: number,
  lngDeg: number,
  widthMeters: number,
  outW: number,
  outH: number,
): Buffer {
  const distance = globeCameraDistance(widthMeters)
  const tanV = Math.tan(verticalHalfAngle(GLOBE_FOV_Y_DEG))
  const tanH = Math.tan(horizontalHalfAngle(GLOBE_FOV_Y_DEG))
  const camera = llToEcef(latDeg, lngDeg, distance)
  const cx = camera[0]
  const cy = camera[1]
  const cz = camera[2]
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

  const rawSunX = -fx * 0.82 - rx * 0.38 + ux * 0.28
  const rawSunY = -fy * 0.82 - ry * 0.38 + uy * 0.28
  const rawSunZ = -fz * 0.82 - rz * 0.38 + uz * 0.28
  const sunLen = Math.hypot(rawSunX, rawSunY, rawSunZ) || 1
  const lx = rawSunX / sunLen
  const ly = rawSunY / sunLen
  const lz = rawSunZ / sunLen

  const radius = EARTH_RADIUS_M
  const radius2 = radius * radius
  const cDot = cx * cx + cy * cy + cz * cz
  const out = Buffer.alloc(outW * outH * 3)
  const texW = earth.width
  const texH = earth.height
  const tex = earth.data

  for (let y = 0; y < outH; y++) {
    const sy = (1 - ((y + 0.5) / outH) * 2) * tanV
    for (let x = 0; x < outW; x++) {
      const sx = (((x + 0.5) / outW) * 2 - 1) * tanH
      let dx = fx + rx * sx + ux * sy
      let dy = fy + ry * sx + uy * sy
      let dz = fz + rz * sx + uz * sy
      const inv = 1 / (Math.hypot(dx, dy, dz) || 1)
      dx *= inv
      dy *= inv
      dz *= inv

      const b = cx * dx + cy * dy + cz * dz
      const disc = b * b - (cDot - radius2)
      const o = (y * outW + x) * 3
      if (disc <= 0) {
        const miss = limbGlow(cx, cy, cz, dx, dy, dz, radius)
        out[o] = miss[0]
        out[o + 1] = miss[1]
        out[o + 2] = miss[2]
        continue
      }
      const t = -b - Math.sqrt(disc)
      if (t <= 0) {
        out[o] = 2
        out[o + 1] = 4
        out[o + 2] = 10
        continue
      }
      const hx = cx + t * dx
      const hy = cy + t * dy
      const hz = cz + t * dz
      const nx = hx / radius
      const ny = hy / radius
      const nz = hz / radius
      const lat = Math.asin(clamp1(nz))
      const lng = Math.atan2(ny, nx)
      const sample = sampleEquirect(tex, texW, texH, lng, lat)
      const shade = 0.22 + 0.78 * Math.max(0, nx * lx + ny * ly + nz * lz)
      const vx = cx - hx
      const vy = cy - hy
      const vz = cz - hz
      const vLen = Math.hypot(vx, vy, vz) || 1
      const ndv = Math.max(0, (nx * vx + ny * vy + nz * vz) / vLen)
      const fres = (1 - ndv) ** 2.4
      out[o] = clamp255(sample[0] * shade + fres * 70)
      out[o + 1] = clamp255(sample[1] * shade + fres * 120)
      out[o + 2] = clamp255(sample[2] * shade + fres * 190)
    }
  }
  return out
}

export async function ensureBlueMarble(): Promise<RgbImage> {
  if (!cached) cached = loadBlueMarble()
  return cached
}

export function resetBlueMarbleCache(): void {
  cached = null
}

async function loadBlueMarble(): Promise<RgbImage> {
  let bytes: Buffer
  if (existsSync(BLUE_MARBLE_PATH)) {
    bytes = await sharp(BLUE_MARBLE_PATH).toBuffer()
  } else {
    bytes = await downloadBlueMarble()
  }
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  if (!info.width || !info.height) throw new Error('Blue Marble image could not be decoded.')
  return { width: info.width, height: info.height, data }
}

async function downloadBlueMarble(): Promise<Buffer> {
  let last = 'no response'
  for (const url of SOURCES) {
    try {
      const response = await fetch(url, {
        headers: { 'user-agent': USER_AGENT, accept: 'image/*' },
        signal: AbortSignal.timeout(12_000),
      })
      if (!response.ok) {
        last = `${response.status} ${url}`
        continue
      }
      const bytes = Buffer.from(await response.arrayBuffer())
      if (bytes.length < 50_000) {
        last = `short file from ${url}`
        continue
      }
      await mkdir(path.dirname(BLUE_MARBLE_PATH), { recursive: true })
      await writeFile(BLUE_MARBLE_PATH, bytes)
      return bytes
    } catch (error) {
      last = error instanceof Error ? error.message : String(error)
    }
  }
  throw new Error(`Could not download NASA Blue Marble (${last}).`)
}

function llToEcef(latDeg: number, lngDeg: number, radius: number): [number, number, number] {
  const lat = (latDeg * Math.PI) / 180
  const lng = (lngDeg * Math.PI) / 180
  const cosLat = Math.cos(lat)
  return [radius * cosLat * Math.cos(lng), radius * cosLat * Math.sin(lng), radius * Math.sin(lat)]
}

function sampleEquirect(
  tex: Buffer,
  width: number,
  height: number,
  lng: number,
  lat: number,
): [number, number, number] {
  let x = ((lng + Math.PI) / (2 * Math.PI)) * width - 0.5
  let y = ((Math.PI / 2 - lat) / Math.PI) * height - 0.5
  x = ((x % width) + width) % width
  if (y < 0) y = 0
  if (y > height - 1.001) y = height - 1.001
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const x1 = (x0 + 1) % width
  const y1 = Math.min(height - 1, y0 + 1)
  const tx = x - x0
  const ty = y - y0
  const i00 = (y0 * width + x0) * 3
  const i10 = (y0 * width + x1) * 3
  const i01 = (y1 * width + x0) * 3
  const i11 = (y1 * width + x1) * 3
  const r = bilerp(tex[i00], tex[i10], tex[i01], tex[i11], tx, ty)
  const g = bilerp(tex[i00 + 1], tex[i10 + 1], tex[i01 + 1], tex[i11 + 1], tx, ty)
  const b = bilerp(tex[i00 + 2], tex[i10 + 2], tex[i01 + 2], tex[i11 + 2], tx, ty)
  return [r, g, b]
}

function bilerp(a: number, b: number, c: number, d: number, tx: number, ty: number): number {
  const ab = a + (b - a) * tx
  const cd = c + (d - c) * tx
  return ab + (cd - ab) * ty
}

function limbGlow(
  cx: number,
  cy: number,
  cz: number,
  dx: number,
  dy: number,
  dz: number,
  radius: number,
): [number, number, number] {
  const cross = Math.hypot(cy * dz - cz * dy, cz * dx - cx * dz, cx * dy - cy * dx)
  const gap = cross - radius
  const band = radius * 0.018
  if (gap > 0 && gap < band) {
    const glow = 1 - gap / band
    return [clamp255(8 + glow * 40), clamp255(16 + glow * 80), clamp255(32 + glow * 140)]
  }
  return [2, 4, 10]
}

function clamp1(n: number): number {
  return Math.max(-1, Math.min(1, n))
}

function clamp255(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)))
}
