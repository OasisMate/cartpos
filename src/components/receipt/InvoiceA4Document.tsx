import PrintStoreHeader from '@/components/print/PrintStoreHeader'
import { amountInWords } from '@/lib/print/amountInWords'
import { parseNoteLines } from '@/lib/print/notes'
import { formatNumber } from '@/lib/utils/money'

export interface InvoiceA4Data {
  id: string
  number?: string
  createdAt: string
  shop?: {
    name: string
    city?: string | null
    phone?: string | null
    addressLine1?: string | null
    addressLine2?: string | null
    settings?: {
      logoUrl?: string | null
      receiptHeaderDisplay?: 'NAME_ONLY' | 'LOGO_ONLY' | 'BOTH'
    } | null
  } | null
  lines: Array<{
    id: string
    product: { name: string }
    quantity: string | number
    unitPrice: string | number
    lineTotal: string | number
  }>
  subtotal: string | number
  discount: string | number
  serviceCharge?: string | number
  deliveryCharge?: string | number
  total: string | number
  paymentStatus: 'PAID' | 'UDHAAR'
  paymentMethod?: 'CASH' | 'CARD' | 'OTHER' | null
  payments?: Array<{ amount: string | number }>
  customerBalanceAfter?: string | number | null
  customerName?: string | null
  customer?: { name?: string | null } | null
  servedBy?: string | null
}

// Scoped, id- prefixed. Lives inside the wrapper so printReceipt's innerHTML clone
// carries it into the print iframe. Must not contain the substrings "_next" or
// "undefined" (print.ts strips style tags that do). The qd- header classes come from
// the shared PrintStoreHeader and are styled here too.
const CSS = `
.id-a4{font-family:Arial,Helvetica,sans-serif;color:#000;background:#fff;font-size:10pt;line-height:1.35}
.id-a4 .id-top{display:flex;justify-content:space-between;align-items:flex-start;gap:8mm;margin-bottom:6mm}
.id-a4 .qd-hdr{display:flex;align-items:center;gap:4mm}
.id-a4 .qd-hdr-a4 .qd-shop-name{font-size:17pt;font-weight:700}
.id-a4 .qd-logo{max-width:40mm;max-height:20mm;object-fit:contain;display:block}
.id-a4 .qd-small{font-size:9pt}
.id-a4 .id-meta{text-align:right}
.id-a4 .id-title{font-size:20pt;font-weight:700;letter-spacing:1px}
.id-a4 .id-cust{margin-bottom:4mm;font-size:10pt}
.id-a4 table.id-tbl{width:100%;border-collapse:collapse;font-size:10pt}
.id-a4 .id-tbl th,.id-a4 .id-tbl td{border:1px solid #000;padding:1.8mm 2mm;vertical-align:top}
.id-a4 table.id-tbl{font-size:10pt !important}
.id-a4 .id-tbl thead{display:table-header-group}
.id-a4 .id-tbl tr{break-inside:avoid;page-break-inside:avoid}
.id-a4 .id-tbl th{background:#e5e5e5;font-weight:700}
.id-a4 .id-r{text-align:right}
.id-a4 .id-c{text-align:center}
.id-a4 .id-total td{background:#e5e5e5;font-weight:700;font-size:11pt}
.id-a4 .id-words{margin-top:4mm;font-style:italic}
.id-a4 .id-notes{margin-top:5mm;border:1px solid #000;padding:3mm 4mm;break-inside:avoid;page-break-inside:avoid}
.id-a4 .id-notes-h{font-weight:700;margin-bottom:1.5mm}
.id-a4 .id-notes ul{margin:0;padding-left:5mm;list-style:disc}
.id-a4 .id-notes li{margin:0 0 1mm 0}
`

const fmtDate = (d: string) =>
  new Date(d).toLocaleDateString('en-GB', { timeZone: 'Asia/Karachi' }).replace(/\//g, '-')
const fmtTime = (d: string) =>
  new Date(d).toLocaleTimeString('en-US', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hour12: true })

/**
 * Branded A4 sale invoice. Rendered off screen and printed via printReceipt(id, { paper: 'a4' }).
 * `notes` is the invoice's saved snapshot (or the shop default for local invoices).
 */
