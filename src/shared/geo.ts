export const EARTH_RADIUS_M = 6_378_137
export const EARTH_CIRCUMFERENCE_M = 2 * Math.PI * EARTH_RADIUS_M
/** Ground meters per pixel at the equator, zoom 0, 256px tiles. */
export const EQUATOR_MPP_Z0 = EARTH_CIRCUMFERENCE_M / 256

export const OUTPUT_WIDTH = 1920
export const OUTPUT_HEIGHT = 1080
export const ASPECT = OUTPUT_WIDTH / OUTPUT_HEIGHT

export type OutputResolution = '1080p' | '4k'

export const OUTPUT_RESOLUTIONS: Record<
  OutputResolution,
  { width: number; height: number; label: string; shortLabel: string }
> = {
  '1080p': { width: 1920, height: 1080, label: '1080p (1920×1080)', shortLabel: '1080p' },
  '4k': { width: 3840, height: 2160, label: '4K (3840×2160)', shortLabel: '4K' },
}
export const MAX_TILE_ZOOM = 19
export const DEFAULT_TILE_SIZE = 256

/** Frame widths wider than this are drawn from the globe texture. */
export const HANDOFF_WIDTH_M = 4_000_000
/** Sharpest Sentinel zoom. The whole map zoom is one photograph at this zoom. */
export const PLATE_ZOOM = 14
/** Longest edge of that photograph. */
export const PLATE_MAX_PX = 8192

/**
 * Finest Sentinel zoom whose single 8192px plate still covers `areaMeters`.
 * Keeps the entire map zoom on one sharp satellite photograph without falling
 * back to the coarse Blue Marble globe texture on wider regional shots.
 */
export function plateZoomForArea(latDeg: number, areaMeters = 0): number {
  const needed = Math.max(0, areaMeters) * 1.35
  for (let z = PLATE_ZOOM; z >= 0; z--) {
    if (metersPerPixel(latDeg, z) * PLATE_MAX_PX >= needed) return z
  }
  return 0
}

export function satellitePlateCoverMeters(latDeg: number, areaMeters = 0): number {
  return metersPerPixel(latDeg, plateZoomForArea(latDeg, areaMeters)) * PLATE_MAX_PX
}
/** Log-space width of the full-disk globe shot. */
export const GLOBE_WIDTH_M = 24_000_000

export const PRESET_WIDTH_M = {
  continent: 8_000_000,
  country: 3_000_000,
  region: 800_000,
  area: 40_000,
  close: 12_000,
} as const

/** Vertical field of view for the globe camera, degrees. */
export const GLOBE_FOV_Y_DEG = 36

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

export function metersPerPixel(latDeg: number, zoom: number, tileSize = DEFAULT_TILE_SIZE): number {
  const worldPx = tileSize * 2 ** zoom
  const cos = Math.cos((latDeg * Math.PI) / 180)
  return (EARTH_CIRCUMFERENCE_M * Math.abs(cos)) / worldPx
}

/** Finest zoom whose tiles are at least as sharp as the output frame. */
export function zoomForWidth(
  latDeg: number,
  groundWidthM: number,
  outputWidthPx = OUTPUT_WIDTH,
  maxZoom = MAX_TILE_ZOOM,
  tileSize = DEFAULT_TILE_SIZE,
): number {
  const cos = Math.max(0.01, Math.abs(Math.cos((latDeg * Math.PI) / 180)))
  const desiredMpp = groundWidthM / outputWidthPx
  const zFloat = Math.log2((EQUATOR_MPP_Z0 * (256 / tileSize) * cos) / desiredMpp)
  return clamp(Math.ceil(zFloat - 1e-6), 0, maxZoom)
}

export function nativeWidthAtMaxZoom(
  latDeg: number,
  maxZoom = MAX_TILE_ZOOM,
  tileSize = DEFAULT_TILE_SIZE,
  outputWidthPx = OUTPUT_WIDTH,
): number {
  return metersPerPixel(latDeg, maxZoom, tileSize) * outputWidthPx
}

