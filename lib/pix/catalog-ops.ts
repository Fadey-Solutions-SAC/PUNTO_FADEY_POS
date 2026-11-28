/**
 * Operaciones de catálogo por chat (con vista previa y «Aplicar»):
 * - Anular o restaurar un producto («anula el producto galleta x», «restaura el producto galleta x»).
 *   Igual que el botón Eliminar/Restaurar de Productos y marcas: no se borra, se desactiva.
 * - Subir o bajar precios de una marca entera («sube 5 % los precios de la marca gloria»,
 *   «baja 0.20 soles a todo lo de la marca field»). Los nuevos precios por % se redondean a 10 céntimos.
 */
import { prisma } from "@/lib/db"
import { can } from "@/lib/roles"
import type { TenantContext } from "@/lib/types"
import { searchProducts, type Kpi } from "@/lib/pix/data"
import { applyEdit, MIN_MARGIN } from "@/lib/pix/product-edit"
import { fold, qtyText, searchTerms } from "@/lib/pix/text"

const soles = (n: number) => `S/ ${n.toFixed(2)}`
const has = (ctx: TenantContext, p: Parameters<typeof can>[1]) => can(ctx.role, p, ctx.grants)

/* ───────────── Anular / restaurar ───────────── */

export type ToggleOrder = { active: boolean; target: string }

export function parseToggle(m: string): ToggleOrder | null {
  const off = m.match(/^(?:pix )?(?:anula|anular|elimina|eliminar|borra|borrar|desactiva|desactivar|da de baja|dar de baja)(?: el| la)? producto (.+)$/)
  if (off) return { active: false, target: off[1] }
  const on = m.match(/^(?:pix )?(?:restaura|restaurar|reactiva|reactivar|activa|activar|recupera|recuperar)(?: el| la)? producto (.+)$/)
  if (on) return { active: true, target: on[1] }
  return null
}

export type OpCheck = { ok: boolean; text: string; options?: string[]; kpis?: Kpi[]; ids?: string[]; label?: string }

export async function checkToggle(ctx: TenantContext, order: ToggleOrder): Promise<OpCheck> {
  if (!has(ctx, "catalogWrite")) return { ok: false, text: "Tu usuario no tiene permiso para anular o restaurar productos («Editar catálogo»)." }
  const terms = searchTerms(order.target, ["producto"])
  let candidates: { id: string; name: string; stock: number; unit: string }[] = []
  if (order.active) {
    const rows = await prisma.product.findMany({
      where: { businessId: ctx.businessId, isActive: false },
      select: { id: true, name: true, baseUnit: { select: { symbol: true } }, balances: { select: { quantity: true } } },
    })
    candidates = rows
      .filter((p) => terms.every((t) => fold(p.name).includes(fold(t))))
      .map((p) => ({ id: p.id, name: p.name, unit: p.baseUnit.symbol, stock: p.balances.reduce((s, b) => s + b.quantity, 0) }))
  } else if (terms.length) {
    candidates = (await searchProducts(ctx, terms)).map((p) => ({ id: p.id, name: p.name, unit: p.baseUnit.symbol, stock: p.balances.reduce((s, b) => s + b.quantity, 0) }))
  }
  const exact = candidates.filter((c) => fold(c.name) === fold(order.target))
  const pick = exact.length === 1 ? exact : candidates
  if (!pick.length) return { ok: false, text: order.active ? `No encontré un producto anulado llamado «${order.target}».` : `No encontré «${order.target}» entre tus productos activos.` }
  if (pick.length > 1) return { ok: false, options: pick.slice(0, 6).map((c) => c.name), text: [`Encontré ${pick.length} productos. ¿Cuál quieres ${order.active ? "restaurar" : "anular"}?`, ...pick.slice(0, 8).map((c) => `- ${c.name}`)].join("\n") }
  const p = pick[0]
  const lines = [order.active ? `Voy a **restaurar ${p.name}**: vuelve a aparecer en Caja y en los listados.` : `Voy a **anular ${p.name}**: deja de aparecer en Caja y en los listados. No se borra: su historial de ventas y kardex se conserva y puedes restaurarlo cuando quieras.`]
  if (!order.active && p.stock > 0) lines.push("", `**⚠️ Revisa antes de aplicar:**`, `- Todavía tiene **${qtyText(p.stock)} ${p.unit}** en stock. Si ya no existe físicamente, regístralo como merma; si sí existe, quizá no conviene anularlo.`)
  if (!order.active) {
    const recent = await prisma.saleLine.count({ where: { productId: p.id, sale: { businessId: ctx.businessId, status: "COMPLETED", createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } } } })
    if (recent) lines.push(`- Se vendió ${recent} vez/veces en los últimos 30 días.`)
  }
  lines.push("", `Pulsa **${order.active ? "Restaurar" : "Anular producto"}** para confirmar.`)
  return { ok: true, text: lines.join("\n"), ids: [p.id], label: order.active ? "Restaurar" : "Anular producto" }
}