export default function InvoiceA4Document({
  id,
  invoice,
  notes: notesText,
}: {
  id: string
  invoice: InvoiceA4Data
  notes?: string | null
}) {
  const number = invoice.number || invoice.id.slice(0, 8)
  const subtotal = Number(invoice.subtotal)
  const discount = Number(invoice.discount)
  const total = Number(invoice.total)
  const serviceCharge = Number(invoice.serviceCharge ?? 0)
  const deliveryCharge = Number(invoice.deliveryCharge ?? 0)
  const isPaid = invoice.paymentStatus === 'PAID'
  const method = isPaid ? invoice.paymentMethod || 'CASH' : null
  // Same derivation as the thermal receipt: card fee is implicit in the total.
  const cardFee = method === 'CARD' ? Math.max(0, total - (subtotal - discount) - serviceCharge - deliveryCharge) : 0
  const paidTotal = (invoice.payments || []).reduce((s, p) => s + Number(p.amount), 0)
  const balance =
    invoice.customerBalanceAfter !== undefined && invoice.customerBalanceAfter !== null
      ? Number(invoice.customerBalanceAfter)
      : Math.max(0, total - paidTotal)
  const customerName = invoice.customerName || invoice.customer?.name || null
  const servedBy = invoice.servedBy ? invoice.servedBy.trim().split(/\s+/)[0] : null
  const notes = parseNoteLines(notesText ?? null)
  const header = {
    name: invoice.shop?.name || 'Shop',
    phone: invoice.shop?.phone,
    addressLine1: invoice.shop?.addressLine1,
    logoUrl: invoice.shop?.settings?.logoUrl,
    receiptHeaderDisplay: invoice.shop?.settings?.receiptHeaderDisplay,
  }

  // The wrapper is the element printReceipt clones (innerHTML). Its own inline
  // style (off-screen) is therefore NOT copied; the <style> and root below are.
  return (
    <div id={id} aria-hidden="true" style={{ position: 'absolute', left: '-10000px', top: 0, width: '190mm' }}>
      <style>{CSS}</style>
      <div className="id-a4">
        <div className="id-top">
          <PrintStoreHeader shop={header} variant="a4" />
          <div className="id-meta">
            <div className="id-title">INVOICE</div>
            <div>No: {number}</div>
            <div>Date: {fmtDate(invoice.createdAt)}</div>
            <div>Time: {fmtTime(invoice.createdAt)}</div>
            {servedBy && <div>Cashier: {servedBy}</div>}
            <div>Payment: {isPaid ? `${method} (Paid)` : 'Udhaar'}</div>
          </div>
        </div>
        {customerName && (
          <div className="id-cust">
            <b>Customer:</b> {customerName}
          </div>
        )}
        <table className="id-tbl">
          <thead>
            <tr>
              <th className="id-c" style={{ width: '10mm' }}>Sr.</th>
              <th>Description</th>
              <th className="id-r">Qty</th>
              <th className="id-r">Rate (Rs.)</th>
              <th className="id-r">Amount (Rs.)</th>
            </tr>
          </thead>
          <tbody>
            {invoice.lines.map((l, i) => (
              <tr key={l.id || i}>
                <td className="id-c">{i + 1}</td>
                <td>{l.product.name}</td>
                <td className="id-r">{formatNumber(Number(l.quantity))}</td>
                <td className="id-r">{formatNumber(Number(l.unitPrice))}</td>
                <td className="id-r">{formatNumber(Number(l.lineTotal))}</td>
              </tr>
            ))}
            <tr>
              <td colSpan={4} className="id-r"><b>Sub Total</b></td>
              <td className="id-r">{formatNumber(subtotal)}</td>
            </tr>
            {discount > 0 && (
              <tr>
                <td colSpan={4} className="id-r">Discount</td>
                <td className="id-r">-{formatNumber(discount)}</td>
              </tr>
            )}
            {serviceCharge > 0.01 && (
              <tr>
                <td colSpan={4} className="id-r">Service Charge</td>
                <td className="id-r">+{formatNumber(serviceCharge)}</td>
              </tr>
            )}
            {deliveryCharge > 0.01 && (
              <tr>
                <td colSpan={4} className="id-r">Delivery</td>
                <td className="id-r">+{formatNumber(deliveryCharge)}</td>
              </tr>
            )}
            {cardFee > 0.01 && (
              <tr>
                <td colSpan={4} className="id-r">Card Fee</td>
                <td className="id-r">+{formatNumber(cardFee)}</td>
              </tr>
            )}
            <tr className="id-total">
              <td colSpan={4} className="id-r">Total</td>
              <td className="id-r">Rs. {formatNumber(total)}</td>
            </tr>
            {!isPaid && (
              <>
                <tr>
                  <td colSpan={4} className="id-r">Paid</td>
                  <td className="id-r">{formatNumber(paidTotal)}</td>
                </tr>
                <tr>
                  <td colSpan={4} className="id-r"><b>Total Balance (Udhaar)</b></td>
                  <td className="id-r"><b>{formatNumber(balance)}</b></td>
                </tr>
              </>
            )}
          </tbody>
        </table>
        <div className="id-words">Amount in words: {amountInWords(total)}.</div>
        {notes.length > 0 && (
          <div className="id-notes">
            <div className="id-notes-h">IMPORTANT NOTES</div>
            <ul>{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
          </div>
        )}
      </div>
    </div>
  )
}
