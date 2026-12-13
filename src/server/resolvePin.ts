import { PIN_MISSING_COORDS, isAllowedMapHost, isHttpUrl, parsePin, parsePinMatch } from '../shared/parsePin.ts'

export type FetchLike = (url: string | URL | Request, init?: RequestInit) => Promise<Response>

const MAX_HOPS = 6

function mapsUrlInHtml(html: string): string | null {
  const match = html.match(/https:\/\/(?:www\.)?(?:google\.[a-z.]+|maps\.google\.[a-z.]+)\/maps\/[^\s"'<>]+/i)
  return match ? match[0].replace(/&amp;/g, '&') : null
}

export async function resolvePinInput(
  input: string,
  fetchImpl: FetchLike = fetch,
): Promise<{ lat: number; lng: number }> {
  const trimmed = input.trim()
  if (!trimmed) throw new Error(PIN_MISSING_COORDS)

  if (!isHttpUrl(trimmed)) {
    const direct = parsePin(trimmed)
    if (direct) return direct
    throw new Error(PIN_MISSING_COORDS)
  }

  let current = new URL(trimmed)
  if (!isAllowedMapHost(current.hostname)) {
    throw new Error('Only Google Maps links are accepted.')
  }

  let fallback: { lat: number; lng: number } | null = null
  const remember = (value: string) => {
    const parsed = parsePinMatch(value)
    if (!parsed) return false
    if (parsed.precise) return parsed
    fallback = { lat: parsed.lat, lng: parsed.lng }
    return false
  }

  const immediate = remember(trimmed)
  if (immediate) return { lat: immediate.lat, lng: immediate.lng }

  for (let hop = 0; hop < MAX_HOPS; hop++) {
    if (!isAllowedMapHost(current.hostname)) {
      throw new Error('Only Google Maps links are accepted.')
    }
    const response = await fetchImpl(current, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': 'mapgen' },
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) break
      current = new URL(location, current)
      const precise = remember(current.toString())
      if (precise) return { lat: precise.lat, lng: precise.lng }
      continue
    }

    const finalUrl = response.url || current.toString()
    const fromUrl = remember(finalUrl)
    if (fromUrl) return { lat: fromUrl.lat, lng: fromUrl.lng }
    const body = (await response.text()).slice(0, 1_000_000)
    const fromBody = remember(body)
    if (fromBody) return { lat: fromBody.lat, lng: fromBody.lng }
    const embedded = mapsUrlInHtml(body)
    if (embedded) {
      const parsed = remember(embedded)
      if (parsed) return { lat: parsed.lat, lng: parsed.lng }
    }
    break
  }

  if (fallback) return fallback
  throw new Error(PIN_MISSING_COORDS)
}
