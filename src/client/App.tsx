import { useEffect, useMemo, useRef, useState } from 'react'
import maplibregl, { type GeoJSONSource, type Map } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { LIMITS, createTimeline, presetFarthest, sampleAtTime, type Farthest } from '../shared/camera.ts'
import {
  DEFAULT_TILE_SIZE,
  OUTPUT_RESOLUTIONS,
  PRESET_WIDTH_M,
  plateZoomForArea,
  satellitePlateCoverMeters,
  sharpCloseMeters,
  circlePolygon,
  formatDistance,
  maplibreZoomForWidth,
  nativeWidthAtMaxZoom,
  type OutputResolution,
} from '../shared/geo.ts'
import {
  PROVIDER_MAX_ZOOM,
  descriptionCredit,
  previewAttribution,
} from '../shared/imagery.ts'
import { drawGlobe } from './globeCanvas'

type Status = { ffmpeg: boolean }
type Pin = { lat: number; lng: number }
type JobEvent = {
  status: 'running' | 'done' | 'error'
  error?: string
  progress: { frame: number; total: number; phase: string; message: string }
  video: string | null
}

const PRESETS = [
  ['globe', 'Globe'],
  ['continent', 'Continent'],
  ['country', 'Country'],
  ['region', 'Region'],
] as const

