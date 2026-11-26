'use client'

import { useCallback, useEffect, useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import IconButton from '@/components/ui/IconButton'
import { Dialog, DialogHeader, DialogFooter } from '@/components/ui/Dialog'
import { useConfirm } from '@/components/ui/ConfirmDialog'

type Scope = 'QUOTATION' | 'INVOICE' | 'BOTH'

interface NoteTemplate {
  id: string
  name: string
  body: string
  scope: Scope
  isDefault: boolean
}

const SCOPE_LABEL: Record<Scope, string> = {
  QUOTATION: 'Quotations',
  INVOICE: 'Invoices',
  BOTH: 'Both',
}

const inputCls =
  'w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none disabled:bg-gray-50'

export default function NoteTemplatesManager() {
  const [templates, setTemplates] = useState<NoteTemplate[]>([])
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState('')
  const [open, setOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [body, setBody] = useState('')
  const [scope, setScope] = useState<Scope>('BOTH')
  const [isDefault, setIsDefault] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const { confirm, ConfirmDialog } = useConfirm()

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/shop/note-templates')
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to load templates')
      setTemplates(data.templates || [])
      setListError('')
    } catch (e) {
      setListError(e instanceof Error ? e.message : 'Failed to load templates')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  function openAdd() {
    setEditingId(null)
    setName('')
    setBody('')
    setScope('BOTH')
    setIsDefault(false)
    setError('')
    setOpen(true)
  }

  function openEdit(t: NoteTemplate) {
    setEditingId(t.id)
    setName(t.name)
    setBody(t.body)
    setScope(t.scope)
    setIsDefault(t.isDefault)
    setError('')
    setOpen(true)
  }

  async function save() {
    setSaving(true)
    setError('')
    try {
      const res = await fetch(
        editingId ? `/api/shop/note-templates/${editingId}` : '/api/shop/note-templates',
        {
          method: editingId ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: name.trim(), body, scope, isDefault }),
        }
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to save template')
      setOpen(false)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save template')
    } finally {
      setSaving(false)
    }
  }

  async function remove(t: NoteTemplate) {
    const ok = await confirm(`Delete the template "${t.name}"?`)
    if (!ok) return
    try {
      const res = await fetch(`/api/shop/note-templates/${t.id}`, { method: 'DELETE' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to delete template')
      setListError('')
      await load()
    } catch (e) {
      setListError(e instanceof Error ? e.message : 'Failed to delete template')
    }
  }

  return (
    <div className="mt-6 border-t border-gray-200 pt-4">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-gray-900">Note templates</h3>
        <button
          type="button"
          onClick={openAdd}
          className="px-3 py-1.5 text-sm font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors"
        >
          Add template
        </button>
      </div>

      {listError && <p className="mb-2 text-xs text-red-600">{listError}</p>}

      {loading ? (
        <p className="text-sm text-gray-600">Loading templates...</p>
      ) : templates.length === 0 ? (
        <p className="text-sm text-gray-500">No templates yet.</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-200 text-left text-xs text-gray-500">
              <th className="py-1.5 pr-2 font-medium">Name</th>
              <th className="py-1.5 pr-2 font-medium">Used for</th>
              <th className="py-1.5 pr-2 font-medium">Default</th>
              <th className="py-1.5 w-20" />
            </tr>
          </thead>
          <tbody>
            {templates.map((t) => (
              <tr key={t.id} className="border-b border-gray-100">
                <td className="py-1.5 pr-2 text-gray-900">{t.name}</td>
                <td className="py-1.5 pr-2 text-gray-700">{SCOPE_LABEL[t.scope]}</td>
                <td className="py-1.5 pr-2">
                  {t.isDefault && (
                    <span className="rounded-full bg-green-50 px-2 py-0.5 text-xs font-medium text-green-700">
                      Default
                    </span>
                  )}
                </td>
                <td className="py-1.5">
                  <div className="flex justify-end">
                    <IconButton label="Edit template" onClick={() => openEdit(t)}>
                      <Pencil className="h-4 w-4" />
                    </IconButton>
                    <IconButton label="Delete template" variant="danger" onClick={() => remove(t)}>
                      <Trash2 className="h-4 w-4" />
                    </IconButton>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <Dialog open={open} onOpenChange={(v) => !saving && setOpen(v)}>
        <DialogHeader title={editingId ? 'Edit template' : 'Add template'} />
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700" htmlFor="nt-name">Name</label>
            <input id="nt-name" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} disabled={saving} />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700" htmlFor="nt-scope">Used for</label>
            <select id="nt-scope" className={inputCls} value={scope} onChange={(e) => setScope(e.target.value as Scope)} disabled={saving}>
              <option value="QUOTATION">Quotations</option>
              <option value="INVOICE">Invoices</option>
              <option value="BOTH">Both</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700" htmlFor="nt-body">Points (one per line)</label>
            <textarea id="nt-body" rows={5} className={inputCls} value={body} onChange={(e) => setBody(e.target.value)} disabled={saving} />
          </div>
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
              disabled={saving}
              className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
            />
            Use as default
          </label>
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
        <DialogFooter>
          <button
            type="button"
            onClick={() => setOpen(false)}
            disabled={saving}
            className="px-4 py-2 text-sm border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || !name.trim()}
            className="px-4 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded-lg disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save'}
          </button>
        </DialogFooter>
      </Dialog>
      <ConfirmDialog />
    </div>
  )
}