export async function applyToggle(ctx: TenantContext, productId: string, active: boolean) {
  const product = await prisma.product.findFirst({ where: { id: productId, businessId: ctx.businessId } })
  if (!product) throw new Error("Producto no encontrado")
  if (!has(ctx, "catalogWrite")) throw new Error("Sin permiso para modificar productos")
  if (product.isActive === active) return product.name
  if (active) {
    const clash = await prisma.product.findFirst({ where: { businessId: ctx.businessId, isActive: true, name: product.name, id: { not: product.id } } })
    if (clash) throw new Error(`Ya hay otro producto activo llamado ${product.name}`)
  }
  await prisma.product.update({ where: { id: product.id }, data: { isActive: active } })
  await prisma.auditLog.create({
    data: { businessId: ctx.businessId, userId: ctx.userId, action: active ? "PRODUCT_RESTORE" : "PRODUCT_VOID", entity: "Product", entityId: product.id, detail: `${product.name}: ${active ? "restaurado" : "anulado"} (vía PIX)` },
  })
  return product.name
}

/* ───────────── Precios por marca ───────────── */

export type BulkOrder = { up: boolean; amount: number; mode: "pct" | "soles"; brand: string | null }

const UP = "(sube|subir|subele|aumenta|aumentar|incrementa|incrementar)"
const DOWN = "(baja|bajar|bajale|reduce|reducir|rebaja|rebajar|descuenta|descontar)"
const AMOUNT = "(\\d+(?:\\.\\d+)?)\\s*(%|por ciento|soles|sol|centimos|s\\/)?"

export function parseBulk(m: string): BulkOrder | null {
  const scope = "(?:a |de |en |para )?(?:todo lo de |todos los productos de |todos los de |los productos de |lo de |todos los precios de |los precios de )?(?:la )?marca (.+)"
  const all = "(?:a |de |en |para )?(?:todos los productos|todo el catalogo|todos los precios|todo)"
  const make = (verb: string, amount: string, unit: string | undefined, brand: string | null): BulkOrder | null => {
    const value = Number(amount) / (unit === "centimos" ? 100 : 1)
    if (!(value > 0)) return null
    return { up: new RegExp(`^${UP}$`).test(verb), amount: value, mode: !unit || unit === "%" || unit === "por ciento" ? "pct" : "soles", brand: brand ? brand.trim() : null }
  }
  // «sube 5 % los precios de la marca gloria», «baja 0.20 soles a todo lo de la marca field»
  let x = m.match(new RegExp(`^(?:pix )?(${UP.slice(1, -1)}|${DOWN.slice(1, -1)})(?: el| los| un)?(?: precios?)?(?: de venta)? (?:en |un )?${AMOUNT}(?: (?:el|los) precios?)? ${scope}$`))
  if (x) return make(x[1], x[2], x[3], x[4])
  // «sube los precios de la marca gloria 5 %», «sube los precios de la marca gloria en 5 %»
  x = m.match(new RegExp(`^(?:pix )?(${UP.slice(1, -1)}|${DOWN.slice(1, -1)})(?: el| los)? precios?(?: de venta)? (?:de (?:todo lo de |todos los productos de |los productos de )?)?(?:la )?marca (.+?) (?:en |un |a )?${AMOUNT}$`))
  if (x) return make(x[1], x[3], x[4], x[2])
  // «sube 5 % a todos los productos»
  x = m.match(new RegExp(`^(?:pix )?(${UP.slice(1, -1)}|${DOWN.slice(1, -1)})(?: el| los| un)?(?: precios?)? (?:en |un )?${AMOUNT}(?: (?:el|los) precios?)? ${all}$`))
  if (x) return make(x[1], x[2], x[3], null)
  return null
}

function newPrice(current: number, order: BulkOrder) {
  const sign = order.up ? 1 : -1
  if (order.mode === "soles") return Math.round((current + sign * order.amount) * 100) / 100
  const raw = current * (1 + (sign * order.amount) / 100)
  return Math.round(raw * 10) / 10
}

