import ExcelJS from "exceljs"
import { prisma } from "@/lib/db"
import { AppError } from "@/lib/errors"
import { correctExpiryGroups, setStock } from "@/lib/inventory"
import { formatMoney, formatQty, toQtyInt } from "@/lib/money"
import { assertCan } from "@/lib/roles"
import type { TenantContext } from "@/lib/types"

/**
 * Plantilla Excel de stock (Almacenes): se descarga con los productos tal como se ven en Almacenes,
 * el usuario cambia las cantidades de las columnas "Stock <almacén>" y la vuelve a subir.
 * Al subir se compara con el stock actual y solo se ajusta lo que cambió (movimiento ADJUST en el kardex).
 * Columna «Vence»: fecha de vencimiento del producto; si se cambia, todo su stock queda con esa fecha.
 */

const STOCK_PREFIX = "Stock "
const ID_HEADER = "ID (no modificar)"
const EXPIRY_HEADER = "Vence (dd/mm/aaaa)"

/** Fecha de un lote → "aaaa-mm-dd" (las fechas se guardan a medianoche local). */
export function isoDay(date: Date) {
  // Día UTC: sirve para las fechas a medianoche de Perú (05:00 UTC) y para las antiguas a medianoche UTC.
  return date.toISOString().slice(0, 10)
}

export function dayLabel(iso: string) {
  const [y, m, d] = iso.split("-")
  return `${d}/${m}/${y}`
}