export function App() {
  const [status, setStatus] = useState<Status | null>(null)
  const [input, setInput] = useState('')
  const [pin, setPin] = useState<Pin | null>(null)
  const [pinError, setPinError] = useState<string | null>(null)
  const [parsing, setParsing] = useState(false)
  const [farthest, setFarthest] = useState<Farthest>({ kind: 'globe' })
  const [areaMeters, setAreaMeters] = useState<number>(PRESET_WIDTH_M.area)
  const [closeMeters, setCloseMeters] = useState<number>(PRESET_WIDTH_M.close)
  const [highlightMeters, setHighlightMeters] = useState(PRESET_WIDTH_M.close * 0.15)
  const [highlightAuto, setHighlightAuto] = useState(true)
  const [whooshSeconds, setWhooshSeconds] = useState(3)
  const [slowSeconds, setSlowSeconds] = useState(8)
  const [resolution, setResolution] = useState<OutputResolution>('1080p')
  const [playing, setPlaying] = useState(false)
  const [playTime, setPlayTime] = useState(0)
  const [job, setJob] = useState<JobEvent | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)
  const [earthReady, setEarthReady] = useState(false)
  const [mapReady, setMapReady] = useState(false)
  const mapNode = useRef<HTMLDivElement>(null)
  const globeNode = useRef<HTMLCanvasElement>(null)
  const earthRef = useRef<HTMLImageElement | null>(null)
  const mapRef = useRef<Map | null>(null)
  const playRef = useRef(0)
  const eventSourceRef = useRef<EventSource | null>(null)

  const outSpec = OUTPUT_RESOLUTIONS[resolution]
  const effectiveCloseMeters = sharpCloseMeters(pin?.lat ?? 0, areaMeters, closeMeters, outSpec.width)
  const effectiveHighlightMeters = Math.min(Math.min(LIMITS.highlightMax, areaMeters), Math.max(LIMITS.highlightMin, highlightMeters))

  const timeline = useMemo(() => {
    try {
      return createTimeline({
        farthest,
        areaMeters,
        closeMeters: effectiveCloseMeters,
        whooshSeconds,
        slowSeconds,
        holdSeconds: 0.5,
        handoffMeters: pin ? satellitePlateCoverMeters(pin.lat, areaMeters) * 0.9 : undefined,
      })
    } catch {
      return null
    }
  }, [farthest, areaMeters, effectiveCloseMeters, whooshSeconds, slowSeconds, pin])

  const sample = timeline ? sampleAtTime(timeline, playTime) : null
  const native = nativeWidthAtMaxZoom(
    pin?.lat ?? 0,
    plateZoomForArea(pin?.lat ?? 0, areaMeters),
    DEFAULT_TILE_SIZE,
    outSpec.width,
  )
  const closeMin = sharpCloseMeters(pin?.lat ?? 0, areaMeters, 0, outSpec.width)

  useEffect(() => {
    if (closeMeters >= closeMin && closeMeters <= areaMeters * 0.9) return
    const next = Math.min(areaMeters * 0.9, Math.max(closeMin, closeMeters))
    setCloseMeters(next)
    if (highlightAuto) setHighlightMeters(Math.min(Math.min(LIMITS.highlightMax, areaMeters), Math.max(LIMITS.highlightMin, next * 0.15)))
  }, [closeMin, closeMeters, areaMeters, highlightAuto])

  useEffect(() => {
    void fetch('/api/status')
      .then((response) => response.json())
      .then((body: Status) => setStatus(body))
      .catch(() => setStatus(null))
  }, [])

  useEffect(() => {
    if (!pin || !mapNode.current) return
    const map = new maplibregl.Map({
      container: mapNode.current,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      center: [pin.lng, pin.lat],
      zoom: 2,
      style: {
        version: 8,
        sources: {
          satellite: {
            type: 'raster',
            tiles: [`${window.location.origin}/api/tiles/sentinel/{z}/{y}/{x}`],
            tileSize: 256,
            maxzoom: PROVIDER_MAX_ZOOM.sentinel,
            attribution: previewAttribution('sentinel'),
          },
        },
        layers: [{ id: 'satellite', type: 'raster', source: 'satellite' }],
      },
    })
    map.on('load', () => {
      map.addSource('hole', { type: 'geojson', data: emptyCollection() })
      map.addSource('ring', { type: 'geojson', data: emptyCollection() })
      map.addLayer({
        id: 'shade',
        type: 'fill',
        source: 'hole',
        paint: { 'fill-color': '#05070a', 'fill-opacity': 0.42 },
      })
      map.addLayer({
        id: 'ring',
        type: 'line',
        source: 'ring',
        paint: { 'line-color': '#f4f1e8', 'line-width': 2, 'line-opacity': 0.9 },
      })
      map.addSource('dot', { type: 'geojson', data: emptyCollection() })
      setMapReady(true)
      map.addLayer({
        id: 'dot',
        type: 'circle',
        source: 'dot',
        paint: {
          'circle-radius': 5,
          'circle-color': '#f4f1e8',
          'circle-stroke-width': 8,
          'circle-stroke-color': 'rgba(244,241,232,0.35)',
        },
      })
    })
    mapRef.current = map
    return () => {
      setMapReady(false)
      map.remove()
      mapRef.current = null
    }
  }, [pin])

  useEffect(() => {
    const image = new Image()
    image.src = '/api/earth'
    image.onload = () => {
      earthRef.current = image
      setEarthReady(true)
    }
  }, [])

  const showGlobe = Boolean(sample && sample.imagery !== 'tiles')

  useEffect(() => {
    const canvas = globeNode.current
    if (!showGlobe || !canvas) return
    const paint = () => {
      const earth = earthRef.current
      if (!earth || !pin || !sample) return
      const bounds = canvas.getBoundingClientRect()
      if (bounds.width < 2 || bounds.height < 2) return
      const aspect = bounds.width / bounds.height
      const longSide = Math.min(720, Math.max(bounds.width, bounds.height))
      const width = bounds.width >= bounds.height ? Math.round(longSide) : Math.round(longSide * aspect)
      const height = bounds.width >= bounds.height ? Math.round(longSide / aspect) : Math.round(longSide)
      canvas.width = Math.max(2, width)
      canvas.height = Math.max(2, height)
      const hud = 96 * (canvas.height / Math.max(1, bounds.height))
      drawGlobe(canvas, earth, pin.lat, pin.lng, sample.widthMeters, -hud / 2)
    }
    paint()
    const observer = new ResizeObserver(paint)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [showGlobe, pin, sample, earthReady])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !pin || !sample || !mapReady) return
    const width = map.getContainer().clientWidth || 800
    map.jumpTo({
      center: [pin.lng, pin.lat],
      zoom: previewZoom(pin.lat, sample.widthMeters, width),
      bearing: 0,
      pitch: 0,
      padding: { top: 0, bottom: 96, left: 0, right: 0 },
    })
    const hole = map.getSource('hole') as GeoJSONSource | undefined
    const ring = map.getSource('ring') as GeoJSONSource | undefined
    const dot = map.getSource('dot') as GeoJSONSource | undefined
    if (!hole || !ring || !dot) return
    const visible = sample.spotlight > 0.02
    const circle = circlePolygon(pin.lat, pin.lng, effectiveHighlightMeters)
    hole.setData(
      visible
        ? {
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                properties: {},
                geometry: {
                  type: 'Polygon',
                  coordinates: [
                    [
                      [-180, -85],
                      [180, -85],
                      [180, 85],
                      [-180, 85],
                      [-180, -85],
                    ],
                    [...circle].reverse(),
                  ],
                },
              },
            ],
          }
        : emptyCollection(),
    )
    ring.setData(
      visible
        ? {
            type: 'FeatureCollection',
            features: [
              { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: circle } },
            ],
          }
        : emptyCollection(),
    )
    dot.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {},
          geometry: { type: 'Point', coordinates: [pin.lng, pin.lat] },
        },
      ],
    })
    map.setPaintProperty('shade', 'fill-opacity', 0.42 * sample.spotlight)
    map.setPaintProperty('ring', 'line-opacity', sample.spotlight)
  }, [pin, sample, effectiveHighlightMeters, playTime, mapReady])

  function stopPlayback() {
    cancelAnimationFrame(playRef.current)
    setPlaying(false)
  }

  function play() {
    if (!timeline) return
    stopPlayback()
    setPlaying(true)
    const started = performance.now()
    const tick = (now: number) => {
      const t = Math.min((now - started) / 1000, timeline.duration)
      setPlayTime(t)
      if (t < timeline.duration) playRef.current = requestAnimationFrame(tick)
      else setPlaying(false)
    }
    playRef.current = requestAnimationFrame(tick)
  }

  async function readPin() {
    setParsing(true)
    setPinError(null)
    try {
      const response = await fetch('/api/parse', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ input }),
      })
      const body = (await response.json()) as Pin & { error?: string }
      if (!response.ok) throw new Error(body.error || 'Could not read that pin.')
      stopPlayback()
      setPlayTime(0)
      setPin({ lat: body.lat, lng: body.lng })
    } catch (error) {
      setPin(null)
      setPinError(error instanceof Error ? error.message : 'Could not read that pin.')
    } finally {
      setParsing(false)
    }
  }

  async function render() {
    if (!pin || !timeline) return
    eventSourceRef.current?.close()
    eventSourceRef.current = null
    setRenderError(null)
    setJob({
      status: 'running',
      progress: { frame: 0, total: 1, phase: 'start', message: 'Starting render…' },
      video: null,
    })
    try {
      const response = await fetch('/api/render', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          lat: pin.lat,
          lng: pin.lng,
          farthest,
          areaMeters,
          closeMeters: effectiveCloseMeters,
          highlightMeters: effectiveHighlightMeters,
          whooshSeconds,
          slowSeconds,
          resolution,
        }),
      })
      const body = (await response.json()) as { id?: string; error?: string }
      if (!response.ok || !body.id) {
        setJob(null)
        setRenderError(body.error || 'Could not start the render.')
        return
      }
      setJobId(body.id)
      const source = new EventSource(`/api/jobs/${body.id}/events`)
      eventSourceRef.current = source
      let settled = false
      source.onmessage = (event) => {
        const next = JSON.parse(event.data) as JobEvent
        setJob(next)
        if (next.status !== 'running') {
          settled = true
          source.close()
          if (eventSourceRef.current === source) eventSourceRef.current = null
        }
      }
      source.onerror = () => {
        source.close()
        if (eventSourceRef.current === source) eventSourceRef.current = null
        if (!settled) {
          setJob(null)
          setRenderError('Lost connection to the render server. Try again.')
        }
      }
    } catch (error) {
      setJob(null)
      setRenderError(error instanceof Error ? error.message : 'Could not start the render.')
    }
  }

  const farthestLabel = farthest.kind === 'globe' ? 'Globe' : formatDistance(farthest.meters)
  const minFarthest = Math.max(areaMeters * 1.5, 120_000)

  return (
    <div className="app">
      <section className="panel">
        <div>
          <p className="eyebrow">Mapgen</p>
          <h1>Pin zoom</h1>
          <p className="lede">
            Paste a Google Maps pin. The shot holds on the globe or a region, whooshes in, then slow-zooms onto a spotlight.
          </p>
        </div>

        {status && !status.ffmpeg && <p className="banner">ffmpeg is not on PATH. Install it with brew install ffmpeg.</p>}

        <label>
          Google Maps link or coordinates
          <textarea
            rows={4}
            value={input}
            placeholder="https://www.google.com/maps/@-33.8568,151.2153,17z"
            onChange={(event) => setInput(event.target.value)}
          />
        </label>
        <div className="row">
          <button type="button" onClick={() => void readPin()} disabled={parsing || input.trim() === ''}>
            {parsing ? 'Reading…' : 'Use pin'}
          </button>
          {pin && (
            <span className="note">
              {pin.lat.toFixed(5)}, {pin.lng.toFixed(5)}
            </span>
          )}
        </div>
        {pinError && <p className="error">{pinError}</p>}

        <div>
          <div className="slider-head">
            <span>Farthest view</span>
            <strong>{farthestLabel}</strong>
          </div>
          <div className="presets">
            {PRESETS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={presetActive(farthest, id) ? 'active' : ''}
                onClick={() => {
                  stopPlayback()
                  setPlayTime(0)
                  const next = presetFarthest(id)
                  setFarthest(next)
                  if (next.kind === 'width' && areaMeters >= next.meters) {
                    setAreaMeters(Math.max(LIMITS.areaMin, next.meters * 0.6))
                  }
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            type="range"
            min={0}
            max={1000}
            value={farthestSlider(farthest, minFarthest)}
            onChange={(event) => {
              stopPlayback()
              setPlayTime(0)
              setFarthest(farthestFromSlider(Number(event.target.value), minFarthest))
            }}
          />
        </div>

        <DistanceSlider
          label="Area, where the whoosh lands"
          min={LIMITS.areaMin}
          max={LIMITS.areaMax}
          value={areaMeters}
          onChange={(meters) => {
            stopPlayback()
            setPlayTime(0)
            setAreaMeters(meters)
            if (closeMeters >= meters * 0.9) {
              setCloseMeters(sharpCloseMeters(pin?.lat ?? 0, meters, meters * 0.5, outSpec.width))
            }
            if (highlightMeters > Math.min(LIMITS.highlightMax, meters)) {
              setHighlightMeters(Math.min(LIMITS.highlightMax, meters))
            }
            if (farthest.kind === 'width' && farthest.meters < meters * 1.5) {
              setFarthest({ kind: 'width', meters: Math.max(meters * 2, 120_000) })
            }
          }}
        />
        <DistanceSlider
          label="Close width"
          min={closeMin}
          max={Math.max(closeMin * 1.05, areaMeters * 0.9)}
          value={effectiveCloseMeters}
          onChange={(meters) => {
            stopPlayback()
            setPlayTime(0)
            setCloseMeters(meters)
            if (highlightAuto) {
              setHighlightMeters(Math.min(Math.min(LIMITS.highlightMax, areaMeters), Math.max(LIMITS.highlightMin, meters * 0.15)))
            }
          }}
        />
        {effectiveCloseMeters < native * 0.95 && (
          <p className="note">
            Closer than 1:1 satellite detail ({formatDistance(native)} wide at this latitude), so the final moments gently enlarge the photo.
          </p>
        )}
        <DistanceSlider
          label="Highlight radius"
          min={LIMITS.highlightMin}
          max={Math.min(LIMITS.highlightMax, areaMeters)}
          value={effectiveHighlightMeters}
          onChange={(meters) => {
            setHighlightAuto(false)
            setHighlightMeters(meters)
          }}
        />
        <label>
          <span className="slider-head">
            <span>Whoosh</span>
            <strong>{whooshSeconds.toFixed(1)}s</strong>
          </span>
          <input
            type="range"
            min={1}
            max={8}
            step={0.1}
            value={whooshSeconds}
            onChange={(event) => setWhooshSeconds(Number(event.target.value))}
          />
        </label>
        <label>
          <span className="slider-head">
            <span>Slow zoom</span>
            <strong>{slowSeconds.toFixed(1)}s</strong>
          </span>
          <input
            type="range"
            min={2}
            max={16}
            step={0.1}
            value={slowSeconds}
            onChange={(event) => setSlowSeconds(Number(event.target.value))}
          />
        </label>

        <label>
          <span className="slider-head">
            <span>Render quality</span>
            <strong>{outSpec.shortLabel}</strong>
          </span>
          <select
            value={resolution}
            disabled={job?.status === 'running'}
            onChange={(event) => setResolution(event.target.value as OutputResolution)}
          >
            {(Object.keys(OUTPUT_RESOLUTIONS) as OutputResolution[]).map((id) => (
              <option key={id} value={id}>
                {OUTPUT_RESOLUTIONS[id].label}
              </option>
            ))}
          </select>
        </label>

        <div className="row">
          <button type="button" onClick={play} disabled={!pin || !timeline || playing}>
            Play preview
          </button>
          <button type="button" className="secondary" onClick={() => void render()} disabled={!pin || !timeline || job?.status === 'running'}>
            Render {outSpec.shortLabel}
          </button>
        </div>
        {renderError && <p className="error">{renderError}</p>}
        <p className="note">
          The file has no watermark. It holds on the globe, whooshes in with motion blur, then slow-zooms on one satellite photograph centered on the pin. The zoom stops at the photo's full detail, about {formatDistance(native)} wide, instead of enlarging it. Paste the lines below into the YouTube description.
        </p>
        {pin && (
          <pre className="credit">
            {descriptionCredit(
              pin.lat,
              pin.lng,
              farthest.kind === 'globe' ||
                (farthest.kind === 'width' && farthest.meters > satellitePlateCoverMeters(pin.lat, areaMeters)),
            )}
          </pre>
        )}
      </section>

      <section className="stage">
        <div ref={mapNode} className="map" />
        <canvas
          ref={globeNode}
          className="globe-canvas"
          hidden={!showGlobe}
          style={{ opacity: sample ? 1 - sample.crossfade : 1 }}
        />
        {!pin && <div className="progress">Paste a pin to preview the zoom.</div>}
        {sample && (
          <div className="hud">
            <div className="readout">
              <span>{sample.phase}</span>
              <strong>{sample.phase === 'hold' && farthest.kind === 'globe' ? 'Globe' : formatDistance(sample.widthMeters)}</strong>
            </div>
            <input
              type="range"
              min={0}
              max={timeline?.duration ?? 1}
              step={0.01}
              value={playTime}
              onChange={(event) => {
                stopPlayback()
                setPlayTime(Number(event.target.value))
              }}
            />
            <button type="button" className="secondary" onClick={playing ? stopPlayback : play} disabled={!pin}>
              {playing ? 'Pause' : 'Play'}
            </button>
          </div>
        )}
        {job && (
          <div className="progress">
            <div className="slider-head">
              <span>{job.progress.message}</span>
              {job.status === 'running' && jobId && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void fetch(`/api/jobs/${jobId}/cancel`, { method: 'POST' })}
                >
                  Cancel
                </button>
              )}
            </div>
            <div className="bar">
              <span
                style={{
                  width: `${job.progress.total ? (job.progress.frame / job.progress.total) * 100 : 0}%`,
                }}
              />
            </div>
            {job.error && <p className="error">{job.error}</p>}
            {job.video && (
              <div className="row">
                <video src={job.video} controls />
                <a href={job.video} download="pin-zoom.mp4">
                  <button type="button">Download</button>
                </a>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  )
}

function DistanceSlider({
  label,
  min,
  max,
  value,
  onChange,
}: {
  label: string
  min: number
  max: number
  value: number
  onChange: (meters: number) => void
}) {
  const safeMax = Math.max(min * 1.01, max)
  const clamped = Math.min(safeMax, Math.max(min, value))
  return (
    <label>
      <span className="slider-head">
        <span>{label}</span>
        <strong>{formatDistance(clamped)}</strong>
      </span>
      <input
        type="range"
        min={0}
        max={1000}
        value={logToSlider(min, safeMax, clamped)}
        onChange={(event) => onChange(sliderToLog(min, safeMax, Number(event.target.value)))}
      />
    </label>
  )
}

function logToSlider(min: number, max: number, value: number): number {
  const t = (Math.log(value) - Math.log(min)) / (Math.log(max) - Math.log(min))
  return Math.round(Math.min(1, Math.max(0, t)) * 1000)
}

function sliderToLog(min: number, max: number, slider: number): number {
  const t = slider / 1000
  return Math.exp(Math.log(min) + t * (Math.log(max) - Math.log(min)))
}

function farthestSlider(farthest: Farthest, minMeters: number): number {
  if (farthest.kind === 'globe') return 1000
  return logToSlider(minMeters, 12_000_000, Math.min(12_000_000, Math.max(minMeters, farthest.meters)))
}

function farthestFromSlider(slider: number, minMeters: number): Farthest {
  if (slider >= 990) return { kind: 'globe' }
  return { kind: 'width', meters: sliderToLog(minMeters, 12_000_000, slider) }
}

function presetActive(farthest: Farthest, id: (typeof PRESETS)[number][0]): boolean {
  if (id === 'globe') return farthest.kind === 'globe'
  return farthest.kind === 'width' && Math.abs(farthest.meters - PRESET_WIDTH_M[id]) < 1
}

function previewZoom(lat: number, widthMeters: number, viewportWidth: number): number {
  return Math.max(0, maplibreZoomForWidth(lat, widthMeters, viewportWidth))
}

function emptyCollection() {
  return { type: 'FeatureCollection' as const, features: [] }
}
