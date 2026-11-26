import PrintStoreHeader from '@/components/print/PrintStoreHeader'
import { amountInWords } from '@/lib/print/amountInWords'
import { parseNoteLines } from '@/lib/print/notes'
import { formatNumber } from '@/lib/utils/money'

export interface QuotationDocumentData {
  id: string
  number: string | null
  createdAt: Date | string
  validUntil: Date | string | null
  customerName: string | null
  subtotal: unknown
  discount: unknown
  total: unknown
  note: string | null
  customer: { name: string; phone: string | null } | null
  shop: {
    name: string
    phone: string | null
    addressLine1: string | null
    settings: {
      logoUrl: string | null
      receiptHeaderDisplay: 'NAME_ONLY' | 'LOGO_ONLY' | 'BOTH'
    } | null
  } | null
  lines: Array<{
    id: string
    quantity: unknown
    unitPrice: unknown
    lineTotal: unknown
    product: { name: string; unit?: string | null }
  }>
}

// Scoped, qd- prefixed. Lives inside the wrapper so printReceipt's innerHTML
// clone carries it into the print iframe. Must not contain the substrings
// "_next" or "undefined" (print.ts strips style tags that do).
const CSS = `
.qd-a4{font-family:Arial,Helvetica,sans-serif;color:#000;background:#fff;font-size:10pt;line-height:1.35}
.qd-a4 .qd-top{display:flex;justify-content:space-between;align-items:flex-start;gap:8mm;margin-bottom:6mm}
.qd-hdr{display:flex;align-items:center;gap:4mm}
.qd-hdr-a4 .qd-shop-name{font-size:17pt;font-weight:700}
.qd-logo{max-width:40mm;max-height:20mm;object-fit:contain;display:block}
.qd-small{font-size:9pt}
.qd-a4 .qd-meta{text-align:right}
.qd-a4 .qd-title{font-size:20pt;font-weight:700;letter-spacing:1px}
.qd-a4 .qd-cust{margin-bottom:4mm;font-size:10pt}
.qd-a4 table.qd-tbl{width:100%;border-collapse:collapse;font-size:10pt}
.qd-a4 .qd-tbl th,.qd-a4 .qd-tbl td{border:1px solid #000;padding:1.8mm 2mm;vertical-align:top}
.qd-a4 table.qd-tbl{font-size:10pt !important}
.qd-a4 .qd-tbl thead{display:table-header-group}
.qd-a4 .qd-tbl tr{break-inside:avoid;page-break-inside:avoid}
.qd-a4 .qd-tbl th{background:#e5e5e5;font-weight:700}
.qd-a4 .qd-r{text-align:right}
.qd-a4 .qd-c{text-align:center}
.qd-a4 .qd-total td{background:#e5e5e5;font-weight:700;font-size:11pt}
.qd-a4 .qd-words{margin-top:4mm;font-style:italic}
.qd-a4 .qd-notes{margin-top:5mm;border:1px solid #000;padding:3mm 4mm;break-inside:avoid;page-break-inside:avoid}
.qd-a4 .qd-notes-h{font-weight:700;margin-bottom:1.5mm}
.qd-a4 .qd-notes ul{margin:0;padding-left:5mm;list-style:disc}
.qd-a4 .qd-notes li{margin:0 0 1mm 0}
.qd-80{font-family:Arial,sans-serif;color:#000;background:#fff;max-width:80mm;margin:0 auto}
.qd-80 .qd-hdr{flex-direction:column;text-align:center;margin-bottom:3mm}
.qd-hdr-80 .qd-shop-name{font-size:18pt;font-weight:700;margin-bottom:1mm}
.qd-80 .qd-logo{max-width:200px;max-height:80px;margin:0 auto}
.qd-80 .qd-label{text-align:center;font-size:11pt;font-weight:600;text-decoration:underline;margin:0.5mm 0}
.qd-80 .qd-info{font-size:9pt;margin-bottom:3mm}
.qd-80 .qd-row{display:flex;justify-content:space-between;margin-bottom:1mm}
.qd-80 .qd-dots{border-top:1px dotted #000;margin:2mm 0}
.qd-80 table.qd-tbl{width:100%;border-collapse:collapse;font-size:9pt}
.qd-80 .qd-tbl th{border-bottom:2px solid #111827;padding:1.5mm 0;font-weight:700}
.qd-80 .qd-tbl td{border-bottom:1px solid #e5e7eb;padding:1.5mm 0;font-size:9pt}
.qd-80 .qd-r{text-align:right}
.qd-80 .qd-l{text-align:left}
.qd-80 .qd-sum{font-size:9pt;margin-bottom:3mm}
.qd-80 .qd-sum-total{font-size:10pt;font-weight:700;border-top:1px solid #9ca3af;padding-top:2mm}
.qd-80 .qd-words{font-size:9pt;font-style:italic;margin-bottom:2mm}
.qd-80 .qd-notes{font-size:9pt;margin-top:2mm}
.qd-80 .qd-notes ul{margin:0;padding-left:4mm;list-style:disc}
.qd-80 .qd-foot{text-align:center;font-size:9pt;border-top:1px dotted #000;padding-top:2mm;margin-top:2mm}
`