/**
 * Closest ground width that still uses real satellite pixels.
 * Tighter than this, the frame enlarges the same photograph.
 * Caps at 60% of `areaMeters` so very tight regional shots still have room to zoom.
 */
export function sharpCloseMeters(
  latDeg: number,
  areaMeters: number,
  closeMeters: number,
  outputWidthPx = OUTPUT_WIDTH,
): number {
  const ceiling = Math.max(areaMeters * 0.9, 1)
  const zoom = plateZoomForArea(latDeg, areaMeters)
  const native = nativeWidthAtMaxZoom(latDeg, zoom, DEFAULT_TILE_SIZE, outputWidthPx)
  const floor = Math.min(native, Math.max(200, areaMeters * 0.6))
  return Math.min(ceiling, Math.max(closeMeters, floor))
}

const MAX_MERCATOR_LAT = 85.05112878

export function projectPixel(
  lng: number,
  lat: number,
  zoom: number,
  tileSize = DEFAULT_TILE_SIZE,
): { x: number; y: number } {
  const n = tileSize * 2 ** zoom
  const x = ((lng + 180) / 360) * n
  const latRad = (clamp(lat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT) * Math.PI) / 180
  const y =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  return { x, y }
}

export type PixelRect = { left: number; top: number; width: number; height: number }

/** 16:9 crop in world pixels, centered on the pin, `groundWidthM` wide on the ground. */
export function framePixelRect(
  lat: number,
  lng: number,
  groundWidthM: number,
  zoom: number,
  tileSize = DEFAULT_TILE_SIZE,
): PixelRect {
  const mpp = Math.max(1e-9, metersPerPixel(lat, zoom, tileSize))
  const width = groundWidthM / mpp
  const height = width / ASPECT
  const center = projectPixel(lng, lat, zoom, tileSize)
  return {
    left: center.x - width / 2,
    top: center.y - height / 2,
    width,
    height,
  }
}

export function lngLatToTile(
  lng: number,
  lat: number,
  zoom: number,
): { x: number; y: number } {
  const n = 2 ** zoom
  const px = projectPixel(lng, lat, zoom, DEFAULT_TILE_SIZE)
  const x = clamp(Math.floor(px.x / DEFAULT_TILE_SIZE), 0, n - 1)
  const y = clamp(Math.floor(px.y / DEFAULT_TILE_SIZE), 0, n - 1)
  return { x, y }
}

/**
 * MapLibre world is 512px at zoom 0, so its zoom is one below the 256px XYZ zoom.
 */
export function maplibreZoomForWidth(
  lat: number,
  groundWidthM: number,
  viewportWidthPx: number,
): number {
  const cos = Math.max(0.01, Math.abs(Math.cos((lat * Math.PI) / 180)))
  const mpp = groundWidthM / Math.max(1, viewportWidthPx)
  const osmZoom = Math.log2((EQUATOR_MPP_Z0 * cos) / mpp)
  return osmZoom - 1
}

export function verticalHalfAngle(fovYDeg = GLOBE_FOV_Y_DEG): number {
  return ((fovYDeg * Math.PI) / 180) / 2
}

export function horizontalHalfAngle(fovYDeg = GLOBE_FOV_Y_DEG): number {
  return Math.atan(ASPECT * Math.tan(verticalHalfAngle(fovYDeg)))
}

/** Distance from Earth's center so the disk fills about 90% of the frame height. */
export function fullDiskDistance(fovYDeg = GLOBE_FOV_Y_DEG): number {
  return EARTH_RADIUS_M / Math.sin(verticalHalfAngle(fovYDeg) * 0.9)
}

/** Widest ground width before the side rays leave the Earth. */
export function spaceThresholdWidth(fovYDeg = GLOBE_FOV_Y_DEG): number {
  const theta = horizontalHalfAngle(fovYDeg)
  return 2 * EARTH_RADIUS_M * (Math.PI / 2 - theta)
}

/**
 * Camera distance from Earth's center for a nadir view `groundWidthM` across.
 * Below 3,500 km this matches the exact ground width on the sphere so Country,
 * Region, and every satellite plate handoff align 1:1 with zero scale jump.
 * Above 3,500 km a C1 Hermite spline in log-altitude pulls back smoothly to the
 * full-disk view with strictly monotonic disk growth and no derivative kink.
 */
