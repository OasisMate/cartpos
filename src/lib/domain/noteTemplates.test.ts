import { describe, it, expect, vi, beforeEach } from 'vitest'

const tx = vi.hoisted(() => ({
  noteTemplate: {
    updateMany: vi.fn(),
    create: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    findMany: vi.fn(),
  },
}))
vi.mock('@/lib/db/prisma', () => ({
  prisma: { ...tx, $transaction: async (cb: (t: typeof tx) => unknown) => cb(tx) },
}))

import {
  createNoteTemplate,
  updateNoteTemplate,
  deleteNoteTemplate,
  getDefaultNotes,
} from './noteTemplates'

beforeEach(() => {
  Object.values(tx.noteTemplate).forEach((f) => f.mockReset())
})

describe('noteTemplates domain', () => {
  it('create with isDefault clears other defaults of same scope', async () => {
    tx.noteTemplate.create.mockResolvedValue({ id: 't1' })
    await createNoteTemplate('s1', { name: ' Std ', body: ' a ', scope: 'QUOTATION', isDefault: true })
    expect(tx.noteTemplate.updateMany).toHaveBeenCalledWith({
      where: { shopId: 's1', scope: 'QUOTATION', isDefault: true },
      data: { isDefault: false },
    })
    expect(tx.noteTemplate.create).toHaveBeenCalledWith({
      data: { shopId: 's1', name: 'Std', body: 'a', scope: 'QUOTATION', isDefault: true },
    })
  })

  it('create without isDefault does not clear others', async () => {
    tx.noteTemplate.create.mockResolvedValue({ id: 't1' })
    await createNoteTemplate('s1', { name: 'X', body: 'b', scope: 'BOTH' })
    expect(tx.noteTemplate.updateMany).not.toHaveBeenCalled()
  })

  it('validates name and body', async () => {
    await expect(createNoteTemplate('s1', { name: '  ', body: 'b', scope: 'BOTH' })).rejects.toThrow('Name is required')
    await expect(createNoteTemplate('s1', { name: 'x'.repeat(61), body: 'b', scope: 'BOTH' })).rejects.toThrow('60')
    await expect(createNoteTemplate('s1', { name: 'x', body: 'b'.repeat(2001), scope: 'BOTH' })).rejects.toThrow('2000')
  })

  it('update is scoped to shop and throws for foreign id', async () => {
    tx.noteTemplate.findFirst.mockResolvedValue(null)
    await expect(updateNoteTemplate('s1', 'other', { name: 'n' })).rejects.toThrow('Template not found')
    expect(tx.noteTemplate.findFirst).toHaveBeenCalledWith({ where: { id: 'other', shopId: 's1' } })
  })

  it('update with isDefault clears same-scope defaults', async () => {
    tx.noteTemplate.findFirst.mockResolvedValue({ id: 't1', scope: 'INVOICE' })
    tx.noteTemplate.update.mockResolvedValue({ id: 't1' })
    await updateNoteTemplate('s1', 't1', { isDefault: true })
    expect(tx.noteTemplate.updateMany).toHaveBeenCalledWith({
      where: { shopId: 's1', scope: 'INVOICE', isDefault: true, NOT: { id: 't1' } },
      data: { isDefault: false },
    })
  })

  it('delete is scoped to shop and throws for foreign id', async () => {
    tx.noteTemplate.findFirst.mockResolvedValue(null)
    await expect(deleteNoteTemplate('s1', 'other')).rejects.toThrow('Template not found')
    tx.noteTemplate.findFirst.mockResolvedValue({ id: 't1' })
    await deleteNoteTemplate('s1', 't1')
    expect(tx.noteTemplate.delete).toHaveBeenCalledWith({ where: { id: 't1' } })
  })

  it('getDefaultNotes returns picked body or null', async () => {
    tx.noteTemplate.findMany.mockResolvedValue([
      { scope: 'BOTH', isDefault: true, body: 'both' },
      { scope: 'INVOICE', isDefault: true, body: 'inv' },
    ])
    expect(await getDefaultNotes('s1', 'INVOICE', tx as never)).toBe('inv')
    tx.noteTemplate.findMany.mockResolvedValue([])
    expect(await getDefaultNotes('s1', 'INVOICE', tx as never)).toBeNull()
  })
})
