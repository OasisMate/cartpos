import { describe, it, expect } from 'vitest'
import { resolveHeaderMode } from './headerMode'

describe('resolveHeaderMode', () => {
  it('NAME_ONLY shows name only', () => {
    expect(resolveHeaderMode('NAME_ONLY', 'x.png')).toEqual({ showName: true, showLogo: false })
  })
  it('BOTH shows name and logo when logo exists', () => {
    expect(resolveHeaderMode('BOTH', 'x.png')).toEqual({ showName: true, showLogo: true })
  })
  it('LOGO_ONLY with a logo hides the name', () => {
    expect(resolveHeaderMode('LOGO_ONLY', 'x.png')).toEqual({ showName: false, showLogo: true })
  })
  it('LOGO_ONLY without a logo falls back to the name', () => {
    expect(resolveHeaderMode('LOGO_ONLY', null)).toEqual({ showName: true, showLogo: false })
  })
  it('undefined defaults to name only', () => {
    expect(resolveHeaderMode(undefined, 'x.png')).toEqual({ showName: true, showLogo: false })
  })
})
