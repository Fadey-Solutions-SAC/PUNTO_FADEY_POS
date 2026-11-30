import { useEffect, useMemo, useState } from "react"
import { useLocation, useNavigate, useSearchParams } from "react-router-dom"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Boxes,
  ChevronLeft,
  Filter,
  Search,
  X,
  ChevronRight,
  Download,
  FileSpreadsheet,
  PiggyBank,
  Printer,
  TrendingUp,
  Truck,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react"
import { downloadStockSheet as downloadFile, getReport, getReportOptions, reportQuery, type ReportData, type ReportTone } from "../api"
import { PALETTE, tint } from "../colors"
import { ExpiryCorrection } from "../components/ExpiryCorrection"

const AREAS: { id: string; title: string; text: string; icon: LucideIcon; color: string }[] = [
  { id: "ventas", title: "Ventas", text: "Ingresos, operaciones, productos y medios de pago.", icon: TrendingUp, color: "#0d9488" },
  { id: "rentabilidad", title: "Rentabilidad", text: "Costo de lo vendido, mermas, utilidad y margen.", icon: PiggyBank, color: "#8b5cf6" },
  { id: "compras", title: "Compras", text: "Proveedores, documentos y cuentas por pagar.", icon: Truck, color: "#6366f1" },
  { id: "inventario", title: "Inventario", text: "Existencias, valor y movimientos de stock.", icon: Boxes, color: "#0ea5e9" },
  { id: "caja", title: "Caja", text: "Cobros por medio, movimientos y cierres.", icon: Wallet, color: "#10b981" },
  { id: "clientes", title: "Clientes", text: "Mejores clientes y saldos a crédito.", icon: Users, color: "#f59e0b" },
]

