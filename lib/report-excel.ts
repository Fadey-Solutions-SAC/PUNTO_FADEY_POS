import ExcelJS from "exceljs"

/** Lo mínimo del informe que necesita el Excel (el mismo que ve la pantalla). */
export type ReportForExcel = {
  description: string
  kpis: { label: string; value: string }[]
  columns: string[]
  numeric: number[]
  rows: string[][]
  footer?: string[]
  empty: string
}

/** Áreas y sus informes (los mismos nombres que la pantalla Informes). */
export const REPORT_CATALOG: Record<string, { title: string; groups: { id: string; label: string }[] }> = {
  ventas: {
    title: "Ventas",
    groups: [
      { id: "dia", label: "Por día" },
      { id: "lista", label: "Venta por venta" },
      { id: "producto", label: "Por producto" },
      { id: "marca", label: "Por marca" },
      { id: "pago", label: "Por medio de pago" },
      { id: "usuario", label: "Por usuario" },
      { id: "hora", label: "Por hora" },
      { id: "semana", label: "Por día de la semana" },
    ],
  },
  rentabilidad: {
    title: "Rentabilidad",
    groups: [
      { id: "producto", label: "Por producto" },
      { id: "marca", label: "Por marca" },
      { id: "periodo", label: "Por día" },
    ],
  },
  compras: {
    title: "Compras",
    groups: [
      { id: "proveedor", label: "Por proveedor" },
      { id: "fecha", label: "Por fecha" },
      { id: "producto", label: "Por producto" },
      { id: "documentos", label: "Documentos" },
    ],
  },
  inventario: {
    title: "Inventario",
    groups: [
      { id: "existencias", label: "Existencias" },
      { id: "entradas", label: "Entradas" },
      { id: "salidas", label: "Salidas" },
      { id: "transferencias", label: "Transferencias" },
      { id: "ajustes", label: "Ajustes" },
      { id: "mermas", label: "Mermas" },
      { id: "conteo_ciego", label: "Inventario ciego" },
      { id: "conteo_correccion", label: "Corrección de stock" },
      { id: "conteo_faltas", label: "Faltas y sobras" },
      { id: "vencimientos", label: "Productos a vencer" },
      { id: "sin_movimiento", label: "Sin movimiento" },
    ],
  },
  caja: {
    title: "Caja",
    groups: [
      { id: "medios", label: "Medios de pago" },
      { id: "movimientos", label: "Movimientos" },
      { id: "cierres", label: "Cierres" },
    ],
  },
  clientes: {
    title: "Clientes",
    groups: [
      { id: "compras", label: "Mejores clientes" },
      { id: "creditos", label: "Créditos" },
      { id: "antiguedad", label: "Deudas por antigüedad" },
    ],
  },
}

const BORDER = { style: "thin" as const, color: { argb: "FFCBD5E1" } }
const MONEY_FORMAT = '"S/" #,##0.00'
const DOLLAR_FORMAT = '"$" #,##0.00'

/** "S/ 1,234.50" → 1234.5 · "12.5 %" → 0.125 · "7" o "7 und" → 7. Si no es número, null. */
export function asNumber(text: string): { value: number; format: string } | null {
  const t = text.trim()
  if (!t || t === "—") return null
  const negative = t.startsWith("-") || /^(S\/|\$)\s*-/.test(t)
  if (t.endsWith("%")) {
    const n = Number(t.replace(/[%\s]/g, "").replace(",", "."))
    return Number.isFinite(n) ? { value: n / 100, format: "0.0%" } : null
  }
  if (/^-?\s*(S\/|\$)/.test(t)) {
    const n = Number(t.replace(/[^0-9.]/g, ""))
    if (!Number.isFinite(n)) return null
    return { value: negative ? -n : n, format: t.includes("$") ? DOLLAR_FORMAT : MONEY_FORMAT }
  }
  const plain = t.replace(/\s[a-zA-Z]+$/, "")
  if (/^-?[0-9][0-9,]*(\.[0-9]+)?$/.test(plain)) {
    const n = Number(plain.replace(/,/g, ""))
    return Number.isFinite(n) ? { value: n, format: Number.isInteger(n) ? "#,##0" : "#,##0.####" } : null
  }
  return null
}

