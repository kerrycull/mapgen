import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { LIMITS, validateTimeline, type Farthest } from '../shared/camera.ts'
import { OUTPUT_RESOLUTIONS, type OutputResolution } from '../shared/geo.ts'
import { loadEnv } from './env.ts'
import { ffmpegAvailable, renderVideo, type RenderProgress, type RenderRequest } from './render.ts'
import { resolvePinInput } from './resolvePin.ts'
import { chooseTileProvider } from '../shared/imagery.ts'
import { isImageryProvider, tileStore } from './tiles.ts'
import { ensureBlueMarble } from './globe.ts'
import sharp from 'sharp'

loadEnv()

const app = Fastify({ logger: true })
const jobs = new Map<string, Job>()
let rendering = false

type Job = {
  id: string
  cancel: { cancelled: boolean }
  listeners: Set<NodeJS.WritableStream>
  progress: RenderProgress
  status: 'running' | 'done' | 'error'
  error?: string
  videoPath: string
  workDir: string
}

app.get('/api/status', async () => {
  return {
    ffmpeg: await ffmpegAvailable(),
    rendering,
  }
})

app.post<{ Body: { input?: string } }>('/api/parse', async (request, reply) => {
  const input = request.body?.input
  if (!input || typeof input !== 'string') {
    return reply.code(400).send({ error: 'Paste a Google Maps link or coordinates.' })
  }
  try {
    const pin = await resolvePinInput(input)
    return pin
  } catch (error) {
    return reply.code(400).send({ error: error instanceof Error ? error.message : 'Could not read that pin.' })
  }
})

app.get<{ Params: { provider: string; z: string; y: string; x: string }; Querystring: { lat?: string; lng?: string } }>(
  '/api/tiles/:provider/:z/:y/:x',
  async (request, reply) => {
    const z = Number(request.params.z)
    const y = Number(request.params.y)
    const x = Number(request.params.x)
    if (![z, y, x].every((n) => Number.isInteger(n) && n >= 0)) {
      return reply.code(400).send({ error: 'Bad tile address.' })
    }
    let provider = request.params.provider
    if (provider === 'auto') {
      const lat = Number(request.query.lat)
      const lng = Number(request.query.lng)
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        return reply.code(400).send({ error: 'A pin is required for this tile.' })
      }
      provider = chooseTileProvider(lat, lng, z)
    }
    if (!isImageryProvider(provider)) {
      return reply.code(400).send({ error: 'Unknown imagery source.' })
    }
    try {
      const tile = await tileStore(provider).get(z, x, y)
      if (!tile) return reply.code(404).send()
      return reply.header('content-type', 'image/jpeg').header('cache-control', 'public, max-age=86400').send(tile)
    } catch (error) {
      return reply.code(502).send({ error: error instanceof Error ? error.message : 'Tile request failed.' })
    }
  },
)

app.get('/api/earth', async (_request, reply) => {
  const earth = await ensureBlueMarble()
  const jpeg = await sharp(earth.data, {
    raw: { width: earth.width, height: earth.height, channels: 3 },
  })
    .resize(1024, 512, { fit: 'fill' })
    .jpeg({ quality: 80 })
    .toBuffer()
  return reply.header('content-type', 'image/jpeg').header('cache-control', 'public, max-age=86400').send(jpeg)
})

app.post('/api/render', async (request, reply) => {
  if (rendering) return reply.code(409).send({ error: 'A render is already running.' })
  const parsed = parseRenderBody(request.body)
  if (typeof parsed === 'string') return reply.code(400).send({ error: parsed })
  if (!(await ffmpegAvailable())) {
    return reply.code(400).send({ error: 'ffmpeg is not installed. On macOS: brew install ffmpeg' })
  }

  const id = randomUUID()
  const workDir = path.join(os.tmpdir(), 'mapgen', id)
  await mkdir(workDir, { recursive: true })
  const job: Job = {
    id,
    cancel: { cancelled: false },
    listeners: new Set(),
    progress: { frame: 0, total: 0, phase: 'start', message: 'Starting' },
    status: 'running',
    videoPath: path.join(workDir, 'pin-zoom.mp4'),
    workDir,
  }
  jobs.set(id, job)
  rendering = true
  void runJob(job, parsed)
  return { id }
})

