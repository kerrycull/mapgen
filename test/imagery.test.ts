import { describe, expect, it } from 'vitest'
import { descriptionCredit, imageryProviderFor } from '../src/shared/imagery.ts'

describe('imageryProviderFor', () => {
  it('uses sharp public aerials where a country publishes them', () => {
    expect(imageryProviderFor(-33.86, 151.21)).toBe('nsw')
    expect(imageryProviderFor(52.37, 4.9)).toBe('nl')
    expect(imageryProviderFor(48.86, 2.35)).toBe('fr')
    expect(imageryProviderFor(48.21, 16.37)).toBe('at')
    expect(imageryProviderFor(46.95, 7.45)).toBe('ch')
    expect(imageryProviderFor(40.42, -3.7)).toBe('es')
    expect(imageryProviderFor(35.68, 139.76)).toBe('jp')
    expect(imageryProviderFor(37.77, -122.42)).toBe('usgs')
  })

  it('keeps Copernicus for places without an open aerial layer', () => {
    expect(imageryProviderFor(51.5, -0.12)).toBe('sentinel')
    expect(imageryProviderFor(55.75, 37.62)).toBe('sentinel')
    expect(imageryProviderFor(39.9, 116.4)).toBe('sentinel')
    expect(imageryProviderFor(-37.81, 144.96)).toBe('sentinel')
  })

  it('keeps the zoom on one continuous satellite image', () => {
    expect(descriptionCredit(-33.86, 151.21, true)).toContain('Copernicus Sentinel data 2016')
    expect(descriptionCredit(48.86, 2.35, false)).toContain('Copernicus Sentinel data 2016')
  })
})
