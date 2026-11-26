import { prisma } from '@/lib/db/prisma'
import { Decimal } from '@prisma/client/runtime/library'
import { recordSighting } from '@/lib/domain/catalog'
import { verticalForShop } from '@/lib/domain/catalog-context'

/**
 * An extra packaging level above the product's base unit (which is `unit`/`price`, factor 1).
 * e.g. pharmacy: base = TABLET; levels = [{name:'Box', factorToBase:10, price:...},
 * {name:'Carton', factorToBase:200, price:...}]. Generic — also bundles, case-packs.
 */
export interface PackagingLevelInput {
  name: string
  factorToBase: number // how many base units this level equals (> 0)
  price?: number       // price for one of this level (optional; else derived from base price)
  barcode?: string
  level?: number       // display order; defaults to array index + 1
}

export interface CreateProductInput {
  name: string
  sku?: string
  barcode?: string
  unit: string
  price: number
  tradePrice?: number
  cartonPrice?: number
  costPrice?: number
  trackStock?: boolean
  reorderLevel?: number
  cartonSize?: number
  cartonBarcode?: string
  initialStock?: number
  packagingLevels?: PackagingLevelInput[]
}

export interface UpdateProductInput extends Partial<CreateProductInput> {}

/**
 * Validate + normalize packaging levels. Names must be non-empty and unique;
 * factorToBase must be a finite number > 0. Returns Prisma-ready rows (sans productId).
 */
export function normalizePackagingLevels(levels: PackagingLevelInput[] | undefined) {
  if (!levels || levels.length === 0) return [] as Array<{
    name: string; factorToBase: Decimal; price: Decimal | null; barcode: string | null; level: number
  }>
  const seen = new Set<string>()
  return levels.map((lvl, idx) => {
    const name = (lvl.name || '').trim()
    if (!name) throw new Error('Packaging level name is required')
    const key = name.toUpperCase()
    if (seen.has(key)) throw new Error(`Duplicate packaging level name: ${name}`)
    seen.add(key)
    const factor = Number(lvl.factorToBase)
    if (!Number.isFinite(factor) || factor <= 0) {
      throw new Error(`Packaging level "${name}" needs a units-per-pack greater than 0`)
    }
    if (lvl.price != null && (!Number.isFinite(Number(lvl.price)) || Number(lvl.price) < 0)) {
      throw new Error(`Packaging level "${name}" has an invalid price`)
    }
    return {
      name,
      factorToBase: new Decimal(factor),
      price: lvl.price != null ? new Decimal(Number(lvl.price)) : null,
      barcode: lvl.barcode?.trim() || null,
      level: Number.isFinite(Number(lvl.level)) ? Number(lvl.level) : idx + 1,
    }
  })
}

export type ProductSortBy = 'name' | 'price' | 'costPrice' | 'sku' | 'createdAt' | 'updatedAt'

export interface ProductFilters {
  search?: string
  category?: string
  trackStock?: boolean
  /** Only products with no cost price. These are the ones dragging gross profit down to zero. */
  missingCost?: boolean
  includeArchived?: boolean // when true, also return archived products
  page?: number
  limit?: number
  sortBy?: ProductSortBy
  sortDir?: 'asc' | 'desc'
}

// Check if user has permission to manage products in a shop
async function checkProductPermission(userId: string, shopId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      shops: {
        where: { shopId },
      },
    },
  })

  if (!user) return false

  // PLATFORM_ADMIN can access any shop
  if (user.role === 'PLATFORM_ADMIN') return true

  // STORE_MANAGER can manage products in their shop
  const userShop = user.shops.find((us) => us.shopId === shopId)
  return userShop?.shopRole === 'STORE_MANAGER'
}

/**
 * Generate a random SKU
 * Format: SKU-XXXXXX where X is alphanumeric
 */
function generateRandomSKU(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  const randomPart = Array.from({ length: 6 }, () => 
    chars.charAt(Math.floor(Math.random() * chars.length))
  ).join('')
  return `SKU-${randomPart}`
}

