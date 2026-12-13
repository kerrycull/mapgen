import {
  GLOBE_WIDTH_M,
  HANDOFF_WIDTH_M,
  PRESET_WIDTH_M,
  clamp,
} from './geo.ts'

export type Farthest = { kind: 'globe' } | { kind: 'width'; meters: number }

export type TimelineInput = {
  farthest: Farthest
  areaMeters: number
  closeMeters: number
  holdSeconds?: number
  whooshSeconds: number
  slowSeconds: number
  fps?: number
  /** Widest ground width drawn from the map. Wider frames use the globe. */
  handoffMeters?: number
  /** Whoosh begins at this width instead of the farthest view. */
  zoomFromMeters?: number
  /** Globe is the hold only. The zoom itself is one map photograph. */
  globeHoldOnly?: boolean
}

export type Timeline = {
  fps: number
  duration: number
  totalFrames: number
  holdSeconds: number
  whooshSeconds: number
  slowSeconds: number
  farthestMeters: number
  areaMeters: number
  closeMeters: number
  handoffMeters: number
  zoomFromMeters: number
  globeHoldOnly: boolean
  /** Crossfade window. Null when the opening is already on the map, or the globe is hold-only. */
  handoff: { start: number; end: number; center: number } | null
}

export type Phase = 'hold' | 'whoosh' | 'slow'
export type Imagery = 'globe' | 'tiles' | 'crossfade'

export type Sample = {
  time: number
  widthMeters: number
  spotlight: number
  phase: Phase
  imagery: Imagery
  /** 0 is all globe, 1 is all map tiles. */
  crossfade: number
}

export const CROSSFADE_SECONDS = 1

export const LIMITS = {
  areaMin: 10_000,
  areaMax: 2_000_000,
  closeMin: 200,
  whooshMin: 0.4,
  whooshMax: 12,
  slowMin: 0.4,
  slowMax: 30,
  holdMin: 0,
  holdMax: 3,
  highlightMin: 20,
  highlightMax: 500_000,
  farthestMin: 50_000,
}

export function farthestMeters(farthest: Farthest): number {
  return farthest.kind === 'globe' ? GLOBE_WIDTH_M : farthest.meters
}

export function clampZoomToPhoto(
  startMeters: number,
  areaMeters: number,
  closeMeters: number,
): { areaMeters: number; closeMeters: number } {
  let area = Math.min(areaMeters, startMeters / 1.15)
  let close = Math.min(closeMeters, area / 1.2)
  if (close < 200) close = 200
  if (!(area > close)) area = Math.min(startMeters / 1.15, Math.max(close * 1.5, close + 1))
  if (area > LIMITS.areaMax) area = LIMITS.areaMax
  if (area < 10_000) area = 10_000
  if (!(area > close)) close = area / 2
  return { areaMeters: area, closeMeters: close }
}

export function whooshEase(t: number): number {
  const x = clamp(t, 0, 1)
  const quad = x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2
  // Mostly steady zoom, with soft ends. A pure ease-in-out doubles the
  // middle speed and turns the whoosh into a handful of stills.
  return x * 0.62 + quad * 0.38
}

export function slowEase(t: number): number {
  const x = clamp(t, 0, 1)
  return x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2
}

export function lerpLog(a: number, b: number, t: number): number {
  return Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * t)
}

function smoothstep(t: number): number {
  const x = clamp(t, 0, 1)
  return x * x * (3 - 2 * x)
}

export function validateTimeline(input: TimelineInput): string | null {
  const area = input.areaMeters
  const close = input.closeMeters
  const whoosh = input.whooshSeconds
  const slow = input.slowSeconds
  const hold = input.holdSeconds ?? 0.5
  if (!Number.isFinite(area) || area < LIMITS.areaMin || area > LIMITS.areaMax) {
    return 'Area width must be between 10 km and 2,000 km.'
  }
  if (!Number.isFinite(close) || close < LIMITS.closeMin || close >= area) {
    return 'Close width must be narrower than the area width.'
  }
  if (!Number.isFinite(whoosh) || whoosh < LIMITS.whooshMin || whoosh > LIMITS.whooshMax) {
    return 'Whoosh duration is out of range.'
  }
  if (!Number.isFinite(slow) || slow < LIMITS.slowMin || slow > LIMITS.slowMax) {
    return 'Slow zoom duration is out of range.'
  }
  if (!Number.isFinite(hold) || hold < LIMITS.holdMin || hold > LIMITS.holdMax) {
    return 'Hold duration is out of range.'
  }
  if (input.farthest.kind === 'width') {
    const w = input.farthest.meters
    if (!Number.isFinite(w) || w <= area) {
      return 'The farthest view has to be wider than the area shot.'
    }
  }
  return null
}

