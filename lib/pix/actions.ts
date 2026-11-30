/**
 * Acciones de PIX que cambian datos del sistema. Nunca se aplican directo: PIX muestra qué va a cambiar
 * y espera que el usuario pulse «Aplicar». Usan las mismas funciones (y permisos) que las pantallas:
 * - Plantilla de productos (Productos y marcas) → `readProductSheet` / `applyProductSheet`.
 * - Plantilla de stock (Almacenes) → `readStockSheet` / `applyStockSheet`.
 * - Crear o modificar un producto escribiendo → `lib/pix/product-edit` (`saveProduct` y `setStock`).
 */
import { randomUUID } from "node:crypto"
import ExcelJS from "exceljs"
import { prisma } from "@/lib/db"
import { applyProductSheet, readProductSheet } from "@/lib/product-sheet"
import { can } from "@/lib/roles"
import { applyStockSheet, readStockSheet } from "@/lib/stock-sheet"
import type { TenantContext } from "@/lib/types"
import type { Kpi, Link } from "@/lib/pix/data"
import { applyCreate, applyEdit, barcodeLooksValid, restoreOriginal, checkCreate, checkEdit, describe, MIN_MARGIN, parseCreate, parseEdit, PRICE_JUMP, similarNames, type Fields } from "@/lib/pix/product-edit"
import { applyBulk, applyToggle, checkBulk, checkToggle, parseBulk, parseToggle, type BulkOrder } from "@/lib/pix/catalog-ops"
import {
  applyAbono,
  applyCustomer,
  applyLoss,
  applyRequirement,
  checkAbono,
  checkCash,
  checkCustomer,
  checkLoss,
  checkRequirement,
  parseAbono,
  parseCash,
  parseCustomer,
  parseLoss,
  wantsRequirement,
  type AbonoOrder,
  type CashOrder,
  type CustomerOrder,
  type LossOrder,
} from "@/lib/pix/ops"
import { addMovement } from "@/lib/cash"
import { applyPhotos, catalogCheckText, findPhotos, photosPreview, wantsCatalogCheck, wantsPhotos, type GalleryItem, type PhotoCandidate } from "@/lib/pix/photos"
import { fold } from "@/lib/pix/text"

export type PixAction = { id: string; label: string }

type Pending =
  | { kind: "product_sheet"; file: Buffer; fileName: string }
  | { kind: "stock_sheet"; file: Buffer; fileName: string }
  | { kind: "product_create"; fields: Fields }
  | { kind: "product_edit"; productId: string; productName: string; fields: Fields }
  | { kind: "product_toggle"; productId: string; active: boolean }
  | { kind: "bulk_price"; ids: string[]; order: BulkOrder }
  | { kind: "requirement"; lines: { productId: string; quantity: string }[] }
  | { kind: "photos"; items: PhotoCandidate[] }
  | { kind: "cash"; order: CashOrder }
  | { kind: "loss"; productId: string; unitId: string; order: LossOrder }
  | { kind: "customer"; order: CustomerOrder }
  | { kind: "abono"; customerId: string; order: AbonoOrder }

type Entry = Pending & { userId: string; businessId: string; expires: number }

const PENDING = new Map<string, Entry>()
const TTL = 30 * 60 * 1000

function keep(ctx: TenantContext, pending: Pending) {
  for (const [id, entry] of PENDING) if (entry.expires < Date.now()) PENDING.delete(id)
  const id = randomUUID()
  PENDING.set(id, { ...pending, userId: ctx.userId, businessId: ctx.businessId, expires: Date.now() + TTL } as Entry)
  return id
}

export function isPending(id: string) {
  const entry = PENDING.get(id)
  return Boolean(entry && entry.expires >= Date.now())
}

export type ActionReply = { reply: string; links: Link[]; source: string; action?: PixAction; kpis?: Kpi[]; suggestions?: string[]; gallery?: GalleryItem[] }

