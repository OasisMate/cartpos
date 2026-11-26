import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth'
import { canManageProducts, hasShopAccess, UnauthorizedResponse, ForbiddenResponse } from '@/lib/permissions'
import { DemoBlockedResponse } from '@/lib/demo'
import { listNoteTemplates, createNoteTemplate } from '@/lib/domain/noteTemplates'

const SCOPES = ['QUOTATION', 'INVOICE', 'BOTH'] as const
type Scope = (typeof SCOPES)[number]

// GET: list note templates. ?scope=QUOTATION|INVOICE returns that scope plus BOTH.
export async function GET(request: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user) return UnauthorizedResponse()
    if (!user.currentShopId) {
      return NextResponse.json({ error: 'No shop selected' }, { status: 400 })
    }
    if (!hasShopAccess(user, user.currentShopId)) return ForbiddenResponse()

    const scope = request.nextUrl.searchParams.get('scope')
    if (scope !== null && scope !== 'QUOTATION' && scope !== 'INVOICE') {
      return NextResponse.json({ error: 'Invalid scope' }, { status: 400 })
    }

    let templates = await listNoteTemplates(user.currentShopId)
    if (scope) templates = templates.filter((t) => t.scope === scope || t.scope === 'BOTH')
    return NextResponse.json({ templates })
  } catch (error: any) {
    console.error('List note templates error:', error)
    return NextResponse.json({ error: error.message || 'Failed to list note templates' }, { status: 500 })
  }
}

// POST: create a note template
export async function POST(request: NextRequest) {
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
    if (!SCOPES.includes(scope as Scope)) {
      return NextResponse.json({ error: 'Invalid scope' }, { status: 400 })
    }
    if (isDefault !== undefined && typeof isDefault !== 'boolean') {
      return NextResponse.json({ error: 'isDefault must be true or false' }, { status: 400 })
    }

    try {
      const template = await createNoteTemplate(user.currentShopId, { name, body, scope, isDefault })
      return NextResponse.json({ template })
    } catch (e: any) {
      return NextResponse.json({ error: e.message || 'Invalid template' }, { status: 400 })
    }
  } catch (error: any) {
    console.error('Create note template error:', error)
    return NextResponse.json({ error: error.message || 'Failed to create note template' }, { status: 500 })
  }
}