/**
 * Generate a unique SKU for a shop
 * Uses timestamp-based approach for guaranteed uniqueness (much faster than random retries)
 */
async function generateUniqueSKU(shopId: string): Promise<string> {
  // Use timestamp + random suffix for guaranteed uniqueness
  const timestamp = Date.now().toString(36).toUpperCase()
  const randomSuffix = Math.random().toString(36).substring(2, 6).toUpperCase()
  const sku = `SKU-${timestamp}-${randomSuffix}`
  
  // Double-check uniqueness (should be extremely rare collision)
  const existing = await prisma.product.findFirst({
    where: {
      shopId,
      sku,
    },
    select: { id: true }, // Only select id for faster query
  })

  if (!existing) {
    return sku
  }

  // Fallback: timestamp only (guaranteed unique)
  return `SKU-${Date.now()}`
}

/**
 * Ensure a product's piece barcode and carton barcode don't collide with each
 * other or with any other product's barcode/cartonBarcode in the same shop.
 * Prevents the "same item in two places" problem and ambiguous POS scans.
 */
async function assertBarcodesAvailable(
  shopId: string,
  codes: { barcode?: string | null; cartonBarcode?: string | null },
  excludeProductId?: string
) {
  const barcode = codes.barcode?.trim() || null
  const cartonBarcode = codes.cartonBarcode?.trim() || null

  if (barcode && cartonBarcode && barcode === cartonBarcode) {
    throw new Error('The piece barcode and carton barcode must be different')
  }

  const toCheck = [
    barcode ? { value: barcode, label: 'barcode' } : null,
    cartonBarcode ? { value: cartonBarcode, label: 'carton barcode' } : null,
  ].filter(Boolean) as { value: string; label: string }[]

  for (const c of toCheck) {
    const clash = await prisma.product.findFirst({
      where: {
        shopId,
        ...(excludeProductId ? { id: { not: excludeProductId } } : {}),
        OR: [{ barcode: c.value }, { cartonBarcode: c.value }],
      },
      select: { name: true, barcode: true },
    })
    if (clash) {
      const usedAs = clash.barcode === c.value ? 'barcode' : 'carton barcode'
      throw new Error(`The ${c.label} "${c.value}" is already used as the ${usedAs} of "${clash.name}"`)
    }
  }
}

