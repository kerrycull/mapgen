import { spawn } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { createTimeline, sampleFrame, type Farthest, type Sample } from '../shared/camera.ts'
import {
  OUTPUT_RESOLUTIONS,
  sharpCloseMeters,
  type OutputResolution,
} from '../shared/geo.ts'
import { ensureBlueMarble, renderGlobeRgb, type RgbImage } from './globe.ts'
import { finishFrame } from './overlay.ts'
import { buildMapPyramid, frameFromPyramid, type MapLevel } from './pyramid.ts'
import { zoomBlur } from './zoomBlur.ts'

export type RenderRequest = {
  lat: number
  lng: number
  farthest: Farthest
  areaMeters: number
  closeMeters: number
  highlightMeters: number
  whooshSeconds: number
  slowSeconds: number
  holdSeconds?: number
  resolution?: OutputResolution
}

export type RenderProgress = {
  frame: number
  total: number
  phase: string
  message: string
}

type Cancel = { cancelled: boolean }

export async function renderVideo(
  request: RenderRequest,
  options: {
    workDir: string
    outPath: string
    cancel: Cancel
    onProgress: (progress: RenderProgress) => void
  },
): Promise<void> {
  const framesDir = path.join(options.workDir, 'frames')
  await mkdir(framesDir, { recursive: true })

  const resolution = request.resolution ?? '1080p'
  const { width: outW, height: outH } = OUTPUT_RESOLUTIONS[resolution]
  const closeMeters = sharpCloseMeters(request.lat, request.areaMeters, request.closeMeters, outW)
  const pyramid = await buildMapPyramid(
    request.lat,
    request.lng,
    closeMeters,
    request.areaMeters,
    (done, total) => {
      options.onProgress({
        frame: 0,
        total: 1,
        phase: 'tiles',
        message: `Preparing map ${done} of ${total}`,
      })
    },
  )
  const plate = pyramid[0]
  if (!plate) throw new Error('Could not build a map for this pin.')
  const timeline = createTimeline({
    farthest: request.farthest,
    areaMeters: request.areaMeters,
    closeMeters,
    whooshSeconds: request.whooshSeconds,
    slowSeconds: request.slowSeconds,
    holdSeconds: request.holdSeconds,
    fps: 30,
    handoffMeters: plate.coverMeters * 0.9,
  })

  const needsGlobe = timeline.farthestMeters > timeline.handoffMeters
  let earth: RgbImage | null = null
  if (needsGlobe) {
    options.onProgress({
      frame: 0,
      total: timeline.totalFrames,
      phase: 'globe',
      message: 'Loading Earth texture',
    })
    earth = await ensureBlueMarble()
  }

  let previousWidth = 0
  let lastKey = ''
  let lastRaw: Buffer | null = null
  for (let index = 0; index < timeline.totalFrames; index++) {
    if (options.cancel.cancelled) throw new Error('Render cancelled.')
    const sample = sampleFrame(timeline, index)
    options.onProgress({
      frame: index + 1,
      total: timeline.totalFrames,
      phase: sample.phase,
      message: `${sample.phase} · frame ${index + 1} of ${timeline.totalFrames}`,
    })
    const frameKey = `${sample.imagery}:${sample.widthMeters.toFixed(4)}:${sample.crossfade.toFixed(4)}`
    const jpeg: Buffer =
      lastRaw && frameKey === lastKey
        ? lastRaw
        : await frameJpeg(sample, {
            lat: request.lat,
            lng: request.lng,
            earth,
            pyramid,
            outW,
            outH,
          })
    lastKey = frameKey
    lastRaw = jpeg
    const zoomNats = previousWidth > 0 ? Math.abs(Math.log(previousWidth / sample.widthMeters)) : 0
    previousWidth = sample.widthMeters
    const blurred = await zoomBlur(jpeg, zoomNats)
    const radiusPx = (request.highlightMeters / sample.widthMeters) * outW
    const finished = await finishFrame(
      blurred,
      {
        spotlight: sample.spotlight,
        radiusPx,
        vignette: sample.imagery === 'globe' ? 0 : sample.crossfade,
      },
      '',
    )
    await writeFile(path.join(framesDir, `frame-${String(index).padStart(4, '0')}.jpg`), finished)
  }

  options.onProgress({
    frame: timeline.totalFrames,
    total: timeline.totalFrames,
    phase: 'encode',
    message: 'Encoding H.264',
  })
  await encodeMp4(framesDir, options.outPath, timeline.fps)
  await rm(framesDir, { recursive: true, force: true })
}

