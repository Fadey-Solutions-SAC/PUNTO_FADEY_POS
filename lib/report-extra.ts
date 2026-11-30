import { prisma } from "@/lib/db"
import { D, QTY_SCALE, formatMoney, formatQty } from "@/lib/money"
import type { ReportRange, SalesFilter } from "@/lib/reports"
import { assertCan } from "@/lib/roles"
import type { TenantContext } from "@/lib/types"

/** Mismo formato que el resto de informes (pantalla y Excel). */
export type ExtraReport = {
  description: string
  chartTitle: string
  chartKind: "time" | "rank"
  chartMoney: boolean
  kpis: { label: string; value: string; tone: "teal" | "indigo" | "emerald" | "red" | "amber" | "violet" | "sky" | "rose" | "slate" }[]
  columns: string[]
  numeric: number[]
  rows: string[][]
  footer?: string[]
  chart: { label: string; value: number; text: string }[]
  empty: string
}

const WEEKDAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"]

const shortDate = (date: Date) => date.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric" })

function pct(part: number, total: number) {
  return total ? `${((part / total) * 100).toFixed(1)} %` : "0 %"
}

function lineCost(costPrice: number, baseQuantity: number) {
  return D(costPrice).mul(baseQuantity).div(QTY_SCALE).toDecimalPlaces(0).toNumber()
}

/** Ventas del período con los mismos filtros que el informe de ventas (caja, vendedor, marca). */
async function salesForPattern(ctx: TenantContext, range: ReportRange, filter: SalesFilter) {
  const sales = await prisma.sale.findMany({
    where: {
      businessId: ctx.businessId,
      status: "COMPLETED",
      createdAt: { gte: range.from, lte: range.to },
      ...(filter.branchId ? { branchId: filter.branchId } : {}),
      ...(filter.userId ? { userId: filter.userId } : {}),
      ...(filter.registerId ? { session: { cashRegisterId: filter.registerId } } : {}),
      ...(filter.brandId ? { lines: { some: { product: { brandId: filter.brandId } } } } : {}),
    },
    select: { createdAt: true, total: true, lines: { select: { total: true, product: { select: { brandId: true } } } } },
  })
  return sales.map((sale) => {
    if (!filter.brandId) return { at: sale.createdAt, amount: sale.total }
    const lineSum = sale.lines.reduce((sum, line) => sum + line.total, 0)
    const own = sale.lines.filter((line) => line.product.brandId === filter.brandId).reduce((sum, line) => sum + line.total, 0)
    return { at: sale.createdAt, amount: lineSum ? Math.round((own * sale.total) / lineSum) : 0 }
  })
}

/** Ventas por hora del día: horas punta para organizar turnos y reposición. */
export async function salesByHour(ctx: TenantContext, range: ReportRange, filter: SalesFilter): Promise<ExtraReport> {
  assertCan(ctx, "reports")
  const sales = await salesForPattern(ctx, range, filter)
  const money = (value: number) => formatMoney(value, ctx.currency)
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0, total: 0 }))
  for (const sale of sales) {
    const slot = hours[sale.at.getHours()]
    slot.count += 1
    slot.total += sale.amount
  }
  const used = hours.filter((slot) => slot.count > 0)
  const first = used[0]?.hour ?? 8
  const last = used[used.length - 1]?.hour ?? 20
  const shown = hours.filter((slot) => slot.hour >= first && slot.hour <= last)
  const total = sales.reduce((sum, sale) => sum + sale.amount, 0)
  const best = [...used].sort((a, b) => b.total - a.total)[0]
  const quiet = [...used].sort((a, b) => a.total - b.total)[0]
  const label = (hour: number) => `${String(hour).padStart(2, "0")}:00 – ${String(hour).padStart(2, "0")}:59`
  return {
    description: "Ventas cobradas según la hora del día (sin descontar devoluciones). Útil para turnos, reposición y promociones en horas flojas.",
    chartTitle: "Ventas por hora",
    chartKind: "time",
    chartMoney: true,
    kpis: [
      { label: "Hora punta", value: best ? `${String(best.hour).padStart(2, "0")}:00` : "—", tone: "teal" },
      { label: "Venta en hora punta", value: best ? money(best.total) : money(0), tone: "emerald" },
      { label: "Hora más floja", value: quiet ? `${String(quiet.hour).padStart(2, "0")}:00` : "—", tone: "amber" },
      { label: "Operaciones", value: String(sales.length), tone: "indigo" },
    ],
    columns: ["Hora", "Operaciones", "Ventas", "Ticket promedio", "Participación"],
    numeric: [1, 2, 3, 4],
    rows: shown.map((slot) => [label(slot.hour), String(slot.count), money(slot.total), money(slot.count ? Math.round(slot.total / slot.count) : 0), pct(slot.total, total)]),
    footer: ["Total", String(sales.length), money(total), money(sales.length ? Math.round(total / sales.length) : 0), total ? "100 %" : "—"],
    chart: shown.map((slot) => ({ label: `${String(slot.hour).padStart(2, "0")}h`, value: slot.total, text: money(slot.total) })),
    empty: "No hay ventas en este período.",
  }
}

