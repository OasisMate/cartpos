'use client'

import { useState, useEffect, useCallback, useRef, useMemo, memo } from 'react'
import dynamic from 'next/dynamic'
import { useAuth } from '@/contexts/AuthContext'
import { useRouter } from 'next/navigation'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'
import { useLanguage } from '@/contexts/LanguageContext'
import { getProductsWithCache, getCachedProducts, findProductByBarcode, searchCachedProducts, Product } from '@/lib/offline/products'
import { saveSale } from '@/lib/offline/sales'
import { ensureInvoiceNumbers, takeInvoiceNumber } from '@/lib/offline/invoiceNumbers'
import { getCustomers, saveCustomers, saveProducts, addCustomer as addLocalCustomer, saveShopSettings, getCachedShopSettings, getMeta, setMeta } from '@/lib/offline/indexedDb'
import { cuid } from '@/lib/utils/cuid'
import { validatePhone } from '@/lib/validation'
import { trapTab } from '@/lib/utils/focusTrap'
import { resolvePriceTarget, savedPriceFor, type PriceField } from '@/lib/pos/priceTarget'
import { sumCartLines, calculateTotals, formatNumber, formatCurrency, roundToTwo } from '@/lib/utils/money'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import { Skeleton } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/ToastProvider'
import { Minus, Plus, X, ShoppingCart, Package, Trash2, Edit3, Keyboard } from 'lucide-react'
// Receipt modal carries the print markup/CSS and only renders after a sale completes,
// so load it lazily to keep it out of the initial POS bundle (faster first paint on mobile).
const ReceiptModal = dynamic(() => import('@/components/receipt/ReceiptModal'), { ssr: false })

/**
 * Shown when this device is offline and has used up its reserved block. The sale is saved and
 * will be numbered by the server on sync; printing a made-up number instead would recreate the
 * exact bug reserved blocks exist to remove.
 */
const PENDING_INVOICE_NUMBER = 'PENDING'
import Modal from '@/components/ui/Modal'
import DrawerWidget from '@/components/shifts/DrawerWidget'

/** True when the keystroke is inside a text field (so global shortcuts shouldn't fire),
 *  except the scan box which is allowed to host shortcuts. */
function isTypingTarget(e: KeyboardEvent, exceptEl?: HTMLElement | null) {
  const el = e.target as HTMLElement | null
  if (!el || el === exceptEl) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

/** Relevance rank for a product name against a search term (lower = better match):
 *  0 exact, 1 starts-with, 2 a word starts with it, 3 contains, 4 matched elsewhere (barcode/sku). */
function nameMatchRank(name: string, term: string): number {
  const n = name.toLowerCase()
  if (n === term) return 0
  if (n.startsWith(term)) return 1
  if (n.split(/[^a-z0-9]+/).some((w) => w.startsWith(term))) return 2
  if (n.includes(term)) return 3
  return 4
}

/** Sort comparator: best name match first, then alphabetical, then cheapest. */
function compareForSearch(a: Product, b: Product, term: string): number {
  const ra = nameMatchRank(a.name, term)
  const rb = nameMatchRank(b.name, term)
  if (ra !== rb) return ra - rb
  const byName = a.name.toLowerCase().localeCompare(b.name.toLowerCase())
  if (byName !== 0) return byName
  return parseFloat(a.price.toString()) - parseFloat(b.price.toString())
}

/** Window-level keydown hook with a stable listener and always-fresh handler. */
function useHotkeys(handler: (e: KeyboardEvent) => void, enabled: boolean) {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    if (!enabled) return
    const fn = (e: KeyboardEvent) => ref.current(e)
    window.addEventListener('keydown', fn)
    return () => window.removeEventListener('keydown', fn)
  }, [enabled])
}

/** The keyboard shortcuts shown in the cheatsheet. Enter moves the sale forward,
 *  Esc backs out of anything, bare keys edit the cart when the scan box is empty. */
const POS_SHORTCUTS: Array<{ keys: string; action: string }> = [
  { keys: 'Enter', action: 'Add typed item / scanned barcode (use "x5" for qty)' },
  { keys: 'Enter (empty box)', action: 'Open checkout. Cash is prefilled, so Enter again confirms' },
  { keys: '↑ / ↓', action: 'Pick a search result, or select a cart line (empty box)' },
  { keys: '+ / -', action: 'Change qty of the selected cart line (empty box)' },
  { keys: 'Del', action: 'Remove the selected cart line (empty box)' },
  { keys: 'Esc', action: 'Close any window / clear search, back to scan' },
  { keys: 'C / U (in checkout)', action: 'Set Paid / Udhaar' },
  { keys: 'Alt + P', action: 'Pay (checkout)' },
  { keys: 'Alt + H', action: 'Hold sale' },
  { keys: 'Alt + R', action: 'Resume held sales' },
  { keys: 'Alt + C', action: 'Clear cart' },
  { keys: 'Alt + T', action: 'Retail / Trade price' },
  { keys: '?', action: 'Show this guide (Esc closes it)' },
]

// Product interface is imported from lib/offline/products

interface Customer {
  id: string
  name: string
  phone: string | null
  /** Khata balance (DEBIT - CREDIT); positive = customer owes the shop. Offline: as of last sync. */
  balance?: number
}

interface CartItem {
  product: Product
  quantity: number
  unitPrice: number
  lineTotal: number
  isCarton?: boolean  // true if selling by carton, false if by piece (legacy 2-level)
  packName?: string   // packaging level name when selling a defined level (e.g. "Box")
  unitsPerItem?: number // base units per sold item (cartonSize / level factor / 1). Drives stock.
  priceField?: PriceField // which product rate this line represents (see addToCart)
}

// Identity of a cart line: the same product sold at the same level is one line.
function cartLineKey(item: CartItem) {
  return `${item.product.id}|${item.packName ? `lvl:${item.packName}` : item.isCarton ? 'carton' : 'base'}`
}

interface ReceiptItem {
  name: string
  quantity: number
  unit: string | null
  unitPrice: number
  lineTotal: number
}

interface ReceiptData {
  id: string
  invoiceNumber: string
  timestamp: string
  shopName: string
  shopCity?: string | null
  shopPhone?: string | null
  shopAddressLine1?: string | null
  shopAddressLine2?: string | null
  shopLogoUrl?: string | null
  receiptHeaderDisplay?: 'NAME_ONLY' | 'LOGO_ONLY' | 'BOTH'
  invoicePaper?: 'THERMAL_80MM' | 'A4'
  items: ReceiptItem[]
  subtotal: number
  discount: number
  serviceCharge?: number
  deliveryCharge?: number
  total: number
  paymentStatus: 'PAID' | 'UDHAAR'
  paymentMethod?: 'CASH' | 'CARD' | 'OTHER'
  amountReceived?: number
  change?: number
  customerName?: string
  /** Udhaar: cash paid at the counter with this bill */
  paidNow?: number
  /** Udhaar: customer's full khata after this sale (prev balance + bill - paid now) */
  customerBalanceAfter?: number
}

// How many products to render in the tappable browse grid. With large catalogs
// (1,800+) rendering every product froze POS for seconds on each cart change.
// The search box/dropdown still reaches the full catalog by scan/name/SKU.
const POS_GRID_LIMIT = 60

/**
 * Mobile shows far fewer tiles. The panels stack there, so every extra row is
 * another swipe between the grid and the cart, and with best-seller ordering the
 * top few tiles are the ones that actually get tapped. "Show all" is there for
 * browsing.
 */
const POS_GRID_LIMIT_MOBILE = 8

/** True from Tailwind's lg up, where the grid and cart sit side by side. */
function useIsWideLayout(): boolean {
  // Starts true and corrects after mount: the desktop layout is the one where a
  // wrong first paint would be visible, since mobile only ever shrinks.
  const [wide, setWide] = useState(true)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)')
    setWide(mq.matches)
    const onChange = (e: MediaQueryListEvent) => setWide(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return wide
}

/** Key the cached top-seller order is stored under, per shop. */
const TOP_SELLERS_META_KEY = (shopId: string) => `posTopSellers:${shopId}`

/**
 * Deterministic PRNG, so the "random" filler products are stable.
 *
 * Reshuffling on every load would move tiles under the cashier's thumb between
 * sales, which is worse than a fixed order. Seeded per shop per day: the
 * selection varies day to day but never mid-shift.
 */
function seededRandom(seed: string): () => number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return () => {
    h += 0x6d2b79f5
    let t = h
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Grid order: everything that sold in the last 7 days first, busiest at the
 * top, then a stable random sample of the rest to fill the grid.
 *
 * The filler matters for a new shop, which has sold nothing yet: an empty grid
 * reads as broken. As sales come in, real sellers push the filler out.
 */
function orderGridProducts(products: Product[], topIds: string[], shopId: string, limit: number): Product[] {
  if (products.length === 0) return []

  const byId = new Map(products.map((p) => [p.id, p]))
  const ranked: Product[] = []
  for (const id of topIds) {
    const hit = byId.get(id)
    if (hit) {
      ranked.push(hit)
      byId.delete(id)
    }
  }
  if (ranked.length >= limit) return ranked.slice(0, limit)

  // Same seed all day, so the filler does not jump around between sales.
  const rand = seededRandom(`${shopId}:${new Date().toISOString().slice(0, 10)}`)
  const rest = [...byId.values()]
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[rest[i], rest[j]] = [rest[j], rest[i]]
  }
  return [...ranked, ...rest.slice(0, limit - ranked.length)]
}

// Memoized so adding to cart (which changes cart state) does NOT re-render the
// product grid. Re-renders only when items / stock / the select handler change.
const ProductGrid = memo(function ProductGrid({
  items,
  productStock,
  onSelect,
  priceMode,
}: {
  items: Product[]
  productStock: Record<string, number>
  onSelect: (product: Product) => void
  priceMode: 'RETAIL' | 'TRADE'
}) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3 p-3">
      {items.map((product) => {
        const hasCarton = !!(product.cartonSize && product.cartonSize > 0)
        const cartonUnitPrice = product.cartonPrice != null ? product.cartonPrice : product.price * (product.cartonSize || 1)
        const stock = productStock[product.id] ?? null
        const showStock = product.trackStock && stock !== null
        const usingTrade = priceMode === 'TRADE' && product.tradePrice != null
        const displayPrice = usingTrade ? product.tradePrice! : product.price
        return (
          <button
            key={product.id}
            onClick={() => onSelect(product)}
            className="flex flex-col min-h-[84px] p-3 border border-[hsl(var(--border))] rounded-lg hover:bg-[hsl(var(--muted))] hover:border-blue-400 hover:shadow-sm transition-all text-left cursor-pointer active:scale-95"
            title={hasCarton ? 'Click to add (piece or carton)' : 'Click to add to cart'}
          >
            <div className="font-medium text-sm leading-snug mb-1 line-clamp-2">{product.name}</div>
            <div className="mt-auto flex items-center justify-between gap-1">
              <div className={`font-bold text-base ${usingTrade ? 'text-blue-700' : ''}`}>
                {formatCurrency(displayPrice)}
                {usingTrade && <span className="ml-1 text-[10px] font-semibold uppercase text-blue-600">trade</span>}
              </div>
              {showStock && (
                <div className={`text-xs shrink-0 ${stock <= 0 ? 'text-red-600 font-semibold' : stock <= ((product as any).reorderLevel || 0) ? 'text-orange-600' : 'text-gray-500'}`}>
                  {formatNumber(stock)} {product.unit}
                </div>
              )}
            </div>
            {hasCarton && (
              <div className="text-xs text-[hsl(var(--muted-foreground))] truncate mt-0.5">
                Carton: {formatCurrency(cartonUnitPrice)} ({product.cartonSize} {product.unit})
              </div>
            )}
          </button>
        )
      })}
    </div>
  )
})

// Normalize the settings payload (from /api/pos/init or /api/shop/settings) into the
// shape the POS keeps in state. Centralized so both load paths stay in sync.
function mapPosSettings(s: any) {
  return {
    logoUrl: s?.logoUrl || null,
    receiptHeaderDisplay: s?.receiptHeaderDisplay || 'NAME_ONLY',
    invoicePaper: s?.invoicePaper === 'A4' ? 'A4' as const : 'THERMAL_80MM' as const,
    cardFeePercent: typeof s?.cardFeePercent === 'number' ? s.cardFeePercent : s?.cardFeePercent ? Number(s.cardFeePercent) : 0,
    allowCardFeeOverride: Boolean(s?.allowCardFeeOverride || false),
    autoPrint: Boolean(s?.autoPrint),
    enableServiceCharge: Boolean(s?.enableServiceCharge),
    serviceChargePercent: Number(s?.serviceChargePercent || 0),
    allowServiceChargeOverride: s?.allowServiceChargeOverride !== false,
    enableDeliveryCharge: Boolean(s?.enableDeliveryCharge),
    deliveryChargeMode: s?.deliveryChargeMode === 'PERCENT' ? 'PERCENT' as const : 'FIXED' as const,
    deliveryChargeDefault: Number(s?.deliveryChargeDefault || 0),
    deliveryChargePercent: Number(s?.deliveryChargePercent || 0),
    removeServiceChargeOnDelivery: s?.removeServiceChargeOnDelivery !== false,
    enableUnitSplitting: Boolean(s?.enableUnitSplitting),
    enableTradePricing: s?.enableTradePricing !== false,
    requireOpenDrawer: Boolean(s?.requireOpenDrawer),
  }
}

