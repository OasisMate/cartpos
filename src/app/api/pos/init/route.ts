import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth'
import { getProductsForPOS, getGridProductOrder } from '@/lib/domain/products'

/** Must stay in step with POS_GRID_LIMIT on the POS page. */
const POS_GRID_SIZE = 60
import { getShopStock } from '@/lib/domain/purchases'
import { prisma } from '@/lib/db/prisma'
import { canMakeSales, hasShopAccess, UnauthorizedResponse, ForbiddenResponse } from '@/lib/permissions'

// GET: Combined POS initialization endpoint
// Returns products, stock, settings, and customers in one call
export async function GET(request: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user) {
      return UnauthorizedResponse()
    }

    if (!user.currentShopId) {
      return NextResponse.json(
        { error: 'No shop selected' },
        { status: 400 }
      )
    }

    // Check permission - both STORE_MANAGER and CASHIER can access POS
    if (!canMakeSales(user, user.currentShopId)) {
      return ForbiddenResponse('You do not have permission to access POS')
    }

    // Fetch all data in parallel for maximum performance
    const [products, topProductIds, stock, settings, customers, ledgerSums] = await Promise.all([
      // Products
      getProductsForPOS(user.currentShopId),

      // Grid order: what this shop actually sells, busiest first.
      getGridProductOrder(user.currentShopId, POS_GRID_SIZE),
      
      // Stock (optimized batch query)
      getShopStock(user.currentShopId),
      
      // Settings (with default fallback)
      prisma.shopSettings.findUnique({
        where: { shopId: user.currentShopId },
      }).then((s: any) => s || {
          shopId: user.currentShopId,
          requireCostPriceForStockItems: false,
          requireBarcodeForProducts: false,
          allowCustomUnits: true,
          allowNegativeStock: true,
          languageMode: 'EN_BILINGUAL' as const,
          printerName: null,
          autoPrint: false,
          logoUrl: null,
          receiptHeaderDisplay: 'NAME_ONLY' as const,
          cardFeePercent: 0,
          allowCardFeeOverride: false,
        }),
      
      // Customers (limit to 1000 for POS)
      prisma.customer.findMany({
        where: { shopId: user.currentShopId },
        orderBy: { name: 'asc' },
        take: 1000,
        select: {
          id: true,
          name: true,
          phone: true,
          notes: true,
        },
      }),

      // Ledger sums per customer+direction, folded into a balance below
      prisma.customerLedger.groupBy({
        by: ['customerId', 'direction'],
        where: { shopId: user.currentShopId },
        _sum: { amount: true },
      }),
    ])

    // Convert stock array to map for easier lookup
    const stockMap: Record<string, number> = {}
    stock.forEach(item => {
      stockMap[item.productId] = item.stock
    })

    // Balance = DEBIT - CREDIT; positive means the customer owes the shop.
    const balanceMap: Record<string, number> = {}
    ledgerSums.forEach((row) => {
      const amt = Number(row._sum.amount || 0)
      balanceMap[row.customerId] =
        (balanceMap[row.customerId] || 0) + (row.direction === 'DEBIT' ? amt : -amt)
    })
    const customersWithBalance = customers.map((c) => ({
      ...c,
      balance: balanceMap[c.id] || 0,
    }))

    return NextResponse.json({
      products,
      topProductIds,
      stock: stockMap,
      settings: {
        allowNegativeStock: settings.allowNegativeStock,
        logoUrl: settings.logoUrl,
        receiptHeaderDisplay: settings.receiptHeaderDisplay,
        invoicePaper: settings.invoicePaper,
        cardFeePercent: settings.cardFeePercent,
        allowCardFeeOverride: settings.allowCardFeeOverride,
        autoPrint: Boolean(settings.autoPrint),
        // Business-type flags that affect checkout (service/delivery charges, unit splitting).
        enableServiceCharge: Boolean(settings.enableServiceCharge),
        serviceChargePercent: Number(settings.serviceChargePercent || 0),
        allowServiceChargeOverride: settings.allowServiceChargeOverride !== false,
        enableDeliveryCharge: Boolean(settings.enableDeliveryCharge),
        deliveryChargeMode: settings.deliveryChargeMode === 'PERCENT' ? 'PERCENT' : 'FIXED',
        deliveryChargeDefault: Number(settings.deliveryChargeDefault || 0),
        deliveryChargePercent: Number(settings.deliveryChargePercent || 0),
        removeServiceChargeOnDelivery: settings.removeServiceChargeOnDelivery !== false,
        enableUnitSplitting: Boolean(settings.enableUnitSplitting),
        enableTradePricing: settings.enableTradePricing !== false,
        requireOpenDrawer: Boolean(settings.requireOpenDrawer),
      },
      customers: customersWithBalance,
    })
  } catch (error: any) {
    console.error('POS init error:', error)
    return NextResponse.json(
      { error: error.message || 'Failed to initialize POS' },
      { status: 500 }
    )
  }
}

