/**
 * PIX avisa sin que le pregunten:
 * - `pixAlerts`: alertas del momento según los permisos del usuario (productos que más se venden por acabarse,
 *   vencimientos de la semana, caja abierta desde otro día, clientes que deben hace más de 30 días, deudas
 *   vencidas con proveedores, comprobantes con problemas, feriados cercanos). El botón de PIX muestra cuántas hay.
 * - `dailyBriefing`: el primer mensaje del día al abrir PIX (ventas de ayer, cómo va hoy y las alertas).
 * - Preguntas que PIX no entendió esta semana (solo dueño y administrador), para ir enseñándole.
 */
import { prisma } from "@/lib/db"
import { can, type Permission } from "@/lib/roles"
import type { TenantContext } from "@/lib/types"
import type { Kpi } from "@/lib/pix/data"
import { reorderRows } from "@/lib/pix/data"
import { upcomingDates } from "@/lib/pix/external"
import { dayText, money } from "@/lib/pix/text"

const DAY = 24 * 60 * 60 * 1000
const has = (ctx: TenantContext, p: Permission) => can(ctx.role, p, ctx.grants)

export type PixAlert = { id: string; level: "red" | "gold" | "blue"; text: string; ask?: string; href?: string }

const CACHE = new Map<string, { at: number; alerts: PixAlert[] }>()