/** Celda de fecha del Excel (fecha real o texto dd/mm/aaaa, d-m-aa, aaaa-mm-dd) → "aaaa-mm-dd", "" si vacía, null si no se entiende. */
export function readDay(value: ExcelJS.CellValue): string | null {
  if (value == null || value === "") return ""
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, "0")}-${String(value.getUTCDate()).padStart(2, "0")}`
  }
  if (typeof value === "object" && "result" in value) return readDay((value as { result?: ExcelJS.CellValue }).result ?? null)
  if (typeof value === "number") {
    // Número de serie de Excel (días desde 1899-12-30).
    const date = new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86_400_000)
    return readDay(date)
  }
  const text = cellText(value).trim()
  if (!text) return ""
  let y: number, m: number, d: number
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text)
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(text)
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])]
  else if (dmy) [d, m, y] = [Number(dmy[1]), Number(dmy[2]), Number(dmy[3]) < 100 ? 2000 + Number(dmy[3]) : Number(dmy[3])]
  else return null
  const date = new Date(Date.UTC(y, m - 1, d))
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d || y < 2000 || y > 2100) return null
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
}
export const STOCK_SHEET_REASON = "Ajuste por plantilla de stock"

async function sheetData(ctx: TenantContext) {
  const warehouses = await prisma.warehouse.findMany({
    where: { businessId: ctx.businessId, isActive: true },
    orderBy: [{ isDefault: "desc" }, { name: "asc" }],
    select: { id: true, name: true },
  })
  const products = await prisma.product.findMany({
    where: { businessId: ctx.businessId, isActive: true, variants: { none: { isActive: true } } },
    include: { brand: true, baseUnit: true, balances: { select: { warehouseId: true, quantity: true } } },
    orderBy: { name: "asc" },
  })
  // Fecha de vencimiento más próxima de cada producto (lotes con stock).
  const lots = await prisma.lot.findMany({
    where: { businessId: ctx.businessId, quantity: { gt: 0 }, expiresAt: { not: null } },
    select: { productId: true, expiresAt: true },
    orderBy: { expiresAt: "asc" },
  })
  const expiry = new Map<string, string>()
  const expiryDates = new Map<string, Set<string>>()
  for (const lot of lots) {
    if (!lot.expiresAt) continue
    const iso = isoDay(lot.expiresAt)
    if (!expiry.has(lot.productId)) expiry.set(lot.productId, iso)
    expiryDates.set(lot.productId, (expiryDates.get(lot.productId) ?? new Set()).add(iso))
  }
  return { warehouses, products, expiry, expiryDates }
}

export async function buildStockSheet(ctx: TenantContext) {
  assertCan(ctx, "adjust")
  const { warehouses, products, expiry } = await sheetData(ctx)
  const book = new ExcelJS.Workbook()
  book.creator = "Punto Fadey"
  const sheet = book.addWorksheet("Stock", { views: [{ state: "frozen", ySplit: 1 }] })

  const fixed = [
    { header: "Código", width: 14 },
    { header: "Producto", width: 42 },
    { header: "Marca", width: 18 },
    { header: "Unidad", width: 9 },
    { header: "Precio venta", width: 13 },
    { header: "P. compra", width: 12 },
  ]
  const stockCols = warehouses.map((warehouse) => ({ header: `${STOCK_PREFIX}${warehouse.name}`, width: Math.max(14, warehouse.name.length + 8) }))
  const columns = [...fixed, ...stockCols, { header: "Stock total", width: 12 }, { header: EXPIRY_HEADER, width: 14 }, { header: ID_HEADER, width: 28 }]
  const expiryCol = lastStockIndex(fixed.length, stockCols.length) + 2
  sheet.columns = columns.map((column) => ({ header: column.header, width: column.width }))

  const firstStock = fixed.length + 1
  const lastStock = fixed.length + stockCols.length
  for (const product of products) {
    const byWarehouse = new Map(product.balances.map((item) => [item.warehouseId, item.quantity]))
    const row = sheet.addRow([
      product.internalCode ?? "",
      product.name,
      product.brand?.name ?? "",
      product.baseUnit.symbol,
      formatMoney(product.salePrice, ctx.currency),
      formatMoney(product.costPrice, ctx.currency),
      ...warehouses.map((warehouse) => Number(formatQty(byWarehouse.get(warehouse.id) ?? 0))),
      null,
      expiry.has(product.id)
        ? (() => {
            const [y, m, d] = expiry.get(product.id)!.split("-").map(Number)
            return new Date(Date.UTC(y, m - 1, d))
          })()
        : null,
      product.id,
    ])
    const totalCell = row.getCell(lastStock + 1)
    if (stockCols.length) {
      const from = sheet.getColumn(firstStock).letter
      const to = sheet.getColumn(lastStock).letter
      totalCell.value = { formula: `SUM(${from}${row.number}:${to}${row.number})` }
    }
  }

  // Cuadro con líneas: encabezado oscuro, columnas de stock en amarillo (las que se editan), resto en gris claro.
  const border = { style: "thin" as const, color: { argb: "FF94A3B8" } }
  sheet.eachRow((row, rowNumber) => {
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.border = { top: border, left: border, bottom: border, right: border }
      if (rowNumber === 1) {
        cell.font = { bold: true, color: { argb: "FFFFFFFF" } }
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: colNumber >= firstStock && colNumber <= lastStock ? "FF0D9488" : colNumber === expiryCol ? "FFDC2626" : "FF1E293B" } }
        cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true }
        return
      }
      if (colNumber >= firstStock && colNumber <= lastStock) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF9C3" } }
        cell.font = { bold: true }
        cell.numFmt = "0.####"
      } else if (colNumber === lastStock + 1) {
        cell.numFmt = "0.####"
        cell.font = { bold: true }
      } else if (colNumber === expiryCol) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEE2E2" } }
        cell.numFmt = "dd/mm/yyyy"
        cell.font = { bold: true, color: { argb: "FFB91C1C" } }
      } else if (colNumber === columns.length) {
        cell.font = { color: { argb: "FF94A3B8" }, size: 8 }
      }
      if (colNumber >= 5 && colNumber !== 2 && colNumber !== 3) cell.alignment = { horizontal: colNumber === columns.length ? "left" : colNumber === expiryCol ? "center" : "right" }
    })
  })
  sheet.getRow(1).height = 30
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } }
  return Buffer.from(await book.xlsx.writeBuffer())
}

function lastStockIndex(fixedCount: number, stockCount: number) {
  return fixedCount + stockCount
}

function cellText(value: ExcelJS.CellValue): string {
  if (value == null) return ""
  if (typeof value === "object") {
    if ("result" in value) return cellText((value as { result?: ExcelJS.CellValue }).result ?? null)
    if ("richText" in value) return (value as ExcelJS.CellRichTextValue).richText.map((part) => part.text).join("")
    if ("text" in value) return String((value as { text: unknown }).text ?? "")
    if (value instanceof Date) return value.toISOString()
    return ""
  }
  return String(value).trim()
}

export type StockSheetDate = {
  productId: string
  product: string
  current: string
  next: string
  /** aaaa-mm-dd */
  nextIso: string
  /**
   * new: subió el stock → la fecha es solo de lo que entra (lo anterior conserva sus fechas).
   * fix: no subió el stock → corrige la fecha de todo el stock.
   */
  mode: "new" | "fix"
  /** Cantidad que entra por almacén (modo new). */
  added: { warehouseId: string; quantity: string }[]
  /** Explicación corta para la vista previa. */
  note: string
}

export type StockSheetChange = {
  productId: string
  product: string
  unit: string
  warehouseId: string
  warehouse: string
  current: string
  next: string
  diff: string
}

/** Lee la plantilla subida y devuelve los cambios respecto al stock actual (sin guardar nada). */
export async function readStockSheet(ctx: TenantContext, file: Buffer) {
  assertCan(ctx, "adjust")
  const book = new ExcelJS.Workbook()
  try {
    await book.xlsx.load(file as unknown as ArrayBuffer)
  } catch {
    throw new AppError("No se pudo leer el archivo. Sube la plantilla en formato Excel (.xlsx).")
  }
  const sheet = book.worksheets[0]
  if (!sheet) throw new AppError("El archivo no tiene hojas")
  const { warehouses, products, expiry, expiryDates } = await sheetData(ctx)
  const byId = new Map(products.map((product) => [product.id, product]))
  const byName = new Map(products.map((product) => [product.name.trim().toUpperCase(), product]))
  const warehouseByName = new Map(warehouses.map((warehouse) => [warehouse.name.trim().toUpperCase(), warehouse]))

  const header = sheet.getRow(1)
  let idCol = 0
  let nameCol = 0
  let expiryCol = 0
  const stockCols: { col: number; warehouse: (typeof warehouses)[number] }[] = []
  const unknownWarehouses: string[] = []
  header.eachCell((cell, col) => {
    const text = cellText(cell.value)
    const upper = text.toUpperCase()
    if (upper.startsWith("ID")) idCol = col
    else if (upper === "PRODUCTO") nameCol = col
    else if (upper.startsWith("VENCE") || upper.startsWith("VENCIMIENTO")) expiryCol = col
    else if (upper.startsWith(STOCK_PREFIX.toUpperCase()) && upper !== "STOCK TOTAL") {
      const warehouse = warehouseByName.get(text.slice(STOCK_PREFIX.length).trim().toUpperCase())
      if (warehouse) stockCols.push({ col, warehouse })
      else unknownWarehouses.push(text)
    }
  })
  if (!stockCols.length && !expiryCol) throw new AppError("No encontré columnas de stock. Usa la plantilla descargada desde Almacenes.")
  if (!idCol && !nameCol) throw new AppError("No encontré la columna Producto ni la columna ID")

  const changes: StockSheetChange[] = []
  const dates: StockSheetDate[] = []
  const errors: string[] = unknownWarehouses.map((name) => `Columna "${name}": ese almacén no existe, se ignoró`)
  let rows = 0
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return
    const id = idCol ? cellText(row.getCell(idCol).value) : ""
    const name = nameCol ? cellText(row.getCell(nameCol).value) : ""
    if (!id && !name) return
    rows++
    const product = byId.get(id) ?? byName.get(name.toUpperCase())
    if (!product) {
      errors.push(`Fila ${rowNumber}: no encontré el producto "${name || id}"`)
      return
    }
    const day = expiryCol ? readDay(row.getCell(expiryCol).value) : ""
    if (day === null) errors.push(`Fila ${rowNumber} (${product.name}): la fecha de vencimiento no se entiende (usa dd/mm/aaaa)`)
    const changesBefore = changes.length
    const balances = new Map(product.balances.map((item) => [item.warehouseId, item.quantity]))
    for (const { col, warehouse } of stockCols) {
      const raw = cellText(row.getCell(col).value).replace(/\s/g, "").replace(",", ".")
      if (raw === "") continue
      if (raw.startsWith("-")) {
        errors.push(`Fila ${rowNumber} (${product.name}): la cantidad en ${warehouse.name} no puede ser negativa`)
        continue
      }
      let next: number
      try {
        next = toQtyInt(raw)
      } catch {
        errors.push(`Fila ${rowNumber} (${product.name}): "${raw}" no es una cantidad válida en ${warehouse.name}`)
        continue
      }
      if (!Number.isFinite(next) || next < 0) {
        errors.push(`Fila ${rowNumber} (${product.name}): la cantidad en ${warehouse.name} no puede ser negativa`)
        continue
      }
      const current = balances.get(warehouse.id) ?? 0
      if (next === current) continue
      const diff = next - current
      changes.push({
        productId: product.id,
        product: product.name,
        unit: product.baseUnit.symbol,
        warehouseId: warehouse.id,
        warehouse: warehouse.name,
        current: formatQty(current),
        next: formatQty(next),
        diff: `${diff > 0 ? "+" : "-"}${formatQty(Math.abs(diff))}`,
      })
    }
    if (day && day !== expiry.get(product.id)) {
      const current = expiry.get(product.id)
      const unit = product.baseUnit.symbol
      const added = changes
        .slice(changesBefore)
        .filter((change) => change.diff.startsWith("+"))
        .map((change) => ({ warehouseId: change.warehouseId, quantity: change.diff.slice(1) }))
      const total = (balances: Map<string, number>) => [...balances.values()].reduce((sum, value) => sum + value, 0)
      if (added.length) {
        const addedText = added.map((item) => item.quantity).reduce((sum, value) => sum + Number(value), 0)
        const kept = formatQty(total(balances))
        dates.push({
          productId: product.id,
          product: product.name,
          current: current ? dayLabel(current) : "Sin fecha",
          next: dayLabel(day),
          nextIso: day,
          mode: "new",
          added,
          note:
            total(balances) > 0
              ? `Mercadería nueva: ${addedText} ${unit} vencen el ${dayLabel(day)}. Las ${kept} ${unit} que ya tenías conservan su fecha.`
              : `Mercadería nueva: ${addedText} ${unit} vencen el ${dayLabel(day)}.`,
        })
      } else if (total(balances) > 0) {
        const several = (expiryDates.get(product.id)?.size ?? 0) > 1
        dates.push({
          productId: product.id,
          product: product.name,
          current: current ? dayLabel(current) : "Sin fecha",
          next: dayLabel(day),
          nextIso: day,
          mode: "fix",
          added: [],
          note: several
            ? `Corrección: tenía varias fechas; todo el stock quedará con ${dayLabel(day)}. Si son fechas distintas, súbele la cantidad nueva en vez de cambiar la fecha.`
            : `Corrección: todo el stock (${formatQty(total(balances))} ${unit}) quedará con ${dayLabel(day)}.`,
        })
      } else {
        errors.push(`Fila ${rowNumber} (${product.name}): sin stock; la fecha se registra cuando entre mercadería`)
      }
    }
  })
  return { rows, changes, dates, errors }
}

/** Aplica los cambios de la plantilla: un ajuste por producto y almacén. Los que fallan se informan y no detienen al resto. */
export async function applyStockSheet(ctx: TenantContext, file: Buffer) {
  const read = await readStockSheet(ctx, file)
  const warehouseNames = new Map(read.changes.map((change) => [change.warehouseId, change.warehouse]))
  const products = await prisma.product.findMany({
    where: { businessId: ctx.businessId, id: { in: [...new Set(read.changes.map((change) => change.productId))] } },
    select: { id: true, baseUnitId: true },
  })
  const baseUnit = new Map(products.map((product) => [product.id, product.baseUnitId]))
  let applied = 0
  const failed: string[] = []
  for (const change of read.changes) {
    try {
      await setStock(
        { ...ctx, warehouseId: change.warehouseId, warehouseName: warehouseNames.get(change.warehouseId) ?? ctx.warehouseName },
        { productId: change.productId, presentationId: `unit:${baseUnit.get(change.productId)}`, quantity: change.next, reason: STOCK_SHEET_REASON },
      )
      applied++
    } catch (error) {
      failed.push(`${change.product} (${change.warehouse}): ${error instanceof Error ? error.message : "no se pudo ajustar"}`)
    }
  }
  // Fechas de vencimiento (después de ajustar el stock):
  // - new: solo lo que entró recibe la fecha nueva; lo anterior conserva sus fechas.
  // - fix: todo el stock de cada almacén queda con la fecha.
  let datesApplied = 0
  for (const item of read.dates) {
    if (item.mode === "new") {
      try {
        for (const add of item.added) {
          const warehouse = warehouseNames.get(add.warehouseId) ?? ctx.warehouseName
          const owned = await prisma.lot.findMany({
            where: { businessId: ctx.businessId, warehouseId: add.warehouseId, productId: item.productId, quantity: { gt: 0 }, expiresAt: { not: null } },
          })
          await correctExpiryGroups(
            { ...ctx, warehouseId: add.warehouseId, warehouseName: warehouse },
            {
              productId: item.productId,
              lots: [
                ...owned.map((lot) => ({ id: lot.id, expiresAt: isoDay(lot.expiresAt!), quantity: formatQty(lot.quantity) })),
                { expiresAt: item.nextIso, quantity: add.quantity },
              ],
            },
          )
        }
        datesApplied++
      } catch (error) {
        failed.push(`${item.product} (vencimiento): ${error instanceof Error ? error.message : "no se pudo guardar"}`)
      }
      continue
    }
    const balances = await prisma.stockBalance.findMany({
      where: { businessId: ctx.businessId, productId: item.productId, quantity: { gt: 0 } },
      include: { warehouse: { select: { name: true } } },
    })
    if (!balances.length) {
      failed.push(`${item.product}: sin stock, la fecha se registra al recibir la compra`)
      continue
    }
    try {
      for (const balance of balances) {
        await correctExpiryGroups(
          { ...ctx, warehouseId: balance.warehouseId, warehouseName: balance.warehouse.name },
          { productId: item.productId, lots: [{ expiresAt: item.nextIso, quantity: formatQty(balance.quantity) }] },
        )
      }
      datesApplied++
    } catch (error) {
      failed.push(`${item.product} (vencimiento): ${error instanceof Error ? error.message : "no se pudo guardar"}`)
    }
  }
  return { applied, datesApplied, failed, errors: read.errors }
}