/** Agrega una hoja con el informe: título, período, resumen (KPIs) y la tabla con líneas y total. */
export function addReportSheet(book: ExcelJS.Workbook, name: string, title: string, subtitle: string, report: ReportForExcel) {
  const sheet = book.addWorksheet(name.replace(/[\\/?*[\]:]/g, " ").slice(0, 31))
  const width = Math.max(report.columns.length + 1, 4)
  const banner = (row: number, text: string, font: Partial<ExcelJS.Font>) => {
    sheet.mergeCells(row, 1, row, width)
    const cell = sheet.getCell(row, 1)
    cell.value = text
    cell.font = font
  }
  banner(1, title, { bold: true, size: 15, color: { argb: "FF0F172A" } })
  banner(2, subtitle, { color: { argb: "FF475569" } })
  banner(3, report.description, { italic: true, size: 9, color: { argb: "FF64748B" } })

  // Resumen: etiqueta arriba, valor abajo.
  let row = 5
  report.kpis.forEach((kpi, index) => {
    const head = sheet.getCell(row, index + 1)
    head.value = kpi.label
    head.font = { size: 9, color: { argb: "FF475569" } }
    head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } }
    head.border = { top: BORDER, left: BORDER, right: BORDER }
    const cell = sheet.getCell(row + 1, index + 1)
    const n = asNumber(kpi.value)
    cell.value = n ? n.value : kpi.value
    if (n) cell.numFmt = n.format
    cell.font = { bold: true, size: 12, color: { argb: "FF0D9488" } }
    cell.border = { bottom: BORDER, left: BORDER, right: BORDER }
  })
  if (report.kpis.length) row += 3

  // Tabla con encabezado oscuro.
  const headerRow = sheet.getRow(row)
  ;["#", ...report.columns].forEach((column, index) => {
    const cell = headerRow.getCell(index + 1)
    cell.value = column
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } }
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } }
    cell.alignment = { vertical: "middle", horizontal: index > 0 && report.numeric.includes(index - 1) ? "right" : "left" }
    cell.border = { top: BORDER, left: BORDER, bottom: BORDER, right: BORDER }
  })
  headerRow.height = 20
  const firstData = row + 1
  if (!report.rows.length) banner(firstData, report.empty, { italic: true, color: { argb: "FF64748B" } })

  const writeRow = (r: number, values: string[], index: number | null, total = false) => {
    const line = sheet.getRow(r)
    const first = line.getCell(1)
    first.value = index ?? ""
    first.font = { size: 9, color: { argb: "FF94A3B8" } }
    first.border = { top: BORDER, left: BORDER, bottom: BORDER, right: BORDER }
    values.forEach((text, c) => {
      const cell = line.getCell(c + 2)
      const n = report.numeric.includes(c) ? asNumber(text) : null
      cell.value = n ? n.value : text
      if (n) cell.numFmt = n.format
      cell.alignment = { horizontal: report.numeric.includes(c) ? "right" : "left", vertical: "top", wrapText: c === 0 }
      cell.border = { top: BORDER, left: BORDER, bottom: BORDER, right: BORDER }
      if (total) {
        cell.font = { bold: true }
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE6F7F5" } }
      } else if (n && n.value < 0) cell.font = { color: { argb: "FFB91C1C" } }
    })
    if (total) first.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE6F7F5" } }
  }
  report.rows.forEach((values, i) => writeRow(firstData + i, values, i + 1))
  if (report.footer && report.rows.length) writeRow(firstData + report.rows.length, report.footer, null, true)

  // Anchos según el texto más largo de cada columna.
  sheet.getColumn(1).width = 5
  report.columns.forEach((column, c) => {
    const longest = Math.max(column.length, ...report.rows.slice(0, 300).map((values) => (values[c] ?? "").length), (report.footer?.[c] ?? "").length)
    sheet.getColumn(c + 2).width = Math.min(48, Math.max(10, longest + 2))
  })
  sheet.views = [{ state: "frozen", ySplit: row }]
  if (report.rows.length) sheet.autoFilter = { from: { row, column: 1 }, to: { row, column: report.columns.length + 1 } }
  sheet.pageSetup = {
    orientation: report.columns.length > 5 ? "landscape" : "portrait",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    printTitlesRow: `${row}:${row}`,
  }
  return sheet
}