const GROUPS: Record<string, { id: string; label: string }[]> = {
  ventas: [
    { id: "dia", label: "Por día" },
    { id: "lista", label: "Venta por venta" },
    { id: "producto", label: "Por producto" },
    { id: "marca", label: "Por marca" },
    { id: "pago", label: "Por medio de pago" },
    { id: "usuario", label: "Por usuario" },
    { id: "hora", label: "Por hora" },
    { id: "semana", label: "Por día de la semana" },
  ],
  rentabilidad: [
    { id: "producto", label: "Por producto" },
    { id: "marca", label: "Por marca" },
    { id: "periodo", label: "Por día" },
  ],
  compras: [
    { id: "proveedor", label: "Por proveedor" },
    { id: "fecha", label: "Por fecha" },
    { id: "producto", label: "Por producto" },
    { id: "documentos", label: "Documentos" },
  ],
  inventario: [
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
  caja: [
    { id: "medios", label: "Medios de pago" },
    { id: "movimientos", label: "Movimientos" },
    { id: "cierres", label: "Cierres" },
  ],
  clientes: [
    { id: "compras", label: "Mejores clientes" },
    { id: "creditos", label: "Créditos" },
    { id: "antiguedad", label: "Deudas por antigüedad" },
  ],
}

/** Informes que son una foto del momento: no usan las fechas. */
const SNAPSHOT = new Set(["inventario/existencias", "inventario/vencimientos", "inventario/sin_movimiento", "clientes/creditos", "clientes/antiguedad"])

/** Indicadores donde subir es malo (costos, gastos, deudas…): la flecha se pinta al revés. */
const LOWER_IS_BETTER = /costo|egreso|gasto|merma|devoluc|anulad|faltante|vencid|por cobrar|por pagar|atrasad|parado|sin venta|floja/i

/** Filtros por área: caja, vendedor y marca. */
const FILTERS: Record<string, ("caja" | "usuario" | "marca")[]> = {
  ventas: ["caja", "usuario", "marca"],
  rentabilidad: ["caja", "usuario", "marca"],
  caja: ["usuario"],
  compras: ["usuario"],
}

const TONES: Record<ReportTone, string> = {
  teal: "#0d9488",
  indigo: "#6366f1",
  emerald: "#10b981",
  red: "#ef4444",
  amber: "#f59e0b",
  violet: "#8b5cf6",
  sky: "#0ea5e9",
  rose: "#e11d48",
  slate: "#64748b",
}

function iso(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${date.getFullYear()}-${month}-${day}`
}

function presets() {
  const now = new Date()
  const today = iso(now)
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const week = new Date(now)
  week.setDate(now.getDate() - 6)
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
  const prevStart = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  const prevEnd = new Date(now.getFullYear(), now.getMonth(), 0)
  return [
    { id: "hoy", label: "Hoy", desde: today, hasta: today },
    { id: "ayer", label: "Ayer", desde: iso(yesterday), hasta: iso(yesterday) },
    { id: "7d", label: "Últimos 7 días", desde: iso(week), hasta: today },
    { id: "mes", label: "Este mes", desde: iso(monthStart), hasta: today },
    { id: "mesant", label: "Mes anterior", desde: iso(prevStart), hasta: iso(prevEnd) },
  ]
}

function fmtDate(value: string) {
  const [y, m, d] = value.split("-")
  return `${d}/${m}/${y}`
}

function escapeHtml(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/** Imprimir o guardar como PDF: el informe en una hoja limpia (título, período, resumen y tabla). */
function printReport(title: string, period: string, report: ReportData, color: string) {
  const frame = document.createElement("iframe")
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0"
  document.body.appendChild(frame)
  const doc = frame.contentDocument
  if (!doc || !frame.contentWindow) return frame.remove()
  const head = ["#", ...report.columns]
  const align = (index: number) => (report.numeric.includes(index) ? "right" : "left")
  const body = report.rows
    .map((row, i) => `<tr><td class="n">${i + 1}</td>${row.map((cell, c) => `<td style="text-align:${align(c)}">${escapeHtml(cell)}</td>`).join("")}</tr>`)
    .join("")
  const foot = report.footer
    ? `<tr class="t"><td></td>${report.footer.map((cell, c) => `<td style="text-align:${align(c)}">${escapeHtml(cell)}</td>`).join("")}</tr>`
    : ""
  const kpis = report.kpis.map((kpi) => `<div class="k"><span>${escapeHtml(kpi.label)}</span><b>${escapeHtml(kpi.value)}</b></div>`).join("")
  doc.open()
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
    @page{margin:12mm} body{font-family:system-ui,Segoe UI,Arial,sans-serif;color:#0f172a;margin:0;font-size:11px}
    h1{font-size:18px;margin:0;color:${color}} .p{color:#475569;margin:2px 0 2px} .d{color:#64748b;font-style:italic;margin:0 0 10px}
    .ks{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px} .k{border:1px solid #cbd5e1;border-radius:6px;padding:4px 8px;min-width:90px}
    .k span{display:block;color:#64748b;font-size:9px} .k b{font-size:13px;color:${color}}
    table{width:100%;border-collapse:collapse} th{background:#1e293b;color:#fff;text-align:left;padding:4px 6px}
    td{border:1px solid #cbd5e1;padding:3px 6px;vertical-align:top} td.n{color:#94a3b8;width:20px;text-align:center}
    tr.t td{font-weight:700;background:#e6f7f5} thead{display:table-header-group}
  </style></head><body><h1>${escapeHtml(title)}</h1><p class="p">${escapeHtml(period)}</p><p class="d">${escapeHtml(report.description)}</p>
  <div class="ks">${kpis}</div>
  ${report.rows.length ? `<table><thead><tr>${head.map((h, i) => `<th style="text-align:${i ? align(i - 1) : "center"}">${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${body}${foot}</tbody></table>` : `<p>${escapeHtml(report.empty)}</p>`}
  </body></html>`)
  doc.close()
  const win = frame.contentWindow
  window.setTimeout(() => {
    win.focus()
    win.print()
    window.setTimeout(() => frame.remove(), 1500)
  }, 80)
}

/** fixedArea «inventario»: los informes de inventario en su propia área (Inventario → Informes de inventario). */
export function ReportsPage({ fixedArea }: { fixedArea?: string } = {}) {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()

  /** Abrir una fila: otro informe (p. ej. las ventas de ese día) o la venta completa. */
  function openRow(link: string) {
    if (link.startsWith("report:")) {
      const next = new URLSearchParams(link.slice("report:".length))
      if (fixedArea) next.delete("area")
      setParams(next)
      window.scrollTo({ top: 0, behavior: "smooth" })
    } else navigate(link, { state: { from: `${location.pathname}${location.search}` } })
  }
  const visibleAreas = fixedArea ? AREAS.filter((item) => item.id === fixedArea) : AREAS.filter((item) => item.id !== "inventario")
  const requested = params.get("area") ?? ""
  const area = fixedArea ?? (visibleAreas.some((item) => item.id === requested) ? requested : visibleAreas[0].id)
  const areaInfo = AREAS.find((item) => item.id === area)
  const groups = GROUPS[area] ?? []
  const grupo = groups.some((item) => item.id === params.get("grupo")) ? params.get("grupo")! : groups[0]?.id ?? ""
  const ranges = useMemo(() => presets(), [])
  const desde = params.get("desde") || ranges[3].desde
  const hasta = params.get("hasta") || ranges[3].hasta
  const [report, setReport] = useState<ReportData | null>(null)
  const [error, setError] = useState("")
  const [pending, setPending] = useState(false)
  // Productos a vencer: ventana «Corrección de informe» y recarga al guardar.
  const [correcting, setCorrecting] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [downloading, setDownloading] = useState("")
  // Filtros extra (en la dirección, para compartir el mismo informe) y sus opciones.
  const filters = { caja: params.get("caja") ?? "", usuario: params.get("usuario") ?? "", marca: params.get("marca") ?? "", dias: params.get("dias") ?? "" }
  const [options, setOptions] = useState<{ registers: { id: string; name: string }[]; users: { id: string; name: string }[]; brands: { id: string; name: string }[] } | null>(null)
  const areaFilters = FILTERS[area] ?? []
  const activeFilters = areaFilters.filter((key) => filters[key]).length
  const snapshot = SNAPSHOT.has(`${area}/${grupo}`)
  // Detalle: buscar y ordenar por columna.
  const [search, setSearch] = useState("")
  const [sort, setSort] = useState<{ column: number; dir: "asc" | "desc" } | null>(null)

  useEffect(() => {
    if (!areaFilters.length || options) return
    getReportOptions()
      .then(setOptions)
      .catch(() => setOptions({ registers: [], users: [], brands: [] }))
  }, [areaFilters.length, options])

  useEffect(() => {
    setSearch("")
    setSort(null)
  }, [area, grupo])

  // El informe elegido siempre a la vista en la fila de informes (Inventario tiene 10).
  useEffect(() => {
    document.querySelector('[data-active-report="1"]')?.scrollIntoView({ inline: "center", block: "nearest" })
  }, [grupo])

  async function onExcel(all: boolean) {
    setDownloading(all ? "todo" : "uno")
    setError("")
    try {
      const query = reportQuery({ area, grupo, desde, hasta, ...filters })
      if (all) query.set("todo", "1")
      await downloadFile(`/api/reports/excel?${query.toString()}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo descargar")
    } finally {
      setDownloading("")
    }
  }

  function update(patch: Record<string, string>) {
    // En el área fija (Inventario) no se guarda «area» en la dirección. Al cambiar de área se limpian los filtros.
    const keep = patch.area !== undefined && patch.area !== area ? {} : { caja: params.get("caja") ?? "", usuario: params.get("usuario") ?? "", marca: params.get("marca") ?? "", dias: params.get("dias") ?? "" }
    const next = { area: fixedArea ? "" : area, grupo, desde, hasta, ...keep, ...patch }
    setParams(Object.fromEntries(Object.entries(next).filter(([, value]) => value)) as Record<string, string>)
  }

  useEffect(() => {
    if (!areaInfo) {
      setReport(null)
      return
    }
    let cancelled = false
    setPending(true)
    setError("")
    getReport({ area, grupo, desde, hasta, ...filters })
      .then((data) => {
        if (!cancelled) setReport(data)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Error")
      })
      .finally(() => {
        if (!cancelled) setPending(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [area, areaInfo, grupo, desde, hasta, reloadKey, filters.caja, filters.usuario, filters.marca, filters.dias])

  const visibleRows = useMemo(() => {
    if (!report) return []
    const term = search.trim().toLowerCase()
    const list = report.rows.map((row, index) => ({ row, index })).filter(({ row }) => !term || row.some((cell) => cell.toLowerCase().includes(term)))
    if (!sort) return list
    const numeric = report.numeric.includes(sort.column)
    const value = (cell: string) => {
      const n = Number(cell.replace(/[^0-9.-]/g, ""))
      return Number.isFinite(n) ? n : 0
    }
    return [...list].sort((a, b) => {
      const x = a.row[sort.column] ?? ""
      const y = b.row[sort.column] ?? ""
      const order = numeric ? value(x) - value(y) : x.localeCompare(y, "es", { numeric: true })
      return sort.dir === "asc" ? order : -order
    })
  }, [report, search, sort])

  if (!areaInfo) return null

  const color = areaInfo.color
  const activePreset = ranges.find((item) => item.desde === desde && item.hasta === hasta)?.id
  const Icon = areaInfo.icon

  return (
    <div className="space-y-3">
      {/* Teléfono: selector del tipo de informe. */}
      {visibleAreas.length > 1 ? (
        <label className="block md:hidden">
          <span className="text-xs font-semibold text-slate-500">Tipo de informe</span>
          <select
            className="mt-1 h-11 w-full rounded-xl border border-slate-300 bg-white px-2 text-sm font-semibold text-[var(--pf-navy)]"
            value={area}
            onChange={(event) => update({ area: event.target.value, grupo: "" })}
          >
            {visibleAreas.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <div className={`grid gap-4 ${visibleAreas.length > 1 ? "md:grid-cols-[210px_minmax(0,1fr)]" : ""}`}>
        {/* PC y tablet: panel lateral solo con el botón de cada tipo de informe. */}
        {visibleAreas.length > 1 ? (
          <aside className="hidden self-start rounded-2xl border border-slate-200 bg-white p-2 shadow-sm md:sticky md:top-4 md:block">
            {visibleAreas.map((item) => {
              const AreaIcon = item.icon
              const active = item.id === area
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => update({ area: item.id, grupo: "" })}
                  className="mb-1 flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-semibold transition hover:bg-slate-50"
                  style={active ? { background: tint(item.color, 0.15), color: item.color } : { color: "#475569" }}
                >
                  <span
                    className="grid size-8 shrink-0 place-items-center rounded-lg"
                    style={active ? { background: item.color, color: "#fff" } : { background: tint(item.color, 0.12), color: item.color }}
                  >
                    <AreaIcon size={16} />
                  </span>
                  {item.title}
                </button>
              )
            })}
          </aside>
        ) : null}

        <div className="min-w-0 space-y-4">
          {/* Informe elegido con sus filtros a la derecha; la información va abajo. */}
          <section className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border bg-white p-3 shadow-sm" style={{ borderColor: tint(color, 0.3) }}>
            <div className="flex min-w-0 items-center gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl text-white shadow-sm" style={{ background: color }}>
                <Icon size={20} />
              </span>
              <div className="min-w-0">
                <p className="text-lg font-semibold text-[var(--pf-navy)]">
                  {areaInfo.title}
                  {groups.length > 1 ? <span className="font-normal text-slate-500"> · {groups.find((item) => item.id === grupo)?.label}</span> : null}
                </p>
                <p className="text-xs text-slate-500">
                  Del <b className="text-slate-700">{fmtDate(desde)}</b> al <b className="text-slate-700">{fmtDate(hasta)}</b>
                  {report ? ` · ${report.description}` : ""}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              {snapshot ? (
                <p className="max-w-xs self-center rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-500">Muestra cómo está ahora: no depende de las fechas.</p>
              ) : null}
              {area === "inventario" && grupo === "sin_movimiento" ? (
                <div className="flex gap-1 self-end" role="group" aria-label="Días sin vender">
                  {["30", "60", "90"].map((value) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => update({ dias: value === "30" ? "" : value })}
                      className="h-9 rounded-lg px-2.5 text-xs font-semibold ring-1"
                      style={(filters.dias || "30") === value ? { background: color, color: "#fff", boxShadow: `0 0 0 1px ${color}` } : { background: "#fff", color: "#475569", boxShadow: "0 0 0 1px #e2e8f0" }}
                    >
                      {value} días
                    </button>
                  ))}
                </div>
              ) : null}
              <div className={`flex flex-wrap gap-1 ${snapshot ? "hidden" : ""}`}>
                {ranges.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => update({ desde: item.desde, hasta: item.hasta })}
                    className="h-9 rounded-lg px-2.5 text-xs font-semibold ring-1 transition"
                    style={
                      activePreset === item.id
                        ? { background: color, color: "#fff", boxShadow: `0 0 0 1px ${color}` }
                        : { background: "#fff", color: "#475569", boxShadow: "0 0 0 1px #e2e8f0" }
                    }
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <label className={`text-xs font-medium text-slate-500 ${snapshot ? "hidden" : ""}`}>
                Desde
                <input
                  type="date"
                  className="mt-1 block h-9 rounded-lg border border-slate-200 px-2 text-sm text-slate-800"
                  value={desde}
                  max={hasta}
                  onChange={(event) => event.target.value && update({ desde: event.target.value })}
                />
              </label>
              <label className={`text-xs font-medium text-slate-500 ${snapshot ? "hidden" : ""}`}>
                Hasta
                <input
                  type="date"
                  className="mt-1 block h-9 rounded-lg border border-slate-200 px-2 text-sm text-slate-800"
                  value={hasta}
                  min={desde}
                  onChange={(event) => event.target.value && update({ hasta: event.target.value })}
                />
              </label>
              {area === "inventario" && grupo === "vencimientos" ? (
                <button
                  type="button"
                  onClick={() => setCorrecting(true)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-500 px-3 text-sm font-semibold text-white shadow-sm hover:bg-amber-600"
                >
                  Corrección de informe
                </button>
              ) : null}
              {report ? (
                <>
                  <button
                    type="button"
                    disabled={Boolean(downloading)}
                    onClick={() => void onExcel(false)}
                    title="Descargar este informe en Excel"
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-white shadow-sm hover:brightness-110 disabled:opacity-60"
                    style={{ background: color }}
                  >
                    <Download size={15} /> {downloading === "uno" ? "Preparando…" : "Excel"}
                  </button>
                  {groups.length > 1 ? (
                    <button
                      type="button"
                      disabled={Boolean(downloading)}
                      onClick={() => void onExcel(true)}
                      title={`Todos los informes de ${areaInfo.title} en un solo Excel (una hoja por informe)`}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border bg-white px-3 text-sm font-semibold shadow-sm disabled:opacity-60"
                      style={{ borderColor: tint(color, 0.5), color }}
                    >
                      <FileSpreadsheet size={15} /> {downloading === "todo" ? "Preparando…" : `Todo ${areaInfo.title}`}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => printReport(`${areaInfo.title} · ${groups.find((item) => item.id === grupo)?.label ?? ""}`, `Del ${fmtDate(desde)} al ${fmtDate(hasta)}`, report, color)}
                    title="Imprimir o guardar como PDF"
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
                  >
                    <Printer size={15} /> PDF
                  </button>
                </>
              ) : null}
            </div>
          </section>

          {groups.length > 1 ? (
            <nav className="flex items-center gap-1.5 overflow-x-auto rounded-2xl border bg-white p-1.5 shadow-sm" style={{ borderColor: tint(color, 0.3) }} aria-label="Informes">
              {(() => {
                const index = groups.findIndex((item) => item.id === grupo)
                const go = (step: number) => update({ grupo: groups[(index + step + groups.length) % groups.length].id })
                return (
                  <>
                    <button type="button" onClick={() => go(-1)} aria-label="Informe anterior" className="grid size-9 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-slate-100">
                      <ChevronLeft size={18} />
                    </button>
                    {groups.map((item, i) => {
                      const active = item.id === grupo
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-active-report={active ? "1" : undefined}
                          onClick={() => update({ grupo: item.id })}
                          className="flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-sm font-semibold transition"
                          style={active ? { background: color, color: "#fff" } : { color: "#475569", background: tint(color, 0.06) }}
                        >
                          <span
                            className="grid size-5 place-items-center rounded-full text-[10px]"
                            style={active ? { background: "rgba(255,255,255,.25)" } : { background: tint(color, 0.18), color }}
                          >
                            {i + 1}
                          </span>
                          {item.label}
                        </button>
                      )
                    })}
                    <button type="button" onClick={() => go(1)} aria-label="Informe siguiente" className="grid size-9 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-slate-100">
                      <ChevronRight size={18} />
                    </button>
                  </>
                )
              })()}
            </nav>
          ) : null}

          {areaFilters.length && !snapshot ? (
            <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white px-3 py-2 shadow-sm">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600">
                <Filter size={15} style={{ color }} /> Filtrar
              </span>
              {areaFilters.map((key) => {
                const list = key === "caja" ? options?.registers ?? [] : key === "usuario" ? options?.users ?? [] : options?.brands ?? []
                const label = key === "caja" ? "Todas las cajas" : key === "usuario" ? "Todos los vendedores" : "Todas las marcas"
                return (
                  <select
                    key={key}
                    aria-label={label}
                    value={filters[key]}
                    onChange={(event) => update({ [key]: event.target.value })}
                    className="h-9 rounded-lg border px-2 text-sm"
                    style={filters[key] ? { borderColor: color, color, fontWeight: 600, background: tint(color, 0.06) } : { borderColor: "#e2e8f0", color: "#475569" }}
                  >
                    <option value="">{label}</option>
                    {list.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                )
              })}
              {activeFilters ? (
                <button
                  type="button"
                  onClick={() => update({ caja: "", usuario: "", marca: "" })}
                  className="inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-slate-500 hover:bg-slate-100"
                >
                  <X size={14} /> Quitar filtros
                </button>
              ) : (
                <span className="text-xs text-slate-400">Por caja, vendedor o marca.</span>
              )}
            </div>
          ) : null}

      {error ? <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}

      {pending && !report ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-2xl bg-slate-200/60" />
          ))}
        </div>
      ) : null}

      {report ? (
        <div className={`space-y-4 transition-opacity ${pending ? "opacity-60" : ""}`}>
          <div className={`grid grid-cols-2 gap-3 ${report.kpis.length >= 6 ? "md:grid-cols-3 xl:grid-cols-6" : report.kpis.length >= 5 ? "md:grid-cols-3 xl:grid-cols-5" : "md:grid-cols-4"}`}>
            {report.kpis.map((item) => {
              const tone = TONES[item.tone] ?? TONES.slate
              return (
                <div
                  key={item.label}
                  className="rounded-2xl border p-4 shadow-sm"
                  style={{ borderColor: tint(tone, 0.3), background: `linear-gradient(180deg, ${tint(tone, 0.08)}, #fff 75%)` }}
                >
                  <p className="flex items-center gap-1.5 text-sm text-slate-500">
                    <span className="size-2 rounded-full" style={{ background: tone }} />
                    {item.label}
                  </p>
                  <p className="mt-1 text-xl font-bold tabular-nums sm:text-2xl" style={{ color: tone }}>
                    {item.value}
                  </p>
                  {item.delta !== undefined ? (
                    <p className="mt-1 flex flex-wrap items-center gap-1 text-xs" title={report.comparedTo ? `Período anterior: ${report.comparedTo}` : undefined}>
                      {item.delta === null ? (
                        <span className="font-semibold text-sky-700">Nuevo</span>
                      ) : item.delta === 0 ? (
                        <span className="font-semibold text-slate-500">= Igual</span>
                      ) : (
                        <span
                          className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-semibold ${
                            (item.delta > 0) !== LOWER_IS_BETTER.test(item.label) ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
                          }`}
                        >
                          {item.delta > 0 ? <ArrowUp size={11} /> : <ArrowDown size={11} />}
                          {Math.abs(item.delta).toLocaleString("es-PE", { maximumFractionDigits: 1 })} %
                        </span>
                      )}
                      <span className="text-slate-400">antes {item.previous}</span>
                    </p>
                  ) : null}
                </div>
              )
            })}
          </div>

          {report.comparedTo ? (
            <p className="-mt-2 text-xs text-slate-500">
              Las flechas comparan con el período anterior del mismo largo: <b className="text-slate-600">{report.comparedTo}</b>.
            </p>
          ) : null}

          <ReportChart report={report} color={color} />

          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
              <h2 className="font-semibold text-[var(--pf-navy)]">
                Detalle
                {report.links?.some(Boolean) ? (
                  <span className="ml-2 text-xs font-normal text-slate-500">
                    · Toca una fila para {report.links.some((link) => link?.startsWith("report:")) ? "ver sus ventas una por una" : "ver la venta completa"}
                  </span>
                ) : null}
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                {report.rows.length > 5 ? (
                  <label className="flex h-9 w-56 items-center gap-1.5 rounded-lg border border-slate-200 px-2 text-sm focus-within:border-slate-400">
                    <Search size={14} className="text-slate-400" />
                    <input className="min-w-0 flex-1 outline-none" placeholder="Buscar en el detalle…" value={search} onChange={(event) => setSearch(event.target.value)} />
                    {search ? (
                      <button type="button" aria-label="Borrar búsqueda" onClick={() => setSearch("")} className="text-slate-400 hover:text-slate-700">
                        <X size={14} />
                      </button>
                    ) : null}
                  </label>
                ) : null}
                <span className="text-xs text-slate-500">
                  {visibleRows.length === report.rows.length ? `${report.rows.length} fila${report.rows.length === 1 ? "" : "s"}` : `${visibleRows.length} de ${report.rows.length} filas`}
                </span>
              </div>
            </div>
            {report.rows.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-slate-500">{report.empty}</p>
            ) : (
              <div>
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50">
                    <tr>
                      <th className="w-10 px-3 py-2 text-center">#</th>
                      {report.columns.map((column, index) => {
                        const active = sort?.column === index
                        return (
                          <th key={column} className={`px-3 py-2 ${report.numeric.includes(index) ? "text-right" : ""}`}>
                            <button
                              type="button"
                              title="Ordenar"
                              onClick={() => setSort((current) => (current?.column === index ? (current.dir === "desc" ? { column: index, dir: "asc" } : null) : { column: index, dir: report.numeric.includes(index) ? "desc" : "asc" }))}
                              className={`inline-flex items-center gap-1 font-semibold hover:text-slate-900 ${active ? "" : "text-slate-600"}`}
                              style={active ? { color } : undefined}
                            >
                              {column}
                              {active ? sort.dir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} /> : <ArrowUpDown size={12} className="opacity-40" />}
                            </button>
                          </th>
                        )
                      })}
                      {report.links ? <th className="w-8" /> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.length === 0 ? (
                      <tr>
                        <td colSpan={report.columns.length + 1} className="px-3 py-8 text-center text-sm text-slate-500">
                          Nada coincide con «{search}».
                        </td>
                      </tr>
                    ) : null}
                    {visibleRows.map(({ row, index }, rowIndex) => {
                      const link = report.links?.[index] ?? null
                      return (
                      <tr
                        key={rowIndex}
                        onClick={link ? () => openRow(link) : undefined}
                        onKeyDown={link ? (event) => event.key === "Enter" && openRow(link) : undefined}
                        tabIndex={link ? 0 : undefined}
                        title={link ? (link.startsWith("report:") ? "Ver las ventas de este día una por una" : "Abrir la venta") : undefined}
                        className={link ? "cursor-pointer transition hover:bg-slate-50 focus:bg-slate-50 focus:outline-none" : undefined}
                      >
                        <td className="px-3 py-2 text-center text-xs text-slate-400">{rowIndex + 1}</td>
                        {row.map((cell, cellIndex) => (
                          <td
                            key={cellIndex}
                            className={`px-3 py-2 ${report.numeric.includes(cellIndex) ? "whitespace-nowrap text-right" : ""} ${
                              cellIndex === 0 ? "font-medium text-[var(--pf-navy)]" : "text-slate-700"
                            } ${cell.startsWith("-S/") || cell.startsWith("S/ -") ? "text-red-700" : ""}`}
                          >
                            {cell}
                          </td>
                        ))}
                        {report.links ? <td className="w-8 pr-3 text-right text-slate-300">{link ? <ChevronRight size={16} className="inline" /> : null}</td> : null}
                      </tr>
                      )
                    })}
                  </tbody>
                  {report.footer && !search ? (
                    <tfoot>
                      <tr style={{ background: tint(color, 0.08) }}>
                        <td />
                        {report.footer.map((cell, index) => (
                          <td
                            key={index}
                            className={`px-3 py-2.5 font-bold ${report.numeric.includes(index) ? "whitespace-nowrap text-right" : ""}`}
                            style={{ color: index === 0 ? "#0f172a" : color }}
                          >
                            {cell}
                          </td>
                        ))}
                        {report.links ? <td /> : null}
                      </tr>
                    </tfoot>
                  ) : null}
                </table>
              </div>
            )}
          </div>
        </div>
      ) : null}
        </div>
      </div>
      {correcting ? <ExpiryCorrection onClose={() => setCorrecting(false)} onSaved={() => setReloadKey((value) => value + 1)} /> : null}
    </div>
  )
}

function ReportChart({ report, color }: { report: ReportData; color: string }) {
  const points = report.chart
  const total = points.reduce((sum, row) => sum + Math.max(0, row.value), 0)
  const max = Math.max(...points.map((row) => Math.abs(row.value)), 1)

  if (points.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="font-semibold text-[var(--pf-navy)]">{report.chartTitle}</h2>
        <p className="mt-6 rounded-xl bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">{report.empty}</p>
      </div>
    )
  }

  if (report.chartKind === "time") {
    const best = points.reduce((a, b) => (b.value > a.value ? b : a), points[0])
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-semibold text-[var(--pf-navy)]">{report.chartTitle}</h2>
          <p className="text-xs text-slate-500">
            Más alto: <b style={{ color }}>{best.label}</b> · {best.text}
          </p>
        </div>
        <div className="mt-4 overflow-x-auto">
          <div className="flex h-56 items-end gap-1.5" style={{ minWidth: `${Math.max(points.length * 2.6, 16)}rem` }}>
            {points.map((row) => {
              const negative = row.value < 0
              const isBest = row === best
              const barColor = negative ? "#ef4444" : isBest ? "#f59e0b" : color
              return (
                <div key={row.label} className="group flex h-full min-w-8 flex-1 flex-col items-center justify-end gap-1" title={`${row.label}: ${row.text}`}>
                  <span className="whitespace-nowrap text-[10px] font-semibold tabular-nums" style={{ color: barColor }}>
                    {row.text.replace("S/ ", "")}
                  </span>
                  <div
                    className="w-full rounded-t-lg transition group-hover:brightness-110"
                    style={{
                      height: `${Math.max(3, (Math.abs(row.value) / max) * 100)}%`,
                      background: `linear-gradient(180deg, ${barColor}, ${tint(barColor, 0.55)})`,
                    }}
                  />
                  <span className="whitespace-nowrap text-[10px] text-slate-500">{row.label.slice(0, 5)}</span>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    )
  }

  const top = points.slice(0, 10)
  const rest = points.slice(10)
  const restValue = rest.reduce((sum, row) => sum + row.value, 0)
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold text-[var(--pf-navy)]">{report.chartTitle}</h2>
        {points.length > 10 ? <p className="text-xs text-slate-500">Los 10 primeros de {points.length}</p> : null}
      </div>
      <div className="mt-4 space-y-2.5">
        {top.map((row, index) => {
          const barColor = row.value < 0 ? "#ef4444" : PALETTE[index % PALETTE.length]
          const share = report.chartMoney && total > 0 && row.value > 0 ? (row.value / total) * 100 : null
          return (
            <div key={`${row.label}-${index}`} className="grid grid-cols-[1.5rem_minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-2 text-sm sm:grid-cols-[1.5rem_minmax(0,14rem)_minmax(0,1fr)_auto]">
              <span className="grid size-6 place-items-center rounded-full text-[10px] font-bold text-white" style={{ background: barColor }}>
                {index + 1}
              </span>
              <span className="truncate font-medium text-slate-700" title={row.label}>
                {row.label}
              </span>
              <span className="h-3 overflow-hidden rounded-full bg-slate-100">
                <span
                  className="block h-3 rounded-full"
                  style={{ width: `${Math.max(3, (Math.abs(row.value) / max) * 100)}%`, background: `linear-gradient(90deg, ${tint(barColor, 0.6)}, ${barColor})` }}
                />
              </span>
              <span className="whitespace-nowrap text-right tabular-nums">
                <b style={{ color: barColor }}>{row.text}</b>
                {share !== null ? <span className="ml-1.5 text-xs text-slate-400">{share.toFixed(1)} %</span> : null}
              </span>
            </div>
          )
        })}
        {rest.length > 0 && report.chartMoney ? (
          <p className="pt-1 text-xs text-slate-500">
            Otros {rest.length}: {(restValue / 100).toFixed(2)}
          </p>
        ) : null}
      </div>
    </div>
  )
}
