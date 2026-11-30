import type { Express } from "express"
import { AppError, errorMessage } from "../../lib/errors"
import type { TenantContext } from "../../lib/types"
import { CASH_LABEL, MOVE_LABEL, PAYMENT_LABEL, PURCHASE_LABEL } from "../../lib/labels"
import { formatDate, formatMoney, formatQty } from "../../lib/money"
import { expiryDay } from "../../lib/inventory"
import {
  cashReport,
  customerReport,
  inventoryMovements,
  inventoryReport,
  parseRange,
  purchasesReport,
  salesReport,
} from "../../lib/reports"
import { LOSS_TYPES, listLosses } from "../../lib/losses"
import { listCounts } from "../../lib/counts"
import { listPaymentMethods } from "../../lib/payment-methods"
import ExcelJS from "exceljs"
import { REPORT_CATALOG, addReportSheet, asNumber } from "../../lib/report-excel"
import { deadStock, receivablesAging, salesByHour, salesByWeekday, salesList } from "../../lib/report-extra"
import { prisma } from "../../lib/db"
import { can } from "../../lib/roles"
import { requireApiTenant, type AuthedRequest } from "../tenant"

type Tone = "teal" | "indigo" | "emerald" | "red" | "amber" | "violet" | "sky" | "rose" | "slate"

export type ReportPayload = {
  description: string
  chartTitle: string
  /** "time": barras verticales en orden de fecha. "rank": barras horizontales de mayor a menor. */
  chartKind: "time" | "rank"
  /** Si la gráfica es de dinero, la app muestra el % de participación de cada fila. */
  chartMoney: boolean
  kpis: { label: string; value: string; tone: Tone; hint?: string }[]
  columns: string[]
  /** Columnas numéricas (alineadas a la derecha). */
  numeric: number[]
  rows: string[][]
  /** Para revisar uno por uno: a dónde lleva cada fila ("/ventas/id" o "report:area=…&grupo=…"). */
  links?: (string | null)[]
  footer?: string[]
  chart: { label: string; value: number; text: string }[]
  empty: string
}

/** "2026-11-19" → "19/11/2026" */
function dayLabel(iso: string) {
  const [y, m, d] = iso.split("-")
  return d && m && y ? `${d}/${m}/${y}` : iso
}

function byValueDesc<T>(entries: [string, T][], value: (row: T) => number) {
  return [...entries].sort((a, b) => value(b[1]) - value(a[1]) || a[0].localeCompare(b[0], "es"))
}

function byDateAsc<T>(entries: [string, T][]) {
  return [...entries].sort((a, b) => a[0].localeCompare(b[0]))
}

function pct(part: number, total: number) {
  if (!total) return "0 %"
  return `${((part / total) * 100).toFixed(1)} %`
}

/** Tabla simple de dinero: Detalle · Total · %, de mayor a menor, con fila de total. */
function moneyRanking(entries: [string, number][], currency: string, label = "Detalle") {
  const sorted = byValueDesc(entries, (value) => value)
  const sum = sorted.reduce((acc, [, value]) => acc + value, 0)
  return {
    columns: [label, "Total", "Participación"],
    numeric: [1, 2],
    rows: sorted.map(([name, value]) => [name, formatMoney(value, currency), pct(value, sum)]),
    footer: ["Total", formatMoney(sum, currency), sorted.length ? "100 %" : "—"],
    chart: sorted.map(([label, value]) => ({ label, value, text: formatMoney(value, currency) })),
    chartKind: "rank" as const,
    chartMoney: true,
  }
}

/** Serie por fecha (dinero), en orden cronológico y con total. */
function moneyByDate(entries: [string, number][], currency: string) {
  const sorted = byDateAsc(entries)
  const sum = sorted.reduce((acc, [, value]) => acc + value, 0)
  return {
    columns: ["Fecha", "Total"],
    numeric: [1],
    rows: sorted.map(([day, value]) => [dayLabel(day), formatMoney(value, currency)]),
    footer: ["Total", formatMoney(sum, currency)],
    chart: sorted.map(([day, value]) => ({ label: dayLabel(day), value, text: formatMoney(value, currency) })),
    chartKind: "time" as const,
    chartMoney: true,
  }
}

function margin(total: number, cost: number) {
  return total ? `${(((total - cost) / total) * 100).toFixed(1)} %` : "—"
}

