import type { NoteTemplateScope } from '@prisma/client'

export function parseNoteLines(text: string | null | undefined): string[] {
  if (!text) return []
  return text
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^[-*•]\s*/, '').trim())
    .filter((l) => l.length > 0)
}

export function pickDefaultTemplate<T extends { scope: NoteTemplateScope; isDefault: boolean }>(
  templates: T[],
  doc: 'QUOTATION' | 'INVOICE',
): T | null {
  const defaults = templates.filter((t) => t.isDefault)
  return defaults.find((t) => t.scope === doc) ?? defaults.find((t) => t.scope === 'BOTH') ?? null
}