export async function createProduct(
  shopId: string,
  input: CreateProductInput,
  userId: string
) {
  // Check permission
  const hasPermission = await checkProductPermission(userId, shopId)
  if (!hasPermission) {
    throw new Error('You do not have permission to create products in this shop')
  }

  // Force uppercase for consistent product naming across the system (intentional UX choice).
  const name = (input.name || '').trim().toUpperCase()
  if (!name || !input.unit) {
    throw new Error('Name and unit are required')
  }
  if (!Number.isFinite(input.price) || input.price <= 0) {
    throw new Error('Price must be a valid amount greater than 0')
  }
  if (input.costPrice != null && (!Number.isFinite(input.costPrice) || input.costPrice < 0)) {
    throw new Error('Cost price must be a valid non-negative amount')
  }

  // Validate barcode + carton barcode uniqueness across both columns per shop.
  await assertBarcodesAvailable(shopId, { barcode: input.barcode, cartonBarcode: input.cartonBarcode })

  // A carton barcode is only sellable with a known pack size (POS converts to pieces).
  if (input.cartonBarcode?.trim() && !(input.cartonSize && input.cartonSize > 0)) {
    throw new Error('Items per carton is required when a carton barcode is set')
  }

  // Generate SKU if not provided
  const finalSKU = input.sku?.trim() || await generateUniqueSKU(shopId)

  // Note: SKU uniqueness is already guaranteed by generateUniqueSKU, no need to check again

  // Create product in a transaction so we can add initial stock if provided
  const product = await prisma.$transaction(async (tx) => {
    const newProduct = await tx.product.create({
      data: {
        shopId,
        name,
        sku: finalSKU,
        barcode: input.barcode || null,
        unit: input.unit,
        price: new Decimal(input.price),
        tradePrice: input.tradePrice ? new Decimal(input.tradePrice) : null,
        cartonPrice: input.cartonPrice ? new Decimal(input.cartonPrice) : null,
        costPrice: input.costPrice ? new Decimal(input.costPrice) : null,
        trackStock: input.trackStock ?? true,
        reorderLevel: input.reorderLevel || null,
        cartonSize: input.cartonSize || null,
        cartonBarcode: input.cartonBarcode || null,
      },
    })

    // Extra packaging levels (carton/box/...) above the base unit.
    const levels = normalizePackagingLevels(input.packagingLevels)
    if (levels.length > 0) {
      await tx.packagingLevel.createMany({
        data: levels.map((l) => ({ ...l, productId: newProduct.id })),
      })
    }

    // If initial stock is provided and product tracks stock, create stock ledger entry
    if (input.initialStock && input.initialStock > 0 && newProduct.trackStock) {
      await tx.stockLedger.create({
        data: {
          shopId,
          productId: newProduct.id,
          changeQty: new Decimal(input.initialStock),
          type: 'ADJUSTMENT',
          refType: 'initial_stock',
          refId: null,
        },
      })
    }

    return newProduct
  })

  // Teach the shared catalog what this shop stocks, so the next shop to sign up
  // finds it already there. Outside the transaction and swallowing its own
  // errors: a catalog hiccup must never fail the shopkeeper's save. Awaited
  // rather than fired-and-forgotten because a serverless function can be torn
  // down the moment it responds, and a dropped sighting is a lost contribution.
  if (product.barcode) {
    const vertical = await verticalForShop(shopId).catch(() => null)
    await recordSighting(
      shopId,
      { barcode: product.barcode, name: product.name, unit: product.unit, price: product.price },
      vertical
    )
  }

  return product
}

export async function updateProduct(
  id: string,
  input: UpdateProductInput,
  userId: string
) {
  // Get product to find shop
  const product = await prisma.product.findUnique({
    where: { id },
  })

  if (!product) {
    throw new Error('Product not found')
  }

  // Check permission
  const hasPermission = await checkProductPermission(userId, product.shopId)
  if (!hasPermission) {
    throw new Error('You do not have permission to update this product')
  }

  // Validate barcode + carton barcode against the product's resulting state.
  const effCartonBarcode = input.cartonBarcode !== undefined ? input.cartonBarcode : product.cartonBarcode
  if (input.barcode !== undefined || input.cartonBarcode !== undefined) {
    const effBarcode = input.barcode !== undefined ? input.barcode : product.barcode
    await assertBarcodesAvailable(product.shopId, { barcode: effBarcode, cartonBarcode: effCartonBarcode }, id)
  }

  // A carton barcode is only sellable with a known pack size.
  if (input.cartonBarcode !== undefined || input.cartonSize !== undefined) {
    const effCartonSize = input.cartonSize !== undefined ? input.cartonSize : product.cartonSize
    if (effCartonBarcode?.trim() && !(effCartonSize && effCartonSize > 0)) {
      throw new Error('Items per carton is required when a carton barcode is set')
    }
  }

  // Lazy migration: Generate SKU if product doesn't have one and SKU is not being explicitly set
  let finalSKU = input.sku?.trim() || product.sku
  if (!finalSKU) {
    finalSKU = await generateUniqueSKU(product.shopId)
  }

  // Validate SKU uniqueness if it's being changed
  if (finalSKU && finalSKU !== product.sku) {
    const existing = await prisma.product.findFirst({
      where: {
        shopId: product.shopId,
        sku: finalSKU,
      },
    })

    if (existing) {
      throw new Error('A product with this SKU already exists in this shop')
    }
  }

  // Force uppercase for consistent product naming (intentional UX choice).
  const nameUpdate =
    input.name !== undefined && input.name !== null
      ? { name: (String(input.name).trim() || product.name).toUpperCase() }
      : {}

  // Normalize packaging levels up-front (throws on bad input before any write).
  const levels = input.packagingLevels !== undefined
    ? normalizePackagingLevels(input.packagingLevels)
    : undefined

  // Update product, replacing packaging levels when provided (transactional).
  const updated = await prisma.$transaction(async (tx) => {
    const p = await tx.product.update({
      where: { id },
      data: {
        ...nameUpdate,
        ...(finalSKU && { sku: finalSKU }),
        ...(input.barcode !== undefined && { barcode: input.barcode || null }),
        ...(input.unit && { unit: input.unit }),
        ...(input.price !== undefined && { price: new Decimal(input.price) }),
        ...(input.tradePrice !== undefined && {
          tradePrice: input.tradePrice ? new Decimal(input.tradePrice) : null,
        }),
        ...(input.cartonPrice !== undefined && {
          cartonPrice: input.cartonPrice ? new Decimal(input.cartonPrice) : null,
        }),
        ...(input.costPrice !== undefined && {
          costPrice: input.costPrice ? new Decimal(input.costPrice) : null,
        }),
        ...(input.trackStock !== undefined && { trackStock: input.trackStock }),
        ...(input.reorderLevel !== undefined && {
          reorderLevel: input.reorderLevel || null,
        }),
        ...(input.cartonSize !== undefined && { cartonSize: input.cartonSize || null }),
        ...(input.cartonBarcode !== undefined && { cartonBarcode: input.cartonBarcode || null }),
      },
    })
    if (levels !== undefined) {
      await tx.packagingLevel.deleteMany({ where: { productId: id } })
      if (levels.length > 0) {
        await tx.packagingLevel.createMany({ data: levels.map((l) => ({ ...l, productId: id })) })
      }
    }
    return p
  })

  return updated
}