/** Informes que son una foto del momento (no dependen de las fechas): no se comparan. */
const SNAPSHOT = new Set(["inventario/existencias", "inventario/vencimientos", "inventario/sin_movimiento", "clientes/creditos", "clientes/antiguedad"])

/**
 * Compara cada indicador con el período anterior del mismo largo (p. ej. este mes vs. el mes anterior
 * hasta el mismo día): agrega el valor anterior y la variación en %.
 */
async function withComparison(ctx: TenantContext, query: Record<string, unknown>, report: ReportPayload) {
  const area = String(query.area ?? "")
  const group = String(query.grupo ?? "")
  if (SNAPSHOT.has(`${area}/${group}`) || (area === "inventario" && !group) || !query.desde || !query.hasta) return report
  const from = new Date(`${String(query.desde)}T00:00:00`)
  const to = new Date(`${String(query.hasta)}T00:00:00`)
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return report
  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1
  const prevTo = new Date(from)
  prevTo.setDate(prevTo.getDate() - 1)
  const prevFrom = new Date(prevTo)
  prevFrom.setDate(prevFrom.getDate() - (days - 1))
  const iso = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
  try {
    const previous = await buildReport(ctx, { ...query, desde: iso(prevFrom), hasta: iso(prevTo) })
    const before = new Map(previous.kpis.map((kpi) => [kpi.label.replace(/\s*\(\d+\)$/, ""), kpi.value]))
    return {
      ...report,
      comparedTo: `${dayLabel(iso(prevFrom))} al ${dayLabel(iso(prevTo))}`,
      kpis: report.kpis.map((kpi) => {
        const old = before.get(kpi.label.replace(/\s*\(\d+\)$/, ""))
        const now = asNumber(kpi.value)
        const prev = old ? asNumber(old) : null
        if (!now || !prev) return kpi
        const delta = prev.value === 0 ? (now.value === 0 ? 0 : null) : ((now.value - prev.value) / Math.abs(prev.value)) * 100
        return { ...kpi, previous: old, delta: delta === null ? null : Math.round(delta * 10) / 10 }
      }),
    }
  } catch {
    return report
  }
}

