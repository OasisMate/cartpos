import { describe, it, expect } from 'vitest'
import { parseNoteLines, pickDefaultTemplate } from './notes'

describe('parseNoteLines', () => {
  it('strips bullets and blanks', () => {
    expect(parseNoteLines('- PVC pipe\n\n• Valid 24 hours \n')).toEqual(['PVC pipe', 'Valid 24 hours'])
    expect(parseNoteLines('* a\r\n-   b')).toEqual(['a', 'b'])
  })
  it('handles empty input', () => {
    expect(parseNoteLines(null)).toEqual([])
    expect(parseNoteLines(undefined)).toEqual([])
  })
})

describe('pickDefaultTemplate', () => {
  it('prefers specific scope over BOTH', () => {
    expect(pickDefaultTemplate([{ scope: 'BOTH', isDefault: true }, { scope: 'QUOTATION', isDefault: true }], 'QUOTATION')!.scope).toBe('QUOTATION')
    expect(pickDefaultTemplate([{ scope: 'BOTH', isDefault: true }], 'INVOICE')!.scope).toBe('BOTH')
  })
  it('returns null when none match', () => {
    expect(pickDefaultTemplate([{ scope: 'INVOICE', isDefault: true }], 'QUOTATION')).toBeNull()
    expect(pickDefaultTemplate([{ scope: 'BOTH', isDefault: false }], 'QUOTATION')).toBeNull()
    expect(pickDefaultTemplate([], 'QUOTATION')).toBeNull()
  })
})