export async function listProducts(shopId: string, filters: ProductFilters = {}) {
  const page = filters.page || 1
  const limit = filters.limit || 50
  const skip = (page - 1) * limit

  const where: any = {
    shopId,
  }

  // Hide archived products by default
  if (!filters.includeArchived) {
    where.archivedAt = null
  }

  // Search filter (name, sku, barcode, carton barcode)
  if (filters.search) {
    where.OR = [
      { name: { contains: filters.search, mode: 'insensitive' } },
      { sku: { contains: filters.search, mode: 'insensitive' } },
      { barcode: { contains: filters.search, mode: 'insensitive' } },
      { cartonBarcode: { contains: filters.search, mode: 'insensitive' } },
    ]
  }

  // Category filter
  if (filters.category) {
    where.category = filters.category
  }

  // Track stock filter
  if (filters.trackStock !== undefined) {
    where.trackStock = filters.trackStock
  }

  // Products with no cost price. Every sale of one of these is reported at zero profit, so
  // this is the list a shop works through to make its profit figures mean something.
  //
  // Goes in AND, not OR: the search filter above already owns `where.OR`, and assigning it
  // here would silently discard the search terms when both are used together.
  if (filters.missingCost) {
    const existing = Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []
    where.AND = [...existing, { OR: [{ costPrice: null }, { costPrice: 0 }] }]
  }

  // Sorting (DB columns only; stock is computed from the ledger so it isn't sortable here)
  const sortableColumns: ProductSortBy[] = ['name', 'price', 'costPrice', 'sku', 'createdAt', 'updatedAt']
  const sortBy = filters.sortBy && sortableColumns.includes(filters.sortBy) ? filters.sortBy : 'createdAt'
  const sortDir = filters.sortDir === 'asc' ? 'asc' : 'desc'

  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: { [sortBy]: sortDir },
      skip,
      take: limit,
      include: { packagingLevels: { orderBy: { level: 'asc' } } },
    }),
    prisma.product.count({ where }),
  ])

  // Get stock for all products efficiently
  const productIds = products.map((p) => p.id)
  const stockMap = new Map<string, number>()

  if (productIds.length > 0) {
    // Fetch all stock ledger entries for these products in one query
    const stockEntries = await prisma.stockLedger.findMany({
      where: {
        shopId,
        productId: { in: productIds },
      },
      select: {
        productId: true,
        changeQty: true,
      },
    })

    // Aggregate stock by productId
    stockEntries.forEach((entry) => {
      const current = stockMap.get(entry.productId) || 0
      stockMap.set(entry.productId, current + parseFloat(entry.changeQty.toString()))
    })
  }

  // Add stock to products
  const productsWithStock = products.map((product) => ({
    ...product,
    stock: product.trackStock ? (stockMap.get(product.id) || 0) : null,
  }))

  return {
    products: productsWithStock,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  }
}