app.get<{ Params: { id: string } }>('/api/jobs/:id/events', async (request, reply) => {
  const job = jobs.get(request.params.id)
  if (!job) return reply.code(404).send({ error: 'Unknown render.' })
  reply.hijack()
  const raw = reply.raw
  raw.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  const send = (event: unknown) => {
    raw.write(`data: ${JSON.stringify(event)}\n\n`)
  }
  send(jobEvent(job))
  job.listeners.add(raw)
  raw.on('close', () => job.listeners.delete(raw))
})

app.post<{ Params: { id: string } }>('/api/jobs/:id/cancel', async (request, reply) => {
  const job = jobs.get(request.params.id)
  if (!job) return reply.code(404).send({ error: 'Unknown render.' })
  job.cancel.cancelled = true
  return { ok: true }
})

app.get<{ Params: { id: string } }>('/api/jobs/:id/video', async (request, reply) => {
  const job = jobs.get(request.params.id)
  if (!job || job.status !== 'done') return reply.code(404).send({ error: 'Video is not ready.' })
  const info = await stat(job.videoPath)
  const stream = createReadStream(job.videoPath)
  return reply
    .header('content-type', 'video/mp4')
    .header('content-length', String(info.size))
    .header('content-disposition', 'inline; filename="pin-zoom.mp4"')
    .send(stream)
})

async function runJob(job: Job, request: RenderRequest) {
  try {
    await renderVideo(request, {
      workDir: job.workDir,
      outPath: job.videoPath,
      cancel: job.cancel,
      onProgress: (progress) => {
        job.progress = progress
        broadcast(job)
      },
    })
    job.status = 'done'
    job.progress = { ...job.progress, phase: 'done', message: 'Ready' }
    broadcast(job)
  } catch (error) {
    job.status = 'error'
    job.error = error instanceof Error ? error.message : 'Render failed.'
    broadcast(job)
    await rm(job.workDir, { recursive: true, force: true })
  } finally {
    rendering = false
  }
}

function broadcast(job: Job) {
  const payload = `data: ${JSON.stringify(jobEvent(job))}\n\n`
  for (const listener of job.listeners) listener.write(payload)
}

function jobEvent(job: Job) {
  return {
    status: job.status,
    error: job.error,
    progress: job.progress,
    video: job.status === 'done' ? `/api/jobs/${job.id}/video` : null,
  }
}

function parseRenderBody(body: unknown): RenderRequest | string {
  if (!body || typeof body !== 'object') return 'Missing render settings.'
  const record = body as Record<string, unknown>
  const lat = Number(record.lat)
  const lng = Number(record.lng)
  if (!Number.isFinite(lat) || lat < -85 || lat > 85 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    return 'The pin is out of range.'
  }
  const farthest = parseFarthest(record.farthest)
  if (typeof farthest === 'string') return farthest
  const resolution = parseResolution(record.resolution)
  if (!resolution) return 'Unsupported render resolution.'
  const request: RenderRequest = {
    lat,
    lng,
    farthest,
    areaMeters: Number(record.areaMeters),
    closeMeters: Number(record.closeMeters),
    highlightMeters: Number(record.highlightMeters),
    whooshSeconds: Number(record.whooshSeconds),
    slowSeconds: Number(record.slowSeconds),
    holdSeconds: record.holdSeconds === undefined ? 0.5 : Number(record.holdSeconds),
    resolution,
  }
  const timelineError = validateTimeline(request)
  if (timelineError) return timelineError
  const highlight = request.highlightMeters
  if (!Number.isFinite(highlight) || highlight < LIMITS.highlightMin || highlight > LIMITS.highlightMax) {
    return 'Highlight radius is out of range.'
  }
  return request
}

function parseFarthest(value: unknown): Farthest | string {
  if (!value || typeof value !== 'object') return 'Choose how far out the shot starts.'
  const record = value as Record<string, unknown>
  if (record.kind === 'globe') return { kind: 'globe' }
  if (record.kind === 'width') {
    const meters = Number(record.meters)
    if (!Number.isFinite(meters)) return 'The farthest width is not a number.'
    return { kind: 'width', meters }
  }
  return 'Choose how far out the shot starts.'
}

function parseResolution(value: unknown): OutputResolution | null {
  if (value === undefined) return '1080p'
  if (typeof value === 'string' && value in OUTPUT_RESOLUTIONS) return value as OutputResolution
  return null
}

const port = Number(process.env.PORT) || 8787
app.listen({ port, host: '127.0.0.1' }).catch((error) => {
  app.log.error(error)
  process.exit(1)
})
