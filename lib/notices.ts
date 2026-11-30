import { prisma } from "@/lib/db"
import { expiryDay } from "@/lib/inventory"
import { formatQty } from "@/lib/money"
import type { TenantContext } from "@/lib/types"
export { APP_VERSION } from "@/lib/version"

export type NoticeKind = "out" | "low" | "expiry"

export type SystemNotice = {
  id: string
  kind: NoticeKind
  title: string
  detail: string
  href: string
}

const DAY = 24 * 60 * 60 * 1000

function startOfDay(date: Date) {
  const value = new Date(date)
  value.setHours(0, 0, 0, 0)
  return value
}

function expiryLabel(expiresAt: Date) {
  const days = Math.round((expiryDay(expiresAt).getTime() - startOfDay(new Date()).getTime()) / DAY)
  if (days < 0) return days === -1 ? "venció hace 1 día" : `venció hace ${-days} días`
  if (days === 0) return "vence hoy"
  if (days === 1) return "vence mañana"
  return `vence en ${days} días`
}

export async function listNotices(ctx: TenantContext): Promise<SystemNotice[]> {
  // Productos por vencer: aviso 30 días antes y otro (nuevo) 15 días antes.
  const horizon = startOfDay(new Date())
  horizon.setDate(horizon.getDate() + 30)
  horizon.setHours(23, 59, 59, 999)
  const lots = await prisma.lot.findMany({
    where: { businessId: ctx.businessId, warehouseId: ctx.warehouseId, quantity: { gt: 0 }, expiresAt: { lte: horizon } },
    include: { product: { select: { name: true, baseUnit: { select: { symbol: true } } } } },
    orderBy: { expiresAt: "asc" },
  })
  // Stock total de cada producto: para decir «de N en stock» cuando solo vence una parte.
  const totals = new Map(
    (
      await prisma.stockBalance.findMany({
        where: { businessId: ctx.businessId, warehouseId: ctx.warehouseId, productId: { in: [...new Set(lots.map((lot) => lot.productId))] } },
        select: { productId: true, quantity: true },
      })
    ).map((row) => [row.productId, row.quantity]),
  )
  const expiryNotices: SystemNotice[] = []
  for (const lot of lots) {
    if (!lot.expiresAt) continue
    const total = totals.get(lot.productId) ?? 0
    const part = total > lot.quantity ? ` (de ${formatQty(total)} en stock)` : ""
    const days = Math.round((expiryDay(lot.expiresAt).getTime() - startOfDay(new Date()).getTime()) / DAY)
    const stage = days <= 15 ? "15" : "30"
    expiryNotices.push({
      id: `exp${stage}-${lot.id}`,
      kind: "expiry",
      title: lot.product.name,
      detail: `${formatQty(lot.quantity)} ${lot.product.baseUnit.symbol} ${expiryLabel(lot.expiresAt)}${part}${stage === "15" ? " · ¡urgente!" : ""}`,
      href: "/inventario/alertas",
    })
  }
  const [products, balances] = await Promise.all([
    prisma.product.findMany({
      where: { businessId: ctx.businessId, isActive: true, variants: { none: { isActive: true } } },
      select: { id: true, name: true, minStock: true, baseUnit: { select: { symbol: true } } },
      orderBy: { name: "asc" },
    }),
    prisma.stockBalance.findMany({
      where: { businessId: ctx.businessId, warehouseId: ctx.warehouseId },
      select: { productId: true, quantity: true },
    }),
  ])
  const stock = new Map(balances.map((row) => [row.productId, row.quantity]))
  const notices: SystemNotice[] = [...expiryNotices]
  for (const product of products) {
    const quantity = stock.get(product.id) ?? 0
    const low = quantity <= 0 || (product.minStock > 0 && quantity <= product.minStock)
    if (!low) continue
    const amount = `${formatQty(quantity)} ${product.baseUnit.symbol}`
    notices.push({
      id: `stock-${product.id}`,
      kind: quantity <= 0 ? "out" : "low",
      title: product.name,
      detail: quantity <= 0 ? `Agotado · ${amount}` : `Stock bajo · ${amount} · mínimo ${formatQty(product.minStock)}`,
      href: "/inventario/alertas",
    })
  }
  return notices
}
