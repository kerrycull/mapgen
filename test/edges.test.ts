import { describe, expect, it } from 'vitest'
import { createTimeline, sampleFrame, type Farthest } from '../src/shared/camera.ts'
import {
  EARTH_RADIUS_M,
  GLOBE_FOV_Y_DEG,
  GLOBE_WIDTH_M,
  circlePolygon,
  globeCameraDistance,
  horizontalHalfAngle,
  plateZoomForArea,
  satellitePlateCoverMeters,
  sharpCloseMeters,
  verticalHalfAngle,
} from '../src/shared/geo.ts'

const REGIONS = [
  { name: 'Equator', lat: 0, lng: 0 },
  { name: 'Sydney', lat: -33.8568, lng: 151.2153 },
  { name: 'Pennsylvania', lat: 40.9, lng: -77.8 },
  { name: 'London', lat: 51.5074, lng: -0.1278 },
  { name: 'Reykjavik', lat: 64.1466, lng: -21.9426 },
  { name: 'Svalbard', lat: 78.9232, lng: 11.93 },
  { name: 'McMurdo', lat: -77.8419, lng: 166.6863 },
  { name: 'Near-pole', lat: 84.5, lng: 15 },
  { name: 'Fiji antimeridian', lat: -16.8, lng: 179.95 },
  { name: 'Aleutian antimeridian', lat: 51.9, lng: -179.92 },
]

const FARTHEST: Farthest[] = [
  { kind: 'globe' },
  { kind: 'width', meters: 8_000_000 },
  { kind: 'width', meters: 3_000_000 },
  { kind: 'width', meters: 800_000 },
  { kind: 'width', meters: 220_000 },
]

const AREAS = [10_000, 40_000, 185_000, 700_000, 2_000_000]

describe('edge-case matrix across all regions, zooms, and farthest views', () => {
  it('produces valid, monotonic, non-frozen timelines for every combination', () => {
    for (const region of REGIONS) {
      for (const area of AREAS) {
        const cover = satellitePlateCoverMeters(region.lat, area)
        expect(cover).toBeGreaterThanOrEqual(area * 1.1)
        const zoom = plateZoomForArea(region.lat, area)
        expect(zoom).toBeGreaterThanOrEqual(0)
        expect(zoom).toBeLessThanOrEqual(14)

        const close = sharpCloseMeters(region.lat, area, 200)
        expect(close).toBeLessThan(area)
        expect(close).toBeGreaterThanOrEqual(200)

        for (const farthest of FARTHEST) {
          if (farthest.kind === 'width' && farthest.meters <= area) continue
          const timeline = createTimeline({
            farthest,
            areaMeters: area,
            closeMeters: close,
            whooshSeconds: 3,
            slowSeconds: 8,
            holdSeconds: 0.5,
            fps: 30,
            handoffMeters: cover * 0.9,
          })

          let prevW = Infinity
          let slowStartW = 0
          let slowEndW = 0
          for (let i = 0; i < timeline.totalFrames; i++) {
            const s = sampleFrame(timeline, i)
            expect(Number.isFinite(s.widthMeters)).toBe(true)
            expect(s.widthMeters).toBeLessThanOrEqual(prevW + 1e-6)
            prevW = s.widthMeters
            if (s.phase === 'slow' && slowStartW === 0) slowStartW = s.widthMeters
            if (s.phase === 'slow') {
              slowEndW = s.widthMeters
              expect(s.imagery).toBe('tiles')
              expect(s.crossfade).toBe(1)
            }
          }
          expect(slowEndW).toBeLessThan(slowStartW)
          // At the end of the shot, imagery must be on the sharp satellite plate, never stuck on globe.
          const last = sampleFrame(timeline, timeline.totalFrames - 1)
          expect(last.imagery).toBe('tiles')
          expect(last.crossfade).toBe(1)
        }
      }
    }
  })

  it('matches exact sphere ground width at every handoff and grows monotonically from full disk', () => {
    const theta = horizontalHalfAngle(GLOBE_FOV_Y_DEG)
    const tanV = Math.tan(verticalHalfAngle(GLOBE_FOV_Y_DEG))

    for (const widthM of [4_000_000, 3_000_000, 800_000, 260_000, 130_000, 65_000, 20_000]) {
      const d = globeCameraDistance(widthM)
      const s = (d / EARTH_RADIUS_M) * Math.sin(theta)
      expect(s).toBeLessThan(1)
      const actualWidth = 2 * EARTH_RADIUS_M * (Math.asin(s) - theta)
      expect(actualWidth).toBeCloseTo(widthM, -1)
    }

    let prevDisk = 0
    let prevStep = 0
    for (let i = 0; i <= 30; i++) {
      const w = Math.exp(
        Math.log(GLOBE_WIDTH_M) + (i / 30) * (Math.log(3_000_000) - Math.log(GLOBE_WIDTH_M)),
      )
      const d = globeCameraDistance(w)
      const disk = Math.tan(Math.asin(Math.min(0.9999, EARTH_RADIUS_M / d))) / tanV
      if (i > 0) {
        const step = disk - prevDisk
        expect(step).toBeGreaterThan(0)
        if (i > 1) expect(step).toBeGreaterThanOrEqual(prevStep * 0.99)
        prevStep = step
      }
      prevDisk = disk
    }
  })

  it('keeps spotlight polygons continuous across the antimeridian', () => {
    for (const lng of [179.95, -179.95]) {
      const ring = circlePolygon(-16.8, lng, 30_000)
      for (let i = 1; i < ring.length; i++) {
        expect(Math.abs(ring[i][0] - ring[i - 1][0])).toBeLessThan(10)
      }
    }
  })
})