/** Ventas por día de la semana (promedio por día para comparar justo). */
export async function salesByWeekday(ctx: TenantContext, range: ReportRange, filter: SalesFilter): Promise<ExtraReport> {
  assertCan(ctx, "reports")
  const sales = await salesForPattern(ctx, range, filter)
  const money = (value: number) => formatMoney(value, ctx.currency)
  const days = WEEKDAYS.map((name) => ({ name, count: 0, total: 0, dates: new Set<string>() }))
  for (const sale of sales) {
    const slot = days[sale.at.getDay()]
    slot.count += 1
    slot.total += sale.amount
    slot.dates.add(sale.at.toLocaleDateString("en-CA"))
  }
  // De lunes a domingo.
  const ordered = [...days.slice(1), days[0]]
  const total = sales.reduce((sum, sale) => sum + sale.amount, 0)
  const average = (slot: (typeof days)[number]) => (slot.dates.size ? Math.round(slot.total / slot.dates.size) : 0)
  const best = [...ordered].sort((a, b) => average(b) - average(a))[0]
  const worst = [...ordered].filter((slot) => slot.dates.size).sort((a, b) => average(a) - average(b))[0]
  return {
    description: "Ventas cobradas por día de la semana (sin descontar devoluciones). El promedio por día compara de forma justa aunque un día se repita más veces.",
    chartTitle: "Promedio de venta por día de la semana",
    chartKind: "time",
    chartMoney: true,
    kpis: [
      { label: "Mejor día", value: best && best.dates.size ? best.name : "—", tone: "teal" },
      { label: "Promedio del mejor día", value: money(best ? average(best) : 0), tone: "emerald" },
      { label: "Día más flojo", value: worst ? worst.name : "—", tone: "amber" },
      { label: "Ventas del período", value: money(total), tone: "indigo" },
    ],
    columns: ["Día", "Días con venta", "Operaciones", "Ventas", "Promedio por día", "Participación"],
    numeric: [1, 2, 3, 4, 5],
    rows: ordered.map((slot) => [slot.name, String(slot.dates.size), String(slot.count), money(slot.total), money(average(slot)), pct(slot.total, total)]),
    footer: ["Total", "", String(sales.length), money(total), "", total ? "100 %" : "—"],
    chart: ordered.map((slot) => ({ label: slot.name, value: average(slot), text: money(average(slot)) })),
    empty: "No hay ventas en este período.",
  }
}

