import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { lngLatToTile } from '../shared/geo.ts'
import { chooseTileProvider, imageryProviderFor, PROVIDER_MAX_ZOOM, type ImageryProvider } from '../shared/imagery.ts'

const TILE_CACHE = path.join(process.cwd(), 'data', 'tiles')
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const TILE_URL: Record<ImageryProvider, (z: number, x: number, y: number) => string> = {
  sentinel: (z, x, y) =>
    `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${z}/${y}/${x}.jpg`,
  usgs: (z, x, y) =>
    `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`,
  nsw: (z, x, y) =>
    `https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Imagery/MapServer/tile/${z}/${y}/${x}`,
  nl: (z, x, y) =>
    `https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/${z}/${x}/${y}.jpeg`,
  fr: (z, x, y) =>
    `https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}&FORMAT=image/jpeg`,
  at: (z, x, y) =>
    `https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/${z}/${y}/${x}.jpeg`,
  ch: (z, x, y) =>
    `https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/${z}/${x}/${y}.jpeg`,
  es: (z, x, y) =>
    `https://www.ign.es/wmts/pnoa-ma?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=OI.OrthoimageCoverage&STYLE=default&FORMAT=image/jpeg&TILEMATRIXSET=GoogleMapsCompatible&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}`,
  jp: (z, x, y) => `https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/${z}/${x}/${y}.jpg`,
}

export type TileService = {
  tileSize: number
  maxZoom: number
}

type CacheEntry = Promise<Buffer | null>

const stores = new Map<ImageryProvider, TileStore>()

export function frameTiles(lat: number, lng: number): TileSource {
  const local = imageryProviderFor(lat, lng)
  return {
    info: () => ({ tileSize: 256, maxZoom: PROVIDER_MAX_ZOOM[local] }),
    get: (z, x, y) => tileStore(chooseTileProvider(lat, lng, z)).get(z, x, y),
  }
}

export interface TileSource {
  info(): TileService
  get(z: number, x: number, y: number): Promise<Buffer | null>
}

export function tileStore(provider: ImageryProvider): TileStore {
  let store = stores.get(provider)
  if (!store) {
    store = new TileStore(provider)
    stores.set(provider, store)
  }
  return store
}

export function isImageryProvider(value: string): value is ImageryProvider {
  return value in PROVIDER_MAX_ZOOM
}

export class TileStore {
  private memory = new Map<string, CacheEntry>()

  constructor(private provider: ImageryProvider) {}

  info(): TileService {
    return { tileSize: 256, maxZoom: PROVIDER_MAX_ZOOM[this.provider] }
  }

  async native(z: number, x: number, y: number): Promise<Buffer | null> {
    const limit = PROVIDER_MAX_ZOOM[this.provider]
    if (z < 0 || z > limit) return null
    const n = 2 ** z
    const nx = ((x % n) + n) % n
    const ny = Math.max(0, Math.min(n - 1, y))
    const key = `native:${z}/${nx}/${ny}`
    const existing = this.memory.get(key)
    if (existing) return existing
    const pending = this.fetchTile(z, nx, ny)
    this.memory.set(key, pending)
    return pending
  }

  async get(z: number, x: number, y: number): Promise<Buffer | null> {
    const limit = PROVIDER_MAX_ZOOM[this.provider]
    if (z < 0 || z > limit) return null
    const n = 2 ** z
    const nx = ((x % n) + n) % n
    const ny = Math.max(0, Math.min(n - 1, y))
    const key = `${z}/${nx}/${ny}`
    const existing = this.memory.get(key)
    if (existing) return existing
    const pending = this.resolve(z, nx, ny)
    this.memory.set(key, pending)
    return pending
  }

  private async resolve(z: number, x: number, y: number): Promise<Buffer | null> {
    const direct = await this.fetchTile(z, x, y)
    if (direct) return direct
    if (this.provider !== 'sentinel' && z <= PROVIDER_MAX_ZOOM.sentinel) {
      const alt = await tileStore('sentinel').get(z, x, y)
      if (alt) return alt
    }
    if (z === 0) return null
    const parent = await this.get(z - 1, Math.floor(x / 2), Math.floor(y / 2))
    if (!parent) return null
    return upsampleQuadrant(parent, x, y)
  }

  private async fetchTile(z: number, x: number, y: number): Promise<Buffer | null> {
    const cachePath = path.join(TILE_CACHE, this.provider, String(z), String(x), `${y}.jpg`)
    try {
      const cached = await readFile(cachePath)
      if (cached.length >= 32) return cached
    } catch {
      // Cache miss.
    }
    const url = TILE_URL[this.provider](z, x, y)
    let lastError = 'tile request failed'
    for (let attempt = 0; attempt < 4; attempt++) {
      const response = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'image/*' } })
      if (response.status === 404) return null
      if (response.status === 429 || response.status >= 500) {
        lastError = `Imagery server returned ${response.status}`
        await delay(400 * (attempt + 1))
        continue
      }
      if (!response.ok) {
        lastError = `Imagery server returned ${response.status}`
        return null
      }
      const type = response.headers.get('content-type') ?? ''
      if (type && !type.includes('image') && !type.includes('octet-stream')) return null
      const bytes = Buffer.from(await response.arrayBuffer())
      if (bytes.length < 32) return null
      await mkdir(path.dirname(cachePath), { recursive: true })
      await writeFile(cachePath, bytes).catch(() => undefined)
      return bytes
    }
    throw new Error(lastError)
  }
}

export async function probeMaxZoom(
  store: TileSource,
  lat: number,
  lng: number,
  hinted: number,
): Promise<{ maxZoom: number; sample: Buffer }> {
  for (let z = hinted; z >= 6; z--) {
    const tile = lngLatToTile(lng, lat, z)
    const bytes = await store.get(z, tile.x, tile.y)
    if (bytes) return { maxZoom: z, sample: bytes }
  }
  throw new Error('No satellite tiles were found for this pin.')
}

export async function readTileSize(bytes: Buffer, fallback: number): Promise<number> {
  const meta = await sharp(bytes).metadata()
  return meta.width ?? fallback
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function upsampleQuadrant(parent: Buffer, x: number, y: number): Promise<Buffer> {
  const meta = await sharp(parent).metadata()
  const width = meta.width ?? 256
  const height = meta.height ?? 256
  const halfW = Math.max(1, Math.floor(width / 2))
  const halfH = Math.max(1, Math.floor(height / 2))
  return sharp(parent)
    .extract({
      left: (x % 2) * halfW,
      top: (y % 2) * halfH,
      width: halfW,
      height: halfH,
    })
    .resize(width, height, { fit: 'fill' })
    .jpeg({ quality: 82 })
    .toBuffer()
}