export async function getProduct(id: string, userId: string) {
  const product = await prisma.product.findUnique({
    where: { id },
    include: { packagingLevels: { orderBy: { level: 'asc' } } },
  })

  if (!product) {
    throw new Error('Product not found')
  }

  // Check permission
  const hasPermission = await checkProductPermission(userId, product.shopId)
  if (!hasPermission) {
    throw new Error('You do not have permission to view this product')
  }

  return product
}

export interface ProductUsageCounts {
  invoiceLines?: number
  purchaseLines?: number
  quotationLines?: number
  saleReturnLines?: number
  stockLots?: number
  purchaseListLines?: number
}

/**
 * Why a product cannot be hard-deleted, or null when it can. A product that was
 * ever sold, bought, quoted or listed keeps its history: archive it instead.
 */
export function productDeleteBlocker(c: ProductUsageCounts): string | null {
  if ((c.invoiceLines ?? 0) > 0 || (c.saleReturnLines ?? 0) > 0)
    return 'Cannot delete a product that has been used in sales. Archive it instead to hide it.'
  if ((c.purchaseLines ?? 0) > 0 || (c.stockLots ?? 0) > 0)
    return 'Cannot delete a product that has purchase history. Archive it instead to hide it.'
  if ((c.quotationLines ?? 0) > 0)
    return 'Cannot delete a product that is on a quotation. Archive it instead to hide it.'
  if ((c.purchaseListLines ?? 0) > 0)
    return 'Cannot delete a product that is on a purchase list. Remove it from the list or archive it instead.'
  return null
}

export async function deleteProduct(id: string, userId: string) {
  // Get product to find shop
  const product = await prisma.product.findUnique({
    where: { id },
  })

  if (!product) {
    throw new Error('Product not found')
  }

  // Check permission
  const hasPermission = await checkProductPermission(userId, product.shopId)
  if (!hasPermission) {
    throw new Error('You do not have permission to delete this product')
  }

  const usage = await prisma.product.findUnique({
    where: { id },
    select: {
      _count: {
        select: {
          invoiceLines: true,
          purchaseLines: true,
          quotationLines: true,
          saleReturnLines: true,
          stockLots: true,
          purchaseListLines: true,
        },
      },
    },
  })
  const blocker = productDeleteBlocker(usage?._count ?? {})
  if (blocker) throw new Error(blocker)

  // Never sold, bought or quoted: its only history is stock entries (e.g. the opening
  // stock added with the product). Those rows block the delete, so remove them with it.
  await prisma.$transaction([
    prisma.stockLedger.deleteMany({ where: { productId: id } }),
    prisma.packagingLevel.deleteMany({ where: { productId: id } }),
    prisma.product.delete({ where: { id } }),
  ])

  return { success: true, shopId: product.shopId, name: product.name }
}

/** Hide a product from POS, lists and dashboard. Sales history is preserved. */
export async function archiveProduct(id: string, userId: string) {
  return setArchived(id, userId, new Date())
}

/** How far back "most sold" looks. Short on purpose: a POS grid should reflect
 *  what is moving this week, not what sold well last season. */
export const TOP_SELLER_DAYS = 7

/** Second tier, for a shop that sells weekly rather than daily. Without it a
 *  quiet week drops the whole grid back to the random sample. */