export function createTimeline(input: TimelineInput): Timeline {
  const problem = validateTimeline(input)
  if (problem) throw new Error(problem)
  const fps = input.fps ?? 30
  const holdFrames = Math.max(1, Math.round((input.holdSeconds ?? 0.5) * fps))
  const whooshFrames = Math.max(1, Math.round(input.whooshSeconds * fps))
  const slowFrames = Math.max(1, Math.round(input.slowSeconds * fps))
  const totalFrames = holdFrames + whooshFrames + slowFrames
  const holdSeconds = holdFrames / fps
  const whooshSeconds = whooshFrames / fps
  const slowSeconds = slowFrames / fps
  const duration = totalFrames / fps
  const timeline: Timeline = {
    fps,
    duration,
    totalFrames,
    holdSeconds,
    whooshSeconds,
    slowSeconds,
    farthestMeters: farthestMeters(input.farthest),
    areaMeters: input.areaMeters,
    closeMeters: input.closeMeters,
    handoffMeters: input.handoffMeters ?? HANDOFF_WIDTH_M,
    zoomFromMeters: input.zoomFromMeters ?? farthestMeters(input.farthest),
    globeHoldOnly: input.globeHoldOnly ?? false,
    handoff: null,
  }
  timeline.handoff = timeline.globeHoldOnly ? null : findHandoff(timeline)
  return timeline
}

function zoomPace(widthMeters: number, fromMeters: number, handoffMeters: number): number {
  // No globe in this shot — keep a smooth, uniform pace on the sharp satellite photo.
  if (fromMeters <= handoffMeters) return 1
  const tight = Math.max(handoffMeters * 0.85, 1)
  const bandTop = Math.min(fromMeters, Math.max(tight * 28, 8_000_000))
  if (!(bandTop > tight * 1.05)) return 1
  if (widthMeters >= bandTop) return 0.42
  if (widthMeters <= tight) return 0.55
  const logSpan = Math.log(bandTop / tight)
  const t = clamp((Math.log(bandTop) - Math.log(widthMeters)) / logSpan, 0, 1)
  const hump = Math.sin(Math.PI * t) ** 0.9
  const peak = clamp(32 * (logSpan / 4.9) ** 1.4, 2, 32)
  return 0.45 + hump * peak
}

type PaceCache = {
  steps: number
  logFrom: number
  span: number
  cumulative: Float64Array
  total: number
  slowStart: number
}

const paceCaches = new WeakMap<Timeline, PaceCache>()

function getPaceCache(timeline: Timeline): PaceCache {
  const existing = paceCaches.get(timeline)
  if (existing) return existing
  const steps = 256
  const fromMeters = timeline.zoomFromMeters
  const toMeters = timeline.areaMeters
  const logFrom = Math.log(fromMeters)
  const span = Math.log(toMeters) - logFrom
  const cumulative = new Float64Array(steps + 1)
  let total = 0
  if (fromMeters > toMeters) {
    for (let i = 0; i < steps; i++) {
      const width = Math.exp(logFrom + ((i + 0.5) / steps) * span)
      total += 1 / zoomPace(width, fromMeters, timeline.handoffMeters)
      cumulative[i + 1] = total
    }
  }
  const cache: PaceCache = { steps, logFrom, span, cumulative, total, slowStart: 0.25 }
  paceCaches.set(timeline, cache)
  cache.slowStart = computeSlowStartSlope(timeline, cache)
  return cache
}

function widthAlongCache(cache: PaceCache, toMeters: number, clock: number): number {
  if (!(cache.total > 0)) return toMeters
  const target = clamp(clock, 0, 1) * cache.total
  let lo = 0
  let hi = cache.steps
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (cache.cumulative[mid] <= target) lo = mid
    else hi = mid
  }
  const c0 = cache.cumulative[lo]
  const c1 = cache.cumulative[lo + 1]
  const f = c1 > c0 ? clamp((target - c0) / (c1 - c0), 0, 1) : 1
  return Math.exp(cache.logFrom + ((lo + f) / cache.steps) * cache.span)
}

function whooshWidth(timeline: Timeline, u: number, cache = getPaceCache(timeline)): number {
  const m0 = timeline.zoomFromMeters > timeline.handoffMeters ? 0.7 : 0.35
  const clock = hermite01(u, m0, 0.42)
  return widthAlongCache(cache, timeline.areaMeters, clock)
}

function computeSlowStartSlope(timeline: Timeline, cache: PaceCache): number {
  const logSlow = Math.log(timeline.areaMeters / Math.max(timeline.closeMeters, 1))
  if (!(logSlow > 0.02)) return 0.25
  const end = whooshWidth(timeline, 1, cache)
  const before = whooshWidth(timeline, 0.99, cache)
  const rate = Math.log(Math.max(before, 1) / Math.max(end, 1)) / (0.01 * Math.max(timeline.whooshSeconds, 1e-3))
  return clamp((rate * timeline.slowSeconds) / logSlow, 0.15, 2.6)
}

