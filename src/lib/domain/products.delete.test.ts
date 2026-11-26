import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/db/prisma', () => ({ prisma: {} }))

import { productDeleteBlocker } from './products'

describe('productDeleteBlocker', () => {
  it('allows a product whose only history is stock entries', () => {
    expect(productDeleteBlocker({})).toBeNull()
    expect(productDeleteBlocker({ invoiceLines: 0, purchaseLines: 0, quotationLines: 0 })).toBeNull()
  })
  it('blocks sold or returned products', () => {
    expect(productDeleteBlocker({ invoiceLines: 1 })).toMatch(/used in sales/)
    expect(productDeleteBlocker({ saleReturnLines: 2 })).toMatch(/used in sales/)
  })
  it('blocks purchased products', () => {
    expect(productDeleteBlocker({ purchaseLines: 1 })).toMatch(/purchase history/)
    expect(productDeleteBlocker({ stockLots: 1 })).toMatch(/purchase history/)
  })
  it('blocks quoted or listed products', () => {
    expect(productDeleteBlocker({ quotationLines: 1 })).toMatch(/quotation/)
    expect(productDeleteBlocker({ purchaseListLines: 1 })).toMatch(/purchase list/)
  })
})