/** Arma un informe (área + grupo + fechas). Lo usan la pantalla y las descargas. */
export async function buildReport(ctx: TenantContext, query: Record<string, unknown>): Promise<ReportPayload> {
  const area = String(query.area ?? "")
  const group = String(query.grupo ?? "")
  const range = parseRange(
    query.desde ? String(query.desde) : undefined,
    query.hasta ? String(query.hasta) : undefined,
  )
  const filter = {
    branchId: query.sucursal ? String(query.sucursal) : undefined,
    userId: query.usuario ? String(query.usuario) : undefined,
    registerId: query.caja ? String(query.caja) : undefined,
    brandId: query.marca ? String(query.marca) : undefined,
  }
  // Informes nuevos: horas punta, días de la semana, deudas por antigüedad y productos sin movimiento.
  if (area === "ventas" && group === "hora") return salesByHour(ctx, range, filter)
  if (area === "ventas" && group === "lista") {
    const names = new Map((await listPaymentMethods(ctx)).map((item) => [item.code, item.label]))
    return salesList(ctx, range, filter, (code) => names.get(code) ?? PAYMENT_LABEL[code] ?? code)
  }
  if (area === "ventas" && group === "semana") return salesByWeekday(ctx, range, filter)
  if (area === "clientes" && group === "antiguedad") return receivablesAging(ctx)
  if (area === "inventario" && group === "sin_movimiento") return deadStock(ctx, [30, 60, 90].includes(Number(query.dias)) ? Number(query.dias) : 30)
  const currency = ctx.currency
  const money = (value: number) => formatMoney(value, currency)
  // Nombres de los medios de pago del negocio (Yape, Plin…), no solo los fijos.
  const methodNames = new Map((await listPaymentMethods(ctx)).map((item) => [item.code, item.label]))
  const methodLabel = (code: string) => methodNames.get(code) ?? PAYMENT_LABEL[code] ?? code
  let report: ReportPayload

  if (area === "ventas" || area === "rentabilidad") {
    const profitView = area === "rentabilidad"
    const [data, losses] = await Promise.all([
      salesReport(ctx, range, filter),
      profitView ? listLosses(ctx, range, { includeVoided: false }) : Promise.resolve(null),
    ])
    const productRows = byValueDesc(data.byProduct, (row) => (profitView ? row.total - row.cost : row.total))
    const categoryRows = byValueDesc(data.byCategory, (row) => (profitView ? row.total - row.cost : row.total))
    const dayRows = byDateAsc(data.byDay)

    let grouped: Omit<ReportPayload, "description" | "chartTitle" | "kpis" | "empty">
    if (!profitView && group === "usuario") grouped = moneyRanking(data.byUser, currency, "Usuario")
    else if (!profitView && group === "pago") {
      grouped = moneyRanking(
        data.byMethod.map(([method, total]) => [methodLabel(method), total]),
        currency,
        "Medio de pago",
      )
    } else if (group === "producto") {
      grouped = {
        columns: profitView
          ? ["Producto", "Venta", "Costo", "Utilidad", "Margen"]
          : ["Producto", "Cantidad", "Venta", "Costo", "Utilidad", "Participación"],
        numeric: profitView ? [1, 2, 3, 4] : [1, 2, 3, 4, 5],
        rows: productRows.map(([name, row]) =>
          profitView
            ? [name, money(row.total), money(row.cost), money(row.total - row.cost), margin(row.total, row.cost)]
            : [
                name,
                formatQty(row.qty),
                money(row.total),
                money(row.cost),
                money(row.total - row.cost),
                pct(row.total, data.total),
              ],
        ),
        footer: profitView
          ? ["Total", money(data.total), money(data.cost), money(data.gross), margin(data.total, data.cost)]
          : ["Total", "", money(data.total), money(data.cost), money(data.gross), data.total ? "100 %" : "—"],
        chart: productRows.map(([label, row]) => {
          const value = profitView ? row.total - row.cost : row.total
          return { label, value, text: money(value) }
        }),
        chartKind: "rank",
        chartMoney: true,
      }
    } else if (group === "categoria" || group === "marca") {
      grouped = {
        columns: ["Marca", "Venta", "Costo", "Utilidad", profitView ? "Margen" : "Participación"],
        numeric: [1, 2, 3, 4],
        rows: categoryRows.map(([name, row]) => [
          name,
          money(row.total),
          money(row.cost),
          money(row.total - row.cost),
          profitView ? margin(row.total, row.cost) : pct(row.total, data.total),
        ]),
        footer: [
          "Total",
          money(data.total),
          money(data.cost),
          money(data.gross),
          profitView ? margin(data.total, data.cost) : data.total ? "100 %" : "—",
        ],
        chart: categoryRows.map(([label, row]) => {
          const value = profitView ? row.total - row.cost : row.total
          return { label, value, text: money(value) }
        }),
        chartKind: "rank",
        chartMoney: true,
      }
    } else {
      grouped = {
        columns: ["Fecha", "Ventas", "Costo", "Utilidad", "Margen"],
        numeric: [1, 2, 3, 4],
        rows: dayRows.map(([day, row]) => [
          dayLabel(day),
          money(row.total),
          money(row.cost),
          money(row.total - row.cost),
          margin(row.total, row.cost),
        ]),
        // Cada día abre sus ventas una por una.
        links: dayRows.map(([day]) => `report:area=ventas&grupo=lista&desde=${day}&hasta=${day}`),
        footer: ["Total", money(data.total), money(data.cost), money(data.gross), margin(data.total, data.cost)],
        chart: dayRows.map(([day, row]) => {
          const value = profitView ? row.total - row.cost : row.total
          return { label: dayLabel(day), value, text: money(value) }
        }),
        chartKind: "time",
        chartMoney: true,
      }
    }

    report = profitView
      ? {
          description:
            "Utilidad bruta = venta − costo de lo vendido (netas de devoluciones). Utilidad tras mermas = bruta − costo de mermas y pérdidas. No incluye gastos de caja.",
          chartTitle: group === "periodo" ? "Utilidad por día" : group === "categoria" || group === "marca" ? "Utilidad por marca" : "Utilidad por producto",
          kpis: [
            { label: "Ventas", value: money(data.total), tone: "teal" },
            { label: "Costo", value: money(data.cost), tone: "amber" },
            { label: "Utilidad bruta", value: money(data.gross), tone: data.gross >= 0 ? "emerald" : "red" },
            { label: "Margen", value: margin(data.total, data.cost), tone: "violet" },
            { label: "Mermas y pérdidas", value: money(losses?.totalCost ?? 0), tone: (losses?.totalCost ?? 0) > 0 ? "rose" : "slate" },
            {
              label: "Utilidad tras mermas",
              value: money(data.gross - (losses?.totalCost ?? 0)),
              tone: data.gross - (losses?.totalCost ?? 0) >= 0 ? "teal" : "red",
            },
          ],
          empty: "No hay ventas en este período.",
          ...grouped,
        }
      : {
          description: "Ventas confirmadas del período, netas de devoluciones. Las anuladas no se cuentan.",
          chartTitle:
            group === "usuario"
              ? "Ventas por usuario"
              : group === "pago"
                ? "Ventas por medio de pago"
                : group === "producto"
                  ? "Productos más vendidos"
                  : group === "categoria" || group === "marca"
                    ? "Ventas por marca"
                    : "Ventas por día",
          kpis: [
            { label: "Ventas", value: money(data.total), tone: "teal" },
            { label: "Operaciones", value: String(data.count), tone: "indigo" },
            { label: "Ticket promedio", value: money(data.ticket), tone: "sky" },
            { label: "Costo", value: money(data.cost), tone: "amber" },
            { label: "Utilidad bruta", value: money(data.gross), tone: data.gross >= 0 ? "emerald" : "red" },
          ],
          empty: "No hay ventas en este período.",
          ...grouped,
        }
  } else if (area === "compras") {
    const data = await purchasesReport(ctx, range, { userId: filter.userId })
    let grouped: Omit<ReportPayload, "description" | "chartTitle" | "kpis" | "empty">
    if (group === "fecha") grouped = moneyByDate(data.byDay, currency)
    else if (group === "producto") grouped = moneyRanking(data.byProduct, currency, "Producto")
    else if (group === "documentos") {
      const docs = [...data.documents].sort((a, b) => b.date.getTime() - a.date.getTime())
      grouped = {
        columns: ["Fecha", "Proveedor", "Documento", "Total", "Pagado", "Saldo", "Estado"],
        numeric: [3, 4, 5],
        rows: docs.map((item) => [
          formatDate(item.date),
          item.supplier,
          item.number,
          money(item.total),
          money(item.paid),
          money(item.total - item.paid),
          PURCHASE_LABEL[item.status] ?? item.status,
        ]),
        footer: ["Total", "", "", money(data.total), money(data.paid), money(data.payable), ""],
        chart: byDateAsc(data.byDay).map(([day, value]) => ({ label: dayLabel(day), value, text: money(value) })),
        chartKind: "time",
        chartMoney: true,
      }
    } else grouped = moneyRanking(data.bySupplier, currency, "Proveedor")
    report = {
      description: "Compras no anuladas del período. Una compra pendiente no suma stock hasta recibirla.",
      chartTitle:
        group === "fecha" || group === "documentos"
          ? "Compras por día"
          : group === "producto"
            ? "Productos más comprados"
            : "Compras por proveedor",
      kpis: [
        { label: "Total comprado", value: money(data.total), tone: "indigo" },
        { label: "Compras", value: String(data.count), tone: "sky" },
        { label: "Proveedores", value: String(data.suppliers), tone: "violet" },
        { label: "Pagado", value: money(data.paid), tone: "emerald" },
        { label: "Pago pendiente", value: money(data.payable), tone: data.payable > 0 ? "red" : "slate" },
      ],
      empty: "No hay compras en este período.",
      ...grouped,
    }
  } else if (area === "inventario") {
    const [stock, moves] = await Promise.all([inventoryReport(ctx), inventoryMovements(ctx, range)])
    const movementRows = (items: typeof moves.entries) => {
      const byType = new Map<string, number>()
      for (const item of items) {
        const label = MOVE_LABEL[item.type] ?? item.type
        byType.set(label, (byType.get(label) ?? 0) + Math.abs(item.quantity))
      }
      const sorted = [...items].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      return {
        columns: ["Fecha", "Producto", "Tipo", "Cantidad", "Usuario"],
        numeric: [3],
        rows: sorted.map((item) => [
          formatDate(item.createdAt),
          item.product.name,
          MOVE_LABEL[item.type] ?? item.type,
          formatQty(item.quantity),
          item.user.name,
        ]),
        chart: byValueDesc([...byType.entries()], (value) => value).map(([label, value]) => ({
          label,
          value,
          text: formatQty(value),
        })),
        chartKind: "rank" as const,
        chartMoney: false,
      }
    }
    let grouped: Omit<ReportPayload, "description" | "chartTitle" | "kpis" | "empty">
    if (group === "entradas") grouped = movementRows(moves.entries)
    else if (group === "salidas") grouped = movementRows(moves.exits)
    else if (group === "transferencias") grouped = movementRows(moves.transfers)
    else if (group === "ajustes") grouped = movementRows(moves.adjustments)
    else if (group === "mermas") {
      const losses = await listLosses(ctx, range, { includeVoided: false })
      const rows = losses.rows.filter((row) => row.status === "ACTIVE")
      grouped = {
        columns: ["Fecha", "Producto", "Tipo", "Causa", "Cantidad", "Costo", "Usuario"],
        numeric: [4, 5],
        rows: rows.map((row) => [
          formatDate(row.createdAt),
          row.product.name,
          LOSS_TYPES[row.type as keyof typeof LOSS_TYPES] ?? row.type,
          row.cause,
          `${row.presentationQty ?? formatQty(row.quantity)} ${row.presentationName ?? row.product.baseUnit.symbol}`,
          money(row.totalCost),
          row.user.name,
        ]),
        footer: ["Total", "", "", "", "", money(losses.totalCost), ""],
        chart: losses.byCause.map(([label, item]) => ({ label, value: item.cost, text: money(item.cost) })),
        chartKind: "rank",
        chartMoney: true,
      }
    } else if (group === "conteos" || group.startsWith("conteo_")) {
      // Un informe por tipo de inventario: ciego, corrección y faltas y sobras.
      const modeByGroup: Record<string, string> = { conteo_ciego: "BLIND", conteo_correccion: "CORRECTION", conteo_faltas: "DIFFERENCES" }
      const mode = modeByGroup[group]
      const counts = (await listCounts(ctx, range)).filter((row) => row.status === "CLOSED" && (!mode || row.mode === mode))
      const sum = (pick: (row: (typeof counts)[number]) => number) => counts.reduce((total, row) => total + pick(row), 0)
      grouped = {
        columns: ["Fecha", "N.º", "Almacén", "Alcance", "Contados", "Con diferencia", "Faltante", "Sobrante", "Neto", "Usuario"],
        numeric: [4, 5, 6, 7, 8],
        rows: counts.map((row) => [
          formatDate(row.closedAt ?? row.createdAt),
          String(row.number),
          row.warehouse.name,
          row.scope,
          String(row.countedItems),
          String(row.diffItems),
          money(row.shortageValue),
          money(row.surplusValue),
          money(row.surplusValue - row.shortageValue),
          row.user.name,
        ]),
        footer: [
          "Total",
          "",
          "",
          "",
          String(sum((row) => row.countedItems)),
          String(sum((row) => row.diffItems)),
          money(sum((row) => row.shortageValue)),
          money(sum((row) => row.surplusValue)),
          money(sum((row) => row.surplusValue - row.shortageValue)),
          "",
        ],
        chart: counts.map((row) => ({ label: `Conteo N.º ${row.number}`, value: row.shortageValue, text: `Faltante ${money(row.shortageValue)}` })),
        chartKind: "rank",
        chartMoney: true,
      }
    } else if (group === "vencimientos") {
      // Productos a vencer: cada grupo (compra) con su fecha, días que faltan y estado.
      const today = new Date()
      today.setHours(0, 0, 0, 0)
      const daysTo = (date: Date) => {
        const day = expiryDay(date)
        return Math.round((day.getTime() - today.getTime()) / 86400000)
      }
      const stateOf = (days: number) => (days < 0 ? "Vencido" : days <= 15 ? "Vence en 15 días" : days <= 30 ? "Vence en 30 días" : "Más de 30 días")
      const lots = [...stock.expiries].sort((a, b) => (a.expiresAt?.getTime() ?? Infinity) - (b.expiresAt?.getTime() ?? Infinity))
      const byState = new Map<string, number>()
      for (const lot of lots) {
        const label = stateOf(daysTo(lot.expiresAt!))
        byState.set(label, (byState.get(label) ?? 0) + lot.value)
      }
      grouped = {
        columns: ["Producto", "Grupo (compra)", "Vence", "Días", "Estado", "Cantidad", "Valor al costo"],
        numeric: [3, 5, 6],
        rows: [
          ...lots.map((lot) => {
            const days = daysTo(lot.expiresAt!)
            return [lot.name, lot.code, expiryDay(lot.expiresAt!).toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric" }), String(days), stateOf(days), formatQty(lot.quantity), money(lot.value)]
          }),
          ...stock.undated.map((row) => [row.name, "Sin fecha", "—", "—", "Sin fecha", formatQty(row.quantity), money(row.value)]),
        ],
        footer: ["Total", "", "", "", "", "", money(lots.reduce((sum, lot) => sum + lot.value, 0) + stock.undated.reduce((sum, row) => sum + row.value, 0))],
        chart: ["Vencido", "Vence en 15 días", "Vence en 30 días", "Más de 30 días"]
          .filter((label) => byState.has(label))
          .map((label) => ({ label, value: byState.get(label) ?? 0, text: money(byState.get(label) ?? 0) })),
        chartKind: "rank",
        chartMoney: true,
      }
    } else {
      const rows = [...stock.rows].sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, "es"))
      grouped = {
        columns: ["Producto", "Stock", "Estado", "Valor al costo", "Participación"],
        numeric: [1, 3, 4],
        rows: rows.map((row) => [row.name, formatQty(row.quantity), row.state, money(row.value), pct(row.value, stock.value)]),
        footer: ["Total", "", "", money(stock.value), stock.value ? "100 %" : "—"],
        chart: rows.map((row) => ({ label: row.name, value: row.value, text: money(row.value) })),
        chartKind: "rank",
        chartMoney: true,
      }
    }
    report = {
      description:
        group === "vencimientos"
          ? `Grupos de productos con fecha de vencimiento en el almacén ${ctx.warehouseName}, del más próximo al más lejano. Avisa 30 y 15 días antes.`
          : `Existencias actuales del almacén ${ctx.warehouseName}. Los movimientos usan el período elegido.`,
      chartTitle:
        group === "existencias" || !group
          ? "Valor del inventario por producto"
          : group === "vencimientos"
            ? "Valor por vencer según plazo"
            : group === "mermas"
            ? "Mermas por causa (costo)"
            : group === "conteos" || group.startsWith("conteo_")
            ? "Faltante por conteo (costo)"
            : "Cantidades por tipo de movimiento",
      kpis:
        group === "vencimientos"
          ? (() => {
              // Resumen de vencimientos: vencidos, en 15 días, en 30 días y valor en riesgo.
              const today = new Date()
              today.setHours(0, 0, 0, 0)
              const days = (date: Date) => Math.round((expiryDay(date).getTime() - today.getTime()) / 86400000)
              const pick = (test: (d: number) => boolean) => stock.expiries.filter((lot) => test(days(lot.expiresAt!)))
              const sum = (list: typeof stock.expiries) => list.reduce((total, lot) => total + lot.value, 0)
              const expired = pick((d) => d < 0)
              const in15 = pick((d) => d >= 0 && d <= 15)
              const in30 = pick((d) => d > 15 && d <= 30)
              return [
                { label: `Vencidos (${expired.length})`, value: money(sum(expired)), tone: "red" as const },
                { label: `Vencen en 15 días (${in15.length})`, value: money(sum(in15)), tone: "rose" as const },
                { label: `Vencen en 30 días (${in30.length})`, value: money(sum(in30)), tone: "amber" as const },
                { label: "Valor en riesgo", value: money(sum(expired) + sum(in15) + sum(in30)), tone: "violet" as const },
              ]
            })()
          : [
              { label: "Productos", value: String(stock.rows.length), tone: "sky" },
              { label: "Valor al costo", value: money(stock.value), tone: "teal" },
              { label: "Stock bajo", value: String(stock.low.length), tone: "amber" },
              { label: "Agotados", value: String(stock.empty.length), tone: "red" },
            ],
      empty: "Sin datos para mostrar.",
      ...grouped,
    }
  } else if (area === "caja") {
    const data = await cashReport(ctx, range, filter)
    let grouped: Omit<ReportPayload, "description" | "chartTitle" | "kpis" | "empty">
    if (group === "cierres") {
      const closed = [...data.closed].sort((a, b) => (b.closedAt?.getTime() ?? 0) - (a.closedAt?.getTime() ?? 0))
      const diffSum = closed.reduce((acc, item) => acc + (item.difference ?? 0), 0)
      grouped = {
        columns: ["Cierre", "Caja", "Usuario", "Esperado", "Contado", "Diferencia"],
        numeric: [3, 4, 5],
        rows: closed.map((item) => [
          item.closedAt ? formatDate(item.closedAt) : "—",
          item.register.name,
          item.user.name,
          money(item.expectedAmount ?? 0),
          money(item.countedAmount ?? 0),
          money(item.difference ?? 0),
        ]),
        footer: ["Total", "", "", "", "", money(diffSum)],
        chart: closed.map((item) => ({
          label: `${item.register.name} · ${item.closedAt ? formatDate(item.closedAt) : ""}`,
          value: item.difference ?? 0,
          text: money(item.difference ?? 0),
        })),
        chartKind: "rank",
        chartMoney: false,
      }
    } else if (group === "movimientos") {
      const movements = [...data.movements].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      const byType = new Map<string, number>()
      for (const item of movements) {
        const label = CASH_LABEL[item.type] ?? item.type
        byType.set(label, (byType.get(label) ?? 0) + item.amount)
      }
      grouped = {
        columns: ["Fecha", "Tipo", "Usuario", "Motivo", "Monto"],
        numeric: [4],
        rows: movements.map((item) => [
          formatDate(item.createdAt),
          CASH_LABEL[item.type] ?? item.type,
          item.user.name,
          item.reason,
          money(item.amount),
        ]),
        chart: byValueDesc([...byType.entries()], (value) => value).map(([label, value]) => ({
          label,
          value,
          text: money(value),
        })),
        chartKind: "rank",
        chartMoney: true,
      }
    } else {
      grouped = moneyRanking(
        data.sales.map(([method, total]) => [methodLabel(method), total]),
        currency,
        "Medio de pago",
      )
    }
    report = {
      description: "Ventas cobradas por medio de pago, movimientos manuales y cierres del período.",
      chartTitle: group === "cierres" ? "Diferencias de cierre" : group === "movimientos" ? "Movimientos por tipo" : "Cobros por medio de pago",
      kpis: [
        { label: "Ingresos de caja", value: money(data.cashIn), tone: "emerald" },
        { label: "Egresos de caja", value: money(data.cashOut), tone: "red" },
        { label: "Aperturas", value: String(data.opened.length), tone: "sky" },
        { label: "Cierres", value: String(data.closed.length), tone: "indigo" },
      ],
      empty: "Sin movimientos en este período.",
      ...grouped,
    }
  } else if (area === "clientes") {
    const data = await customerReport(ctx, range, filter)
    let grouped: Omit<ReportPayload, "description" | "chartTitle" | "kpis" | "empty">
    if (group === "creditos") {
      const credits = [...data.credits].sort((a, b) => b.balance - a.balance)
      grouped = {
        columns: ["Cliente", "Saldo por cobrar", "Participación"],
        numeric: [1, 2],
        rows: credits.map((customer) => [customer.name, money(customer.balance), pct(customer.balance, data.receivable)]),
        footer: ["Total", money(data.receivable), data.receivable ? "100 %" : "—"],
        chart: credits.map((customer) => ({ label: customer.name, value: customer.balance, text: money(customer.balance) })),
        chartKind: "rank",
        chartMoney: true,
      }
    } else {
      const buyers = data.purchases
        .filter(([id]) => id !== "publico")
        .map(([, row]) => row)
        .sort((a, b) => b.total - a.total)
      const sum = buyers.reduce((acc, row) => acc + row.total, 0)
      grouped = {
        columns: ["Cliente", "Operaciones", "Compras", "Participación"],
        numeric: [1, 2, 3],
        rows: buyers.map((row) => [row.name, String(row.count), money(row.total), pct(row.total, sum)]),
        footer: ["Total", String(buyers.reduce((acc, row) => acc + row.count, 0)), money(sum), sum ? "100 %" : "—"],
        chart: buyers.map((row) => ({ label: row.name, value: row.total, text: money(row.total) })),
        chartKind: "rank",
        chartMoney: true,
      }
    }
    report = {
      description: "Compras de clientes registrados en el período (sin “Público”) y saldos a crédito actuales.",
      chartTitle: group === "creditos" ? "Saldos por cobrar" : "Mejores clientes",
      kpis: [
        { label: "Clientes", value: String(data.totalCustomers), tone: "sky" },
        { label: "Con compras", value: String(data.buyers), tone: "teal" },
        { label: "Frecuentes", value: String(data.frequent.length), tone: "violet" },
        { label: "Por cobrar", value: money(data.receivable), tone: data.receivable > 0 ? "amber" : "slate" },
      ],
      empty: "Sin clientes con movimiento en este período.",
      ...grouped,
    }
  } else {
    throw new AppError("Área de informe inválida")
  }

  return report
}

