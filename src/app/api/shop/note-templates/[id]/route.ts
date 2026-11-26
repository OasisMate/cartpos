import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth'
import { canManageProducts, UnauthorizedResponse, ForbiddenResponse } from '@/lib/permissions'
import { DemoBlockedResponse } from '@/lib/demo'
import { updateNoteTemplate, deleteNoteTemplate } from '@/lib/domain/noteTemplates'

const SCOPES = ['QUOTATION', 'INVOICE', 'BOTH']

function domainError(e: any) {
  const message = e?.message || 'Invalid template'
  return NextResponse.json({ error: message }, { status: message === 'Template not found' ? 404 : 400 })
}

// PUT: update a note template
export async function PUT(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getCurrentUser()
    if (!user) return UnauthorizedResponse()
    if (!user.currentShopId) {
      return NextResponse.json({ error: 'No shop selected' }, { status: 400 })
    }
    if (!canManageProducts(user, user.currentShopId)) {
      return ForbiddenResponse('Only Store Managers can manage note templates')
    }
    if (user.isDemoOrg) return DemoBlockedResponse()

    const { name, body, scope, isDefault } = await request.json()
    if (scope !== undefined && !SCOPES.includes(scope)) {
      return NextResponse.json({ error: 'Invalid scope' }, { status: 400 })
    }
    if (isDefault !== undefined && typeof isDefault !== 'boolean') {
      return NextResponse.json({ error: 'isDefault must be true or false' }, { status: 400 })
    }

    try {
      const template = await updateNoteTemplate(user.currentShopId, params.id, { name, body, scope, isDefault })
      return NextResponse.json({ template })
    } catch (e: any) {
      return domainError(e)
    }
  } catch (error: any) {
    console.error('Update note template error:', error)
    return NextResponse.json({ error: error.message || 'Failed to update note template' }, { status: 500 })
  }
}

// DELETE: remove a note template
export async function DELETE(_request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getCurrentUser()
    if (!user) return UnauthorizedResponse()
    if (!user.currentShopId) {
      return NextResponse.json({ error: 'No shop selected' }, { status: 400 })
    }
    if (!canManageProducts(user, user.currentShopId)) {
      return ForbiddenResponse('Only Store Managers can manage note templates')
    }
    if (user.isDemoOrg) return DemoBlockedResponse()

    try {
      await deleteNoteTemplate(user.currentShopId, params.id)
      return NextResponse.json({ ok: true })
    } catch (e: any) {
      return domainError(e)
    }
  } catch (error: any) {
    console.error('Delete note template error:', error)
    return NextResponse.json({ error: error.message || 'Failed to delete note template' }, { status: 500 })
  }
}