function slowStartSlope(timeline: Timeline): number {
  return getPaceCache(timeline).slowStart
}

/** Cubic hermite from 0 to 1. m0 and m1 are derivatives with respect to u. */
function hermite01(u: number, m0: number, m1: number): number {
  const x = clamp(u, 0, 1)
  const x2 = x * x
  const x3 = x2 * x
  return (3 * x2 - 2 * x3) * 1 + m0 * (x - 2 * x2 + x3) + m1 * (x3 - x2)
}

function slowProgress(u: number, startSlope: number): number {
  return hermite01(u, startSlope, 0)
}

function widthAt(timeline: Timeline, time: number): number {
  const t = clamp(time, 0, timeline.duration)
  const whooshEnd = timeline.holdSeconds + timeline.whooshSeconds
  if (t <= timeline.holdSeconds) return timeline.farthestMeters
  if (t <= whooshEnd) {
    const u = (t - timeline.holdSeconds) / timeline.whooshSeconds
    return whooshWidth(timeline, u)
  }
  const u = (t - whooshEnd) / timeline.slowSeconds
  return lerpLog(timeline.areaMeters, timeline.closeMeters, slowProgress(u, slowStartSlope(timeline)))
}

function globeBlend(timeline: Timeline, widthMeters: number): { imagery: Imagery; crossfade: number } {
  if (timeline.farthestMeters <= timeline.handoffMeters) {
    return { imagery: 'tiles', crossfade: 1 }
  }
  const wide = timeline.handoffMeters / 0.9
  // Always finish crossfading onto the sharp satellite plate before the slow zoom starts.
  const tight = Math.min(wide * 0.92, Math.max(wide / 2, timeline.areaMeters))
  if (widthMeters >= wide) return { imagery: 'globe', crossfade: 0 }
  if (widthMeters <= tight) return { imagery: 'tiles', crossfade: 1 }
  const t = (Math.log(wide) - Math.log(widthMeters)) / (Math.log(wide) - Math.log(tight))
  return { imagery: 'crossfade', crossfade: smoothstep(t) }
}

function findHandoff(timeline: Timeline): Timeline['handoff'] {
  const gate = timeline.handoffMeters
  if (timeline.farthestMeters <= gate) return null
  if (timeline.closeMeters >= gate) return null
  const start = timeline.holdSeconds
  const end = timeline.duration
  let lo = start
  let hi = end
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2
    if (widthAt(timeline, mid) > gate) lo = mid
    else hi = mid
  }
  const center = (lo + hi) / 2
  return {
    center,
    start: Math.max(start, center - CROSSFADE_SECONDS / 2),
    end: Math.min(end, center + CROSSFADE_SECONDS / 2),
  }
}

export function sampleAtTime(timeline: Timeline, time: number): Sample {
  const t = clamp(time, 0, timeline.duration)
  const whooshEnd = timeline.holdSeconds + timeline.whooshSeconds
  const slowStart = slowStartSlope(timeline)
  let widthMeters: number
  let phase: Phase
  let spotlight: number
  if (t <= timeline.holdSeconds) {
    phase = 'hold'
    widthMeters = timeline.farthestMeters
    spotlight = 0
  } else if (t <= whooshEnd) {
    phase = 'whoosh'
    const u = (t - timeline.holdSeconds) / timeline.whooshSeconds
    widthMeters = whooshWidth(timeline, u)
    const fadeStart = 0.72
    spotlight = u < fadeStart ? 0 : smoothstep((u - fadeStart) / (1 - fadeStart))
  } else {
    phase = 'slow'
    const u = (t - whooshEnd) / timeline.slowSeconds
    widthMeters = lerpLog(timeline.areaMeters, timeline.closeMeters, slowProgress(u, slowStart))
    spotlight = 1
  }

  let imagery: Imagery
  let crossfade: number
  if (timeline.globeHoldOnly) {
    imagery = t <= timeline.holdSeconds && timeline.farthestMeters > timeline.handoffMeters ? 'globe' : 'tiles'
    crossfade = imagery === 'globe' ? 0 : 1
  } else {
    const blend = globeBlend(timeline, widthMeters)
    imagery = blend.imagery
    crossfade = blend.crossfade
  }

  return { time: t, widthMeters, spotlight, phase, imagery, crossfade }
}

export function sampleFrame(timeline: Timeline, index: number): Sample {
  const t = Math.min((index + 1) / timeline.fps, timeline.duration)
  return sampleAtTime(timeline, t)
}

export function presetFarthest(preset: 'globe' | 'continent' | 'country' | 'region'): Farthest {
  if (preset === 'globe') return { kind: 'globe' }
  return { kind: 'width', meters: PRESET_WIDTH_M[preset] }
}