export function registerReportsRoutes(app: Express) {
  // Opciones de los filtros: cajas, vendedores y marcas del negocio.
  app.get("/api/reports/options", requireApiTenant, async (req: AuthedRequest, res) => {
    try {
      const ctx = req.tenant!
      if (!can(ctx.role, "reports", ctx.grants)) {
        res.status(403).json({ error: "Sin permiso de informes" })
        return
      }
      const [registers, members, brands] = await Promise.all([
        prisma.cashRegister.findMany({ where: { businessId: ctx.businessId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
        prisma.membership.findMany({ where: { businessId: ctx.businessId }, select: { userId: true, user: { select: { name: true, email: true } } } }),
        prisma.brand.findMany({ where: { businessId: ctx.businessId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      ])
      res.json({
        registers,
        users: members
          .filter((member) => member.user.email !== "configuracion@interno.fadey")
          .map((member) => ({ id: member.userId, name: member.user.name }))
          .sort((a, b) => a.name.localeCompare(b.name, "es")),
        brands,
      })
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) })
    }
  })

  // Descarga en Excel: un informe (área + grupo) o toda el área (todo=1), cada informe en su hoja.
  app.get("/api/reports/excel", requireApiTenant, async (req: AuthedRequest, res) => {
    try {
      const ctx = req.tenant!
      if (!can(ctx.role, "reports", ctx.grants)) {
        res.status(403).json({ error: "Sin permiso de informes" })
        return
      }
      const area = String(req.query.area ?? "")
      // Resumen del día: lo principal de ventas y caja en un solo Excel (para el cierre o para enviar).
      if (area === "dia") {
        const today = new Date().toLocaleDateString("en-CA")
        const date = String(req.query.desde ?? today)
        const business = await prisma.business.findFirst({ where: { id: ctx.businessId }, select: { name: true } })
        const book = new ExcelJS.Workbook()
        book.creator = "Punto Fadey"
        const sheets: [string, string, string][] = [
          ["ventas", "producto", "Ventas por producto"],
          ["ventas", "pago", "Por medio de pago"],
          ["ventas", "hora", "Ventas por hora"],
          ["rentabilidad", "producto", "Utilidad por producto"],
          ["caja", "movimientos", "Movimientos de caja"],
          ["caja", "cierres", "Cierres de caja"],
        ]
        for (const [sheetArea, group, title] of sheets) {
          const report = await buildReport(ctx, { area: sheetArea, grupo: group, desde: date, hasta: date })
          addReportSheet(book, title, `Resumen del día · ${title}`, `${business?.name ?? ""} · ${dayLabel(date)} · Generado ${new Date().toLocaleString("es-PE")}`, report)
        }
        res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        res.setHeader("Content-Disposition", `attachment; filename="resumen-del-dia-${date}.xlsx"`)
        res.send(Buffer.from(await book.xlsx.writeBuffer()))
        return
      }
      const info = REPORT_CATALOG[area]
      if (!info) throw new AppError("Área de informe inválida")
      const all = req.query.todo === "1"
      const groups = all ? info.groups : info.groups.filter((item) => item.id === String(req.query.grupo ?? "")).slice(0, 1)
      if (!groups.length) throw new AppError("Informe inválido")
      const business = await prisma.business.findFirst({ where: { id: ctx.businessId }, select: { name: true } })
      const from = String(req.query.desde ?? "")
      const to = String(req.query.hasta ?? "")
      const period = from && to ? `Del ${dayLabel(from)} al ${dayLabel(to)}` : "Período actual"
      const book = new ExcelJS.Workbook()
      book.creator = "Punto Fadey"
      for (const group of groups) {
        const report = await buildReport(ctx, { ...req.query, grupo: group.id })
        addReportSheet(book, group.label, `${info.title} · ${group.label}`, `${business?.name ?? ""} · ${period} · Generado ${new Date().toLocaleString("es-PE")}`, report)
      }
      const name = `informe-${area}${all ? "-completo" : `-${groups[0].id}`}${from && to ? `-${from}_${to}` : ""}.xlsx`
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      res.setHeader("Content-Disposition", `attachment; filename="${name}"`)
      res.send(Buffer.from(await book.xlsx.writeBuffer()))
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) })
    }
  })

  app.get("/api/reports", requireApiTenant, async (req: AuthedRequest, res) => {
    try {
      const ctx = req.tenant!
      if (!can(ctx.role, "reports", ctx.grants)) {
        res.status(403).json({ error: "Sin permiso de informes" })
        return
      }
      const query = req.query as Record<string, unknown>
      const report = await buildReport(ctx, query)
      res.json(await withComparison(ctx, query, report))
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) })
    }
  })
}