export default function POSPage() {
  const { user } = useAuth()
  const { show } = useToast()
  const router = useRouter()
  const isOnline = useOnlineStatus()
  const { t, language } = useLanguage()

  const [products, setProducts] = useState<Product[]>([])
  // Ids of the last 7 days' best sellers, busiest first. Drives the grid order.
  const [topProductIds, setTopProductIds] = useState<string[]>([])
  // Mobile only: the shopkeeper asked for the full grid.
  const [gridExpanded, setGridExpanded] = useState(false)
  const [customers, setCustomers] = useState<Customer[]>([])
  const [loading, setLoading] = useState(true)
  const [cart, setCart] = useState<CartItem[]>([])
  const [barcodeInput, setBarcodeInput] = useState('')
  // Retail vs trade (wholesale) pricing. Trade uses product.tradePrice when set, else falls back to retail.
  const [priceMode, setPriceMode] = useState<'RETAIL' | 'TRADE'>('RETAIL')
  const [discount, setDiscount] = useState(0)
  // Discount can be entered as a fixed amount (Rs) or a percentage of subtotal.
  // `discount` always holds the resolved rupee amount used everywhere downstream.
  const [discountMode, setDiscountMode] = useState<'amount' | 'percent'>('amount')
  const [discountPercent, setDiscountPercent] = useState(0)
  // Raw text of the discount inputs so decimals (e.g. "12.5") can be typed freely;
  // the numeric `discount` / `discountPercent` above stay the source of truth for totals.
  const [discountAmtStr, setDiscountAmtStr] = useState('')
  const [discountPctStr, setDiscountPctStr] = useState('')

  // When in percent mode, keep the rupee discount in sync with subtotal × percent.
  useEffect(() => {
    if (discountMode !== 'percent') return
    const sub = cart.reduce((s, it) => s + it.lineTotal, 0)
    const amt = Math.max(0, Math.min(sub, roundToTwo((sub * discountPercent) / 100)))
    setDiscount(amt)
  }, [cart, discountPercent, discountMode])
  const [quickAddProduct, setQuickAddProduct] = useState<Product | null>(null)
  const [quickAddQuantity, setQuickAddQuantity] = useState('1')
  // Keyboard selection in the packaging-level modal: 0 = base/loose unit, 1..n = packaging levels.
  const [quickAddLevelIdx, setQuickAddLevelIdx] = useState(0)
  const [paymentStatus, setPaymentStatus] = useState<'PAID' | 'UDHAAR'>('PAID')
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'CARD' | 'OTHER'>('CASH')
  const [customerId, setCustomerId] = useState('')
  const [amountReceived, setAmountReceived] = useState('')
  // Udhaar: cash the customer hands over with this bill (optional; may exceed the total to clear old khata)
  const [paidNowStr, setPaidNowStr] = useState('')
  const [showPaymentModal, setShowPaymentModal] = useState(false)
  const [showReceiptModal, setShowReceiptModal] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const [receiptData, setReceiptData] = useState<ReceiptData | null>(null)
  const [productStock, setProductStock] = useState<Record<string, number>>({})
  const [allowNegativeStock, setAllowNegativeStock] = useState<boolean>(true) // Default: allow
  // Whether the cashier currently has an open cash drawer (reported by DrawerWidget).
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [shopSettings, setShopSettings] = useState<{
    logoUrl?: string | null
    receiptHeaderDisplay?: 'NAME_ONLY' | 'LOGO_ONLY' | 'BOTH'
    invoicePaper?: 'THERMAL_80MM' | 'A4'
    cardFeePercent?: number | null
    allowCardFeeOverride?: boolean
    autoPrint?: boolean
    enableServiceCharge?: boolean
    serviceChargePercent?: number
    allowServiceChargeOverride?: boolean
    enableDeliveryCharge?: boolean
    deliveryChargeMode?: 'FIXED' | 'PERCENT'
    deliveryChargeDefault?: number
    deliveryChargePercent?: number
    removeServiceChargeOnDelivery?: boolean
    enableUnitSplitting?: boolean
    enableTradePricing?: boolean
    requireOpenDrawer?: boolean
  } | null>(null)

  // Edit Item State
  const [editingItem, setEditingItem] = useState<CartItem | null>(null)
  const [editForm, setEditForm] = useState({ quantity: 0, price: 0 })
  // Opt-in, admin/owner only: also write the edited price onto the product record so the
  // next sale starts from it. Off by default, so a price typed for one customer stays a
  // one-sale override exactly as before.
  const [savePriceToProduct, setSavePriceToProduct] = useState(false)
  const [savingProductPrice, setSavingProductPrice] = useState(false)
  const [cardFeePercentOverride, setCardFeePercentOverride] = useState<number | null>(null)

  // Edit-invoice mode: reopen a completed sale to correct it in place (?edit=<invoiceId>).
  const [isEditMode, setIsEditMode] = useState(false)
  const [editInvoiceId, setEditInvoiceId] = useState<string | null>(null)
  const [editInvoiceNumber, setEditInvoiceNumber] = useState<string | null>(null)
  const editLoadedRef = useRef(false)

  // Order type (restaurant): dine-in applies service charge, delivery applies delivery fee.
  const [orderType, setOrderType] = useState<'DINE_IN' | 'DELIVERY'>('DINE_IN')
  // Per-sale editable charges. Null means "use the shop default" (computed at render).
  const [serviceChargeOverride, setServiceChargeOverride] = useState<number | null>(null)
  const [deliveryChargeAmount, setDeliveryChargeAmount] = useState<number | null>(null)

  // Restaurant features. Order-type toggle only appears when one of these is enabled.
  const restaurantChargesEnabled = Boolean(shopSettings?.enableServiceCharge || shopSettings?.enableDeliveryCharge)

  // Service charge for a given base total, honouring order type, the remove-on-delivery
  // rule, and a per-sale override. Function declarations (hoisted) so settle can call them.
  function computeServiceCharge(base: number): number {
    if (!shopSettings?.enableServiceCharge) return 0
    if (orderType === 'DELIVERY' && shopSettings?.removeServiceChargeOnDelivery) return 0
    if (serviceChargeOverride != null) return Math.max(0, serviceChargeOverride)
    return roundToTwo((base * (shopSettings?.serviceChargePercent ?? 0)) / 100)
  }
  function computeDeliveryCharge(base: number): number {
    if (!shopSettings?.enableDeliveryCharge) return 0
    if (orderType !== 'DELIVERY') return 0
    if (deliveryChargeAmount != null) return Math.max(0, deliveryChargeAmount)
    if (shopSettings?.deliveryChargeMode === 'PERCENT') {
      return roundToTwo((base * (shopSettings?.deliveryChargePercent ?? 0)) / 100)
    }
    return Math.max(0, shopSettings?.deliveryChargeDefault ?? 0)
  }

  // Held sales (parked carts)
  interface HeldSale {
    id: string
    createdAt: string
    note: string
    cart: CartItem[]
    discount: number
    paymentStatus: 'PAID' | 'UDHAAR'
    paymentMethod: 'CASH' | 'CARD' | 'OTHER'
    customerId: string
  }
  const [heldSales, setHeldSales] = useState<HeldSale[]>([])
  const [showHeldSalesModal, setShowHeldSalesModal] = useState(false)
  const [showHoldNoteModal, setShowHoldNoteModal] = useState(false)
  const [holdNoteDraft, setHoldNoteDraft] = useState('')
  const [showNewCustomerModal, setShowNewCustomerModal] = useState(false)
  const [newCustomerForm, setNewCustomerForm] = useState({ name: '', phone: '', notes: '', openingBalance: '' })
  const cartScrollRef = useRef<HTMLDivElement | null>(null)
  const [creatingCustomer, setCreatingCustomer] = useState(false)
  // When a quick-add hits a duplicate mobile, hold the existing customer so the
  // cashier can select them instead of creating a second record.
  const [dupCustomer, setDupCustomer] = useState<{ id: string; name: string; phone: string | null } | null>(null)
  const [unfoundBarcode, setUnfoundBarcode] = useState<string | null>(null)
  const [showQuickAddProductModal, setShowQuickAddProductModal] = useState(false)
  const [quickAddProductForm, setQuickAddProductForm] = useState({ name: '', barcode: '', price: '', unit: 'pcs' })
  const [creatingProduct, setCreatingProduct] = useState(false)

  const canManageProducts =
    user?.role === 'PLATFORM_ADMIN' ||
    (user?.shops?.some(
      (s: { shopId: string; shopRole: string }) =>
        s.shopId === user?.currentShopId && s.shopRole === 'STORE_MANAGER'
    ) ?? false)

  // Which of the product's four sale rates this cart line was priced from. Resolved from
  // the line itself, so editing a trade or carton line never rewrites the retail price.
  const editPriceTarget = useMemo(
    () => resolvePriceTarget(editingItem ?? {}, priceMode),
    [editingItem, priceMode]
  )
  // Compare against the catalog, not the cart line: a line already overridden earlier in
  // this sale should still be savable without typing the same number twice.
  const editSavedPrice = useMemo(() => {
    if (!editingItem) return null
    const live = products.find((p) => p.id === editingItem.product.id) ?? editingItem.product
    return savedPriceFor(live, editPriceTarget)
  }, [editingItem, products, editPriceTarget])
  const canSaveProductPrice =
    canManageProducts && isOnline && editForm.price > 0 && editForm.price !== editSavedPrice

  const barcodeInputRef = useRef<HTMLInputElement>(null)
  const submitLockRef = useRef(false)

  // Keyboard-first navigation
  const [highlightIndex, setHighlightIndex] = useState(-1) // active search result (-1 = none; never auto-pick)
  const [selectedCartIndex, setSelectedCartIndex] = useState(-1) // active cart line for keyboard qty/remove
  // The line the last scan/add landed on. `n` bumps on every scan so re-scanning the
  // line that is already selected still re-fires the flash and the scroll.
  const [lastScan, setLastScan] = useState<{ key: string; index: number; n: number } | null>(null)
  const [showShortcutsModal, setShowShortcutsModal] = useState(false)
  const [showShortcutsHint, setShowShortcutsHint] = useState(false)
  const discountInputRef = useRef<HTMLInputElement>(null)
  const paymentModalRef = useRef<HTMLDivElement>(null)
  const amountReceivedRef = useRef<HTMLInputElement>(null)

  // Fast lookup maps for barcode -> product
  const [productIndex, setProductIndex] = useState<{
    byBarcode: Record<string, Product>
    byCartonBarcode: Record<string, Product>
  }>({ byBarcode: {}, byCartonBarcode: {} })

  // Load POS data: cache-first, then background refresh from API
  useEffect(() => {
    async function loadPOSData() {
      if (!user?.currentShopId) return
      
      const shopId = user.currentShopId // Store for use in async functions
      
      try {
        setLoading(true)

        // 1) Load from local cache first (fast path)
        let hasLocalData = false

        const cachedProducts = await getCachedProducts(shopId)
        if (cachedProducts.length > 0) {
          const sortedProducts = cachedProducts
            .map((p) => ({
              id: p.id,
              name: p.name,
              barcode: p.barcode,
              unit: p.unit,
              price: p.price,
              tradePrice: p.tradePrice,
              cartonPrice: p.cartonPrice,
              trackStock: p.trackStock,
              cartonSize: p.cartonSize,
              cartonBarcode: p.cartonBarcode,
              packagingLevels: p.packagingLevels,
            }))
            .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
          setProducts(sortedProducts)
          setTopProductIds((await getMeta(TOP_SELLERS_META_KEY(shopId))) || [])
          hasLocalData = true
        }

        const cachedCustomers = await getCustomers(shopId)
        if (cachedCustomers.length > 0) {
          setCustomers(cachedCustomers.map((c) => ({ id: c.id, name: c.name, phone: c.phone, balance: c.balance })))
          hasLocalData = true
        }

        // Apply cached shop settings so charges (esp. the card fee) are correct while offline.
        // Without this an offline card sale is rung up at 0% fee and the server rejects it forever.
        const cachedSettings = await getCachedShopSettings(shopId)
        if (cachedSettings) {
          if (cachedSettings.allowNegativeStock !== undefined) setAllowNegativeStock(cachedSettings.allowNegativeStock)
          setShopSettings(mapPosSettings(cachedSettings))
        }

        // If offline or we already have local data, UI can render without waiting for network
        if (!isOnline || hasLocalData) {
          setLoading(false)
        }

        if (!isOnline) {
          // Offline: nothing more to do
          return
        }

        // 2) Online: refresh from server in background and update cache
        try {
          const response = await fetch('/api/pos/init')
          if (response.ok) {
            const data = await response.json()

            // Products
            const sortedProducts = [...(data.products || [])].sort((a: Product, b: Product) =>
              a.name.toLowerCase().localeCompare(b.name.toLowerCase())
            )
            setProducts(sortedProducts)
            await saveProducts(shopId, sortedProducts)

            // Cached so the grid keeps the same order offline.
            const topIds: string[] = data.topProductIds || []
            setTopProductIds(topIds)
            await setMeta(TOP_SELLERS_META_KEY(shopId), topIds)

            // Stock
            setProductStock(data.stock || {})

            // Customers
            const customers = (data.customers || []).map((c: any) => ({
              id: c.id,
              name: c.name,
              phone: c.phone,
              balance: Number(c.balance || 0),
            }))
            setCustomers(customers)
            await saveCustomers(shopId, customers)

            // Settings
            if (data.settings?.allowNegativeStock !== undefined) {
              setAllowNegativeStock(data.settings.allowNegativeStock)
            }
              setShopSettings(mapPosSettings(data.settings))
              await saveShopSettings(shopId, data.settings)
          } else {
            throw new Error('Init endpoint failed')
          }
        } catch (err) {
          console.warn('Failed to refresh POS data from init endpoint, falling back to individual calls:', err)

          const productsList = await getProductsWithCache(shopId, isOnline)
          const sortedProducts = [...productsList].sort((a, b) =>
            a.name.toLowerCase().localeCompare(b.name.toLowerCase())
          )
          setProducts(sortedProducts)

          const cached = await getCustomers(shopId)
          if (cached.length > 0) {
            setCustomers(cached.map((c) => ({ id: c.id, name: c.name, phone: c.phone, balance: c.balance })))
          } else {
            const response = await fetch('/api/customers?limit=1000')
            if (response.ok) {
              const data = await response.json()
              const customers = data.customers || []
              setCustomers(customers)
              await saveCustomers(shopId, customers)
            }
          }

          const stockResponse = await fetch('/api/stock')
          if (stockResponse.ok) {
            const stockData = await stockResponse.json()
            const stockMap: Record<string, number> = {}
            if (stockData.stock && Array.isArray(stockData.stock)) {
              stockData.stock.forEach((item: { productId: string; stock: number }) => {
                stockMap[item.productId] = item.stock
              })
            }
            setProductStock(stockMap)
          }

          const settingsResponse = await fetch('/api/shop/settings')
          if (settingsResponse.ok) {
            const settingsData = await settingsResponse.json()
            if (settingsData.settings?.allowNegativeStock !== undefined) {
              setAllowNegativeStock(settingsData.settings.allowNegativeStock)
            }
            setShopSettings(mapPosSettings(settingsData.settings))
            await saveShopSettings(shopId, settingsData.settings)
          }
        }
      } catch (err) {
        console.error('Failed to load POS data:', err)
      } finally {
        // Ensure loading is turned off after the first load (when there was no cache)
        setLoading(false)
      }
    }

    if (user?.currentShopId) {
      loadPOSData()
      // Top up this device's invoice-number block ahead of the first sale. Fire and forget:
      // the POS must never wait on it, and checkout never fetches. Re-runs on reconnect
      // because isOnline is a dependency, which is when a drained block gets refilled.
      void ensureInvoiceNumbers(user.currentShopId, isOnline)
    }
  }, [user?.currentShopId, isOnline])

  // Initialize edit form when editingItem changes
  useEffect(() => {
    if (editingItem) {
      setEditForm({ quantity: editingItem.quantity, price: editingItem.unitPrice })
      setSavePriceToProduct(false)
    }
  }, [editingItem])

  // Reset the keyboard highlight to the base unit each time the quick-add modal opens.
  useEffect(() => {
    if (quickAddProduct) setQuickAddLevelIdx(0)
  }, [quickAddProduct])

  useEffect(() => {
    // Focus barcode input on mount
    if (barcodeInputRef.current) {
      barcodeInputRef.current.focus()
    }
  }, [])

  // Refresh products and stock when page regains focus (debounced to prevent excessive calls)
  useEffect(() => {
    let debounceTimer: NodeJS.Timeout | null = null
    
    async function refreshData() {
      if (!user?.currentShopId || !isOnline) return
      
      const shopId = user.currentShopId // Store for use in setTimeout
      
      // Debounce: only refresh if 5 seconds have passed since last focus
      if (debounceTimer) {
        clearTimeout(debounceTimer)
      }
      
      debounceTimer = setTimeout(async () => {
        try {
          // Use optimized endpoint for refresh
          const response = await fetch('/api/pos/init')
          if (response.ok) {
            const data = await response.json()
            
            // Update products
            const sortedProducts = [...(data.products || [])].sort((a: Product, b: Product) => 
              a.name.toLowerCase().localeCompare(b.name.toLowerCase())
            )
            setProducts(sortedProducts)
            await saveProducts(shopId, sortedProducts)

            // Cached so the grid keeps the same order offline.
            const topIds: string[] = data.topProductIds || []
            setTopProductIds(topIds)
            await setMeta(TOP_SELLERS_META_KEY(shopId), topIds)
            
            // Update stock
            setProductStock(data.stock || {})
            
            // Update customers
            const customers = (data.customers || []).map((c: any) => ({
              id: c.id,
              name: c.name,
              phone: c.phone,
              balance: Number(c.balance || 0),
            }))
            setCustomers(customers)
            await saveCustomers(shopId, customers)
            
            // Update shop settings for receipt
            if (data.settings) {
              setShopSettings({
                logoUrl: data.settings.logoUrl || null,
                receiptHeaderDisplay: data.settings.receiptHeaderDisplay || 'NAME_ONLY',
                invoicePaper: data.settings.invoicePaper === 'A4' ? 'A4' : 'THERMAL_80MM',
              })
            }
          }
        } catch (err) {
          console.error('Failed to refresh POS data:', err)
        }
      }, 5000) // 5 second debounce
    }

    function handleFocus() {
      refreshData()
    }

    window.addEventListener('focus', handleFocus)
    return () => {
      window.removeEventListener('focus', handleFocus)
      if (debounceTimer) {
        clearTimeout(debounceTimer)
      }
    }
  }, [user?.currentShopId, isOnline])

  // Load held sales for current user + shop from localStorage
  useEffect(() => {
    if (!user?.id || !user.currentShopId) return
    const key = `held_sales_${user.id}_${user.currentShopId}`
    try {
      const raw = localStorage.getItem(key)
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          setHeldSales(parsed)
        }
      }
    } catch (err) {
      console.error('Failed to load held sales from storage:', err)
    }
  }, [user?.id, user?.currentShopId])

  function persistHeldSales(next: HeldSale[]) {
    if (!user?.id || !user.currentShopId) return
    const key = `held_sales_${user.id}_${user.currentShopId}`
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch (err) {
      console.error('Failed to save held sales to storage:', err)
    }
  }

  // Rebuild product lookup index whenever products list changes
  useEffect(() => {
    const byBarcode: Record<string, Product> = {}
    const byCartonBarcode: Record<string, Product> = {}

    products.forEach((p) => {
      if (p.barcode) {
        byBarcode[p.barcode.trim()] = p
      }
      if (p.cartonBarcode) {
        byCartonBarcode[p.cartonBarcode.trim()] = p
      }
    })

    setProductIndex({ byBarcode, byCartonBarcode })
  }, [products])

  async function addToCart(
    product: Product,
    quantity: number = 1,
    isCarton: boolean = false,
    packLevel?: { name: string; factor: number; unitPrice: number },
  ) {
    // Determine price: a chosen packaging level uses its own price; carton uses cartonPrice
    // (else piece price x carton size); otherwise trade rate in trade mode (falls back to retail).
    const unitPrice = packLevel
      ? packLevel.unitPrice
      : isCarton
      ? (product.cartonPrice != null ? product.cartonPrice : product.price * (product.cartonSize || 1))
      : priceMode === 'TRADE' && product.tradePrice != null
      ? product.tradePrice
      : product.price

    // Which of the product's rates this line represents. Recorded now because the price mode
    // can be toggled later in the same sale, and saving an edited price has to land on the rate
    // the line was actually sold at. A trade-mode line represents the trade rate even when it
    // fell back to retail for want of one.
    const priceField: PriceField = packLevel
      ? 'packLevel'
      : isCarton
      ? 'cartonPrice'
      : priceMode === 'TRADE'
      ? 'tradePrice'
      : 'price'

    // Base units per sold item: level factor, carton size, or 1 (base unit).
    const unitsPerItem = packLevel ? packLevel.factor : isCarton ? (product.cartonSize || 1) : 1
    // Identity for cart dedup: same product + same sold level merge into one line.
    const variantKey = packLevel ? `lvl:${packLevel.name}` : isCarton ? 'carton' : 'base'
    const finalQuantity = quantity

    // Check stock if product tracks stock (purely client-side, no per-product network calls)
    if (product.trackStock) {
      // If stock is unknown, treat as very high (no blocking) but still allow warnings when it becomes known
      let currentStock = productStock[product.id]
      if (currentStock === undefined || currentStock === null) {
        currentStock = Number.POSITIVE_INFINITY
      }

      // Calculate total base units in cart for this product (across all sold levels).
      let totalPiecesInCart = 0
      cart.forEach((item) => {
        if (item.product.id === product.id) {
          const itemUnits = item.unitsPerItem ?? (item.isCarton ? (product.cartonSize || 1) : 1)
          totalPiecesInCart += item.quantity * itemUnits
        }
      })
      
      // Add the quantity we're about to add (in base units)
      const piecesToAdd = finalQuantity * unitsPerItem
      const totalPiecesAfterAdd = totalPiecesInCart + piecesToAdd

      // Check if we exceed available stock (only if stock is finite)
      if (Number.isFinite(currentStock) && currentStock <= 0 && totalPiecesAfterAdd > 0) {
        if (!allowNegativeStock) {
          show({ 
            message: `Out of stock. Available: ${formatNumber(currentStock)} ${product.unit}`, 
            variant: 'destructive' 
          })
          return
        } else {
          // Warn but allow if shop setting allows negative stock
          show({ 
            message: `Warning: Stock is ${formatNumber(currentStock)}. Adding will create negative stock.`, 
            variant: 'warning' 
          })
        }
      } else if (Number.isFinite(currentStock) && currentStock < totalPiecesAfterAdd) {
        if (!allowNegativeStock) {
          show({ 
            message: `Insufficient stock. Available: ${formatNumber(currentStock)} ${product.unit}, Requested: ${formatNumber(totalPiecesAfterAdd)} ${product.unit}`, 
            variant: 'destructive' 
          })
          return
        } else {
          // Warn but allow
          show({ 
            message: `Warning: Stock will go negative. Available: ${formatNumber(currentStock)} ${product.unit}`, 
            variant: 'warning' 
          })
        }
      }
    }

    // A cart line's identity: same product sold at the same level merges.
    const targetKey = `${product.id}|${variantKey}`
    const existingIndex = cart.findIndex((item) => cartLineKey(item) === targetKey)

    if (existingIndex >= 0) {
      setCart(
        cart.map((item, i) =>
          i === existingIndex
            ? {
                ...item,
                quantity: item.quantity + finalQuantity,
                lineTotal: (item.quantity + finalQuantity) * item.unitPrice,
              }
            : item
        )
      )
    } else {
      setCart([
        ...cart,
        {
          product,
          quantity: finalQuantity,
          unitPrice,
          lineTotal: unitPrice * finalQuantity,
          isCarton,
          packName: packLevel?.name,
          unitsPerItem,
          priceField,
        },
      ])
    }

    // Mark the line this scan landed on: a merged line keeps its place, a new one is last.
    setLastScan((prev) => ({
      key: targetKey,
      index: existingIndex >= 0 ? existingIndex : cart.length,
      n: (prev?.n ?? 0) + 1,
    }))

    // Clear input
    setBarcodeInput('')
    if (barcodeInputRef.current) {
      barcodeInputRef.current.focus()
    }
  }

  function removeFromCart(productId: string) {
    setCart(cart.filter((item) => item.product.id !== productId))
  }

  async function updateCartQuantity(productId: string, quantity: number) {
    if (quantity <= 0) {
      removeFromCart(productId)
      return
    }

    const cartItem = cart.find(item => item.product.id === productId)
    if (!cartItem) return

    // Check stock if product tracks stock (client-side only)
    if (cartItem.product.trackStock) {
      let currentStock = productStock[productId]
      if (currentStock === undefined || currentStock === null) {
        currentStock = Number.POSITIVE_INFINITY
      }

      // Calculate total pieces in cart for this product (including other items)
      const cartonSize = cartItem.product.cartonSize || 1
      let totalPiecesInCart = 0
      cart.forEach((item) => {
        if (item.product.id === productId) {
          if (item.isCarton) {
            totalPiecesInCart += item.quantity * cartonSize
          } else {
            totalPiecesInCart += item.quantity
          }
        }
      })
      
      // Remove the current item's quantity and add the new quantity
      const currentItemPieces = cartItem.isCarton 
        ? cartItem.quantity * cartonSize 
        : cartItem.quantity
      const newItemPieces = cartItem.isCarton 
        ? quantity * cartonSize 
        : quantity
      const totalPiecesAfterUpdate = totalPiecesInCart - currentItemPieces + newItemPieces

      // Check if we exceed available stock (only if stock is finite)
      if (Number.isFinite(currentStock) && currentStock < totalPiecesAfterUpdate) {
        if (!allowNegativeStock) {
          show({ 
            message: `Insufficient stock. Available: ${formatNumber(currentStock)} ${cartItem.product.unit}`, 
            variant: 'destructive' 
          })
          return
        } else {
          // Warn but allow
          show({ 
            message: `Warning: Stock will go negative. Available: ${formatNumber(currentStock)} ${cartItem.product.unit}`, 
            variant: 'warning' 
          })
        }
      }
    }

    setCart(
      cart.map((item) =>
        item.product.id === productId
          ? {
            ...item,
            quantity,
            lineTotal: item.unitPrice * quantity,
          }
          : item
      )
    )
  }

  /** Write a saved price into the in-memory catalog and the offline cache. Cheaper and
   *  more reliable mid-sale than refetching a catalog that can run to thousands of rows. */
  async function applySavedPriceLocally(productId: string, value: number) {
    const next = products.map((p) => {
      if (p.id !== productId) return p
      if (editPriceTarget.field === 'packLevel') {
        return {
          ...p,
          packagingLevels: (p.packagingLevels || []).map((l) =>
            l.name === editPriceTarget.packName ? { ...l, price: value } : l
          ),
        }
      }
      return { ...p, [editPriceTarget.field]: value }
    })
    setProducts(next)
    if (user?.currentShopId) await saveProducts(user.currentShopId, next)
  }

  async function saveEditedItem() {
    if (!editingItem) return

    // The catalog write goes first, but a failure never blocks the sale: the cart line is
    // still edited and the toast says plainly that only this sale got the new price.
    if (savePriceToProduct && canSaveProductPrice) {
      setSavingProductPrice(true)
      try {
        const res = await fetch(`/api/products/${editingItem.product.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            priceField: editPriceTarget.field,
            packName: editPriceTarget.packName,
            value: editForm.price,
          }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Failed to update the product price')
        await applySavedPriceLocally(editingItem.product.id, editForm.price)
        show({
          message: `${editingItem.product.name}: saved ${editPriceTarget.label} price is now ${formatCurrency(editForm.price)}`,
          variant: 'success',
        })
      } catch (err: any) {
        show({
          message: `${err?.message || 'Could not save the product price'}. This sale still uses the new price.`,
          variant: 'destructive',
        })
      } finally {
        setSavingProductPrice(false)
      }
    }

    if (editForm.quantity <= 0) {
      removeFromCart(editingItem.product.id)
    } else {
      setCart(cart.map(item =>
        item.product.id === editingItem.product.id
          ? {
            ...item,
            quantity: editForm.quantity,
            unitPrice: editForm.price,
            lineTotal: editForm.quantity * editForm.price
          }
          : item
      ))
    }
    setEditingItem(null)
  }

  async function handleBarcodeSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!barcodeInput.trim() || !user?.currentShopId) return

    // Check if input contains quantity (format: "barcode x5" or "barcode*5")
    const input = barcodeInput.trim()
    const quantityMatch = input.match(/^(.+?)\s*[x*]\s*(\d+)$/i)
    const barcodeToSearch = quantityMatch ? quantityMatch[1].trim() : input
    const requestedQuantity = quantityMatch ? parseInt(quantityMatch[2]) : 1

    // FIRST: Try in-memory indexed maps (fastest - no async calls)
    let foundProduct =
      productIndex.byBarcode[barcodeToSearch] ||
      productIndex.byCartonBarcode[barcodeToSearch] ||
      products.find(
        (p) =>
          ((p as any).sku && (p as any).sku.toLowerCase() === barcodeToSearch.toLowerCase()) ||
          (p.name && p.name.toLowerCase() === barcodeToSearch.toLowerCase())
      )

    // If not found in memory, try IndexedDB (async but cached)
    if (!foundProduct) {
      try {
        const cachedProduct = await findProductByBarcode(user.currentShopId, barcodeToSearch)
        if (cachedProduct) {
          foundProduct = {
            id: cachedProduct.id,
            name: cachedProduct.name,
            barcode: cachedProduct.barcode,
            unit: cachedProduct.unit,
            price: cachedProduct.price,
            tradePrice: cachedProduct.tradePrice,
            cartonPrice: cachedProduct.cartonPrice,
            trackStock: cachedProduct.trackStock,
            cartonSize: cachedProduct.cartonSize,
            cartonBarcode: cachedProduct.cartonBarcode,
          } as Product
        }
      } catch (err) {
        console.warn('IndexedDB lookup failed:', err)
      }
    }

    if (foundProduct) {
      setUnfoundBarcode(null)
      const isCartonMatch =
        !!foundProduct.cartonBarcode && foundProduct.cartonBarcode.trim() === barcodeToSearch
      // A carton scan needs a carton size; carton price is optional (falls back to piece x size).
      const isCarton = isCartonMatch && !!(foundProduct.cartonSize && foundProduct.cartonSize > 0)
      const cartons = requestedQuantity // for a carton scan, the quantity means number of cartons

      addToCart(foundProduct, isCarton ? cartons : requestedQuantity, isCarton)

      if (isCarton) {
        const pieces = cartons * (foundProduct.cartonSize || 1)
        show({ message: `Added ${cartons} carton${cartons === 1 ? '' : 's'} (${pieces} ${foundProduct.unit})`, variant: 'success' })
      } else if (requestedQuantity > 1) {
        show({ message: `Added ${requestedQuantity} ${foundProduct.unit}`, variant: 'success' })
      }
    } else {
      const message = `Product not added. No match found for "${barcodeToSearch}".`
      setError(message)
      setUnfoundBarcode(barcodeToSearch)
      show({ message, variant: 'destructive' })
      if (barcodeInputRef.current) {
        barcodeInputRef.current.focus()
        barcodeInputRef.current.select()
      }
      setTimeout(() => setError(''), 4000)
    }

    // Clear barcode input after successful processing
    if (foundProduct) {
      setBarcodeInput('')
      if (barcodeInputRef.current) {
        barcodeInputRef.current.focus()
      }
    }
  }

  function handleProductSearch(product: Product) {
    // Add straight to the cart (qty 1) - no extra quantity modal. The cashier adjusts
    // quantity with the +/- buttons or the number box in the cart.
    addToCart(product, 1, false)
    setBarcodeInput('')
    if (barcodeInputRef.current) barcodeInputRef.current.focus()
  }

  function handleQuickAdd(asCarton: boolean = false) {
    if (!quickAddProduct) return

    const quantity = parseInt(quickAddQuantity) || 1
    if (quantity <= 0) {
      show({ message: 'Quantity must be greater than 0', variant: 'destructive' })
      return
    }

    addToCart(quickAddProduct, quantity, asCarton)
    setQuickAddProduct(null)
    setQuickAddQuantity('1')
    if (barcodeInputRef.current) {
      barcodeInputRef.current.focus()
    }
  }

  // Add the quick-add product at a specific packaging level (or the base unit when level is null).
  function handleQuickAddLevel(level: { name: string; factorToBase: number; price: number | null } | null) {
    if (!quickAddProduct) return
    const quantity = parseInt(quickAddQuantity) || 1
    if (quantity <= 0) {
      show({ message: 'Quantity must be greater than 0', variant: 'destructive' })
      return
    }
    if (level) {
      // Level price, else derive from the base unit price x factor.
      const unitPrice = level.price != null ? level.price : quickAddProduct.price * level.factorToBase
      addToCart(quickAddProduct, quantity, false, { name: level.name, factor: level.factorToBase, unitPrice })
    } else {
      addToCart(quickAddProduct, quantity, false)
    }
    setQuickAddProduct(null)
    setQuickAddQuantity('1')
    if (barcodeInputRef.current) barcodeInputRef.current.focus()
  }

  async function handleQuickAddProductSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!user?.currentShopId) return
    const name = quickAddProductForm.name.trim()
    const price = parseFloat(quickAddProductForm.price)
    if (!name || isNaN(price) || price <= 0) {
      show({ message: 'Name and price are required. Price must be > 0.', variant: 'destructive' })
      return
    }
    setCreatingProduct(true)
    try {
      const res = await fetch('/api/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.toUpperCase(),
          barcode: quickAddProductForm.barcode.trim() || undefined,
          unit: quickAddProductForm.unit || 'pcs',
          price,
          trackStock: false,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to create product')
      const created = data.product as { id: string; name: string; barcode: string | null; unit: string; price: number; trackStock?: boolean }
      const newProduct: Product = {
        id: created.id,
        name: created.name,
        barcode: created.barcode,
        unit: created.unit,
        price: Number(created.price),
        trackStock: created.trackStock ?? false,
      }
      const shopId = user.currentShopId
      const list = await getProductsWithCache(shopId, true)
      const sorted = [...list].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
      if (!sorted.some((p) => p.id === newProduct.id)) {
        sorted.push(newProduct)
        sorted.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
      }
      setProducts(sorted)
      await saveProducts(shopId, sorted)
      addToCart(newProduct, 1, false)
      setShowQuickAddProductModal(false)
      setUnfoundBarcode(null)
      setError('')
      setQuickAddProductForm({ name: '', barcode: '', price: '', unit: 'pcs' })
      setBarcodeInput('')
      show({ message: 'Product added and in cart', variant: 'success' })
      if (barcodeInputRef.current) barcodeInputRef.current.focus()
    } catch (err: any) {
      show({ message: err.message || 'Failed to add product', variant: 'destructive' })
    } finally {
      setCreatingProduct(false)
    }
  }

  // Reopen a completed sale for editing: load it into the cart + payment state.
  async function loadInvoiceForEdit(id: string) {
    try {
      const res = await fetch(`/api/sales/${id}`)
      const data = await res.json()
      if (!res.ok || !data.invoice) {
        show({ title: 'Error', message: data.error || 'Could not load that sale', variant: 'destructive' })
        return
      }
      const inv = data.invoice
      const items: CartItem[] = (inv.lines || []).map((l: any) => {
        const fromList = products.find((p) => p.id === l.productId)
        const product: Product = fromList || {
          id: l.productId,
          name: l.product?.name ?? 'Item',
          barcode: null,
          unit: l.product?.unit ?? 'pcs',
          price: Number(l.product?.price ?? l.unitPrice),
          tradePrice: null,
          cartonPrice: null,
          trackStock: false,
          cartonSize: l.product?.cartonSize ?? null,
          cartonBarcode: l.product?.cartonBarcode ?? null,
          packagingLevels: l.product?.packagingLevels ?? [],
        }
        const unitsPerItem = Number(l.unitsPerItem) || 1
        return {
          product,
          quantity: Number(l.quantity),
          unitPrice: Number(l.unitPrice),
          lineTotal: Number(l.lineTotal),
          unitsPerItem,
          packName: l.packName || undefined,
          isCarton: !l.packName && unitsPerItem > 1,
        }
      })
      setCart(items)
      const disc = Number(inv.discount) || 0
      setDiscountMode('amount')
      setDiscount(disc)
      setDiscountAmtStr(disc ? String(disc) : '')
      // Preserve any per-sale service/delivery charges (best effort; needs the feature on).
      const svc = Number(inv.serviceCharge) || 0
      const dlv = Number(inv.deliveryCharge) || 0
      if (svc > 0) setServiceChargeOverride(svc)
      if (dlv > 0) { setDeliveryChargeAmount(dlv); setOrderType('DELIVERY') }
      setCustomerId(inv.customerId || '')
      setPaymentStatus(inv.paymentStatus)
      setPaymentMethod(inv.paymentMethod || 'CASH')
      // Prefill amount received so a cash sale validates; cashier can adjust.
      setAmountReceived(inv.paymentStatus === 'PAID' && inv.paymentMethod === 'CASH' ? String(Number(inv.total)) : '')
      // Prefill pay-now from payments already on this udhaar bill so saving the edit keeps them.
      const priorPaid = (inv.payments || []).reduce((s: number, p: any) => s + Number(p.amount), 0)
      setPaidNowStr(inv.paymentStatus === 'UDHAAR' && priorPaid > 0 ? String(priorPaid) : '')
      setIsEditMode(true)
      setEditInvoiceId(inv.id)
      setEditInvoiceNumber(inv.number || null)
    } catch (err: any) {
      show({ title: 'Error', message: err.message || 'Could not load that sale', variant: 'destructive' })
    }
  }

  // Detect ?edit=<invoiceId> once products are loaded, then preload the sale.
  useEffect(() => {
    if (editLoadedRef.current) return
    if (!user?.currentShopId || products.length === 0) return
    const editId = new URLSearchParams(window.location.search).get('edit')
    if (!editId) return
    editLoadedRef.current = true
    loadInvoiceForEdit(editId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.currentShopId, products])

  // Leave edit mode and return to the sales list.
  function cancelEdit() {
    setIsEditMode(false)
    setEditInvoiceId(null)
    setEditInvoiceNumber(null)
    router.push('/store/sales')
  }

  function handleCompleteSale() {
    if (cart.length === 0) {
      setError('Cart is empty')
      return
    }
    if (isEditMode && !isOnline) {
      show({ message: 'You must be online to save changes to a sale', variant: 'destructive' })
      return
    }

    if (shopSettings?.requireOpenDrawer && !drawerOpen) {
      show({ message: 'Open your cash drawer before completing a sale', variant: 'destructive' })
      return
    }

    if (paymentStatus === 'UDHAAR' && !customerId) {
      setError('Please select a customer for udhaar sale')
      return
    }

    // Initialize card fee percent override with shop default when opening modal
    const defaultCardFee = Number(shopSettings?.cardFeePercent ?? 0)
    setCardFeePercentOverride(defaultCardFee)

    // Default a cash sale to the exact total so Enter alone finishes it. Edit mode keeps
    // the amount already recorded on the invoice instead of silently rewriting it. The
    // effect below does the same thing, but seeding it here avoids a frame of empty field.
    if (!isEditMode && paymentStatus === 'PAID' && paymentMethod === 'CASH') {
      setAmountReceived(String(roundToTwo(total)))
    }

    setShowPaymentModal(true)
  }

  function handleHoldSale() {
    if (cart.length === 0) {
      setError('Cart is empty')
      return
    }

    // Open modal to capture optional note
    setHoldNoteDraft('')
    setShowHoldNoteModal(true)
  }

  function handleClearCart() {
    if (cart.length === 0) {
      return
    }
    setCart([])
    setDiscount(0)
    setDiscountAmtStr('')
    setDiscountPctStr('')
    setPaymentStatus('PAID')
    setPaymentMethod('CASH')
    setCustomerId('')
    setAmountReceived('')
    setPaidNowStr('')
    setError('')
    if (barcodeInputRef.current) {
      barcodeInputRef.current.focus()
    }
  }

  useEffect(() => {
    if (!cartScrollRef.current) return
    if (cart.length === 0) return
    cartScrollRef.current.scrollTop = cartScrollRef.current.scrollHeight
  }, [cart.length])

  function confirmHoldSale() {
    if (cart.length === 0) {
      setShowHoldNoteModal(false)
      return
    }

    const holdId = cuid()
    const timestamp = new Date()
    const timeLabel = timestamp.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
    const userNote = holdNoteDraft || ''
    const shortId = holdId.slice(-4).toUpperCase()
    const defaultLabel = `Hold ${timeLabel} (${shortId})`
    const note = userNote.trim() ? userNote.trim() : defaultLabel

    const held: HeldSale = {
      id: holdId,
      createdAt: timestamp.toISOString(),
      note,
      cart,
      discount,
      paymentStatus,
      paymentMethod,
      customerId,
    }

    const next = [...heldSales, held]
    setHeldSales(next)
    persistHeldSales(next)

    setShowHoldNoteModal(false)
    setHoldNoteDraft('')

    // Reset current sale so cashier can continue with next customer
    setCart([])
    setDiscount(0)
    setDiscountAmtStr('')
    setDiscountPctStr('')
    setPaymentStatus('PAID')
    setPaymentMethod('CASH')
    setCustomerId('')
    setAmountReceived('')
    setPaidNowStr('')
    setError('')
    if (barcodeInputRef.current) {
      barcodeInputRef.current.focus()
    }
    show({ message: 'Sale held successfully', variant: 'success' })
  }

  function resumeHeldSale(held: HeldSale) {
    setCart(held.cart)
    setDiscount(held.discount)
    // Held sales store the resolved rupee discount, so resume in amount mode (else the
    // percent sync effect would recompute discount from a 0% and wipe it).
    setDiscountMode('amount')
    setDiscountAmtStr(held.discount ? String(held.discount) : '')
    setDiscountPctStr('')
    setPaymentStatus(held.paymentStatus)
    setPaymentMethod(held.paymentMethod)
    setCustomerId(held.customerId)
    setAmountReceived('')
    setPaidNowStr('')

    const remaining = heldSales.filter((h) => h.id !== held.id)
    setHeldSales(remaining)
    persistHeldSales(remaining)
    setShowHeldSalesModal(false)

    if (barcodeInputRef.current) {
      barcodeInputRef.current.focus()
    }
  }

  function removeHeldSale(id: string) {
    const remaining = heldSales.filter((h) => h.id !== id)
    setHeldSales(remaining)
    persistHeldSales(remaining)
  }

  async function submitSale() {
    if (submitLockRef.current) return
    submitLockRef.current = true
    setError('')
    setSubmitting(true)

    try {
      if (!user?.currentShopId) {
        setError('No shop selected')
        setSubmitting(false)
        return
      }

      // Authoritative udhaar guard: the pre-modal check runs before the modal opens, but the
      // payment type can still be flipped to UDHAAR inside the modal (e.g. the 'u' shortcut).
      // Re-validate here so a credit sale can never be saved without a customer to owe it.
      if (paymentStatus === 'UDHAAR' && !customerId) {
        setError('Please select a customer for udhaar sale')
        setSubmitting(false)
        return
      }

      // Never take a card payment before shop settings have loaded at least once on this device:
      // without them we cannot know the card fee, so the sale would be rung up at 0% and then
      // rejected by the server. Force cash/credit until the device syncs settings.
      if (paymentStatus === 'PAID' && paymentMethod === 'CARD' && shopSettings === null) {
        setError('Card payments are unavailable until this device connects once to load shop settings. Use cash or credit for now.')
        setSubmitting(false)
        return
      }

      const subtotal = sumCartLines(cart)
      const { total: baseTotal } = calculateTotals(subtotal, discount)

      // Restaurant charges added on top of the base, before the card fee.
      const serviceCharge = computeServiceCharge(baseTotal)
      const deliveryCharge = computeDeliveryCharge(baseTotal)
      const preCardTotal = roundToTwo(baseTotal + serviceCharge + deliveryCharge)

      // Determine card fee for this sale (applied on the pre-card total)
      const effectiveCardFeePercent =
        paymentStatus === 'PAID' && paymentMethod === 'CARD'
          ? (shopSettings?.allowCardFeeOverride
              ? Number(cardFeePercentOverride ?? shopSettings?.cardFeePercent ?? 0)
              : Number(shopSettings?.cardFeePercent ?? 0))
          : 0

      const cardFee =
        effectiveCardFeePercent > 0
          ? roundToTwo((preCardTotal * effectiveCardFeePercent) / 100)
          : 0

      const total = roundToTwo(preCardTotal + cardFee)

      if (paymentStatus === 'PAID' && paymentMethod === 'CASH') {
        if (!amountReceived) {
          setError('Please enter amount received')
          setSubmitting(false)
          return
        }

        const parsedAmount = parseFloat(amountReceived)
        if (Number.isNaN(parsedAmount)) {
          setError('Amount received must be a valid number')
          setSubmitting(false)
          return
        }

        if (parsedAmount < total) {
          setError('Amount received is less than total due')
          setSubmitting(false)
          return
        }
      }

      // Udhaar pay-now: optional cash handed over with the bill (may exceed total to clear old khata)
      let paidNow: number | undefined
      if (paymentStatus === 'UDHAAR' && paidNowStr.trim() !== '') {
        const parsed = parseFloat(paidNowStr)
        if (Number.isNaN(parsed) || parsed < 0) {
          setError('Paid now must be 0 or more')
          setSubmitting(false)
          return
        }
        paidNow = parsed > 0 ? roundToTwo(parsed) : undefined
      }

      // Generate client-side ID for offline-first
      const saleId = cuid()

      // The number that will be printed AND stored. Comes from a block this device reserved,
      // so it is already final: no second number is invented for the receipt. Null only when
      // the device ran out of numbers while offline, in which case the server assigns one on
      // sync and the receipt says so rather than showing a number that would be wrong.
      const issued = await takeInvoiceNumber(user.currentShopId, isOnline)

      // Create sale input
      const sale = {
        id: saleId,
        shopId: user.currentShopId,
        invoiceNumber: issued?.value,
        customerId: paymentStatus === 'UDHAAR' ? customerId : undefined,
        items: cart.map((item) => ({
          productId: item.product.id,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          lineTotal: item.lineTotal,
          unitsPerItem: item.unitsPerItem ?? (item.isCarton ? (item.product.cartonSize || 1) : 1),
          packName: item.packName ?? (item.isCarton ? 'Carton' : undefined),
        })),
        subtotal,
        discount,
        serviceCharge,
        deliveryCharge,
        total,
        paymentStatus,
        paymentMethod: paymentStatus === 'PAID' ? paymentMethod : undefined,
        amountReceived:
          paymentStatus === 'PAID' && paymentMethod === 'CASH' && amountReceived
            ? parseFloat(amountReceived)
            : undefined,
        paidNow,
      }

      // Edit mode: update the existing invoice in place (online-only), then return to the list.
      if (isEditMode && editInvoiceId) {
        if (!isOnline) {
          setError('You must be online to save changes to a sale')
          return
        }
        const res = await fetch(`/api/sales/${editInvoiceId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customerId: sale.customerId,
            items: sale.items,
            subtotal: sale.subtotal,
            discount: sale.discount,
            serviceCharge: sale.serviceCharge,
            deliveryCharge: sale.deliveryCharge,
            total: sale.total,
            paymentStatus: sale.paymentStatus,
            paymentMethod: sale.paymentMethod,
            amountReceived: sale.amountReceived,
            paidNow: sale.paidNow,
          }),
        })
        const data = await res.json()
        if (!res.ok) {
          const msg = data.error || 'Failed to update sale'
          setError(msg)
          show({ title: 'Error', message: msg, variant: 'destructive' })
          return
        }
        setShowPaymentModal(false)
        show({ message: `Invoice #${editInvoiceNumber || ''} updated`, variant: 'success' })
        setCart([])
        setIsEditMode(false)
        setEditInvoiceId(null)
        setEditInvoiceNumber(null)
        router.push('/store/sales')
        return
      }

      // Save sale locally (offline-first) and sync if online
      const result = await saveSale(sale, isOnline)

      if (!result.saved) {
        setError('Failed to save sale')
        setSubmitting(false)
        return
      }

      // Build receipt data before clearing cart
      const shopInfo = user?.shops?.find((s) => s.shopId === user?.currentShopId)
      const selectedCustomer = customers.find((c) => c.id === customerId)
      // Full khata after this sale: what they owed + this bill - cash handed over now.
      const balanceAfter =
        paymentStatus === 'UDHAAR'
          ? roundToTwo(Number(selectedCustomer?.balance ?? 0) + total - (paidNow ?? 0))
          : undefined
      const cashAmount =
        paymentStatus === 'PAID' && paymentMethod === 'CASH' && amountReceived
          ? parseFloat(amountReceived)
          : undefined
      
      // The number issued above, already sent with the sale. A localStorage counter used to be
      // invented here instead, which is why the receipt never matched the stored invoice and two
      // devices in one shop both printed 000001.
      const invoiceNumber = issued?.formatted ?? PENDING_INVOICE_NUMBER

      const receiptSnapshot: ReceiptData = {
        id: saleId,
        invoiceNumber,
        timestamp: new Date().toISOString(),
        shopName: shopInfo?.shop.name || 'CartPOS Shop',
        shopCity: shopInfo?.shop.city || '',
        shopPhone: shopInfo?.shop.phone || '',
        shopAddressLine1: (shopInfo?.shop as any)?.addressLine1 || null,
        shopAddressLine2: (shopInfo?.shop as any)?.addressLine2 || null,
        shopLogoUrl: shopSettings?.logoUrl || null,
        receiptHeaderDisplay: shopSettings?.receiptHeaderDisplay || 'NAME_ONLY',
        invoicePaper: shopSettings?.invoicePaper,
        items: cart.map((item) => ({
          name: item.product.name,
          quantity: item.quantity,
          // Show the sold level on the receipt (e.g. "Box"); carton uses "carton"; else base unit.
          unit: item.packName || (item.isCarton ? 'carton' : item.product.unit),
          unitPrice: item.unitPrice,
          lineTotal: item.lineTotal,
        })),
        subtotal,
        discount,
        serviceCharge,
        deliveryCharge,
        total,
        paymentStatus,
        paymentMethod: paymentStatus === 'PAID' ? paymentMethod : undefined,
        amountReceived: cashAmount,
        change: cashAmount ? cashAmount - total : undefined,
        customerName: selectedCustomer?.name,
        paidNow,
        customerBalanceAfter: balanceAfter,
      }

      // Keep the in-memory khata current so back-to-back sales show the right balance.
      if (paymentStatus === 'UDHAAR' && customerId && balanceAfter !== undefined) {
        setCustomers((prev) =>
          prev.map((c) => (c.id === customerId ? { ...c, balance: balanceAfter } : c))
        )
      }

      setReceiptData(receiptSnapshot)
      setShowReceiptModal(true)
      setShowPaymentModal(false)

      // Success - reset cart
      setSuccess(true)
      show({ message: t('sale_completed'), variant: 'success' })
      setCart([])
      setDiscount(0)
      setDiscountMode('amount')
      setDiscountPercent(0)
      setDiscountAmtStr('')
      setDiscountPctStr('')
      setPaymentStatus('PAID')
      setPaymentMethod('CASH')
      setCustomerId('')
      setAmountReceived('')
      setPaidNowStr('')
      // Reset restaurant order state for the next bill.
      setOrderType('DINE_IN')
      setServiceChargeOverride(null)
      setDeliveryChargeAmount(null)
      setTimeout(() => {
        setSuccess(false)
      }, 2000)
      if (barcodeInputRef.current) {
        barcodeInputRef.current.focus()
      }
    } catch (err: any) {
      setError(err.message || t('error_occurred'))
      show({ title: 'Error', message: err.message || 'Failed to complete sale', variant: 'destructive' })
      console.error('Sale submission error:', err)
    } finally {
      setSubmitting(false)
      submitLockRef.current = false
    }
  }

  const subtotal = cart.reduce((sum, item) => sum + item.lineTotal, 0)
  const baseTotal = subtotal - discount
  // Restaurant charges for display (same rules as settle).
  const serviceChargeForDisplay = computeServiceCharge(baseTotal)
  const deliveryChargeForDisplay = computeDeliveryCharge(baseTotal)
  const preCardTotalForDisplay = roundToTwo(baseTotal + serviceChargeForDisplay + deliveryChargeForDisplay)
  const effectiveCardFeePercentForDisplay =
    paymentStatus === 'PAID' && paymentMethod === 'CARD'
      ? (shopSettings?.allowCardFeeOverride
          ? Number(cardFeePercentOverride ?? shopSettings?.cardFeePercent ?? 0)
          : Number(shopSettings?.cardFeePercent ?? 0))
      : 0
  const cardFeeForDisplay =
    effectiveCardFeePercentForDisplay > 0
      ? roundToTwo((preCardTotalForDisplay * effectiveCardFeePercentForDisplay) / 100)
      : 0
  const total = roundToTwo(preCardTotalForDisplay + cardFeeForDisplay)
  const change =
    paymentStatus === 'PAID' && paymentMethod === 'CASH' && amountReceived
      ? parseFloat(amountReceived) - total
      : 0
  function closeReceiptModal() {
    setShowReceiptModal(false)
    setReceiptData(null)
    // Return focus to the search/barcode input for the next sale.
    setTimeout(() => barcodeInputRef.current?.focus(), 0)
  }

  // Convert ReceiptData to invoice format for ReceiptModal
  const receiptInvoice = receiptData ? {
    id: receiptData.id,
    number: receiptData.invoiceNumber,
    createdAt: receiptData.timestamp,
    shop: {
      name: receiptData.shopName,
      city: receiptData.shopCity,
      phone: receiptData.shopPhone,
      addressLine1: receiptData.shopAddressLine1,
      addressLine2: receiptData.shopAddressLine2,
      settings: {
        logoUrl: receiptData.shopLogoUrl,
        receiptHeaderDisplay: receiptData.receiptHeaderDisplay,
        invoicePaper: receiptData.invoicePaper,
      },
    },
    lines: receiptData.items.map((item, idx) => ({
      id: `line-${idx}`,
      product: { name: item.name },
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      lineTotal: item.lineTotal,
    })),
    subtotal: receiptData.subtotal,
    discount: receiptData.discount,
    serviceCharge: receiptData.serviceCharge,
    deliveryCharge: receiptData.deliveryCharge,
    total: receiptData.total,
    paymentStatus: receiptData.paymentStatus,
    paymentMethod: receiptData.paymentMethod,
    payments:
      receiptData.paymentStatus === 'UDHAAR'
        ? (receiptData.paidNow ? [{ amount: receiptData.paidNow }] : [])
        : receiptData.amountReceived
          ? [{ amount: receiptData.amountReceived }]
          : undefined,
    customerBalanceAfter: receiptData.customerBalanceAfter,
    customerName: receiptData.customerName,
    servedBy: user?.name ?? null,
  } : null

  // Use cached search when offline, or filter products array when online
  const [filteredProducts, setFilteredProducts] = useState<Product[]>([])

  useEffect(() => {
    setHighlightIndex(-1) // reset selection whenever the query/results change
    if (!barcodeInput.trim()) {
      setFilteredProducts(products)
      return
    }

    async function performSearch() {
      if (!user?.currentShopId) return

      if (!isOnline) {
        // Offline: use IndexedDB search
        try {
          const results = await searchCachedProducts(user.currentShopId, barcodeInput)
          const mapped = results.map((p) => ({
            id: p.id,
            name: p.name,
            barcode: p.barcode,
            unit: p.unit,
            price: p.price,
            tradePrice: p.tradePrice,
            cartonPrice: p.cartonPrice,
            trackStock: p.trackStock,
            cartonSize: p.cartonSize,
            cartonBarcode: p.cartonBarcode,
          }))
          // Rank exact/prefix/word/contains matches first, then name, then price.
          const term = barcodeInput.toLowerCase().trim()
          mapped.sort((a, b) => compareForSearch(a, b, term))
          setFilteredProducts(mapped)
        } catch (err) {
          console.error('Error searching cached products:', err)
          setFilteredProducts([])
        }
      } else {
        // Online: filter products array (name, piece barcode, carton barcode, SKU)
        const term = barcodeInput.toLowerCase()
        const filtered = products.filter(
          (p) =>
            p.name.toLowerCase().includes(term) ||
            (p.barcode && p.barcode.includes(barcodeInput)) ||
            (p.cartonBarcode && p.cartonBarcode.includes(barcodeInput)) ||
            ((p as any).sku && (p as any).sku.toLowerCase().includes(term))
        )
        // Rank exact/prefix/word/contains matches first, then name, then price.
        filtered.sort((a, b) => compareForSearch(a, b, term))
        setFilteredProducts(filtered)
      }
    }

    performSearch()
  }, [barcodeInput, products, user?.currentShopId, isOnline])

  // Keep a stable reference to addToCart so the memoized grid's onSelect identity
  // never changes (addToCart closes over cart/stock and is recreated each render).
  const addToCartRef = useRef<(p: Product, q?: number, c?: boolean) => void>(() => {})
  addToCartRef.current = addToCart
  const handleProductSelect = useCallback((product: Product) => {
    const hasCarton = !!(product.cartonSize && product.cartonSize > 0)
    const hasLevels = !!(product.packagingLevels && product.packagingLevels.length > 0)
    if (hasCarton || hasLevels) {
      // Let the cashier pick which unit / packaging level to sell.
      setQuickAddProduct(product)
      setQuickAddQuantity('1')
    } else {
      addToCartRef.current(product, 1, false)
    }
  }, [])
  // Cap the tappable grid; scanning / the search dropdown still reach every product.
  const isWideLayout = useIsWideLayout()
  const gridLimit = isWideLayout || gridExpanded ? POS_GRID_LIMIT : POS_GRID_LIMIT_MOBILE
  const gridItems = useMemo(
    () => orderGridProducts(products, topProductIds, user?.currentShopId || '', gridLimit),
    [products, topProductIds, user?.currentShopId, gridLimit]
  )

  // --- Keyboard-first POS ---
  const visibleResults = useMemo(() => filteredProducts.slice(0, 15), [filteredProducts])

  /**
   * Whether the results list is showing.
   *
   * Sticky is a desktop-only pattern on this page: from lg up each panel is its
   * own scroll container, so a pinned header behaves. On mobile the panels stack
   * into one page scroll, and two headers pinned at top:0 fought each other and
   * sandwiched the content between them. Below lg everything sits in normal
   * flow, and the results list pushes the page down rather than floating over
   * the cart.
   */
  const suggestionsOpen = barcodeInput.trim() !== '' && visibleResults.length > 0

  // Show the one-time shortcuts hint until the user has seen it.
  useEffect(() => {
    try {
      if (!localStorage.getItem('pos_seen_shortcuts_hint')) setShowShortcutsHint(true)
    } catch { /* ignore */ }
  }, [])
  function dismissShortcutsHint() {
    setShowShortcutsHint(false)
    try { localStorage.setItem('pos_seen_shortcuts_hint', '1') } catch { /* ignore */ }
  }
  function openShortcuts() {
    setShowShortcutsModal(true)
    dismissShortcutsHint()
  }

  // Keep the selected cart line on the last item as the cart changes.
  useEffect(() => {
    setSelectedCartIndex(cart.length ? cart.length - 1 : -1)
  }, [cart.length])

  // Scroll the highlighted search result / selected cart line into view.
  useEffect(() => {
    if (highlightIndex >= 0) document.getElementById(`pos-opt-${highlightIndex}`)?.scrollIntoView({ block: 'nearest' })
  }, [highlightIndex])
  useEffect(() => {
    if (selectedCartIndex >= 0) revealCartLine(selectedCartIndex)
  }, [selectedCartIndex])

  // Scanning a product already in the cart only bumps its qty, so cart.length never
  // changes and the effect above never fires for it. Select that line and bring it
  // into view here, even when it was already the selected one.
  useEffect(() => {
    if (!lastScan) return
    setSelectedCartIndex(lastScan.index)
    revealCartLine(lastScan.index)
  }, [lastScan])

  // Bring a cart line into view. `scrollIntoView` is no good here: the cart panel has
  // a sticky header, and 'nearest' happily parks the line right underneath it, which
  // looks like nothing happened. Scroll the panel by hand, clearing the header.
  function revealCartLine(index: number) {
    const el = document.getElementById(`pos-cart-${index}`)
    if (!el) return
    const panel = cartScrollRef.current
    // Below lg the panel is not the scroller (the page is), so let the browser do it.
    if (!panel || panel.scrollHeight <= panel.clientHeight) {
      el.scrollIntoView({ block: 'center' })
      return
    }
    const headerHeight = panel.firstElementChild?.getBoundingClientRect().height ?? 0
    const panelBox = panel.getBoundingClientRect()
    const row = el.getBoundingClientRect()
    const gap = 8
    const topLimit = panelBox.top + headerHeight + gap
    if (row.top < topLimit) {
      panel.scrollTop -= topLimit - row.top
    } else if (row.bottom > panelBox.bottom - gap) {
      panel.scrollTop += row.bottom - (panelBox.bottom - gap)
    }
  }

  function moveCartSelection(delta: number) {
    if (cart.length === 0) return
    setSelectedCartIndex((i) => {
      const start = i < 0 ? (delta > 0 ? -1 : cart.length) : i
      return Math.max(0, Math.min(cart.length - 1, start + delta))
    })
  }
  function bumpSelectedQty(delta: number) {
    const item = cart[selectedCartIndex]
    if (item) updateCartQuantity(item.product.id, item.quantity + delta)
  }
  function removeSelectedLine() {
    const item = cart[selectedCartIndex]
    if (item) removeFromCart(item.product.id)
  }

  // Keys handled while focus is in the scan box (dropdown nav + Enter behaviour).
  // With the box EMPTY the bare keys edit the cart instead: ↑/↓ select a line,
  // +/- change its qty, Del removes it. No modifier needed; typing is unaffected
  // because the keys only act when there is nothing to type into a search for.
  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const hasResults = barcodeInput.trim() !== '' && visibleResults.length > 0
    if (barcodeInput.trim() === '') {
      if (e.key === 'ArrowDown') { e.preventDefault(); moveCartSelection(1); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); moveCartSelection(-1); return }
      if (e.key === '+' || e.key === '=') { e.preventDefault(); bumpSelectedQty(1); return }
      if (e.key === '-') { e.preventDefault(); bumpSelectedQty(-1); return }
      if (e.key === 'Delete') { e.preventDefault(); removeSelectedLine(); return }
    }
    if (e.key === 'ArrowDown' && !e.altKey && hasResults) {
      e.preventDefault()
      setHighlightIndex((i) => Math.min(i + 1, visibleResults.length - 1))
      return
    }
    if (e.key === 'ArrowUp' && !e.altKey && hasResults) {
      e.preventDefault()
      setHighlightIndex((i) => Math.max(i - 1, -1))
      return
    }
    if (e.key === 'Enter' || e.code === 'NumpadEnter') {
      // 1) An explicitly highlighted result wins.
      if (highlightIndex >= 0 && visibleResults[highlightIndex]) {
        e.preventDefault()
        handleProductSearch(visibleResults[highlightIndex])
        setHighlightIndex(-1)
        return
      }
      const term = barcodeInput.trim()
      // 2) Empty box completes the sale (kept shortcut).
      if (!term) {
        if (cart.length > 0) { e.preventDefault(); handleCompleteSale() }
        return
      }
      // 3) Text typed with results showing: add the best (top-ranked) match, so the
      //    cashier never has to arrow down and Enter can't slip through to Complete Sale.
      //    Skip for scans: exact barcode/carton hits and "<code> x5" quantity syntax go
      //    through handleBarcodeSubmit (carton/quantity aware).
      const isScanLike = /[x*]\s*\d+\s*$/i.test(term)
      const exactBarcode = productIndex.byBarcode[term] || productIndex.byCartonBarcode[term]
      const lower = term.toLowerCase()
      const top = visibleResults[0]
      const topIsTextMatch =
        !!top &&
        (top.name.toLowerCase().includes(lower) ||
          ((top as any).sku && (top as any).sku.toLowerCase().includes(lower)))
      if (!isScanLike && !exactBarcode && topIsTextMatch) {
        e.preventDefault()
        handleProductSearch(top)
        setHighlightIndex(-1)
        return
      }
      // else: fall through to the form submit (handleBarcodeSubmit) — scanner path unchanged
      return
    }
    if (e.key === 'Escape') {
      // preventDefault marks the Esc as consumed so the global close handler skips it.
      if (highlightIndex >= 0) { e.preventDefault(); setHighlightIndex(-1); return }
      if (barcodeInput) { e.preventDefault(); setBarcodeInput('') }
    }
  }

  // Keys handled inside the payment modal (focus is within the modal).
  function handlePaymentKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Tab') { trapTab(e, paymentModalRef.current); return }
    if (e.key === 'Escape') {
      e.preventDefault()
      setShowPaymentModal(false)
      setError('')
      return
    }
    if (e.key === 'Enter' || e.code === 'NumpadEnter') {
      const disabled =
        submitting ||
        (paymentStatus === 'PAID' && paymentMethod === 'CASH' && change < 0) ||
        (paymentStatus === 'UDHAAR' && !customerId)
      if (!disabled) { e.preventDefault(); submitSale() }
      return
    }
    const tag = (e.target as HTMLElement).tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    if (e.key.toLowerCase() === 'c') { e.preventDefault(); setPaymentStatus('PAID'); setCustomerId(''); setPaidNowStr('') }
    else if (e.key.toLowerCase() === 'u') { e.preventDefault(); setPaymentStatus('UDHAAR') }
  }

  // Cash is the common flow, so land on the amount field with its value selected: Enter
  // takes the exact total, typing a bigger note replaces it. The modal's keydown handler
  // sits on the wrapper and keydown bubbles, so Enter/Escape still work from inside the
  // input. Other payment paths keep focus on the wrapper so its c/u shortcuts stay live.
  function focusPaymentModal() {
    const amount = amountReceivedRef.current
    if (amount) {
      amount.focus()
      amount.select()
    } else {
      paymentModalRef.current?.focus()
    }
  }

  // Runs on open and whenever the status/method changes, so the c and u shortcuts (which
  // bypass the selects' onChange) get the same treatment as picking from the dropdown.
  useEffect(() => {
    if (!showPaymentModal) return
    if (!isEditMode && paymentStatus === 'PAID' && paymentMethod === 'CASH') {
      setAmountReceived(String(roundToTwo(total)))
    }
    const id = setTimeout(focusPaymentModal, 0)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPaymentModal, paymentStatus, paymentMethod, isEditMode])

  const anyModalOpen =
    showPaymentModal || showReceiptModal || !!editingItem || showHeldSalesModal || showHoldNoteModal ||
    !!quickAddProduct || showShortcutsModal || showNewCustomerModal || showQuickAddProductModal

  // Global command shortcuts (disabled while any modal is open; modals own their keys).
  // Mnemonic Alt keys only (first letter = action); old Alt+L / Alt+K keep working as
  // silent aliases so trained fingers don't break. Alt+D/E/F are browser-owned - avoided.
  useHotkeys((e) => {
    if (e.defaultPrevented) return
    if (e.key === '?') {
      const blockedInOtherInput = isTypingTarget(e, barcodeInputRef.current)
      const inScanBoxWithText = e.target === barcodeInputRef.current && barcodeInput.trim() !== ''
      if (!blockedInOtherInput && !inScanBoxWithText) { e.preventDefault(); openShortcuts() }
      return
    }
    if (!e.altKey) {
      // Bare cart keys as a fallback when focus is outside every input (the scan box
      // runs the same actions itself via handleSearchKeyDown when it is empty).
      if (isTypingTarget(e, barcodeInputRef.current) || e.target === barcodeInputRef.current) return
      switch (e.key) {
        case 'ArrowDown': e.preventDefault(); moveCartSelection(1); break
        case 'ArrowUp': e.preventDefault(); moveCartSelection(-1); break
        case '+': case '=': e.preventDefault(); bumpSelectedQty(1); break
        case '-': e.preventDefault(); bumpSelectedQty(-1); break
        case 'Delete': e.preventDefault(); removeSelectedLine(); break
      }
      return
    }
    if (isTypingTarget(e, barcodeInputRef.current)) return // allow in scan box, block in other fields
    switch (e.code) {
      case 'KeyP': e.preventDefault(); handleCompleteSale(); break
      case 'KeyH': e.preventDefault(); handleHoldSale(); break
      case 'KeyR': case 'KeyL': e.preventDefault(); if (heldSales.length) setShowHeldSalesModal(true); break
      case 'KeyC': case 'KeyK': e.preventDefault(); handleClearCart(); break
      case 'KeyT': e.preventDefault(); if (shopSettings?.enableTradePricing !== false) setPriceMode((m) => (m === 'RETAIL' ? 'TRADE' : 'RETAIL')); break
    }
  }, !anyModalOpen)

  // Esc closes the top-most POS modal from anywhere; with nothing open it returns
  // to a clean scan box. Modals that already consumed the Esc (preventDefault) are skipped.
  useHotkeys((e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    const close = (fn: () => void) => { e.preventDefault(); fn() }
    if (showShortcutsModal) return close(() => setShowShortcutsModal(false))
    if (showQuickAddProductModal) return close(() => setShowQuickAddProductModal(false))
    if (showNewCustomerModal) return close(() => setShowNewCustomerModal(false))
    if (quickAddProduct) return close(() => { setQuickAddProduct(null); setQuickAddQuantity('1') })
    if (editingItem) return close(() => setEditingItem(null))
    if (showHoldNoteModal) return close(() => setShowHoldNoteModal(false))
    if (showHeldSalesModal) return close(() => setShowHeldSalesModal(false))
    if (showReceiptModal) return close(closeReceiptModal)
    if (showPaymentModal) return close(() => { setShowPaymentModal(false); setError('') })
    close(() => { setBarcodeInput(''); setHighlightIndex(-1); barcodeInputRef.current?.focus() })
  }, true)

  if (!user?.currentShopId) {
    return (
      <div className="p-6">
        <h1 className="text-2xl font-bold mb-4">{t('pos')}</h1>
        <p className="text-gray-600">Please select a shop first</p>
      </div>
    )
  }

  return (
    <div className="flex flex-col lg:flex-row lg:h-screen min-h-screen bg-[hsl(var(--background))]" dir={language === 'ur' ? 'rtl' : 'ltr'}>
      {/* Offline Banner */}
      {!isOnline && (
        <div className="fixed top-0 left-0 right-0 bg-yellow-500 text-white text-center py-2 z-50">
          <div className="flex items-center justify-center gap-2">
            <span>⚠️</span>
            <span className="font-semibold">{t('offline_mode')}</span>
          </div>
        </div>
      )}

      {/* Left Panel - Product Selection */}
      <div className="w-full lg:w-1/2 border-b lg:border-b-0 lg:border-r border-[hsl(var(--border))] bg-[hsl(var(--card))] lg:overflow-y-auto">
        <div className={`p-4 lg:sticky lg:top-0 lg:z-10 bg-[hsl(var(--card))] border-b border-[hsl(var(--border))] ${!isOnline ? 'mt-8' : ''}`}>
          <div className="mb-4 flex items-center justify-between gap-2">
            <h1 className="text-2xl font-bold">{t('pos')}</h1>
            <div className="flex items-center gap-2">
              <DrawerWidget onStateChange={setDrawerOpen} />
            </div>
          </div>

          {isEditMode && (
            <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-blue-300 bg-blue-50 px-3 py-2 text-sm text-blue-800">
              <span className="flex items-center gap-2">
                <Edit3 className="h-4 w-4 shrink-0" />
                Editing invoice #{editInvoiceNumber || ''}. Adjust items or payment, then Save changes.
              </span>
              <button type="button" onClick={cancelEdit} className="shrink-0 rounded px-2 py-1 font-medium hover:bg-blue-100">
                Cancel
              </button>
            </div>
          )}

          {shopSettings?.requireOpenDrawer && !drawerOpen && (
            <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Open your cash drawer to start selling. Sales are blocked until a drawer is open.
            </div>
          )}

          {showShortcutsHint && (
            <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-800">
              <span className="flex items-center gap-2">
                <Keyboard className="h-4 w-4 shrink-0" />
                New: run sales from the keyboard. Press <kbd className="rounded bg-white px-1 font-mono text-xs">?</kbd> to see shortcuts.
              </span>
              <button type="button" onClick={dismissShortcutsHint} className="shrink-0 rounded p-1 hover:bg-blue-100" aria-label="Dismiss">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {/* Pricing toggle (Retail/Trade) — only for shops that use trade pricing. */}
          {shopSettings?.enableTradePricing !== false && (
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-[hsl(var(--muted-foreground))]">Pricing</span>
            <div className="inline-flex overflow-hidden rounded-md border border-[hsl(var(--border))]">
              {(['RETAIL', 'TRADE'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setPriceMode(mode)}
                  className={`px-3 py-1.5 text-xs font-semibold transition-colors ${
                    priceMode === mode
                      ? mode === 'TRADE'
                        ? 'bg-blue-600 text-white'
                        : 'bg-gray-800 text-white'
                      : 'bg-white text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  {mode === 'RETAIL' ? 'Retail' : 'Trade'}
                </button>
              ))}
            </div>
            {priceMode === 'TRADE' && (
              <span className="text-xs text-blue-600">Trade rates applied (retail used where no trade price is set).</span>
            )}
          </div>
          )}

          {/* Order type (restaurant only): dine-in vs delivery. Mirrors the Pricing toggle. */}
          {restaurantChargesEnabled && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-[hsl(var(--muted-foreground))]">Order</span>
              <div className="inline-flex overflow-hidden rounded-md border border-[hsl(var(--border))]">
                {(['DINE_IN', 'DELIVERY'] as const).map((type) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => {
                      setOrderType(type)
                      // Reset per-sale overrides so the new order type's defaults apply.
                      setServiceChargeOverride(null)
                      setDeliveryChargeAmount(null)
                    }}
                    className={`px-3 py-1.5 text-xs font-semibold transition-colors ${
                      orderType === type
                        ? 'bg-gray-800 text-white'
                        : 'bg-white text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    {type === 'DINE_IN' ? 'Dine-in' : 'Delivery'}
                  </button>
                ))}
              </div>
            </div>
          )}

          <form onSubmit={handleBarcodeSubmit} className="mb-4">
            <Input
              ref={barcodeInputRef}
              placeholder={t('scan_barcode') + ' or search by name/SKU (e.g., "candy x5")'}
              value={barcodeInput}
              onChange={(e) => setBarcodeInput(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              maxLength={64}
              className="w-full text-lg h-11"
              autoFocus
              role="combobox"
              aria-expanded={barcodeInput.trim() !== '' && visibleResults.length > 0}
              aria-controls="pos-suggestions"
              aria-activedescendant={highlightIndex >= 0 ? `pos-opt-${highlightIndex}` : undefined}
            />
            <p className="text-xs text-[hsl(var(--muted-foreground))] mt-1">
              Enter adds, Up/Down picks a result, &quot;x&quot; sets qty (e.g., &quot;candy x5&quot;). Press ? for keyboard shortcuts.
            </p>
          </form>

          {/* Unified Search Suggestions (driven by barcodeInput) */}
          <div className="relative mb-4">
            {suggestionsOpen && (
              <div id="pos-suggestions" role="listbox" className="mt-1 w-full lg:absolute lg:mt-0 lg:z-20 bg-[hsl(var(--card))] border border-[hsl(var(--border))] rounded-lg shadow-lg max-h-60 overflow-y-auto">
                {visibleResults.map((product, index) => {
                  // Check if there are other products with the same name
                  const sameNameProducts = filteredProducts.filter(p => p.name === product.name)
                  const hasVariants = sameNameProducts.length > 1

                  return (
                    <button
                      key={product.id}
                      id={`pos-opt-${index}`}
                      role="option"
                      aria-selected={index === highlightIndex}
                      type="button"
                      onClick={() => handleProductSearch(product)}
                      onMouseEnter={() => setHighlightIndex(index)}
                      className={`w-full px-4 py-2.5 text-left border-b border-[hsl(var(--border))] last:border-b-0 ${index === highlightIndex ? 'bg-[hsl(var(--muted))]' : 'hover:bg-[hsl(var(--muted))]'}`}
                    >
                      <div className="flex justify-between items-start gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="font-medium text-sm">{product.name}</div>
                          <div className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5 space-y-0.5">
                            {hasVariants && (
                              <div className="flex items-center gap-2">
                                <span className="font-semibold text-blue-600">Price: {formatCurrency(product.price)}</span>
                                {product.unit && <span>• {product.unit}</span>}
                              </div>
                            )}
                            <div className="flex items-center gap-2 flex-wrap">
                              {product.barcode && (
                                <span className="font-mono text-[10px] bg-gray-100 px-1.5 py-0.5 rounded">
                                  {product.barcode}
                                </span>
                              )}
                              {product.cartonSize && (
                                <span>Carton: {product.cartonSize} {product.unit}</span>
                              )}
                              {!hasVariants && product.unit && <span>{product.unit}</span>}
                            </div>
                          </div>
                        </div>
                        <div className="font-semibold text-sm text-right whitespace-nowrap">
                          {formatCurrency(product.price)}
                        </div>
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          {/* Error/Success Messages */}
          {error && (
            <div className="mb-4 p-3 bg-red-100 text-red-700 rounded flex flex-col gap-2">
              <span>{error}</span>
              {canManageProducts && unfoundBarcode && (
                <Button
                  type="button"
                  size="sm"
                  className="self-start bg-blue-600 hover:bg-blue-700 text-white"
                  onClick={() => {
                    setQuickAddProductForm({
                      name: '',
                      barcode: unfoundBarcode,
                      price: '',
                      unit: 'pcs',
                    })
                    setShowQuickAddProductModal(true)
                  }}
                >
                  Add as new product
                </Button>
              )}
            </div>
          )}
          {success && (
            <div className="mb-4 p-3 bg-green-100 text-green-700 rounded">
              {t('sale_completed')}
            </div>
          )}
        </div>

        {/* Product Grid */}
        <div className="p-4">
          {loading ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3 p-3">
              {Array.from({ length: 8 }).map((_, i) => (
                <Skeleton key={i} className="h-[84px]" />
              ))}
            </div>
          ) : products.length === 0 ? (
            <div className="text-center py-8 text-[hsl(var(--muted-foreground))]">
              No products available
            </div>
          ) : (
            <>
              <ProductGrid items={gridItems} productStock={productStock} onSelect={handleProductSelect} priceMode={priceMode} />
              {products.length > gridItems.length && (
                <div className="px-3 pb-3 text-center text-xs text-[hsl(var(--muted-foreground))]">
                  Showing {gridItems.length} of {products.length} products - scan or search above to add any product.
                </div>
              )}
              {!isWideLayout && products.length > POS_GRID_LIMIT_MOBILE && (
                <div className="px-3 pb-3 text-center">
                  <Button
                    variant="outline"
                    className="h-8 px-3 text-xs"
                    onClick={() => setGridExpanded((v) => !v)}
                  >
                    {gridExpanded ? 'Show fewer products' : 'Show more products'}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Right Panel - Cart */}
      <div className="w-full lg:w-1/2 bg-[hsl(var(--card))] lg:overflow-y-auto" ref={cartScrollRef}>
        <div className="p-4 lg:sticky lg:top-0 lg:z-10 bg-[hsl(var(--card))] border-b border-[hsl(var(--border))]">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-xl font-bold">{t('cart')}</h2>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                className="h-8 px-2 text-sm"
                onClick={openShortcuts}
                title="Keyboard shortcuts (?)"
              >
                <Keyboard className="h-4 w-4" />
                <span className="ml-1 hidden sm:inline">Shortcuts</span>
              </Button>
              <Button
                variant="outline"
                className="h-8 px-3 text-sm"
                onClick={() => setShowHeldSalesModal(true)}
                disabled={heldSales.length === 0}
              >
                Held Sales ({heldSales.length})
              </Button>
            </div>
          </div>
        </div>

        <div className="p-4">
          {cart.length === 0 ? (
            <div className="text-center py-8 text-gray-600">Cart is empty</div>
          ) : (
            <div className="space-y-2">
              {cart.map((item, idx) => {
                // Alternate the two identical flash classes so a repeat scan of the same
                // line restarts the animation instead of leaving it finished.
                const isLastScan = lastScan?.key === cartLineKey(item)
                const flashClass = isLastScan ? (lastScan.n % 2 ? 'pos-scan-flash-a' : 'pos-scan-flash-b') : ''
                return (
                <div
                  key={cartLineKey(item)}
                  id={`pos-cart-${idx}`}
                  onClick={() => setSelectedCartIndex(idx)}
                  className={`flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2 p-3 border rounded-lg ${flashClass} ${idx === selectedCartIndex ? 'border-blue-400 ring-1 ring-blue-300' : 'border-[hsl(var(--border))]'}`}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="w-6 shrink-0 text-center text-sm font-semibold text-[hsl(var(--muted-foreground))] tabular-nums">
                      {idx + 1}
                    </span>
                    <div className="min-w-0 flex-1 cursor-pointer" onClick={() => setEditingItem(item)}>
                      <div className="font-medium truncate">{item.product.name}</div>
                      <div className="text-sm text-[hsl(var(--muted-foreground))] truncate">
                        {formatCurrency(item.unitPrice)} × {formatNumber(item.quantity)} {item.packName || (item.isCarton ? 'carton' : item.product.unit)}
                      </div>
                    </div>
                  </div>
                  {/* On mobile the controls drop to their own full-width row (right-aligned) so the
                      product name keeps the first line; on sm+ they sit inline on one row. */}
                  <div className="flex items-center gap-2 shrink-0 basis-full sm:basis-auto justify-end">
                    <button
                      onClick={() => updateCartQuantity(item.product.id, item.quantity - 1)}
                      className="w-8 h-8 shrink-0 flex items-center justify-center border border-gray-300 rounded hover:bg-gray-100 hover:border-gray-400 text-gray-700 font-semibold text-lg"
                      title="Decrease quantity"
                    >
                      −
                    </button>
                    <Input
                      type="number"
                      value={item.quantity}
                      onChange={(e) => updateCartQuantity(item.product.id, parseFloat(e.target.value) || 0)}
                      className="w-14 shrink-0 text-center p-1 h-8 border-gray-300 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                      step="0.001"
                    />
                    <button
                      onClick={() => updateCartQuantity(item.product.id, item.quantity + 1)}
                      className="w-8 h-8 shrink-0 flex items-center justify-center border border-gray-300 rounded hover:bg-gray-100 hover:border-gray-400 text-gray-700 font-semibold text-lg"
                      title="Increase quantity"
                    >
                      +
                    </button>
                    <div className="w-20 shrink-0 text-right font-semibold tabular-nums">
                      {formatCurrency(item.lineTotal)}
                    </div>
                    <Button
                      onClick={() => removeFromCart(item.product.id)}
                      variant="outline"
                      className="shrink-0 p-2"
                      title="Remove from cart"
                    >
                      <X className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Totals */}
        {cart.length > 0 && (
          <div className="p-4 border-t border-[hsl(var(--border))]">
            <div className="space-y-2 mb-4">
              <div className="flex justify-between">
                <span>{t('subtotal')}:</span>
                <span>{formatCurrency(subtotal)}</span>
              </div>
              <div className="flex justify-between items-center gap-2">
                <span>{t('discount')}:</span>
                <div className="flex items-center gap-1.5">
                  {/* Rs / % toggle */}
                  <div className="flex rounded-md border border-[hsl(var(--border))] overflow-hidden text-xs">
                    <button
                      type="button"
                      onClick={() => setDiscountMode('amount')}
                      className={`px-2 py-1 ${discountMode === 'amount' ? 'bg-blue-500 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
                    >
                      Rs
                    </button>
                    <button
                      type="button"
                      onClick={() => setDiscountMode('percent')}
                      className={`px-2 py-1 ${discountMode === 'percent' ? 'bg-blue-500 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
                    >
                      %
                    </button>
                  </div>
                  {discountMode === 'amount' ? (
                    <Input
                      ref={discountInputRef}
                      type="number"
                      step="any"
                      min={0}
                      max={subtotal}
                      value={discountAmtStr}
                      onChange={(e) => {
                        const s = e.target.value
                        setDiscountAmtStr(s)
                        const val = parseFloat(s)
                        setDiscount(Number.isFinite(val) ? Math.max(0, Math.min(subtotal, roundToTwo(val))) : 0)
                      }}
                      onBlur={() => setDiscountAmtStr(discount ? String(discount) : '')}
                      className="w-20 text-right [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                      placeholder="0"
                    />
                  ) : (
                    <div className="flex items-center gap-1">
                      <Input
                        type="number"
                        step="any"
                        min={0}
                        max={100}
                        value={discountPctStr}
                        onChange={(e) => {
                          const s = e.target.value
                          setDiscountPctStr(s)
                          const val = parseFloat(s)
                          setDiscountPercent(Number.isFinite(val) ? Math.max(0, Math.min(100, val)) : 0)
                        }}
                        onBlur={() => setDiscountPctStr(discountPercent ? String(discountPercent) : '')}
                        className="w-16 text-right [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                        placeholder="0"
                      />
                      <span className="text-xs text-[hsl(var(--muted-foreground))] w-16 text-right">
                        -{formatCurrency(discount)}
                      </span>
                    </div>
                  )}
                </div>
              </div>
              {/* Service charge (editable when the shop allows per-bill override) */}
              {shopSettings?.enableServiceCharge &&
                shopSettings?.allowServiceChargeOverride &&
                !(orderType === 'DELIVERY' && shopSettings?.removeServiceChargeOnDelivery) && (
                <div className="flex items-center justify-between">
                  <span className="text-sm">Service Charge (Rs)</span>
                  <Input
                    type="number"
                    step="1"
                    min={0}
                    value={Math.round(serviceChargeOverride ?? serviceChargeForDisplay).toString()}
                    onChange={(e) => setServiceChargeOverride(Math.max(0, parseInt(e.target.value) || 0))}
                    className="w-24 text-right [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  />
                </div>
              )}
              {/* Delivery charge (editable per order) */}
              {shopSettings?.enableDeliveryCharge && orderType === 'DELIVERY' && (
                <div className="flex items-center justify-between">
                  <span className="text-sm">Delivery (Rs)</span>
                  <Input
                    type="number"
                    step="1"
                    min={0}
                    value={Math.round(deliveryChargeAmount ?? deliveryChargeForDisplay).toString()}
                    onChange={(e) => setDeliveryChargeAmount(Math.max(0, parseInt(e.target.value) || 0))}
                    className="w-24 text-right [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  />
                </div>
              )}
              <div className="flex justify-between">
                <span>{t('total')}:</span>
                <span>{formatCurrency(baseTotal)}</span>
              </div>
              {serviceChargeForDisplay > 0 && (
                <div className="flex justify-between text-sm text-[hsl(var(--muted-foreground))]">
                  <span>Service Charge:</span>
                  <span>{formatCurrency(serviceChargeForDisplay)}</span>
                </div>
              )}
              {deliveryChargeForDisplay > 0 && (
                <div className="flex justify-between text-sm text-[hsl(var(--muted-foreground))]">
                  <span>Delivery:</span>
                  <span>{formatCurrency(deliveryChargeForDisplay)}</span>
                </div>
              )}
              {effectiveCardFeePercentForDisplay > 0 && (
                <div className="flex justify-between text-sm text-[hsl(var(--muted-foreground))]">
                  <span>Card Charges ({formatNumber(effectiveCardFeePercentForDisplay)}%):</span>
                  <span>{formatCurrency(cardFeeForDisplay)}</span>
                </div>
              )}
              <div className="flex justify-between font-bold text-lg border-t pt-2">
                <span>{t('total')}:</span>
                <span>{formatCurrency(total)}</span>
              </div>
            </div>

              {/* Secondary actions share a row; the primary "Complete Sale" is full-width below so
                  its label never gets squeezed/wrapped on small or tablet screens. */}
              <div className="space-y-2">
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="flex-1 h-12 text-base sm:text-lg font-semibold whitespace-nowrap"
                    onClick={handleClearCart}
                  >
                    Clear Cart <kbd className="ml-1 hidden sm:inline font-mono text-[10px] opacity-60">Alt+C</kbd>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="flex-1 h-12 text-base sm:text-lg font-semibold whitespace-nowrap bg-yellow-400 hover:bg-yellow-500 text-black border-yellow-500"
                    onClick={handleHoldSale}
                  >
                    Hold Sale <kbd className="ml-1 hidden sm:inline font-mono text-[10px] opacity-60">Alt+H</kbd>
                  </Button>
                </div>
                <Button onClick={handleCompleteSale} className="w-full h-12 text-lg font-semibold whitespace-nowrap">
                  {isEditMode ? 'Save changes' : <>{t('complete_sale')} <kbd className="ml-1 hidden sm:inline font-mono text-[10px] opacity-70">Alt+P</kbd></>}
                </Button>
              </div>
          </div>
        )}
      </div>

      {/* Edit Item Modal */}
      {editingItem && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-[hsl(var(--card))] rounded-lg p-6 w-full max-w-sm border border-[hsl(var(--border))]">
            <h2 className="text-xl font-bold mb-4">{t('edit')} {t('item')}</h2>
            <div className="mb-4 font-medium">{editingItem.product.name}</div>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">{t('qty')}</label>
                <Input
                  type="number"
                  value={editForm.quantity}
                  onChange={(e) => setEditForm({ ...editForm, quantity: parseFloat(e.target.value) || 0 })}
                  className="w-full"
                  step="0.001"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">{t('price')}</label>
                <Input
                  type="number"
                  value={editForm.price}
                  onChange={(e) => setEditForm({ ...editForm, price: parseFloat(e.target.value) || 0 })}
                  className="w-full"
                  step="0.01"
                />
              </div>

              {canManageProducts && (
                <label
                  className={`flex items-start gap-2 rounded-md border border-[hsl(var(--border))] p-2.5 ${
                    canSaveProductPrice ? 'cursor-pointer' : 'opacity-70'
                  }`}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[hsl(var(--primary))]"
                    checked={savePriceToProduct && canSaveProductPrice}
                    disabled={!canSaveProductPrice}
                    onChange={(e) => setSavePriceToProduct(e.target.checked)}
                  />
                  <span className="text-sm leading-snug">
                    <span className="font-medium">Also update saved {editPriceTarget.label} price</span>
                    <span className="block text-xs text-[hsl(var(--muted-foreground))]">
                      {!isOnline
                        ? 'Needs internet. The price still applies to this sale.'
                        : editForm.price > 0 && editForm.price === editSavedPrice
                        ? 'Already the saved price.'
                        : editSavedPrice == null
                        ? 'No saved rate yet. Ticking this sets one for future sales.'
                        : `Future sales use it instead of ${formatCurrency(editSavedPrice)}.`}
                    </span>
                  </span>
                </label>
              )}

              <div className="flex gap-2 pt-4">
                <Button
                  variant="outline"
                  onClick={() => setEditingItem(null)}
                  className="flex-1"
                  disabled={savingProductPrice}
                >
                  {t('cancel')}
                </Button>
                <Button
                  onClick={saveEditedItem}
                  className="flex-1"
                  disabled={savingProductPrice}
                >
                  {savingProductPrice ? 'Saving...' : t('save')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Payment Modal */}
      {showPaymentModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div
            ref={paymentModalRef}
            tabIndex={-1}
            onKeyDown={handlePaymentKeyDown}
            className="bg-[hsl(var(--card))] rounded-lg p-6 w-full max-w-md border border-[hsl(var(--border))] outline-none"
          >
            <h2 className="text-xl font-bold mb-4">{isEditMode ? `Save changes to #${editInvoiceNumber || ''}` : t('complete_sale')}</h2>

            {error && (
              <div className="mb-4 p-3 bg-red-100 text-red-700 rounded">
                {error}
              </div>
            )}

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">
                  {t('payment_status')} <span className="text-red-500">*</span>
                </label>
                <select
                  value={paymentStatus}
                  onChange={(e) => {
                    setPaymentStatus(e.target.value as 'PAID' | 'UDHAAR')
                    if (e.target.value === 'PAID') {
                      setCustomerId('')
                      setPaidNowStr('')
                    }
                  }}
                  className="input"
                >
                  <option value="PAID">{t('paid')}</option>
                  <option value="UDHAAR">{t('udhaar')}</option>
                </select>
              </div>

              {paymentStatus === 'UDHAAR' && (
                <div>
                  <label className="block text-sm font-medium mb-1">
                    {t('customers')} <span className="text-red-500">*</span>
                  </label>
                  <div className="flex gap-2">
                    <select
                      value={customerId}
                      onChange={(e) => setCustomerId(e.target.value)}
                      required
                      className="input flex-1"
                    >
                      <option value="">Select customer</option>
                      {customers.map((customer) => (
                        <option key={customer.id} value={customer.id}>
                          {customer.name} {customer.phone && `(${customer.phone})`}
                        </option>
                      ))}
                    </select>
                    <Button
                      type="button"
                      variant="outline"
                      className="whitespace-nowrap"
                      onClick={() => {
                        setDupCustomer(null)
                        setNewCustomerForm({ name: '', phone: '', notes: '', openingBalance: '' })
                        setShowNewCustomerModal(true)
                      }}
                    >
                      + {t('add')}
                    </Button>
                  </div>
                  {customerId && !isEditMode && (() => {
                    const bal = Number(customers.find((c) => c.id === customerId)?.balance ?? 0)
                    return (
                      <p
                        className={`mt-1.5 text-sm font-medium ${
                          bal > 0
                            ? 'text-red-600'
                            : bal < 0
                              ? 'text-green-600'
                              : 'text-[hsl(var(--muted-foreground))]'
                        }`}
                      >
                        {bal > 0
                          ? `Owes Rs ${formatNumber(bal)}`
                          : bal < 0
                            ? `Advance Rs ${formatNumber(-bal)}`
                            : 'No balance'}
                      </p>
                    )
                  })()}
                </div>
              )}

              {paymentStatus === 'UDHAAR' && customerId && (
                <div>
                  <label className="block text-sm font-medium mb-1">Paid Now (Rs)</label>
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    value={paidNowStr}
                    onChange={(e) => setPaidNowStr(e.target.value)}
                    placeholder="0 (optional)"
                    className="[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  />
                  {!isEditMode && (() => {
                    const prev = Number(customers.find((c) => c.id === customerId)?.balance ?? 0)
                    const paid = parseFloat(paidNowStr) || 0
                    const newBal = roundToTwo(prev + total - paid)
                    return (
                      <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                        New total balance: Rs {formatNumber(newBal)}
                      </p>
                    )
                  })()}
                </div>
              )}

              {paymentStatus === 'PAID' && (
                <>
                  <div>
                    <label className="block text-sm font-medium mb-1">
                      {t('payment_method')} <span className="text-red-500">*</span>
                    </label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => {
                        const method = e.target.value as 'CASH' | 'CARD' | 'OTHER'
                        setPaymentMethod(method)
                        if (method === 'CARD') {
                          // When switching to CARD, initialize override from shop default if allowed
                          const defaultCardFee = Number(shopSettings?.cardFeePercent ?? 0)
                          setCardFeePercentOverride(defaultCardFee)
                        }
                      }}
                      className="input"
                    >
                      <option value="CASH">{t('cash')}</option>
                      <option value="CARD" disabled={shopSettings === null}>{t('card')}</option>
                      <option value="OTHER">{t('other')}</option>
                    </select>
                    {shopSettings === null && (
                      <p className="mt-1 text-xs text-amber-700">
                        Card unavailable until this device connects once to load shop settings.
                      </p>
                    )}
                  </div>

                  {/* Card fee override (if enabled and payment method is CARD) */}
                  {paymentMethod === 'CARD' && (
                    <div className="mt-2">
                      <label className="block text-sm font-medium mb-1">
                        Card Charges (%)
                      </label>
                      <div className="flex items-center gap-2">
                        <Input
                          type="number"
                          step="0.01"
                          min={0}
                          max={100}
                          value={
                            shopSettings?.allowCardFeeOverride
                              ? (cardFeePercentOverride ?? shopSettings?.cardFeePercent ?? 0)
                              : (shopSettings?.cardFeePercent ?? 0)
                          }
                          onChange={(e) => {
                            if (!shopSettings?.allowCardFeeOverride) return
                            const val = parseFloat(e.target.value)
                            setCardFeePercentOverride(Number.isNaN(val) ? 0 : val)
                          }}
                          disabled={!shopSettings?.allowCardFeeOverride}
                          className="w-24 text-right [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <span className="text-xs text-[hsl(var(--muted-foreground))]">
                          Applied on total after discount
                        </span>
                      </div>
                    </div>
                  )}

                  {paymentMethod === 'CASH' && (
                    <div>
                      <label className="block text-sm font-medium mb-1">
                        {t('amount_received')} <span className="text-red-500">*</span>
                      </label>
                      <Input
                        ref={amountReceivedRef}
                        type="number"
                        step="0.01"
                        min={total}
                        value={amountReceived}
                        onChange={(e) => setAmountReceived(e.target.value)}
                        onFocus={(e) => e.target.select()}
                        required
                        className="w-full"
                      />
                      {change > 0 && (
                        <div className="mt-1 text-sm text-green-600">
                          {t('change')}: {formatCurrency(change)}
                        </div>
                      )}
                      {change < 0 && (
                        <div className="mt-1 text-sm text-red-600">
                          Amount insufficient
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              <div className="pt-2 border-t border-[hsl(var(--border))]">
                <div className="flex justify-between font-bold text-lg mb-4">
                  <span>{t('total')}:</span>
                  <span>{formatCurrency(total)}</span>
                </div>

                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setShowPaymentModal(false)
                      setError('')
                    }}
                    className="flex-1"
                  >
                    {t('cancel')}
                  </Button>
                  <Button
                    onClick={submitSale}
                    disabled={
                      submitting ||
                      (paymentStatus === 'PAID' && paymentMethod === 'CASH' && change < 0) ||
                      (paymentStatus === 'UDHAAR' && !customerId)
                    }
                    className="flex-1"
                  >
                    {submitting ? t('processing') : isEditMode ? 'Save changes' : t('confirm')}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Keyboard Shortcuts cheatsheet */}
      <Modal open={showShortcutsModal} onClose={() => setShowShortcutsModal(false)} title="Keyboard shortcuts" size="md">
        <p className="mb-3 text-sm text-[hsl(var(--muted-foreground))]">
          Run a whole sale without the mouse. The scan box stays focused, so just scan or type.
        </p>
        <div className="space-y-1.5">
          {POS_SHORTCUTS.map((s) => (
            <div key={s.keys} className="flex items-center justify-between gap-4 text-sm border-b border-[hsl(var(--border))] last:border-b-0 py-1">
              <span className="text-[hsl(var(--muted-foreground))]">{s.action}</span>
              <kbd className="shrink-0 rounded border border-[hsl(var(--border))] bg-[hsl(var(--muted))] px-2 py-0.5 font-mono text-xs">{s.keys}</kbd>
            </div>
          ))}
        </div>
      </Modal>

      {/* Receipt Modal */}
      {showReceiptModal && receiptInvoice && (
        <ReceiptModal
          isOpen={showReceiptModal}
          onClose={closeReceiptModal}
          invoice={receiptInvoice}
          printElementId="pos-print-receipt"
          autoPrint={Boolean(shopSettings?.autoPrint)}
        />
      )}

      {/* Quick Add Quantity Modal */}
      {quickAddProduct && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-[hsl(var(--card))] rounded-lg p-6 w-full max-w-sm border border-[hsl(var(--border))]">
            <h2 className="text-xl font-bold mb-4">Add {quickAddProduct.name}</h2>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-2">
                  Quantity <span className="text-red-500">*</span>
                </label>
                <Input
                  type="number"
                  min="1"
                  value={quickAddQuantity}
                  onChange={(e) => setQuickAddQuantity(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      setQuickAddProduct(null)
                      setQuickAddQuantity('1')
                      return
                    }
                    const levels = quickAddProduct.packagingLevels
                    if (levels && levels.length > 0) {
                      // Arrow keys move the highlight (0 = loose, 1..n = levels); Enter picks it.
                      const count = levels.length + 1
                      if (e.key === 'ArrowDown') {
                        e.preventDefault()
                        setQuickAddLevelIdx((i) => Math.min(count - 1, i + 1))
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault()
                        setQuickAddLevelIdx((i) => Math.max(0, i - 1))
                      } else if (e.key === 'Enter') {
                        e.preventDefault()
                        handleQuickAddLevel(quickAddLevelIdx === 0 ? null : levels[quickAddLevelIdx - 1])
                      }
                    } else if (e.key === 'Enter') {
                      e.preventDefault()
                      handleQuickAdd(false)
                    }
                  }}
                  className="w-full text-lg"
                  autoFocus
                />
                <p className="text-xs text-[hsl(var(--muted-foreground))] mt-1">
                  {quickAddProduct.unit}: {formatCurrency(quickAddProduct.price)}
                  {quickAddProduct.cartonSize && quickAddProduct.cartonSize > 0 && !(quickAddProduct.packagingLevels && quickAddProduct.packagingLevels.length > 0) && (
                    <>
                      {' · '}Carton: {formatCurrency(quickAddProduct.cartonPrice != null ? quickAddProduct.cartonPrice : quickAddProduct.price * quickAddProduct.cartonSize)} ({quickAddProduct.cartonSize} {quickAddProduct.unit})
                    </>
                  )}
                </p>
              </div>
              {quickAddProduct.packagingLevels && quickAddProduct.packagingLevels.length > 0 ? (
                // Pick a packaging level (or the base unit). Levels are ordered largest-pack last.
                <div className="space-y-2">
                  <p className="text-xs text-[hsl(var(--muted-foreground))]">Use ↑ / ↓ to choose a pack, Enter to add.</p>
                  <button
                    type="button"
                    onClick={() => handleQuickAddLevel(null)}
                    onMouseEnter={() => setQuickAddLevelIdx(0)}
                    className={`w-full flex items-center justify-between px-4 py-3 rounded-lg border transition-colors ${quickAddLevelIdx === 0 ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-200' : 'border-[hsl(var(--border))] hover:bg-[hsl(var(--muted))]'}`}
                  >
                    <span className="font-medium">{quickAddProduct.unit} (loose)</span>
                    <span className="text-sm text-[hsl(var(--muted-foreground))]">{formatCurrency(quickAddProduct.price)}</span>
                  </button>
                  {quickAddProduct.packagingLevels.map((lvl, idx) => {
                    const price = lvl.price != null ? lvl.price : quickAddProduct.price * lvl.factorToBase
                    const active = quickAddLevelIdx === idx + 1
                    return (
                      <button
                        key={lvl.name}
                        type="button"
                        onClick={() => handleQuickAddLevel(lvl)}
                        onMouseEnter={() => setQuickAddLevelIdx(idx + 1)}
                        className={`w-full flex items-center justify-between px-4 py-3 rounded-lg border transition-colors ${active ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-200' : 'border-[hsl(var(--border))] hover:bg-[hsl(var(--muted))]'}`}
                      >
                        <span className="font-medium">{lvl.name} <span className="text-xs text-[hsl(var(--muted-foreground))]">({formatNumber(lvl.factorToBase)} {quickAddProduct.unit})</span></span>
                        <span className="text-sm text-[hsl(var(--muted-foreground))]">{formatCurrency(price)}</span>
                      </button>
                    )
                  })}
                  <Button
                    variant="outline"
                    className="w-full"
                    onClick={() => { setQuickAddProduct(null); setQuickAddQuantity('1') }}
                  >
                    Cancel
                  </Button>
                </div>
              ) : quickAddProduct.cartonSize && quickAddProduct.cartonSize > 0 ? (
                <div className="space-y-2">
                  <div className="flex gap-2">
                    <Button className="flex-1" onClick={() => handleQuickAdd(false)}>
                      Add Pieces
                    </Button>
                    <Button variant="primary" className="flex-1" onClick={() => handleQuickAdd(true)}>
                      Add Cartons
                    </Button>
                  </div>
                  <Button
                    variant="outline"
                    className="w-full"
                    onClick={() => {
                      setQuickAddProduct(null)
                      setQuickAddQuantity('1')
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    className="flex-1"
                    onClick={() => {
                      setQuickAddProduct(null)
                      setQuickAddQuantity('1')
                    }}
                  >
                    Cancel
                  </Button>
                  <Button className="flex-1" onClick={() => handleQuickAdd(false)}>
                    Add to Cart
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Held Sales Modal */}
      {showHeldSalesModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-[hsl(var(--card))] rounded-lg p-6 w-full max-w-md border border-[hsl(var(--border))] max-h-[80vh] overflow-y-auto">
            <h2 className="text-xl font-bold mb-4">Held Sales</h2>
            {heldSales.length === 0 ? (
              <div className="text-sm text-[hsl(var(--muted-foreground))] mb-4">
                No held sales.
              </div>
            ) : (
              <div className="space-y-3 mb-4">
                {heldSales
                  .slice()
                  .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
                  .map((held) => (
                    <div
                      key={held.id}
                      className="border border-[hsl(var(--border))] rounded-md p-3 flex items-center justify-between gap-3"
                    >
                      <div className="flex-1 min-w-0">
                        <div className="font-medium truncate">{held.note}</div>
                        <div className="text-xs text-[hsl(var(--muted-foreground))]">
                          {new Date(held.createdAt).toLocaleString()}
                          {' • '}
                          {held.cart.length} items
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          className="px-3 py-1 flex items-center gap-1 bg-blue-600 hover:bg-blue-700 text-white rounded-md"
                          onClick={() => resumeHeldSale(held)}
                        >
                          <Edit3 className="w-4 h-4" />
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="px-3 py-1 flex items-center gap-1 text-red-600 border-red-300 hover:bg-red-50 rounded-md"
                          onClick={() => removeHeldSale(held.id)}
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    </div>
                  ))}
              </div>
            )}
            <div className="flex justify-end">
              <Button variant="outline" onClick={() => setShowHeldSalesModal(false)}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Hold Sale Note Modal */}
      {showHoldNoteModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-[hsl(var(--card))] rounded-lg p-6 w-full max-w-sm border border-[hsl(var(--border))]">
            <h2 className="text-xl font-bold mb-4">Hold Sale</h2>
            <div className="space-y-3 mb-4">
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                Add a short note to identify this held sale (optional). If left blank, it will be named automatically.
              </p>
              <Input
                placeholder="e.g. Customer in aisle 3"
                value={holdNoteDraft}
                onChange={(e) => setHoldNoteDraft(e.target.value)}
                autoFocus
              />
            </div>
            <div className="flex gap-2 justify-end">
              <Button
                variant="outline"
                onClick={() => {
                  setShowHoldNoteModal(false)
                  setHoldNoteDraft('')
                }}
              >
                Cancel
              </Button>
              <Button
                className="bg-yellow-400 hover:bg-yellow-500 text-black"
                onClick={confirmHoldSale}
              >
                Hold
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Add Customer Modal (POS) */}
      {showNewCustomerModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-[hsl(var(--card))] rounded-lg p-6 w-full max-w-sm border border-[hsl(var(--border))]">
            <h2 className="text-xl font-bold mb-4">{t('add')} {t('customers')}</h2>
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                if (!validatePhone(newCustomerForm.phone.trim(), 'PK')) {
                  show({
                    title: 'Invalid mobile number',
                    message: 'Enter a valid Pakistani mobile number (e.g. 03001234567).',
                    variant: 'destructive',
                  })
                  return
                }
                setCreatingCustomer(true)
                try {
                  // Offline: save locally with a device-generated id. It syncs to the server
                  // later; udhaar sales made meanwhile reference this id and the server
                  // resolves it via clientId.
                  if (!isOnline) {
                    const localId = cuid()
                    const name = newCustomerForm.name.trim()
                    const phone = newCustomerForm.phone.trim() || null
                    await addLocalCustomer({
                      id: localId,
                      shopId: user!.currentShopId!,
                      name,
                      phone,
                      notes: newCustomerForm.notes.trim() || null,
                    })
                    setCustomers((prev) => [...prev, { id: localId, name, phone, balance: 0 }])
                    setCustomerId(localId)
                    setShowNewCustomerModal(false)
                    setNewCustomerForm({ name: '', phone: '', notes: '', openingBalance: '' })
                    return
                  }
                  const res = await fetch('/api/customers', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(newCustomerForm),
                  })
                  const data = await res.json()
                  if (res.status === 409 && data.existing) {
                    // Duplicate mobile: offer the existing customer instead.
                    setDupCustomer(data.existing)
                    setCustomers((prev) =>
                      prev.some((c) => c.id === data.existing.id)
                        ? prev
                        : [...prev, { id: data.existing.id, name: data.existing.name, phone: data.existing.phone, balance: 0 }]
                    )
                    return
                  }
                  if (!res.ok) {
                    throw new Error(data.error || 'Failed to create customer')
                  }
                  const created = data.customer as { id: string; name: string; phone: string | null; balance?: number }
                  // Update local customers list and select new customer
                  setCustomers((prev) => [
                    ...prev,
                    { id: created.id, name: created.name, phone: created.phone, balance: Number(created.balance || 0) },
                  ])
                  setCustomerId(created.id)
                  setShowNewCustomerModal(false)
                  setNewCustomerForm({ name: '', phone: '', notes: '', openingBalance: '' })
                } catch (err: any) {
                  show({
                    title: 'Error',
                    message: err.message || 'Failed to create customer',
                    variant: 'destructive',
                  })
                } finally {
                  setCreatingCustomer(false)
                }
              }}
            >
              <div className="space-y-3 mb-4">
                <div>
                  <label className="block text-sm font-medium mb-1">
                    {t('name')} <span className="text-red-500">*</span>
                  </label>
                  <Input
                    value={newCustomerForm.name}
                    onChange={(e) => setNewCustomerForm({ ...newCustomerForm, name: e.target.value })}
                    required
                    autoFocus
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">
                    {t('phone')} <span className="text-red-500">*</span>
                  </label>
                  <Input
                    type="tel"
                    value={newCustomerForm.phone}
                    onChange={(e) => {
                      setDupCustomer(null)
                      setNewCustomerForm({ ...newCustomerForm, phone: e.target.value })
                    }}
                    placeholder="e.g. 03001234567"
                    required
                  />
                </div>
                {dupCustomer && (
                  <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
                    <p className="mb-2 text-amber-800">
                      A customer with this mobile already exists:{' '}
                      <span className="font-medium">{dupCustomer.name}</span>
                    </p>
                    <Button
                      type="button"
                      className="h-8"
                      onClick={() => {
                        setCustomerId(dupCustomer.id)
                        setShowNewCustomerModal(false)
                        setDupCustomer(null)
                        setNewCustomerForm({ name: '', phone: '', notes: '', openingBalance: '' })
                      }}
                    >
                      Use this customer
                    </Button>
                  </div>
                )}
                <div>
                  <label className="block text-sm font-medium mb-1">Notes</label>
                  <Input
                    value={newCustomerForm.notes}
                    onChange={(e) => setNewCustomerForm({ ...newCustomerForm, notes: e.target.value })}
                    placeholder="Optional (e.g. shop name, reference)"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Opening Balance</label>
                  <Input
                    type="number"
                    step="0.01"
                    value={newCustomerForm.openingBalance}
                    onChange={(e) =>
                      setNewCustomerForm({ ...newCustomerForm, openingBalance: e.target.value })
                    }
                    placeholder={isOnline ? '0.00' : 'Available when online'}
                    disabled={!isOnline}
                  />
                </div>
              </div>
              <div className="flex gap-2 justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setShowNewCustomerModal(false)
                    setDupCustomer(null)
                    setNewCustomerForm({ name: '', phone: '', notes: '', openingBalance: '' })
                  }}
                  disabled={creatingCustomer}
                >
                  {t('cancel')}
                </Button>
                <Button type="submit" disabled={creatingCustomer}>
                  {creatingCustomer ? t('processing') : t('save')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Add Product (from unfound barcode) - Store Manager only */}
      {showQuickAddProductModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-[hsl(var(--card))] rounded-lg p-6 w-full max-w-sm border border-[hsl(var(--border))]">
            <h2 className="text-xl font-bold mb-4">Add product</h2>
            <form onSubmit={handleQuickAddProductSubmit} className="space-y-3">
              <div>
                <label className="block text-sm font-medium mb-1">Name <span className="text-red-500">*</span></label>
                <Input
                  value={quickAddProductForm.name}
                  onChange={(e) => setQuickAddProductForm({ ...quickAddProductForm, name: e.target.value })}
                  placeholder="Product name (saved in CAPS)"
                  required
                  autoFocus
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Barcode</label>
                <Input
                  value={quickAddProductForm.barcode}
                  onChange={(e) => setQuickAddProductForm({ ...quickAddProductForm, barcode: e.target.value })}
                  placeholder="Optional"
                />
              </div>
              <div className="flex gap-2">
                <div className="flex-1">
                  <label className="block text-sm font-medium mb-1">Price <span className="text-red-500">*</span></label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    value={quickAddProductForm.price}
                    onChange={(e) => setQuickAddProductForm({ ...quickAddProductForm, price: e.target.value })}
                    placeholder="0.00"
                    required
                  />
                </div>
                <div className="w-28">
                  <label className="block text-sm font-medium mb-1">Unit</label>
                  <Select
                    value={quickAddProductForm.unit}
                    onChange={(e) =>
                      setQuickAddProductForm({ ...quickAddProductForm, unit: e.target.value })
                    }
                  >
                    <option value="pcs">pcs</option>
                    <option value="kg">kg</option>
                    <option value="g">g</option>
                    <option value="L">L</option>
                    <option value="mL">mL</option>
                    <option value="pack">pack</option>
                    <option value="box">box</option>
                    <option value="dozen">dozen</option>
                  </Select>
                </div>
              </div>
              <div className="flex gap-2 justify-end pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setShowQuickAddProductModal(false)
                    setQuickAddProductForm({ name: '', barcode: '', price: '', unit: 'pcs' })
                  }}
                  disabled={creatingProduct}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={creatingProduct}>
                  {creatingProduct ? 'Adding…' : 'Add & put in cart'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}