export async function checkBulk(ctx: TenantContext, order: BulkOrder): Promise<OpCheck> {
  if (!has(ctx, "catalogWrite") || !has(ctx, "priceWrite")) return { ok: false, text: "Tu usuario no tiene permiso de «Modificar precios»." }
  if (order.mode === "pct" && order.amount > 50) return { ok: false, text: `Un cambio de ${order.amount} % de golpe es demasiado para hacerlo por chat (máximo 50 %). Si es correcto, usa la plantilla de productos.` }
  let brandName = "todos los productos"
  let brandId: string | undefined
  if (order.brand) {
    const brands = await prisma.brand.findMany({ where: { businessId: ctx.businessId }, select: { id: true, name: true } })
    const t = fold(order.brand)
    const found = brands.filter((b) => fold(b.name) === t)
    const partial = found.length ? found : brands.filter((b) => fold(b.name).includes(t))
    if (!partial.length) return { ok: false, text: `No encontré la marca «${order.brand}».` }
    if (partial.length > 1) return { ok: false, options: partial.slice(0, 6).map((b) => b.name), text: [`Hay ${partial.length} marcas parecidas. ¿Cuál es?`, ...partial.slice(0, 8).map((b) => `- ${b.name}`)].join("\n") }
    brandId = partial[0].id
    brandName = `la marca ${partial[0].name}`
  }
  const products = await prisma.product.findMany({
    where: { businessId: ctx.businessId, isActive: true, salePrice: { gt: 0 }, ...(brandId ? { brandId } : {}) },
    select: { id: true, name: true, salePrice: true, costPrice: true },
    orderBy: { name: "asc" },
  })
  if (!products.length) return { ok: false, text: `No hay productos activos con precio en ${brandName}.` }
  if (products.length > 300) return { ok: false, text: `Son ${products.length} productos: demasiados para el chat. Usa la plantilla de productos.` }
  const rows = products.map((p) => {
    const before = p.salePrice / 100
    const after = newPrice(before, order)
    return { ...p, before, after, cost: p.costPrice / 100 }
  })
  const bad = rows.filter((r) => r.after <= 0)
  const belowCost = rows.filter((r) => r.after > 0 && r.cost > 0 && r.after < r.cost)
  const lowMargin = rows.filter((r) => r.after > 0 && r.cost > 0 && r.after >= r.cost && ((r.after - r.cost) / r.after) * 100 < MIN_MARGIN)
  const label = order.mode === "pct" ? `${order.up ? "+" : "−"}${order.amount} %` : `${order.up ? "+" : "−"}${soles(order.amount)}`
  const lines = [
    `Voy a cambiar el precio de **${rows.length} producto(s)** de ${brandName} (${label}${order.mode === "pct" ? ", redondeado a 10 céntimos" : ""}) 👇`,
    "",
    ...rows.slice(0, 15).map((r) => `- ${r.name}: ${soles(r.before)} → **${soles(r.after)}**`),
    rows.length > 15 ? `…y ${rows.length - 15} más.` : "",
  ].filter((l, i, a) => l || a[i - 1])
  const warnings: string[] = []
  if (!order.brand) warnings.push("Afecta a **todo tu catálogo**.")
  if (belowCost.length) warnings.push(`${belowCost.length} quedarían **por debajo del costo**: ${belowCost.slice(0, 4).map((r) => r.name).join(", ")}${belowCost.length > 4 ? "…" : ""}.`)
  if (lowMargin.length) warnings.push(`${lowMargin.length} quedarían con margen menor a ${MIN_MARGIN} %.`)
  if (warnings.length) lines.push("", "**⚠️ Revisa antes de aplicar:**", ...warnings.map((w) => `- ${w}`))
  if (bad.length) {
    lines.push("", "**❌ No lo puedo aplicar:**", `- ${bad.length} producto(s) quedarían en S/ 0.00 o menos (${bad.slice(0, 3).map((r) => r.name).join(", ")}).`)
    return { ok: false, text: lines.join("\n") }
  }
  lines.push("", "Pulsa **Aplicar precios** para guardarlos.")
  const avgBefore = rows.reduce((s, r) => s + r.before, 0) / rows.length
  const avgAfter = rows.reduce((s, r) => s + r.after, 0) / rows.length
  return {
    ok: true,
    text: lines.join("\n"),
    ids: rows.map((r) => r.id),
    label: `Aplicar precios (${rows.length})`,
    kpis: [
      { label: "Productos", value: String(rows.length), tone: "blue" },
      { label: "Precio promedio", value: soles(avgAfter), hint: `antes ${soles(avgBefore)}`, trend: order.up ? "up" : "down", tone: order.up ? "green" : "gold" },
      { label: "Bajo el costo", value: String(belowCost.length), tone: belowCost.length ? "red" : "green" },
    ],
  }
}

export async function applyBulk(ctx: TenantContext, ids: string[], order: BulkOrder) {
  let done = 0
  const failed: string[] = []
  for (const id of ids) {
    const p = await prisma.product.findFirst({ where: { id, businessId: ctx.businessId, isActive: true }, select: { name: true, salePrice: true } })
    if (!p) continue
    try {
      await applyEdit(ctx, id, { price: newPrice(p.salePrice / 100, order) })
      done++
    } catch (error) {
      failed.push(`${p.name}: ${error instanceof Error ? error.message : "no se pudo guardar"}`)
    }
  }
  await prisma.auditLog.create({
    data: { businessId: ctx.businessId, userId: ctx.userId, action: "product.bulkPrice", entity: "Product", detail: `${order.up ? "Subida" : "Bajada"} de ${order.mode === "pct" ? `${order.amount} %` : `S/ ${order.amount.toFixed(2)}`} a ${order.brand ? `marca ${order.brand}` : "todo el catálogo"}: ${done} producto(s) (vía PIX)` },
  })
  return { done, failed }
}
