import { describe, expect, it } from 'vitest'
import { PIN_MISSING_COORDS, isAllowedMapHost, parsePin } from '../src/shared/parsePin.ts'
import { resolvePinInput } from '../src/server/resolvePin.ts'

describe('parsePin', () => {
  it('reads a viewport coordinate from a maps URL', () => {
    expect(parsePin('https://www.google.com/maps/@-33.8568,151.2153,17z')).toEqual({
      lat: -33.8568,
      lng: 151.2153,
    })
  })

  it('prefers the dropped pin over the camera', () => {
    const url =
      'https://www.google.com/maps/place/Opera/@-33.8568,151.2153,17z/data=!3d-33.8567844!4d151.2152967'
    expect(parsePin(url)).toEqual({ lat: -33.8567844, lng: 151.2152967 })
  })

  it('uses the last dropped pin when a link contains more than one', () => {
    const url =
      'https://www.google.com/maps/place/X/@-33.9,151.1,12z/data=!3d-33.1!4d151.1!3d-33.8567844!4d151.2152967'
    expect(parsePin(url)).toEqual({ lat: -33.8567844, lng: 151.2152967 })
  })
    it('reads q= and ll= pairs', () => {
    expect(parsePin('https://maps.google.com/?q=-33.8568,151.2153')).toEqual({
      lat: -33.8568,
      lng: 151.2153,
    })
    expect(parsePin('https://www.google.com/maps?ll=-33.86,151.21')).toEqual({
      lat: -33.86,
      lng: 151.21,
    })
  })

  it('prefers place coordinates over the shifted camera', () => {
    const url =
      'https://www.google.com/maps/place/-33.8567844,151.2152967/@-33.8567844,151.209,17z'
    expect(parsePin(url)).toEqual({ lat: -33.8567844, lng: 151.2152967 })
  })
  it('reads an older longitude-then-latitude pin', () => {
    expect(parsePin('https://www.google.com/maps/place/Opera/data=!2d151.2152967!3d-33.8567844')).toEqual({
      lat: -33.8567844,
      lng: 151.2152967,
    })
  })

  it('reads a bare coordinate pair', () => {
    expect(parsePin(' -33.8568, 151.2153 ')).toEqual({ lat: -33.8568, lng: 151.2153 })
  })

  it('rejects a place link with no coordinates', () => {
    expect(parsePin('https://www.google.com/maps/place/Sydney/')).toBeNull()
  })
})

describe('resolvePinInput', () => {
  it('follows a short maps link past the camera to the dropped pin', async () => {
    const fetchImpl = async (url: string | URL | Request) => {
      const href = String(url)
      if (href.includes('maps.app.goo.gl')) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://www.google.com/maps/@-33.86,151.21,17z' },
        })
      }
      return new Response(null, {
        status: 302,
        headers: {
          Location:
            'https://www.google.com/maps/place/Opera/@-33.86,151.21,17z/data=!3d-33.8567844!4d151.2152967',
        },
      })
    }
    await expect(resolvePinInput('https://maps.app.goo.gl/example', fetchImpl)).resolves.toEqual({
      lat: -33.8567844,
      lng: 151.2152967,
    })
  })

  it('follows a short maps link', async () => {
    const fetchImpl = async (url: string | URL | Request) => {
      const href = String(url)
      if (href.includes('maps.app.goo.gl')) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://www.google.com/maps/@-33.86,151.21,17z' },
        })
      }
      return new Response('ok', { status: 200 })
    }
    await expect(
      resolvePinInput('https://maps.app.goo.gl/example', fetchImpl),
    ).resolves.toEqual({ lat: -33.86, lng: 151.21 })
  })

  it('rejects hosts that are not Google Maps', async () => {
    await expect(resolvePinInput('https://evil.example/maps/@1,2')).rejects.toThrow(
      /Google Maps/,
    )
  })

  it('reports a maps link that never gains coordinates', async () => {
    const fetchImpl = async () => new Response('<html>no pin</html>', { status: 200 })
    await expect(
      resolvePinInput('https://www.google.com/maps/place/Sydney/', fetchImpl),
    ).rejects.toThrow(PIN_MISSING_COORDS)
  })
})

describe('isAllowedMapHost', () => {
  it('allows Google Maps hosts', () => {
    expect(isAllowedMapHost('maps.app.goo.gl')).toBe(true)
    expect(isAllowedMapHost('www.google.com')).toBe(true)
    expect(isAllowedMapHost('maps.google.com')).toBe(true)
    expect(isAllowedMapHost('evil.example')).toBe(false)
  })
})