const has = (ctx: TenantContext, permission: Parameters<typeof can>[1]) => can(ctx.role, permission, ctx.grants)

/* ───────────── Entregar plantillas ───────────── */

export function templateRequest(ctx: TenantContext, m: string): ActionReply | null {
  if (!/plantilla|excel|formato (de|para) (carga|subir|productos|stock)/.test(m)) return null
  if (!/(dame|da me|entrega|descarga|bajar|baja|pasame|envia|manda|quiero|necesito|genera|obtener|donde (esta|consigo)|como (subo|cargo|uso|lleno)|plantilla de)/.test(m) && !/^plantillas?\b/.test(m)) return null
  const wantsStock = /stock|almacen|cantidades|inventario/.test(m)
  const wantsProducts = /producto|precio|catalogo|marca/.test(m)
  const links: Link[] = []
  const lines: string[] = []
  if ((wantsProducts || !wantsStock) && has(ctx, "catalogWrite")) {
    links.push({ label: "Descargar plantilla de productos", href: "/api/catalog/product-sheet", download: true })
    lines.push("- **Productos:** todos tus productos con marca, unidad, costo, precio, mínimo e impuesto, y filas vacías para agregar nuevos.")
  }
  if ((wantsStock || !wantsProducts) && has(ctx, "adjust")) {
    links.push({ label: "Descargar plantilla de stock", href: "/api/inventory/stock-sheet", download: true })
    lines.push("- **Stock:** cada producto con una columna amarilla por almacén para poner la cantidad real.")
  }
  if (!links.length) {
    return { reply: "Tu usuario no tiene permiso para cargar plantillas (se necesita «Editar catálogo» para productos o «Ajustes de stock» para el stock).", links: [], source: "template_denied" }
  }
  return {
    reply: [
      "Aquí tienes la plantilla:",
      ...lines,
      "",
      "1. Descárgala y ábrela en Excel.",
      "2. Cambia solo lo que necesites (no borres la columna ID ni los encabezados).",
      "3. Súbela aquí con el clip 📎. Te muestro lo que va a cambiar y lo aplico cuando pulses **Aplicar cambios**.",
    ].join("\n"),
    links,
    source: "template",
  }
}

/* ───────────── Archivo subido al chat ───────────── */

async function sheetKind(file: Buffer): Promise<"product_sheet" | "stock_sheet"> {
  const book = new ExcelJS.Workbook()
  try {
    await book.xlsx.load(file as unknown as ArrayBuffer)
  } catch {
    throw new Error("No pude leer el archivo. Sube la plantilla en formato Excel (.xlsx).")
  }
  const sheet = book.worksheets[0]
  if (!sheet) throw new Error("El archivo no tiene hojas.")
  const name = fold(sheet.name)
  if (name === "stock") return "stock_sheet"
  if (name === "productos") return "product_sheet"
  const headers: string[] = []
  sheet.getRow(1).eachCell((cell) => headers.push(fold(String(cell.text ?? ""))))
  return headers.some((h) => h.startsWith("stock ") && h !== "stock total" && !h.startsWith("stock inicial")) ? "stock_sheet" : "product_sheet"
}

