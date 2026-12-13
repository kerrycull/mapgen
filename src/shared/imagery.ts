export type ImageryProvider =
  | 'sentinel'
  | 'usgs'
  | 'nsw'
  | 'nl'
  | 'fr'
  | 'at'
  | 'ch'
  | 'es'
  | 'jp'

type Source = {
  maxZoom: number
  label: string
  /** YouTube description credit. Nothing is burned into the picture. */
  credit: string
  /** Shown on the live preview map, not in the exported video. */
  previewAttribution: string
  covers: (lat: number, lng: number) => boolean
}

const SOURCES: Record<ImageryProvider, Source> = {
  sentinel: {
    maxZoom: 14,
    label: 'Copernicus Sentinel-2',
    credit: 'Contains modified Copernicus Sentinel data 2016, processed by EOX (https://cloudless.eox.at)',
    previewAttribution: 'Copernicus Sentinel data 2016, EOX',
    covers: () => true,
  },
  usgs: {
    maxZoom: 16,
    label: 'USGS public-domain aerials',
    credit: 'Aerial imagery: U.S. Geological Survey, National Geospatial Program',
    previewAttribution: 'USGS The National Map',
    covers: (lat, lng) =>
      box(lat, lng, 24.4, 49.4, -125, -66.9) ||
      box(lat, lng, 18.7, 22.3, -160.3, -154.7) ||
      box(lat, lng, 17.8, 18.6, -67.3, -65.2),
  },
  nsw: {
    maxZoom: 20,
    label: 'NSW aerial photos',
    credit: '© State of New South Wales (Spatial Services). CC BY 4.0. https://www.spatial.nsw.gov.au',
    previewAttribution: '© State of New South Wales (Spatial Services)',
    covers: (lat, lng) => box(lat, lng, -37.55, -28.15, 140.99, 153.64),
  },
  nl: {
    maxZoom: 19,
    label: 'Netherlands aerial photos',
    credit: '© Beeldmateriaal Nederland, PDOK. CC BY 4.0',
    previewAttribution: '© Beeldmateriaal Nederland',
    covers: (lat, lng) => box(lat, lng, 50.72, 53.55, 3.25, 7.23),
  },
  fr: {
    maxZoom: 19,
    label: 'France aerial photos',
    credit: 'IGN – BD ORTHO. Licence Ouverte Etalab. https://www.ign.fr',
    previewAttribution: 'IGN – BD ORTHO',
    covers: (lat, lng) =>
      box(lat, lng, 42.25, 51.12, -5.15, 8.25) || box(lat, lng, 41.3, 43.05, 8.5, 9.62),
  },
  at: {
    maxZoom: 19,
    label: 'Austria aerial photos',
    credit: 'Data source: basemap.at. CC BY 4.0. https://basemap.at',
    previewAttribution: 'basemap.at',
    covers: (lat, lng) => box(lat, lng, 46.35, 49.05, 9.52, 17.17),
  },
  ch: {
    maxZoom: 20,
    label: 'Switzerland aerial photos',
    credit: '© swisstopo. https://www.swisstopo.admin.ch',
    previewAttribution: '© swisstopo',
    covers: (lat, lng) => box(lat, lng, 45.82, 47.81, 5.95, 10.5),
  },
  es: {
    maxZoom: 19,
    label: 'Spain aerial photos',
    credit: 'PNOA, Instituto Geográfico Nacional. CC BY 4.0. https://www.ign.es',
    previewAttribution: 'PNOA © IGN',
    covers: (lat, lng) => {
      if (box(lat, lng, 36.95, 42.16, -9.55, -6.18)) return false
      return box(lat, lng, 35.95, 43.8, -9.35, 4.35) || box(lat, lng, 27.6, 29.45, -18.2, -13.3)
    },
  },
  jp: {
    maxZoom: 18,
    label: 'Japan aerial photos',
    credit: 'Geospatial Information Authority of Japan. https://www.gsi.go.jp',
    previewAttribution: 'Geospatial Information Authority of Japan',
    covers: (lat, lng) =>
      box(lat, lng, 30.0, 45.6, 129.3, 145.9) || box(lat, lng, 24.0, 30.2, 122.9, 131.4),
  },
}

const RANKED = (Object.keys(SOURCES) as ImageryProvider[])
  .filter((id) => id !== 'sentinel')
  .sort((a, b) => SOURCES[b].maxZoom - SOURCES[a].maxZoom)

export const PROVIDER_MAX_ZOOM = Object.fromEntries(
  (Object.keys(SOURCES) as ImageryProvider[]).map((id) => [id, SOURCES[id].maxZoom]),
) as Record<ImageryProvider, number>

export function imageryProviderFor(lat: number, lng: number): ImageryProvider {
  return RANKED.find((id) => SOURCES[id].covers(lat, lng)) ?? 'sentinel'
}

/** The zoom stays on one global photograph. National aerial pyramids are quilts and flicker. */
export function chooseTileProvider(_lat: number, _lng: number, _zoom: number): ImageryProvider {
  return 'sentinel'
}

export function sourceLabel(provider: ImageryProvider): string {
  return SOURCES[provider].label
}

export function previewAttribution(provider: ImageryProvider): string {
  return SOURCES[provider].previewAttribution
}

/** Text for the YouTube description. The picture itself stays clean. */
export function descriptionCredit(_lat: number, _lng: number, includesGlobe: boolean): string {
  const lines: string[] = []
  if (includesGlobe) lines.push('Earth imagery: NASA')
  lines.push(SOURCES.sentinel.credit)
  return lines.join('\n')
}

function box(lat: number, lng: number, south: number, north: number, west: number, east: number): boolean {
  return lat >= south && lat <= north && lng >= west && lng <= east
}