/** Cuentas por cobrar por antigüedad (0–30, 31–60, 61–90, más de 90 días), por cliente. */
export async function receivablesAging(ctx: TenantContext): Promise<ExtraReport> {
  assertCan(ctx, "reports")
  const money = (value: number) => formatMoney(value, ctx.currency)
  const sales = await prisma.sale.findMany({
    where: { businessId: ctx.businessId, saleType: "CREDIT", status: "COMPLETED", customerId: { not: null } },
    include: { customer: true, abonos: true, returns: true },
    orderBy: { createdAt: "asc" },
  })
  const general = await prisma.customerPayment.findMany({
    where: { businessId: ctx.businessId, saleId: null },
    select: { customerId: true, amount: true },
  })
  // Abonos generales (sin venta): se aplican a las deudas más antiguas del cliente.
  const credit = new Map<string, number>()
  for (const payment of general) if (payment.customerId) credit.set(payment.customerId, (credit.get(payment.customerId) ?? 0) + payment.amount)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  type Row = { name: string; b30: number; b60: number; b90: number; b91: number; oldest: Date | null }
  const rows = new Map<string, Row>()
  for (const sale of sales) {
    const customerId = sale.customerId!
    const paid = sale.abonos.reduce((sum, item) => sum + item.amount, 0)
    const returned = sale.returns.reduce((sum, item) => sum + item.total, 0)
    let due = sale.total - paid - returned
    const extra = credit.get(customerId) ?? 0
    if (extra > 0 && due > 0) {
      const used = Math.min(extra, due)
      due -= used
      credit.set(customerId, extra - used)
    }
    if (due <= 0) continue
    const row = rows.get(customerId) ?? { name: sale.customer?.name ?? "—", b30: 0, b60: 0, b90: 0, b91: 0, oldest: null }
    const start = new Date(sale.createdAt)
    start.setHours(0, 0, 0, 0)
    const age = Math.round((today.getTime() - start.getTime()) / 86_400_000)
    if (age <= 30) row.b30 += due
    else if (age <= 60) row.b60 += due
    else if (age <= 90) row.b90 += due
    else row.b91 += due
    if (!row.oldest || sale.createdAt < row.oldest) row.oldest = sale.createdAt
    rows.set(customerId, row)
  }
  const list = [...rows.values()].map((row) => ({ ...row, total: row.b30 + row.b60 + row.b90 + row.b91 })).sort((a, b) => b.b91 + b.b90 - (a.b91 + a.b90) || b.total - a.total)
  const sum = (key: "b30" | "b60" | "b90" | "b91" | "total") => list.reduce((acc, row) => acc + row[key], 0)
  const total = sum("total")
  const late = sum("b60") + sum("b90") + sum("b91")
  return {
    description: "Lo que deben los clientes según cuántos días tiene cada deuda. Lo de más de 60 días es lo más urgente de cobrar.",
    chartTitle: "Deuda por antigüedad",
    chartKind: "rank",
    chartMoney: true,
    kpis: [
      { label: "Por cobrar", value: money(total), tone: "amber" },
      { label: "Al día (0–30 días)", value: money(sum("b30")), tone: "emerald" },
      { label: "Atrasado (más de 30)", value: money(late), tone: late ? "red" : "slate" },
      { label: "Clientes con deuda", value: String(list.length), tone: "sky" },
    ],
    columns: ["Cliente", "0–30 días", "31–60 días", "61–90 días", "Más de 90", "Total", "Deuda más antigua"],
    numeric: [1, 2, 3, 4, 5],
    rows: list.map((row) => [row.name, money(row.b30), money(row.b60), money(row.b90), money(row.b91), money(row.total), row.oldest ? shortDate(row.oldest) : "—"]),
    footer: ["Total", money(sum("b30")), money(sum("b60")), money(sum("b90")), money(sum("b91")), money(total), ""],
    chart: [
      { label: "0–30 días", value: sum("b30"), text: money(sum("b30")) },
      { label: "31–60 días", value: sum("b60"), text: money(sum("b60")) },
      { label: "61–90 días", value: sum("b90"), text: money(sum("b90")) },
      { label: "Más de 90 días", value: sum("b91"), text: money(sum("b91")) },
    ].filter((item) => item.value > 0),
    empty: "Ningún cliente tiene deudas pendientes.",
  }
}

/** Productos con stock que no se venden hace N días (dinero parado). */
export async function deadStock(ctx: TenantContext, days: number): Promise<ExtraReport> {
  assertCan(ctx, "reports")
  const money = (value: number) => formatMoney(value, ctx.currency)
  const since = new Date()
  since.setHours(0, 0, 0, 0)
  since.setDate(since.getDate() - days)
  const balances = await prisma.stockBalance.findMany({
    where: { businessId: ctx.businessId, warehouseId: ctx.warehouseId, quantity: { gt: 0 }, product: { isActive: true } },
    include: { product: { include: { baseUnit: true, brand: true } } },
  })
  // Última venta de cada producto: el último movimiento «Venta» del kardex (de cualquier almacén).
  const lastSales = await prisma.stockMovement.groupBy({
    by: ["productId"],
    where: { businessId: ctx.businessId, type: "SALE", productId: { in: balances.map((row) => row.productId) } },
    _max: { createdAt: true },
  })
  const last = new Map(lastSales.map((row) => [row.productId, row._max.createdAt]))
  const today = new Date()
  const rows = balances
    .map((balance) => {
      const sold = last.get(balance.productId) ?? null
      const idle = sold ? Math.floor((today.getTime() - sold.getTime()) / 86_400_000) : null
      return { name: balance.product.name, brand: balance.product.brand?.name ?? "—", unit: balance.product.baseUnit.symbol, quantity: balance.quantity, value: lineCost(balance.product.costPrice, balance.quantity), sold, idle }
    })
    .filter((row) => !row.sold || row.sold < since)
    .sort((a, b) => b.value - a.value)
  const total = rows.reduce((sum, row) => sum + row.value, 0)
  const never = rows.filter((row) => !row.sold).length
  return {
    description: `Productos con stock en ${ctx.warehouseName} que no se venden hace ${days} días o más (o nunca). Es dinero parado: considera promoción, combo o dejar de comprarlos.`,
    chartTitle: "Dinero parado por producto (al costo)",
    chartKind: "rank",
    chartMoney: true,
    kpis: [
      { label: "Productos sin venta", value: String(rows.length), tone: "amber" },
      { label: "Dinero parado (costo)", value: money(total), tone: "red" },
      { label: "Nunca vendidos", value: String(never), tone: "rose" },
      { label: "Período sin venta", value: `${days} días`, tone: "slate" },
    ],
    columns: ["Producto", "Marca", "Stock", "Última venta", "Días sin vender", "Valor al costo", "Participación"],
    numeric: [2, 4, 5, 6],
    rows: rows.map((row) => [
      row.name,
      row.brand,
      `${formatQty(row.quantity)} ${row.unit}`,
      row.sold ? shortDate(row.sold) : "Nunca",
      row.idle === null ? "—" : String(row.idle),
      money(row.value),
      pct(row.value, total),
    ]),
    footer: ["Total", "", "", "", "", money(total), total ? "100 %" : "—"],
    chart: rows.map((row) => ({ label: row.name, value: row.value, text: money(row.value) })),
    empty: `Todos los productos con stock se vendieron en los últimos ${days} días.`,
  }
}