const fmtDate = (d: Date | string) => new Date(d).toLocaleDateString('en-GB', { timeZone: 'Asia/Karachi' }).replace(/\//g, '-')

export default function QuotationDocument({
  id,
  quotation: q,
  paper,
}: {
  id: string
  quotation: QuotationDocumentData
  paper: 'a4' | '80mm'
}) {
  const number = q.number || q.id.slice(0, 8)
  const customerName = q.customer?.name || q.customerName || null
  const customerPhone = q.customer?.phone || null
  const subtotal = Number(q.subtotal)
  const discount = Number(q.discount)
  const total = Number(q.total)
  const notes = parseNoteLines(q.note)
  const header = {
    name: q.shop?.name || 'Shop',
    phone: q.shop?.phone,
    addressLine1: q.shop?.addressLine1,
    logoUrl: q.shop?.settings?.logoUrl,
    receiptHeaderDisplay: q.shop?.settings?.receiptHeaderDisplay,
  }
  const words = `Amount in words: ${amountInWords(total)}.`

  // The wrapper is the element printReceipt clones (innerHTML). Its own inline
  // style (off-screen) is therefore NOT copied; the <style> and root below are.
  return (
    <div id={id} aria-hidden="true" style={{ position: 'absolute', left: '-10000px', top: 0, width: paper === 'a4' ? '190mm' : '80mm' }}>
      <style>{CSS}</style>
      {paper === 'a4' ? (
        <div className="qd-a4">
          <div className="qd-top">
            <PrintStoreHeader shop={header} variant="a4" />
            <div className="qd-meta">
              <div className="qd-title">QUOTATION</div>
              <div>No: {number}</div>
              <div>Date: {fmtDate(q.createdAt)}</div>
              {q.validUntil && <div>Valid until: {fmtDate(q.validUntil)}</div>}
            </div>
          </div>
          {customerName && (
            <div className="qd-cust">
              <b>Customer:</b> {customerName}
              {customerPhone ? ` (${customerPhone})` : ''}
            </div>
          )}
          <table className="qd-tbl">
            <thead>
              <tr>
                <th className="qd-c" style={{ width: '10mm' }}>Sr.</th>
                <th>Description</th>
                <th className="qd-r">Qty</th>
                <th className="qd-r">Rate (Rs.)</th>
                <th className="qd-r">Amount (Rs.)</th>
              </tr>
            </thead>
            <tbody>
              {q.lines.map((l, i) => (
                <tr key={l.id}>
                  <td className="qd-c">{i + 1}</td>
                  <td>{l.product.name}</td>
                  <td className="qd-r">{formatNumber(Number(l.quantity))}</td>
                  <td className="qd-r">{formatNumber(Number(l.unitPrice))}</td>
                  <td className="qd-r">{formatNumber(Number(l.lineTotal))}</td>
                </tr>
              ))}
              <tr>
                <td colSpan={4} className="qd-r"><b>Sub Total</b></td>
                <td className="qd-r">{formatNumber(subtotal)}</td>
              </tr>
              {discount > 0 && (
                <tr>
                  <td colSpan={4} className="qd-r">Discount</td>
                  <td className="qd-r">-{formatNumber(discount)}</td>
                </tr>
              )}
              <tr className="qd-total">
                <td colSpan={4} className="qd-r">Total</td>
                <td className="qd-r">Rs. {formatNumber(total)}</td>
              </tr>
            </tbody>
          </table>
          <div className="qd-words">{words}</div>
          {notes.length > 0 && (
            <div className="qd-notes">
              <div className="qd-notes-h">IMPORTANT NOTES</div>
              <ul>{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
            </div>
          )}
        </div>
      ) : (
        <div className="qd-80">
          <PrintStoreHeader shop={header} variant="80mm" />
          <div className="qd-label">Quotation</div>
          <div className="qd-info">
            <div className="qd-row"><span><b>Quote #:</b> {number}</span><span><b>Date:</b> {fmtDate(q.createdAt)}</span></div>
            {q.validUntil && <div><b>Valid until:</b> {fmtDate(q.validUntil)}</div>}
            {customerName && <div><b>Customer:</b> {customerName}{customerPhone ? ` (${customerPhone})` : ''}</div>}
          </div>
          <div className="qd-dots" />
          <table className="qd-tbl">
            <thead>
              <tr>
                <th className="qd-l">Sr#</th>
                <th className="qd-l">Description</th>
                <th className="qd-r">Price</th>
                <th className="qd-r">Qty</th>
                <th className="qd-r">Total</th>
              </tr>
            </thead>
            <tbody>
              {q.lines.map((l, i) => (
                <tr key={l.id}>
                  <td>{i + 1}</td>
                  <td style={{ fontWeight: 500 }}>{l.product.name}</td>
                  <td className="qd-r">{formatNumber(Number(l.unitPrice))}</td>
                  <td className="qd-r">{formatNumber(Number(l.quantity))}</td>
                  <td className="qd-r" style={{ fontWeight: 600 }}>{formatNumber(Number(l.lineTotal))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="qd-dots" />
          <div className="qd-sum">
            {discount > 0 && (
              <>
                <div className="qd-row"><span>Subtotal:</span><span>{formatNumber(subtotal)}</span></div>
                <div className="qd-row"><span>Discount:</span><span>-{formatNumber(discount)}</span></div>
              </>
            )}
            <div className="qd-row qd-sum-total"><span>Grand Total:</span><span>{formatNumber(total)}</span></div>
          </div>
          <div className="qd-words">{words}</div>
          {notes.length > 0 && (
            <div className="qd-notes">
              <b>Important Notes</b>
              <ul>{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
            </div>
          )}
          <div className="qd-foot">This is a quotation. Shukriya!</div>
        </div>
      )}
    </div>
  )
}