async function frameJpeg(
  sample: Sample,
  ctx: {
    lat: number
    lng: number
    earth: RgbImage | null
    pyramid: MapLevel[]
    outW: number
    outH: number
  },
): Promise<Buffer> {
  if (sample.imagery === 'globe') {
    return globeJpeg(ctx.earth, ctx.lat, ctx.lng, sample.widthMeters, ctx.outW, ctx.outH)
  }
  if (sample.imagery === 'tiles') {
    return frameFromPyramid(ctx.pyramid, sample.widthMeters, ctx.outW, ctx.outH)
  }
  const [globe, map] = await Promise.all([
    globeJpeg(ctx.earth, ctx.lat, ctx.lng, sample.widthMeters, ctx.outW, ctx.outH),
    frameFromPyramid(ctx.pyramid, sample.widthMeters, ctx.outW, ctx.outH),
  ])
  return blendJpegs(globe, map, sample.crossfade)
}

async function globeJpeg(
  earth: RgbImage | null,
  lat: number,
  lng: number,
  widthMeters: number,
  outW: number,
  outH: number,
): Promise<Buffer> {
  if (!earth) throw new Error('Earth texture was not loaded.')
  const traceW = outW >= 3840 ? 1280 : 960
  const traceH = outW >= 3840 ? 720 : 540
  const raw = renderGlobeRgb(earth, lat, lng, widthMeters, traceW, traceH)
  return sharp(raw, { raw: { width: traceW, height: traceH, channels: 3 } })
    .resize(outW, outH, { fit: 'fill', kernel: 'cubic' })
    .jpeg({ quality: 92 })
    .toBuffer()
}

async function blendJpegs(globe: Buffer, map: Buffer, amount: number): Promise<Buffer> {
  const [a, b] = await Promise.all([
    sharp(globe).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(map).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
  ])
  const width = a.info.width
  const height = a.info.height
  const out = Buffer.alloc(a.data.length)
  const t = Math.max(0, Math.min(1, amount))
  const inv = 1 - t
  for (let i = 0; i < a.data.length; i++) out[i] = a.data[i] * inv + b.data[i] * t
  return sharp(out, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 }).toBuffer()
}

function encodeMp4(framesDir: string, outPath: string, fps: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ffmpeg',
      [
        '-y',
        '-framerate',
        String(fps),
        '-start_number',
        '0',
        '-i',
        path.join(framesDir, 'frame-%04d.jpg'),
        '-c:v',
        'libx264',
        '-profile:v',
        'high',
        '-level:v',
        '5.1',
        '-tag:v',
        'avc1',
        '-vf',
        'scale=in_range=full:out_range=tv,format=yuv420p',
        '-pix_fmt',
        'yuv420p',
        '-color_range',
        'tv',
        '-colorspace',
        'bt709',
        '-color_primaries',
        'bt709',
        '-color_trc',
        'bt709',
        '-crf',
        '18',
        '-preset',
        'veryfast',
        '-movflags',
        '+faststart',
        outPath,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
      if (stderr.length > 8_000) stderr = stderr.slice(-8_000)
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      reject(error.code === 'ENOENT' ? new Error('ffmpeg is not installed.') : error)
    })
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(stderr.trim() || `ffmpeg exited with ${code}`))
    })
  })
}

export async function ffmpegAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('ffmpeg', ['-version'], { stdio: 'ignore' })
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
  })
}