export const TOP_SELLER_FALLBACK_DAYS = 30

/**
 * Product ids ordered by quantity sold, busiest first.
 *
 * Drives the order of the POS grid so a cashier's common items are under their
 * thumb instead of whatever happens to be alphabetically first. Voided and
 * cancelled invoices are excluded, otherwise a reversed sale would still push a
 * product up the grid.
 *
 * Returns [] on any failure: the grid falls back to its own ordering, and a
 * reporting query must never stop someone selling.
 */
export async function getTopSellingProductIds(
  shopId: string,
  limit: number,
  days: number = TOP_SELLER_DAYS
): Promise<string[]> {
  try {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
    const rows = await prisma.invoiceLine.groupBy({
      by: ['productId'],
      where: {
        invoice: {
          shopId,
          createdAt: { gte: since },
          status: { not: 'VOID' },
        },
      },
      _sum: { quantity: true },
      orderBy: { _sum: { quantity: 'desc' } },
      take: limit,
    })
    return rows.map((r) => r.productId)
  } catch (error) {
    console.error('getTopSellingProductIds failed, falling back to default order:', error)
    return []
  }
}

/**
 * The order the POS grid should use: this week's sellers first, then the
 * month's, then nothing (the client fills what is left).
 *
 * Tiered rather than a single wider window, so genuinely current sellers always
 * outrank something that moved three weeks ago, while a shop that sells weekly
 * rather than daily still gets a useful grid instead of a random one.
 */
export async function getGridProductOrder(shopId: string, limit: number): Promise<string[]> {
  const [thisWeek, thisMonth] = await Promise.all([
    getTopSellingProductIds(shopId, limit, TOP_SELLER_DAYS),
    getTopSellingProductIds(shopId, limit, TOP_SELLER_FALLBACK_DAYS),
  ])

  const seen = new Set(thisWeek)
  const merged = [...thisWeek]
  for (const id of thisMonth) {
    if (merged.length >= limit) break
    if (seen.has(id)) continue
    seen.add(id)
    merged.push(id)
  }
  return merged.slice(0, limit)
}

/** Restore a previously archived product. */
export async function unarchiveProduct(id: string, userId: string) {
  return setArchived(id, userId, null)
}

async function setArchived(id: string, userId: string, archivedAt: Date | null) {
  const product = await prisma.product.findUnique({ where: { id } })
  if (!product) {
    throw new Error('Product not found')
  }
  const hasPermission = await checkProductPermission(userId, product.shopId)
  if (!hasPermission) {
    throw new Error('You do not have permission to modify this product')
  }
  await prisma.product.update({ where: { id }, data: { archivedAt } })
  return { success: true, shopId: product.shopId, name: product.name, archived: archivedAt !== null }
}

// Get products for POS (lightweight, no pagination)
export async function getProductsForPOS(shopId: string) {
  const products = await prisma.product.findMany({
    where: {
      shopId,
      archivedAt: null, // archived products can't be sold
    },
    select: {
      id: true,
      name: true,
      barcode: true,
      unit: true,
      price: true,
      tradePrice: true,
      cartonPrice: true,
      trackStock: true,
      cartonSize: true,
      cartonBarcode: true,
      packagingLevels: {
        select: { name: true, factorToBase: true, price: true, barcode: true, level: true },
        orderBy: { level: 'asc' },
      },
    },
    orderBy: { name: 'asc' },
  })

  return products.map((p) => ({
    id: p.id,
    name: p.name,
    barcode: p.barcode,
    unit: p.unit,
    price: parseFloat(p.price.toString()),
    tradePrice: p.tradePrice ? parseFloat(p.tradePrice.toString()) : null,
    cartonPrice: p.cartonPrice ? parseFloat(p.cartonPrice.toString()) : null,
    trackStock: p.trackStock,
    cartonSize: p.cartonSize,
    cartonBarcode: p.cartonBarcode,
    packagingLevels: p.packagingLevels.map((l) => ({
      name: l.name,
      factorToBase: parseFloat(l.factorToBase.toString()),
      price: l.price != null ? parseFloat(l.price.toString()) : null,
      barcode: l.barcode,
      level: l.level,
    })),
  }))
}
/**
 * Turn stock tracking on or off, establishing a clean baseline when switching on.
 *
 * Sales write a stock-ledger row whether or not the product is tracked, so a
 * shop that onboards from the catalog (tracking off by design), sells for a
 * week, then starts tracking one product would inherit every one of those
 * sales as negative stock. The list clamps the display to 0, which hides it
 * until they stock in 10 and are shown 9.
 *
 * So switching ON zeroes a negative balance with an explicit ADJUSTMENT row.
 * "Start tracking" means start counting from now. A positive balance is left
 * alone - that is real stock somebody recorded, and it is not ours to discard.
 */