export async function previewFile(ctx: TenantContext, file: Buffer, fileName: string): Promise<ActionReply> {
  if (!/\.xlsx$/i.test(fileName)) return { reply: "Por ahora recibo las plantillas en Excel (.xlsx) de Productos o de Stock. Pídeme «dame la plantilla de productos» si no la tienes.", links: [], source: "file_rejected" }
  const kind = await sheetKind(file)
  if (kind === "product_sheet") {
    if (!has(ctx, "catalogWrite")) return { reply: "Tu usuario no tiene permiso de «Editar catálogo» para cargar la plantilla de productos.", links: [], source: "file_denied" }
    const first = await readProductSheet(ctx, file)
    // Revisión de PIX antes de ofrecer «Aplicar»: un producto nuevo sin precio de venta no se crea
    // (quedaría a S/ 0.00); se quita del archivo que se guardará y se informa.
    const blocked = first.rows.filter((r) => r.kind === "new" && !(Number(r.values.price) > 0))
    let safeFile = file
    if (blocked.length) {
      const book = new ExcelJS.Workbook()
      await book.xlsx.load(file as unknown as ArrayBuffer)
      const sheet = book.worksheets[0]
      for (const row of blocked) {
        const target = sheet.getRow(row.line)
        target.eachCell((cell) => (cell.value = null))
        target.commit()
      }
      safeFile = Buffer.from(await book.xlsx.writeBuffer())
    }
    const read = blocked.length ? await readProductSheet(ctx, safeFile) : first
    const units = new Map((await prisma.unit.findMany({ where: { businessId: ctx.businessId }, select: { id: true, symbol: true } })).map((u) => [u.id, u.symbol]))
    const current = new Map(
      (await prisma.product.findMany({ where: { businessId: ctx.businessId, id: { in: read.rows.filter((r) => r.id).map((r) => r.id!) } }, select: { id: true, salePrice: true, costPrice: true } })).map((p) => [p.id, p]),
    )
    const created = read.rows.filter((r) => r.kind === "new")
    const updated = read.rows.filter((r) => r.kind === "update")
    const warnings: string[] = []
    for (const r of read.rows) {
      const before = r.id ? current.get(r.id) : undefined
      const price = r.values.price ? Number(r.values.price) : before ? before.salePrice / 100 : 0
      const cost = r.values.cost ? Number(r.values.cost) : before ? before.costPrice / 100 : 0
      if (price > 0 && cost > 0 && price < cost) warnings.push(`${r.values.name}: el precio (S/ ${price.toFixed(2)}) queda **por debajo del costo** (S/ ${cost.toFixed(2)}).`)
      if (before && r.values.price && before.salePrice > 0) {
        const ratio = Number(r.values.price) / (before.salePrice / 100)
        if (Math.abs(ratio - 1) * 100 >= PRICE_JUMP) warnings.push(`${r.values.name}: el precio cambia de S/ ${(before.salePrice / 100).toFixed(2)} a S/ ${Number(r.values.price).toFixed(2)} (${ratio >= 1 ? "+" : "−"}${Math.abs((ratio - 1) * 100).toFixed(0)} %). ¿No es un error de tipeo?`)
      }
      if (r.kind === "new" && !r.values.cost) warnings.push(`${r.values.name}: sin precio de compra no podré calcular su ganancia.`)
      if (price > 0 && cost > 0 && price >= cost && ((price - cost) / price) * 100 < MIN_MARGIN) warnings.push(`${r.values.name}: margen de ${(((price - cost) / price) * 100).toFixed(1)} % (menos de ${MIN_MARGIN} %).`)
      if (r.values.barcode && !barcodeLooksValid(r.values.barcode)) warnings.push(`${r.values.name}: el código de barras ${r.values.barcode} no pasa la verificación de dígito de control (¿mal copiado?).`)
      if (r.kind === "new") {
        const similar = await similarNames(ctx, r.values.name)
        if (similar.length) warnings.push(`${r.values.name}: se parece a ${similar.join(", ")}. ¿No es el mismo producto?`)
      }
    }
    const lines = [`**Plantilla de productos** «${fileName}» — revisé ${read.total} producto(s) de tu catálogo.`]
    if (created.length) {
      lines.push(
        "",
        `**Nuevos (${created.length}):**`,
        ...created.slice(0, 10).map((r) => {
          const v = r.values
          const price = Number(v.price)
          const cost = v.cost ? Number(v.cost) : null
          const margin = cost != null && price > 0 ? ` · margen ${(((price - cost) / price) * 100).toFixed(0)} %` : ""
          return `- **${v.name}**${v.brand ? ` (${v.brand})` : ""} · ${units.get(v.unitId) ?? "und"} · venta S/ ${price.toFixed(2)}${cost != null ? ` · costo S/ ${cost.toFixed(2)}` : ""}${margin}${v.stock ? ` · stock inicial ${v.stock}` : ""}${v.tax ? ` · ${v.tax.toLowerCase()}` : ""}`
        }),
        created.length > 10 ? `…y ${created.length - 10} más.` : "",
      )
    }
    if (updated.length) lines.push("", `**Con cambios (${updated.length}):**`, ...updated.slice(0, 10).map((r) => `- **${r.name}:** ${r.changes.join(" · ")}`), updated.length > 10 ? `…y ${updated.length - 10} más.` : "")
    if (warnings.length) lines.push("", `**⚠️ Revisa antes de aplicar (${warnings.length}):**`, ...warnings.slice(0, 10).map((w) => `- ${w}`), warnings.length > 10 ? `…y ${warnings.length - 10} más.` : "")
    const skipped = [...blocked.map((r) => `Fila ${r.line} (${r.values.name}): no tiene **precio de venta**; no lo creo a S/ 0.00.`), ...read.errors]
    if (skipped.length) lines.push("", `**❌ No se cargarán (${skipped.length}):**`, ...skipped.slice(0, 10).map((e) => `- ${e}`), skipped.length > 10 ? `…y ${skipped.length - 10} más.` : "")
    const kpis: Kpi[] = [
      { label: "Nuevos", value: String(created.length), tone: "blue" },
      { label: "Con cambios", value: String(updated.length), tone: "gold" },
      { label: "Avisos", value: String(warnings.length), tone: warnings.length ? "gold" : "green" },
      { label: "No se cargan", value: String(skipped.length), tone: skipped.length ? "red" : "green" },
    ]
    if (!read.rows.length) {
      lines.push("", "No hay nada nuevo ni modificado para guardar.")
      return { reply: lines.filter((l, i, a) => l || a[i - 1]).join("\n"), links: [], source: "product_sheet_preview", kpis }
    }
    lines.push("", skipped.length ? "Lo marcado con ❌ se queda fuera; corrígelo en el Excel y súbelo otra vez cuando quieras. Pulsa **Aplicar cambios** para guardar el resto." : "Pulsa **Aplicar cambios** para guardarlo, o Cancelar.")
    const id = keep(ctx, { kind, file: safeFile, fileName })
    return { reply: lines.filter((l, i, a) => l || a[i - 1]).join("\n"), links: [], source: "product_sheet_preview", kpis, action: { id, label: `Aplicar cambios (${read.rows.length})` } }
  }
  if (!has(ctx, "adjust")) return { reply: "Tu usuario no tiene permiso de «Ajustes de stock» para cargar la plantilla de stock.", links: [], source: "file_denied" }
  const read = await readStockSheet(ctx, file)
  const lines = [`**Plantilla de stock** «${fileName}» — ${read.rows} producto(s) revisados.`]
  if (read.changes.length) lines.push("", `**Ajustes (${read.changes.length}):**`, ...read.changes.slice(0, 12).map((c) => `- ${c.product} · ${c.warehouse}: ${c.current} → **${c.next}** ${c.unit} (${c.diff})`), read.changes.length > 12 ? `…y ${read.changes.length - 12} más.` : "")
  if (read.dates.length) lines.push("", `**Fechas de vencimiento (${read.dates.length}):**`, ...read.dates.slice(0, 12).map((d) => `- ${d.product}: ${d.current} → **${d.next}** · ${d.note}`), read.dates.length > 12 ? `…y ${read.dates.length - 12} más.` : "")
  if (read.errors.length) lines.push("", `**No se cargarán (${read.errors.length}):**`, ...read.errors.slice(0, 8).map((e) => `- ${e}`))
  if (!read.changes.length && !read.dates.length) {
    lines.push("", "Las cantidades y fechas son iguales a las del sistema: no hay nada que cambiar.")
    return { reply: lines.join("\n"), links: [], source: "stock_sheet_preview" }
  }
  lines.push("", "Cada ajuste queda en el kardex como «Ajuste por plantilla de stock». Pulsa **Aplicar cambios** para hacerlo, o Cancelar.")
  const id = keep(ctx, { kind, file, fileName })
  return { reply: lines.filter((l, i, a) => l || a[i - 1]).join("\n"), links: [], source: "stock_sheet_preview", action: { id, label: `Aplicar ${read.changes.length + read.dates.length} cambio(s)` } }
}