export function globeCameraDistance(groundWidthM: number, fovYDeg = GLOBE_FOV_Y_DEG): number {
  const theta = horizontalHalfAngle(fovYDeg)
  const fullDist = fullDiskDistance(fovYDeg)
  if (groundWidthM >= GLOBE_WIDTH_M) return fullDist

  const fromGround = (w: number) => {
    const gamma = clamp(w / 2 / EARTH_RADIUS_M, 1e-4, Math.PI / 2 - theta - 1e-3)
    return (EARTH_RADIUS_M * Math.sin(theta + gamma)) / Math.sin(theta)
  }

  const blendStart = 4_500_000
  if (groundWidthM <= blendStart) return fromGround(groundWidthM)

  const logStart = Math.log(blendStart)
  const logFar = Math.log(GLOBE_WIDTH_M)
  const span = logFar - logStart
  const u = clamp((Math.log(groundWidthM) - logStart) / span, 0, 1)
  const y0 = Math.log(fromGround(blendStart) - EARTH_RADIUS_M)
  const y1 = Math.log(fullDist - EARTH_RADIUS_M)
  const eps = 1e-4
  const dy0 =
    (Math.log(fromGround(blendStart * Math.exp(eps)) - EARTH_RADIUS_M) -
      Math.log(fromGround(blendStart * Math.exp(-eps)) - EARTH_RADIUS_M)) /
    (2 * eps)
  const m0 = dy0 * span
  const m1 = (y1 - y0) * 0.9
  const u2 = u * u
  const u3 = u2 * u
  const y =
    (2 * u3 - 3 * u2 + 1) * y0 +
    (u3 - 2 * u2 + u) * m0 +
    (-2 * u3 + 3 * u2) * y1 +
    (u3 - u2) * m1
  return EARTH_RADIUS_M + Math.exp(y)
}

/** Great-circle destination. Bearing is degrees clockwise from north. */
export function destinationPoint(
  latDeg: number,
  lngDeg: number,
  distanceM: number,
  bearingDeg: number,
): { lat: number; lng: number } {
  const δ = distanceM / EARTH_RADIUS_M
  const θ = (bearingDeg * Math.PI) / 180
  const φ1 = (latDeg * Math.PI) / 180
  const λ1 = (lngDeg * Math.PI) / 180
  const sinφ1 = Math.sin(φ1)
  const cosφ1 = Math.cos(φ1)
  const sinδ = Math.sin(δ)
  const cosδ = Math.cos(δ)
  const φ2 = Math.asin(sinφ1 * cosδ + cosφ1 * sinδ * Math.cos(θ))
  const λ2 =
    λ1 + Math.atan2(Math.sin(θ) * sinδ * cosφ1, cosδ - sinφ1 * Math.sin(φ2))
  return {
    lat: (φ2 * 180) / Math.PI,
    lng: ((((λ2 * 180) / Math.PI + 540) % 360) - 180),
  }
}

export function circlePolygon(
  lat: number,
  lng: number,
  radiusM: number,
  steps = 64,
): [number, number][] {
  const ring: [number, number][] = []
  for (let i = 0; i <= steps; i++) {
    const p = destinationPoint(lat, lng, radiusM, (i / steps) * 360)
    // Keep longitudes unwrapped relative to the pin so circles near +-180 don't tear across the map.
    let unwrappedLng = p.lng
    while (unwrappedLng - lng > 180) unwrappedLng -= 360
    while (unwrappedLng - lng < -180) unwrappedLng += 360
    ring.push([unwrappedLng, p.lat])
  }
  return ring
}

export function formatDistance(meters: number, globe = false): string {
  if (globe) return 'Globe'
  if (meters >= 800) {
    const km = meters / 1000
    if (km >= 100) return `${Math.round(km).toLocaleString('en-US')} km`
    if (km >= 10) return `${km.toFixed(0)} km`
    return `${km.toFixed(1)} km`
  }
  return `${Math.round(meters)} m`
}
