import { resolveHeaderMode, type HeaderDisplay } from './headerMode'

export interface PrintStoreHeaderShop {
  name: string
  phone?: string | null
  addressLine1?: string | null
  logoUrl?: string | null
  receiptHeaderDisplay?: HeaderDisplay
}

/** Store identity block for printed documents. `qd-` classes are styled by the host document's scoped style. */
export default function PrintStoreHeader({
  shop,
  variant,
}: {
  shop: PrintStoreHeaderShop
  variant: 'a4' | '80mm'
}) {
  const { showName, showLogo } = resolveHeaderMode(shop.receiptHeaderDisplay, shop.logoUrl)
  const cls = variant === 'a4' ? 'qd-hdr qd-hdr-a4' : 'qd-hdr qd-hdr-80'
  return (
    <div className={cls}>
      {showLogo && shop.logoUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={shop.logoUrl} alt={shop.name || 'Store logo'} className="qd-logo" />
      )}
      <div>
        {showName && <div className="qd-shop-name">{shop.name || 'Shop'}</div>}
        {shop.addressLine1 && <div className="qd-small">{shop.addressLine1}</div>}
        {shop.phone && <div className="qd-small">{shop.phone}</div>}
      </div>
    </div>
  )
}