/** Venta por venta: cada operación con su hora, cliente, vendedor, medio de pago y utilidad. Cada fila abre la venta. */
export async function salesList(
  ctx: TenantContext,
  range: ReportRange,
  filter: SalesFilter,
  methodLabel: (code: string) => string,
): Promise<ExtraReport & { links: (string | null)[] }> {
  assertCan(ctx, "reports")
  const money = (value: number) => formatMoney(value, ctx.currency)
  const sales = await prisma.sale.findMany({
    where: {
      businessId: ctx.businessId,
      status: { in: ["COMPLETED", "VOIDED"] },
      createdAt: { gte: range.from, lte: range.to },
      ...(filter.branchId ? { branchId: filter.branchId } : {}),
      ...(filter.userId ? { userId: filter.userId } : {}),
      ...(filter.registerId ? { session: { cashRegisterId: filter.registerId } } : {}),
      ...(filter.brandId ? { lines: { some: { product: { brandId: filter.brandId } } } } : {}),
    },
    include: { user: true, customer: true, payments: true, returns: true, lines: { select: { costPrice: true, baseQuantity: true } } },
    orderBy: { createdAt: "desc" },
    take: 2000,
  })
  const completed = sales.filter((sale) => sale.status === "COMPLETED")
  const rows = sales.map((sale) => {
    const cost = sale.lines.reduce((sum, line) => sum + lineCost(line.costPrice, line.baseQuantity), 0)
    const returned = sale.returns.reduce((sum, item) => sum + item.total, 0)
    const net = sale.total - returned
    const voided = sale.status === "VOIDED"
    const methods = sale.saleType === "CREDIT" ? "A cuenta" : [...new Set(sale.payments.map((payment) => methodLabel(payment.method)))].join(" + ") || "—"
    const time = sale.createdAt.toLocaleString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })
    return {
      id: sale.id,
      voided,
      net: voided ? 0 : net,
      cost: voided ? 0 : cost,
      cells: [
        time,
        sale.id.slice(-6).toUpperCase(),
        sale.customer?.name ?? "Público",
        sale.user.name,
        methods,
        money(net),
        voided ? "—" : money(net - cost),
        voided ? "Anulada" : returned ? "Con devolución" : "Cobrada",
      ],
    }
  })
  const total = rows.reduce((sum, row) => sum + row.net, 0)
  const cost = rows.reduce((sum, row) => sum + row.cost, 0)
  const byHour = new Map<string, number>()
  for (const sale of completed) {
    const day = sale.createdAt.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit" })
    byHour.set(day, (byHour.get(day) ?? 0) + sale.total)
  }
  return {
    description: "Cada venta del período, de la más reciente a la más antigua. Toca una fila para ver la venta completa (productos, pagos, ticket y comprobante).",
    chartTitle: "Ventas por día",
    chartKind: "time",
    chartMoney: true,
    kpis: [
      { label: "Ventas", value: money(total), tone: "teal" },
      { label: "Operaciones", value: String(completed.length), tone: "indigo" },
      { label: "Ticket promedio", value: money(completed.length ? Math.round(total / completed.length) : 0), tone: "sky" },
      { label: "Utilidad", value: money(total - cost), tone: "emerald" },
      { label: "Anuladas", value: String(sales.length - completed.length), tone: sales.length - completed.length ? "red" : "slate" },
    ],
    columns: ["Fecha y hora", "N.°", "Cliente", "Vendedor", "Pago", "Total", "Utilidad", "Estado"],
    numeric: [5, 6],
    rows: rows.map((row) => row.cells),
    links: rows.map((row) => `/ventas/${row.id}`),
    footer: ["Total", "", "", "", "", money(total), money(total - cost), `${completed.length} cobradas`],
    chart: [...byHour.entries()].reverse().map(([label, value]) => ({ label, value, text: money(value) })),
    empty: "No hay ventas en este período.",
  }
}