function startOfToday() {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

export async function pixAlerts(ctx: TenantContext, fresh = false): Promise<PixAlert[]> {
  const key = `${ctx.businessId}|${ctx.userId}|${ctx.role}`
  const hit = CACHE.get(key)
  if (!fresh && hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.alerts
  const out: PixAlert[] = []
  const today = startOfToday()

  // 1. Lo que más se vende y se acaba en 2 días o menos (o ya está agotado).
  const urgent = (await reorderRows(ctx)).filter((r) => r.perDay > 0 && r.daysLeft < 2)
  if (urgent.length) {
    const out0 = urgent.filter((r) => r.stock <= 0)
    out.push({
      id: "stockout",
      level: out0.length ? "red" : "gold",
      text: out0.length
        ? `${out0.length} producto(s) que se venden están **agotados**${urgent.length > out0.length ? ` y ${urgent.length - out0.length} más se acaban en 1–2 días` : ""}: ${urgent.slice(0, 3).map((r) => r.name).join(", ")}${urgent.length > 3 ? "…" : ""}.`
        : `${urgent.length} producto(s) que se venden se acaban en 1–2 días: ${urgent.slice(0, 3).map((r) => r.name).join(", ")}${urgent.length > 3 ? "…" : ""}.`,
      ask: has(ctx, "purchases") || has(ctx, "reports") ? "¿Qué debo comprar?" : "¿Qué productos están por agotarse?",
    })
  }

  // 2. Vencimientos de los próximos 7 días (y ya vencidos con stock).
  const lots = await prisma.lot.findMany({
    where: { businessId: ctx.businessId, quantity: { gt: 0 }, expiresAt: { not: null, lte: new Date(today.getTime() + 8 * DAY) }, product: { isActive: true }, warehouse: { isActive: true } },
    select: { expiresAt: true },
  })
  if (lots.length) {
    const expired = lots.filter((l) => l.expiresAt! < today).length
    out.push({ id: "expiry", level: expired ? "red" : "gold", text: expired ? `${expired} lote(s) **ya vencieron** y ${lots.length - expired} vencen esta semana.` : `${lots.length} lote(s) vencen en los próximos 7 días.`, ask: "¿Qué vence en los próximos 7 días?" })
  }

  // 3. Caja abierta desde otro día.
  if (has(ctx, "cash") || has(ctx, "cashClose")) {
    const full = ctx.role === "OWNER" || ctx.role === "ADMIN"
    const old = await prisma.cashSession.findMany({
      where: { businessId: ctx.businessId, status: "OPEN", openedAt: { lt: today }, ...(full ? {} : { userId: ctx.userId }) },
      include: { register: true },
    })
    for (const s of old) out.push({ id: `cash-${s.id}`, level: "gold", text: `La caja **${s.register.name}** está abierta desde el ${dayText(s.openedAt)}: conviene cerrarla y cuadrar.`, href: "/caja/cierre" })
  }

  // 4. Clientes que deben y no pagan hace más de 30 días.
  if (has(ctx, "customers")) {
    const debtors = await prisma.customer.findMany({ where: { businessId: ctx.businessId, balance: { gt: 0 } }, select: { id: true, name: true, balance: true } })
    if (debtors.length) {
      const since = new Date(Date.now() - 30 * DAY)
      const recentPay = new Set((await prisma.customerPayment.findMany({ where: { businessId: ctx.businessId, createdAt: { gte: since } }, select: { customerId: true } })).map((p) => p.customerId))
      const recentBuy = new Set((await prisma.sale.findMany({ where: { businessId: ctx.businessId, saleType: "CREDIT", createdAt: { gte: since } }, select: { customerId: true } })).map((s) => s.customerId))
      const late = debtors.filter((d) => !recentPay.has(d.id) && !recentBuy.has(d.id))
      if (late.length) {
        const total = late.reduce((s, d) => s + d.balance, 0)
        out.push({ id: "debts", level: "gold", text: `${late.length} cliente(s) deben **${money(total, ctx.currency)}** y no pagan hace más de 30 días.`, ask: "¿Quién me debe?" })
      }
    }
  }

  // 5. Deudas vencidas con proveedores.
  if (has(ctx, "purchases")) {
    const purchases = await prisma.purchase.findMany({ where: { businessId: ctx.businessId, status: { not: "CANCELLED" } }, select: { total: true, paid: true, createdAt: true, supplier: { select: { creditDays: true } } } })
    const overdue = purchases.filter((p) => p.total > p.paid && p.createdAt.getTime() + (p.supplier.creditDays ?? 0) * DAY < Date.now())
    if (overdue.length) out.push({ id: "payables", level: "gold", text: `Tienes **${money(overdue.reduce((s, p) => s + p.total - p.paid, 0), ctx.currency)}** vencidos con proveedores.`, ask: "¿Cuánto debo a proveedores?" })
  }

  // 6. Comprobantes con problemas.
  if (has(ctx, "billing")) {
    const bad = await prisma.electronicDocument.count({ where: { businessId: ctx.businessId, status: { in: ["REJECTED", "ERROR"] } } })
    if (bad) out.push({ id: "billing", level: "red", text: `${bad} comprobante(s) rechazados o con error ante SUNAT.`, href: "/facturacion" })
  }

  // 7. Feriados o fechas comerciales en los próximos 5 días.
  const soon = upcomingDates(5)
  if (soon.length) {
    const f = soon[0]
    const days = Math.round((f.date.getTime() - today.getTime()) / DAY)
    out.push({ id: `date-${f.date.toISOString().slice(0, 10)}`, level: "blue", text: `${days === 0 ? "Hoy" : days === 1 ? "Mañana" : `En ${days} días`} es **${f.name}**${f.kind === "feriado" ? " (feriado)" : ""}: prepara stock de bebidas y lo que más rota.`, ask: "Feriados y fechas comerciales que se vienen" })
  }

  CACHE.set(key, { at: Date.now(), alerts: out })
  return out
}

/** Resumen del día (primer mensaje de PIX cada día). */
export async function dailyBriefing(ctx: TenantContext): Promise<{ text: string; kpis: Kpi[]; suggestions: string[] }> {
  const today = startOfToday()
  const yesterday = new Date(today.getTime() - DAY)
  const lastWeek = new Date(yesterday.getTime() - 7 * DAY)
  const name = ctx.userName.split(/\s+/)[0]
  const hour = new Date().getHours()
  const hello = hour < 12 ? "¡Buenos días" : hour < 19 ? "¡Buenas tardes" : "¡Buenas noches"
  const lines = [`${hello}, ${name}! ☀️ Este es tu resumen de hoy, ${today.toLocaleDateString("es-PE", { weekday: "long", day: "numeric", month: "long" })}.`]
  const kpis: Kpi[] = []
  const canSales = has(ctx, "reports") || has(ctx, "sell")
  if (canSales) {
    const own = has(ctx, "reports") ? {} : { userId: ctx.userId }
    const sum = async (from: Date, to: Date) => {
      const [s, r] = await Promise.all([
        prisma.sale.aggregate({ where: { businessId: ctx.businessId, status: "COMPLETED", createdAt: { gte: from, lt: to }, ...own }, _sum: { total: true }, _count: true }),
        prisma.saleReturn.aggregate({ where: { businessId: ctx.businessId, createdAt: { gte: from, lt: to }, ...own }, _sum: { total: true } }),
      ])
      return { total: (s._sum.total ?? 0) - (r._sum.total ?? 0), count: s._count }
    }
    const [y, w, t] = await Promise.all([sum(yesterday, today), sum(lastWeek, new Date(lastWeek.getTime() + DAY)), sum(today, new Date(today.getTime() + DAY))])
    const diff = w.total ? ((y.total - w.total) / w.total) * 100 : null
    kpis.push(
      { label: `Ayer${has(ctx, "reports") ? "" : " (tus ventas)"}`, value: money(y.total, ctx.currency), hint: diff != null ? `${diff >= 0 ? "+" : "−"}${Math.abs(diff).toFixed(0)} % vs. el mismo día de la semana pasada` : `${y.count} venta(s)`, trend: diff == null ? undefined : diff >= 0 ? "up" : "down", tone: diff == null ? "blue" : diff >= 0 ? "green" : "red" },
      { label: "Hoy hasta ahora", value: money(t.total, ctx.currency), hint: `${t.count} venta(s)`, tone: "gold" },
    )
    lines.push(y.count ? `Ayer vendiste **${money(y.total, ctx.currency)}** en ${y.count} venta(s)${diff != null ? ` (${diff >= 0 ? "+" : "−"}${Math.abs(diff).toFixed(0)} % frente al mismo día de la semana pasada)` : ""}.` : "Ayer no hubo ventas registradas.")
  }
  const alerts = await pixAlerts(ctx, true)
  if (alerts.length) {
    lines.push("", `**🔔 Para atender hoy (${alerts.length}):**`, ...alerts.map((a) => `- ${a.level === "red" ? "🔴" : a.level === "gold" ? "🟡" : "🔵"} ${a.text}`))
  } else lines.push("", "Todo en orden: no tengo alertas para hoy. ✅")
  if (has(ctx, "settings")) {
    const misses = await prisma.assistantMessage.count({ where: { businessId: ctx.businessId, role: "miss", createdAt: { gte: new Date(Date.now() - 7 * DAY) } } })
    if (misses) lines.push("", `📝 Esta semana hubo **${misses}** pregunta(s) que no supe responder. Pídeme «preguntas sin respuesta» para revisarlas.`)
  }
  lines.push("", "¿En qué te ayudo? Toca una alerta o escríbeme.")
  const suggestions = alerts.filter((a) => a.ask).map((a) => a.ask!)
  return { text: lines.join("\n"), kpis, suggestions: [...new Set(suggestions)] }
}

/* ───────────── Preguntas que PIX no entendió ───────────── */

export async function recordMiss(ctx: TenantContext, question: string) {
  await prisma.assistantMessage.create({ data: { businessId: ctx.businessId, userId: ctx.userId, role: "miss", content: question.slice(0, 300) } })
  // Se guardan 90 días.
  await prisma.assistantMessage.deleteMany({ where: { businessId: ctx.businessId, role: "miss", createdAt: { lt: new Date(Date.now() - 90 * DAY) } } })
}

export function wantsMisses(m: string) {
  return /preguntas? (sin respuesta|que no (entendiste|supiste|respondiste)|no respondidas|no entendidas)|que (preguntas )?no (entendiste|supiste responder)/.test(m)
}

export function wantsClearMisses(m: string) {
  return /^(?:pix )?(?:borra|limpia|elimina|vacia)(?: las| la lista de)? preguntas (sin respuesta|no entendidas|que no entendiste)/.test(m)
}

export async function missesReport(ctx: TenantContext) {
  if (!has(ctx, "settings")) return "Solo el dueño o el administrador pueden ver las preguntas que no entendí."
  const rows = await prisma.assistantMessage.findMany({ where: { businessId: ctx.businessId, role: "miss" }, orderBy: { createdAt: "desc" }, take: 300, select: { content: true, createdAt: true, userId: true } })
  if (!rows.length) return "No tengo preguntas sin respuesta guardadas. 🎉"
  const users = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]))
  const groups = new Map<string, { text: string; count: number; last: Date; who: Set<string> }>()
  for (const r of rows) {
    const key = r.content.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9ñ ]/g, "").replace(/\s+/g, " ").trim()
    const g = groups.get(key) ?? { text: r.content, count: 0, last: r.createdAt, who: new Set<string>() }
    g.count++
    g.who.add(users.get(r.userId) ?? "—")
    groups.set(key, g)
  }
  const list = [...groups.values()].sort((a, b) => b.count - a.count || b.last.getTime() - a.last.getTime())
  return [
    `**Preguntas que no supe responder (últimos 90 días): ${rows.length}**`,
    "",
    ...list.slice(0, 20).map((g) => `- «${g.text}»${g.count > 1 ? ` · ${g.count} veces` : ""} · ${[...g.who].join(", ")} · ${dayText(g.last)}`),
    list.length > 20 ? `…y ${list.length - 20} más.` : "",
    "",
    "Mándale esta lista al equipo de Fadey Solutions para que me enseñe esas formas de preguntar. Cuando las revises, dime «borra las preguntas sin respuesta».",
  ]
    .filter((l, i, a) => l || a[i - 1])
    .join("\n")
}

export async function clearMisses(ctx: TenantContext) {
  if (!has(ctx, "settings")) return "Solo el dueño o el administrador pueden borrar esa lista."
  const r = await prisma.assistantMessage.deleteMany({ where: { businessId: ctx.businessId, role: "miss" } })
  return `Listo, borré ${r.count} pregunta(s) de la lista.`
}
