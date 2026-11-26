import { describe, it, expect } from 'vitest'
import { amountInWords } from './amountInWords'

describe('amountInWords', () => {
  it('converts amounts', () => {
    expect(amountInWords(167520)).toBe('Rupees One Hundred Sixty-Seven Thousand Five Hundred Twenty only')
    expect(amountInWords(0)).toBe('Rupees Zero only')
    expect(amountInWords(10000000)).toBe('Rupees Ten Million only')
    expect(amountInWords(1050.5)).toBe('Rupees One Thousand Fifty and Fifty Paisa only')
  })
})
