import { describe, expect, it } from 'vitest'
import { HANDOFF_WIDTH_M, PRESET_WIDTH_M } from '../src/shared/geo.ts'
import { createTimeline, sampleAtTime, sampleFrame, whooshEase } from '../src/shared/camera.ts'

describe('timeline', () => {
  it('whooshes from the globe to the area, then slow-zooms to the close width', () => {
    const timeline = createTimeline({
      farthest: { kind: 'globe' },
      areaMeters: 40_000,
      closeMeters: 2_000,
      holdSeconds: 0.5,
      whooshSeconds: 3,
      slowSeconds: 8,
      fps: 30,
    })
    const first = sampleFrame(timeline, 0)
    const last = sampleFrame(timeline, timeline.totalFrames - 1)
    const atWhooshEnd = sampleAtTime(timeline, 0.5 + 3)

    expect(first.phase).toBe('hold')
    expect(first.imagery).toBe('globe')
    expect(first.widthMeters).toBeGreaterThan(HANDOFF_WIDTH_M)
    expect(first.spotlight).toBe(0)

    expect(atWhooshEnd.widthMeters).toBeCloseTo(40_000, -1)
    expect(atWhooshEnd.spotlight).toBe(1)

    expect(last.phase).toBe('slow')
    expect(last.imagery).toBe('tiles')
    expect(last.widthMeters).toBeCloseTo(2_000, 0)
    expect(last.spotlight).toBe(1)

    expect(timeline.handoff).not.toBeNull()
    expect(timeline.handoff!.center).toBeGreaterThan(0.5)
    expect(timeline.handoff!.center).toBeLessThan(3.5)
  })

  it('never requests a full-Earth frame when the opening is a country', () => {
    const timeline = createTimeline({
      farthest: { kind: 'width', meters: PRESET_WIDTH_M.country },
      areaMeters: 40_000,
      closeMeters: 2_000,
      whooshSeconds: 3,
      slowSeconds: 8,
    })
    expect(timeline.handoff).toBeNull()
    expect(PRESET_WIDTH_M.country).toBeLessThan(HANDOFF_WIDTH_M)
    for (let i = 0; i < timeline.totalFrames; i++) {
      const sample = sampleFrame(timeline, i)
      expect(sample.imagery).toBe('tiles')
      expect(sample.widthMeters).toBeLessThanOrEqual(PRESET_WIDTH_M.country + 1)
    }
    expect(sampleFrame(timeline, 0).widthMeters).toBe(PRESET_WIDTH_M.country)
  })

  it('keeps each whoosh frame within a small zoom of the last', () => {
    const timeline = createTimeline({
      farthest: { kind: 'globe' },
      areaMeters: 40_000,
      closeMeters: 12_000,
      holdSeconds: 0.5,
      whooshSeconds: 3,
      slowSeconds: 8,
      fps: 60,
    })
    let previous = sampleFrame(timeline, 0).widthMeters
    let fastest = 1
    for (let index = 1; index < timeline.totalFrames; index++) {
      const width = sampleFrame(timeline, index).widthMeters
      fastest = Math.max(fastest, previous / width)
      previous = width
    }
    expect(fastest).toBeLessThan(3.2)
  })

  it('moves the whoosh continuously instead of snapping', () => {
    expect(whooshEase(0)).toBe(0)
    expect(whooshEase(1)).toBe(1)
    expect(whooshEase(0.5)).toBeCloseTo(0.5, 5)
    expect(whooshEase(0.25)).toBeGreaterThan(0.08)
    expect(whooshEase(0.25)).toBeLessThan(0.26)
    expect(whooshEase(0.75) - whooshEase(0.5)).toBeGreaterThan(0.2)
  })
})