/* ───────────── Crear y modificar productos escribiendo ───────────── */

export async function textAction(ctx: TenantContext, text: string, m: string): Promise<ActionReply | null> {
  // Fotos de referencia para los productos que no tienen (antes que «revisar el catálogo»).
  if (wantsPhotos(m)) {
    const found = await findPhotos(ctx)
    if ("error" in found) return { reply: found.error, links: [], source: "photos_denied" }
    const preview = photosPreview(found)
    if (!found.found.length) return { reply: preview.text, links: [{ label: "Productos y marcas", href: "/productos" }], source: "photos_none" }
    const id = keep(ctx, { kind: "photos", items: found.found })
    return { reply: preview.text, links: [], source: "photos_preview", gallery: preview.gallery, action: { id, label: `Aplicar fotos (${found.found.length})` } }
  }
  if (wantsCatalogCheck(m)) {
    const check = await catalogCheckText(ctx)
    return { reply: check.text, links: [{ label: "Productos y marcas", href: "/productos" }], source: "catalog_check", kpis: check.kpis, suggestions: ["Pon fotos a los productos que no tienen", "Margen bajo"] }
  }
  // Requerimiento, caja, mermas, clientes y abonos.
  if (wantsRequirement(m)) {
    const check = await checkRequirement(ctx)
    if (!check.ok || !check.lines) return { reply: check.text, links: [{ label: "Requerimiento", href: "/compras/requerimiento" }], source: "requirement_blocked" }
    const id = keep(ctx, { kind: "requirement", lines: check.lines })
    return { reply: check.text, links: [], source: "requirement_preview", kpis: check.kpis, action: { id, label: check.label! } }
  }
  const cash = parseCash(m, text)
  if (cash) {
    const check = await checkCash(ctx, cash)
    if (!check.ok) return { reply: check.text, links: [{ label: "Caja", href: "/ventas" }], source: "cash_blocked" }
    const id = keep(ctx, { kind: "cash", order: cash })
    return { reply: check.text, links: [], source: "cash_preview", action: { id, label: check.label! } }
  }
  const customer = parseCustomer(m, text)
  if (customer) {
    const check = await checkCustomer(ctx, customer)
    if (!check.ok) return { reply: check.text, links: [], source: "customer_blocked" }
    const id = keep(ctx, { kind: "customer", order: customer })
    return { reply: check.text, links: [], source: "customer_preview", action: { id, label: check.label! } }
  }
  const abono = parseAbono(m)
  if (abono) {
    const check = await checkAbono(ctx, abono)
    if (check.options?.length) return { reply: check.text, links: [], source: "abono_ambiguous", suggestions: check.options.map((n) => `Registra un abono de ${abono.amount} de ${n.toLowerCase()}`) }
    if (!check.ok || !check.customerId) return { reply: check.text, links: [], source: "abono_blocked", kpis: check.kpis }
    const id = keep(ctx, { kind: "abono", customerId: check.customerId, order: abono })
    return { reply: check.text, links: [], source: "abono_preview", kpis: check.kpis, action: { id, label: check.label! } }
  }
  const loss = parseLoss(m)
  if (loss) {
    const check = await checkLoss(ctx, loss)
    if (check.options?.length) return { reply: check.text, links: [], source: "loss_ambiguous", suggestions: check.options.map((n) => `Registra ${loss.quantity} ${n.toLowerCase()} como ${loss.cause.toLowerCase()}`) }
    if (!check.ok || !check.productId) return { reply: check.text, links: [], source: "loss_blocked", kpis: check.kpis }
    const id = keep(ctx, { kind: "loss", productId: check.productId, unitId: check.unitId!, order: loss })
    return { reply: check.text, links: [], source: "loss_preview", kpis: check.kpis, action: { id, label: check.label! } }
  }
  // Subir o bajar precios de una marca (antes que «modificar», que confundiría «sube 5 …» con un producto).
  const bulk = parseBulk(m)
  if (bulk) {
    const check = await checkBulk(ctx, bulk)
    if (check.options?.length) return { reply: check.text, links: [], source: "bulk_ambiguous", suggestions: check.options.map((b) => `${bulk.up ? "Sube" : "Baja"} ${bulk.mode === "pct" ? `${bulk.amount} %` : `${bulk.amount.toFixed(2)} soles`} los precios de la marca ${b.toLowerCase()}`) }
    if (!check.ok) return { reply: check.text, links: [], source: "bulk_blocked" }
    const id = keep(ctx, { kind: "bulk_price", ids: check.ids!, order: bulk })
    return { reply: check.text, links: [], source: "bulk_preview", kpis: check.kpis, action: { id, label: check.label! } }
  }
  const toggle = parseToggle(m)
  if (toggle) {
    const check = await checkToggle(ctx, toggle)
    if (check.options?.length) return { reply: check.text, links: [], source: "toggle_ambiguous", suggestions: check.options.map((n) => `${toggle.active ? "Restaura" : "Anula"} el producto ${n.toLowerCase()}`) }
    if (!check.ok) return { reply: check.text, links: [], source: "toggle_blocked" }
    const id = keep(ctx, { kind: "product_toggle", productId: check.ids![0], active: toggle.active })
    return { reply: check.text, links: [], source: "toggle_preview", action: { id, label: check.label! } }
  }
  const draft = parseCreate(m)
  if (draft) {
    draft.name = restoreOriginal(text, draft.name)
    draft.brand = restoreOriginal(text, draft.brand)
  }
  if (draft) {
    const check = await checkCreate(ctx, draft)
    if (!check.ok) return { reply: check.text, links: [], source: "create_blocked", kpis: check.kpis }
    const id = keep(ctx, { kind: "product_create", fields: draft })
    return { reply: check.text, links: [], source: "create_preview", kpis: check.kpis, action: { id, label: "Crear producto" } }
  }
  const order = parseEdit(m)
  if (!order) return null
  order.fields.name = restoreOriginal(text, order.fields.name)
  order.fields.brand = restoreOriginal(text, order.fields.brand)
  if (order.fields.name === undefined) delete order.fields.name
  if (order.fields.brand === undefined) delete order.fields.brand
  const check = await checkEdit(ctx, order)
  if (check.options?.length) {
    // Varias coincidencias: cada opción repite la orden con el nombre exacto.
    const rest = describe(order.fields)
    return { reply: check.text, links: [], source: "edit_ambiguous", suggestions: check.options.slice(0, 6).map((name) => (order.fields.name ? `Renombra ${name.toLowerCase()} como ${order.fields.name}` : `Al ${name.toLowerCase()} ponle ${rest}`)) }
  }
  if (!check.ok || !check.productId) return { reply: check.text, links: check.errors.includes("no encontrado") ? [{ label: "Productos y marcas", href: "/productos" }] : [], source: "edit_blocked", kpis: check.kpis }
  const id = keep(ctx, { kind: "product_edit", productId: check.productId, productName: check.productName ?? "", fields: order.fields })
  return { reply: check.text, links: [], source: "edit_preview", kpis: check.kpis, action: { id, label: "Aplicar cambios" } }
}

