import { describe, expect, it } from 'vitest'
import {
  EQUATOR_MPP_Z0,
  GLOBE_WIDTH_M,
  OUTPUT_WIDTH,
  destinationPoint,
  framePixelRect,
  fullDiskDistance,
  globeCameraDistance,
  metersPerPixel,
  nativeWidthAtMaxZoom,
  plateZoomForArea,
  projectPixel,
  satellitePlateCoverMeters,
  sharpCloseMeters,
  zoomForWidth,
} from '../src/shared/geo.ts'

describe('mercator width', () => {
  it('uses the standard equator resolution', () => {
    expect(EQUATOR_MPP_Z0).toBeCloseTo(156543.03392, 2)
    expect(metersPerPixel(0, 0)).toBeCloseTo(EQUATOR_MPP_Z0, 4)
  })

  it('centers a 16:9 frame on the pin with the requested ground width', () => {
    const lat = -33.8568
    const lng = 151.2153
    const width = 40_000
    const zoom = 14
    const rect = framePixelRect(lat, lng, width, zoom)
    const center = projectPixel(lng, lat, zoom)
    expect(rect.left + rect.width / 2).toBeCloseTo(center.x, 4)
    expect(rect.top + rect.height / 2).toBeCloseTo(center.y, 4)
    expect(rect.width).toBeCloseTo(width / metersPerPixel(lat, zoom), 4)
    expect(rect.width / rect.height).toBeCloseTo(16 / 9, 6)
  })

  it('picks a zoom at least as sharp as the output', () => {
    const exact = metersPerPixel(0, 12) * OUTPUT_WIDTH
    expect(zoomForWidth(0, exact)).toBe(12)
    expect(zoomForWidth(0, exact * 0.5)).toBeGreaterThanOrEqual(13)
    expect(zoomForWidth(0, 500)).toBeLessThanOrEqual(19)
  })

  it('reports native 1080p width under a kilometre at the equator', () => {
    const native = nativeWidthAtMaxZoom(0)
    expect(native).toBeGreaterThan(450)
    expect(native).toBeLessThan(750)
  })

  it('stops a close zoom at the satellite photo instead of enlarging it', () => {
    const sharp = sharpCloseMeters(-33.86, 40_000, 2_000)
    expect(sharp).toBeGreaterThan(14_000)
    expect(sharp).toBeLessThan(20_000)
    expect(sharpCloseMeters(-33.86, 40_000, 30_000)).toBeCloseTo(30_000, 0)
  })

  it('picks a wider Sentinel zoom when Area exceeds a single z14 plate', () => {
    expect(plateZoomForArea(-33.86, 40_000)).toBe(14)
    expect(plateZoomForArea(-33.86, 185_000)).toBe(12)
    expect(satellitePlateCoverMeters(-33.86, 185_000)).toBeGreaterThan(200_000)
  })
})

describe('globe camera', () => {
  it('pulls back to the full disk at globe width and moves closer as the shot tightens', () => {
    expect(globeCameraDistance(GLOBE_WIDTH_M)).toBeCloseTo(fullDiskDistance(), 3)
    expect(globeCameraDistance(8_000_000)).toBeLessThan(globeCameraDistance(GLOBE_WIDTH_M))
    expect(globeCameraDistance(40_000)).toBeLessThan(globeCameraDistance(8_000_000))
  })

  it('places a circle point about one radius away', () => {
    const p = destinationPoint(-33.86, 151.21, 1_000, 90)
    expect(p.lat).toBeCloseTo(-33.86, 2)
    expect(p.lng).toBeGreaterThan(151.21)
  })
})