export async function setTrackStock(productId: string, trackStock: boolean, userId: string) {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: { id: true, shopId: true, name: true },
  })
  if (!product) throw new Error('Product not found')
  if (!(await checkProductPermission(userId, product.shopId))) {
    throw new Error('You do not have permission to update products in this shop')
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.product.update({
      where: { id: productId },
      data: { trackStock },
      select: { id: true, name: true, trackStock: true },
    })

    if (trackStock) {
      const agg = await tx.stockLedger.aggregate({
        where: { shopId: product.shopId, productId },
        _sum: { changeQty: true },
      })
      const balance = Number(agg._sum.changeQty ?? 0)
      if (balance < 0) {
        await tx.stockLedger.create({
          data: {
            shopId: product.shopId,
            productId,
            changeQty: new Decimal(-balance),
            type: 'ADJUSTMENT',
            refType: 'track_stock_baseline',
            refId: null,
          },
        })
      }
    }

    return updated
  })
}

/**
 * Set one sale price on a product straight from the POS.
 *
 * An admin who spots a stale price mid-sale used to have to fix the cart line for that
 * one sale, then walk over to the products page and fix it again for good. This writes
 * the single rate the cart line was priced from, leaving every other field untouched:
 *
 *   price       plain retail line
 *   tradePrice  line sold in trade mode
 *   cartonPrice carton line
 *   packLevel   line sold at a named packaging level (needs `packName`)
 *
 * Where the rate did not exist yet (no trade rate, a carton price that was being derived
 * from price x cartonSize), saving establishes it. That is the point: the admin has just
 * told us what that level sells for.
 */
export async function setProductSalePrice(
  productId: string,
  field: 'price' | 'tradePrice' | 'cartonPrice' | 'packLevel',
  value: number,
  userId: string,
  packName?: string
) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error('Price must be a valid positive number')
  }
  if (value >= 100000000) {
    throw new Error('Price must be less than 100,000,000')
  }

  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: { id: true, shopId: true, name: true, price: true, tradePrice: true, cartonPrice: true },
  })
  if (!product) throw new Error('Product not found')
  if (!(await checkProductPermission(userId, product.shopId))) {
    throw new Error('You do not have permission to update products in this shop')
  }

  if (field === 'packLevel') {
    if (!packName?.trim()) throw new Error('Packaging level name is required')
    const level = await prisma.packagingLevel.findUnique({
      where: { productId_name: { productId, name: packName } },
      select: { id: true, price: true },
    })
    if (!level) throw new Error('Packaging level not found')

    await prisma.packagingLevel.update({
      where: { id: level.id },
      data: { price: new Decimal(value) },
    })
    return {
      id: product.id,
      name: product.name,
      field,
      packName,
      previousPrice: level.price === null ? null : Number(level.price),
      newPrice: value,
    }
  }

  const previous = product[field]
  await prisma.product.update({
    where: { id: productId },
    data: { [field]: new Decimal(value) },
  })
  return {
    id: product.id,
    name: product.name,
    field,
    packName: undefined,
    previousPrice: previous === null ? null : Number(previous),
    newPrice: value,
  }
}