/* ───────────── Aplicar o cancelar ───────────── */

export function cancelAction(ctx: TenantContext, id: string) {
  const entry = PENDING.get(id)
  if (entry && entry.userId === ctx.userId && entry.businessId === ctx.businessId) PENDING.delete(id)
  return { reply: "Listo, no cambié nada.", links: [] as Link[], source: "action_cancelled" }
}

export async function runAction(ctx: TenantContext, id: string, opts: { exclude?: string[] } = {}): Promise<ActionReply> {
  const entry = PENDING.get(id)
  if (!entry || entry.userId !== ctx.userId || entry.businessId !== ctx.businessId || entry.expires < Date.now()) {
    PENDING.delete(id)
    return { reply: "Esa acción ya no está disponible (se aplicó, se canceló o pasaron más de 30 minutos). Vuelve a pedírmela o a subir el archivo.", links: [], source: "action_expired" }
  }
  PENDING.delete(id)
  const audit = (action: string, entity: string, detail: string, entityId?: string) =>
    prisma.auditLog.create({ data: { businessId: ctx.businessId, userId: ctx.userId, action, entity, entityId, detail: `${detail} (vía PIX)` } }).catch(() => undefined)

  if (entry.kind === "product_sheet") {
    const result = await applyProductSheet(ctx, entry.file)
    if (result.created || result.updated) await audit("catalog.import", "Product", `Plantilla: ${result.created} nuevos · ${result.updated} actualizados`)
    const lines = [`✅ Plantilla de productos aplicada: **${result.created}** nuevo(s) y **${result.updated}** actualizado(s).`]
    if (result.failed.length) lines.push("", `No se pudieron guardar (${result.failed.length}):`, ...result.failed.slice(0, 8).map((f) => `- ${f}`))
    return { reply: lines.join("\n"), links: [{ label: "Productos y marcas", href: "/productos" }], source: "product_sheet_applied" }
  }
  if (entry.kind === "stock_sheet") {
    const result = await applyStockSheet(ctx, entry.file)
    const lines = [`✅ Stock ajustado en **${result.applied}** producto(s)/almacén. Cada ajuste quedó en el kardex.${result.datesApplied ? ` Fechas de vencimiento guardadas: **${result.datesApplied}**.` : ""}`]
    if (result.failed.length) lines.push("", `No se pudieron ajustar (${result.failed.length}):`, ...result.failed.slice(0, 8).map((f) => `- ${f}`))
    return { reply: lines.join("\n"), links: [{ label: "Almacenes", href: "/inventario/almacenes" }], source: "stock_sheet_applied" }
  }
  if (entry.kind === "photos") {
    const skip = new Set(opts.exclude ?? [])
    const chosen = entry.items.filter((item) => !skip.has(item.productId))
    if (!chosen.length) return { reply: "Quitaste todas las fotos, así que no guardé ninguna.", links: [], source: "photos_applied" }
    const result = await applyPhotos(ctx, chosen)
    const lines = [`✅ Guardé **${result.saved}** foto(s) de referencia${skip.size ? ` (quitaste ${skip.size})` : ""}. Ya se ven en Caja y en Productos.`]
    if (result.failed.length) lines.push("", `No se pudieron guardar (${result.failed.length}):`, ...result.failed.slice(0, 8).map((f) => `- ${f}`))
    return { reply: lines.join(String.fromCharCode(10)), links: [{ label: "Productos y marcas", href: "/productos" }], source: "photos_applied" }
  }
  if (entry.kind === "requirement") {
    await applyRequirement(ctx, entry.lines)
    await audit("requirement.save", "PurchaseRequirement", `Requerimiento con ${entry.lines.length} producto(s)`)
    return { reply: `✅ Listo, el requerimiento quedó con **${entry.lines.length}** producto(s). Revísalo y ajusta cantidades en Compras → Requerimiento.`, links: [{ label: "Ver requerimiento", href: "/compras/requerimiento" }], source: "requirement_applied" }
  }
  if (entry.kind === "cash") {
    await addMovement(ctx, { type: entry.order.type, amount: entry.order.amount.toFixed(2), reason: entry.order.reason })
    return { reply: `✅ Registré el movimiento de caja: **S/ ${entry.order.amount.toFixed(2)}** · ${entry.order.reason}.`, links: [{ label: "Caja", href: "/ventas" }], source: "cash_applied" }
  }
  if (entry.kind === "loss") {
    await applyLoss(ctx, entry.productId, entry.unitId, entry.order)
    return { reply: `✅ Registré la merma: **${entry.order.quantity}** · ${entry.order.cause}. El stock ya bajó y quedó en el kardex.`, links: [{ label: "Mermas y pérdidas", href: "/inventario/conteo?v=mermas" }], source: "loss_applied" }
  }
  if (entry.kind === "customer") {
    const id = await applyCustomer(ctx, entry.order)
    await audit("customer.create", "Customer", entry.order.name, id)
    return { reply: `✅ Registré a **${entry.order.name}** como cliente.`, links: [{ label: "Clientes", href: "/clientes" }], source: "customer_applied" }
  }
  if (entry.kind === "abono") {
    await applyAbono(ctx, entry.customerId, entry.order)
    const c = await prisma.customer.findUnique({ where: { id: entry.customerId }, select: { name: true, balance: true } })
    return { reply: `✅ Registré el abono de **S/ ${entry.order.amount.toFixed(2)}** de ${c?.name}. Ahora debe **S/ ${((c?.balance ?? 0) / 100).toFixed(2)}**.`, links: [{ label: "Clientes", href: "/clientes" }], source: "abono_applied" }
  }
  if (entry.kind === "product_toggle") {
    const name = await applyToggle(ctx, entry.productId, entry.active)
    return { reply: entry.active ? `✅ Restauré **${name}**: ya aparece otra vez en Caja.` : `✅ Anulé **${name}**. Si te equivocaste, dime «restaura el producto ${name.toLowerCase()}».`, links: [{ label: "Productos y marcas", href: "/productos" }], source: entry.active ? "restore_applied" : "void_applied" }
  }
  if (entry.kind === "bulk_price") {
    const result = await applyBulk(ctx, entry.ids, entry.order)
    const lines = [`✅ Actualicé el precio de **${result.done}** producto(s).`]
    if (result.failed.length) lines.push("", `No se pudieron cambiar (${result.failed.length}):`, ...result.failed.slice(0, 8).map((f) => `- ${f}`))
    return { reply: lines.join(String.fromCharCode(10)), links: [{ label: "Productos y marcas", href: "/productos" }], source: "bulk_applied" }
  }
  if (entry.kind === "product_create") {
    await applyCreate(ctx, entry.fields)
    const name = (entry.fields.name ?? "").toLocaleUpperCase("es-PE")
    const created = await prisma.product.findFirst({ where: { businessId: ctx.businessId, name }, select: { id: true } })
    await audit("product.create", "Product", `${name}: ${describe(entry.fields)}`, created?.id)
    return { reply: `✅ Listo, creé **${name}**${entry.fields.stock ? ` con ${entry.fields.stock} en stock` : ""}. Ya aparece en Caja para venderlo.`, links: created ? [{ label: "Ver producto", href: `/productos/${created.id}` }] : [{ label: "Productos y marcas", href: "/productos" }], source: "create_applied" }
  }
  // Se vuelve a validar contra lo que hay ahora en la base (otro usuario pudo cambiar el producto).
  const again = await checkEdit(ctx, { target: entry.productName, fields: entry.fields })
  if (!again.ok || again.productId !== entry.productId) {
    return { reply: `No apliqué el cambio porque el producto cambió desde la vista previa:
${again.text}`, links: [], source: "edit_stale" }
  }
  await applyEdit(ctx, entry.productId, entry.fields)
  await audit("product.update", "Product", `${entry.productName}: ${describe(entry.fields)}`, entry.productId)
  return { reply: `✅ Listo, actualicé **${entry.fields.name ? entry.fields.name.toLocaleUpperCase("es-PE") : entry.productName}**: ${describe(entry.fields)}.`, links: [{ label: "Ver producto", href: `/productos/${entry.productId}` }], source: "edit_applied" }
}
