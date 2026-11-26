import type { NoteTemplateScope, Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db/prisma'
import { pickDefaultTemplate } from '@/lib/print/notes'

export interface NoteTemplateInput {
  name: string
  body: string
  scope: NoteTemplateScope
  isDefault?: boolean
}

const NAME_MAX = 60
const BODY_MAX = 2000

function cleanName(v: string): string {
  const name = (v ?? '').trim()
  if (!name) throw new Error('Name is required')
  if (name.length > NAME_MAX) throw new Error(`Name must be at most ${NAME_MAX} characters`)
  return name
}

function cleanBody(v: string): string {
  const body = (v ?? '').trim()
  if (body.length > BODY_MAX) throw new Error(`Notes must be at most ${BODY_MAX} characters`)
  return body
}

export function listNoteTemplates(shopId: string) {
  return prisma.noteTemplate.findMany({
    where: { shopId },
    orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
  })
}

export async function createNoteTemplate(shopId: string, input: NoteTemplateInput) {
  const name = cleanName(input.name)
  const body = cleanBody(input.body)
  const isDefault = !!input.isDefault
  return prisma.$transaction(async (tx) => {
    if (isDefault) {
      await tx.noteTemplate.updateMany({
        where: { shopId, scope: input.scope, isDefault: true },
        data: { isDefault: false },
      })
    }
    return tx.noteTemplate.create({
      data: { shopId, name, body, scope: input.scope, isDefault },
    })
  })
}

export async function updateNoteTemplate(shopId: string, id: string, input: Partial<NoteTemplateInput>) {
  const data: Prisma.NoteTemplateUpdateInput = {}
  if (input.name !== undefined) data.name = cleanName(input.name)
  if (input.body !== undefined) data.body = cleanBody(input.body)
  if (input.scope !== undefined) data.scope = input.scope
  if (input.isDefault !== undefined) data.isDefault = input.isDefault
  return prisma.$transaction(async (tx) => {
    const existing = await tx.noteTemplate.findFirst({ where: { id, shopId } })
    if (!existing) throw new Error('Template not found')
    const scope = input.scope ?? existing.scope
    const willBeDefault = input.isDefault ?? existing.isDefault
    if (willBeDefault) {
      await tx.noteTemplate.updateMany({
        where: { shopId, scope, isDefault: true, NOT: { id } },
        data: { isDefault: false },
      })
    }
    return tx.noteTemplate.update({ where: { id }, data })
  })
}

export async function deleteNoteTemplate(shopId: string, id: string) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.noteTemplate.findFirst({ where: { id, shopId } })
    if (!existing) throw new Error('Template not found')
    await tx.noteTemplate.delete({ where: { id } })
  })
}

export async function getDefaultNotes(
  shopId: string,
  doc: 'QUOTATION' | 'INVOICE',
  db: Pick<PrismaClient, 'noteTemplate'> | Prisma.TransactionClient = prisma,
): Promise<string | null> {
  const templates = await db.noteTemplate.findMany({ where: { shopId, isDefault: true } })
  return pickDefaultTemplate(templates, doc)?.body ?? null
}
