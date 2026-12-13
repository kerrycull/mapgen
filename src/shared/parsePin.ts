export const PIN_MISSING_COORDS =
  'This link has no coordinates. Drop a pin in Google Maps and copy that link.'

const PAIR = '(-?\\d+(?:\\.\\d+)?)\\s*,\\s*(-?\\d+(?:\\.\\d+)?)'

export function isAllowedMapHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (host === 'maps.app.goo.gl' || host === 'goo.gl' || host === 'maps.google.com') return true
  if (host === 'google.com' || host.endsWith('.google.com')) return true
  if (/^(www\.)?google\.[a-z.]+$/.test(host)) return true
  if (/^maps\.google\.[a-z.]+$/.test(host)) return true
  return false
}

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim())
}

function accept(latRaw: string, lngRaw: string): { lat: number; lng: number } | null {
  const lat = Number(latRaw)
  const lng = Number(lngRaw)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null
  return { lat, lng }
}

export type ParsedPin = { lat: number; lng: number; precise: boolean }

/** Pull a pin out of a Google Maps URL or a raw `lat, lng` pair. */
export function parsePin(input: string): { lat: number; lng: number } | null {
  const parsed = parsePinMatch(input)
  return parsed ? { lat: parsed.lat, lng: parsed.lng } : null
}

/**
 * `precise` is a dropped pin (`!3d` / `q` / `ll` / bare coordinates).
 * An `@lat,lng` match is only the camera, which can sit away from the pin.
 */
export function parsePinMatch(input: string): ParsedPin | null {
  let text = input.trim()
  if (!text) return null
  try {
    text = decodeURIComponent(text)
  } catch {
    // Keep the raw string when it is not percent-encoded.
  }

  const matches = [...text.matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g)]
  const pin3d = matches.at(-1)
  if (pin3d) {
    const hit = accept(pin3d[1], pin3d[2])
    if (hit) return { ...hit, precise: true }
  }

  const place = text.match(/\/(?:place|search)\/(-?\d+(?:\.\d+)?),\+?(-?\d+(?:\.\d+)?)/i)
  if (place) {
    const hit = accept(place[1], place[2])
    if (hit) return { ...hit, precise: true }
  }

  const legacy = [...text.matchAll(/!2d(-?\d+(?:\.\d+)?)!3d(-?\d+(?:\.\d+)?)(?!!4d)/g)]
  const legacyPin = legacy.at(-1)
  if (legacyPin) {
    const hit = accept(legacyPin[2], legacyPin[1])
    if (hit) return { ...hit, precise: true }
  }

  const query = text.match(new RegExp(`(?:[?&]|^)(?:q|ll|query)=${PAIR}`, 'i'))
  if (query) {
    const hit = accept(query[1], query[2])
    if (hit) return { ...hit, precise: true }
  }

  const bare = text.match(new RegExp(`^\\(?\\s*${PAIR}\\s*\\)?$`))
  if (bare) {
    const hit = accept(bare[1], bare[2])
    if (hit) return { ...hit, precise: true }
  }

  const at = text.match(new RegExp(`@${PAIR}`))
  if (at) {
    const hit = accept(at[1], at[2])
    if (hit) return { ...hit, precise: false }
  }

  return null
}
