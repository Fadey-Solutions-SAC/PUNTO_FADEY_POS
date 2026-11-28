/**
 * Más acciones de PIX con vista previa y confirmación. Usan las funciones de cada pantalla:
 * - Requerimiento de compra con la sugerencia de «¿qué debo comprar?» → `saveRequirement`.
 * - Ingresos, egresos y retiros de caja («registra un gasto de 20 soles de luz») → `addMovement`.
 * - Mermas, pérdidas y consumo interno («registra 2 leches vencidas como merma») → `registerLoss`.
 * - Clientes nuevos («crea el cliente juan pérez dni 12345678») → `saveCustomer`.
 * - Abonos de clientes («cliente norte pagó 20 con yape») → `registerAbono`.
 */
import { currentSession } from "@/lib/cash"
import { registerAbono, saveCustomer } from "@/lib/customers"
import { prisma } from "@/lib/db"
import { registerLoss, LOSS_TYPES, type LossType } from "@/lib/losses"
import { mulScale } from "@/lib/money"
import { openRequirement, saveRequirement } from "@/lib/requirements"
import { can, type Permission } from "@/lib/roles"
import type { TenantContext } from "@/lib/types"
import { reorderRows, searchProducts, type Kpi } from "@/lib/pix/data"
import { restoreOriginal } from "@/lib/pix/product-edit"
import { fold, money, qtyText, searchTerms } from "@/lib/pix/text"

const has = (ctx: TenantContext, p: Permission) => can(ctx.role, p, ctx.grants)
const soles = (n: number) => `S/ ${n.toFixed(2)}`

export type OpPreview = { ok: boolean; text: string; label?: string; kpis?: Kpi[]; options?: string[] }

/* ───────────── Requerimiento ───────────── */

export function wantsRequirement(m: string) {
  return /^(?:pix )?(?:arma|armar|armame|crea|crear|creame|genera|generar|hazme|haz|prepara|preparame|pasa|pasar|manda|agrega|guarda)(?: el| un| la| mi)? (?:requerimiento|pedido de compra|pedido al proveedor|lista de compras|orden de compra)|(?:pasa|manda|agrega|guarda|pon)(?: la| esta| esa)? (?:sugerencia|lista)(?: de compra)? (?:al|en el|a) requerimiento/.test(m)
}

export async function checkRequirement(ctx: TenantContext): Promise<OpPreview & { lines?: { productId: string; quantity: string }[] }> {
  if (!has(ctx, "purchases")) return { ok: false, text: "Tu usuario no tiene permiso de Compras para armar el requerimiento." }
  const rows = await reorderRows(ctx)
  if (!rows.length) return { ok: false, text: "Con el ritmo de venta de los últimos 30 días no hace falta reponer nada, así que no hay nada que pasar al requerimiento. ✅" }
  const open = await openRequirement(ctx)
  // Se suma a lo que ya estaba en el requerimiento abierto (por producto se queda la cantidad mayor).
  const merged = new Map<string, number>()
  for (const line of open?.lines ?? []) merged.set(line.productId, Number(String(line.quantity).replace(/,/g, "")) * 10000)
  for (const r of rows) merged.set(r.id, Math.max(merged.get(r.id) ?? 0, r.buy))
  const lines = [...merged.entries()].map(([productId, qty]) => ({ productId, quantity: String(qty / 10000) }))
  const showCost = has(ctx, "reports") || has(ctx, "purchases")
  const total = rows.reduce((s, r) => s + r.cost, 0)
  const text = [
    `Voy a dejar listo el **requerimiento de compra** con ${rows.length} producto(s) que se te acaban 👇`,
    "",
    ...rows.slice(0, 15).map((r) => `- ${r.name} (${r.brand}): **${qtyText(r.buy)} ${r.unit}**${showCost ? ` · ~${money(r.cost, ctx.currency)}` : ""}`),
    rows.length > 15 ? `…y ${rows.length - 15} más.` : "",
    open?.lines.length ? `\nYa tenías un requerimiento abierto con ${open.lines.length} producto(s): los conservo y, si se repite un producto, dejo la cantidad mayor.` : "",
    "",
    "Después podrás revisarlo, cambiar cantidades y recibirlo en Compras. Pulsa **Guardar requerimiento**.",
  ]
    .filter((l, i, a) => l || a[i - 1])
    .join("\n")
  return {
    ok: true,
    text,
    label: "Guardar requerimiento",
    lines,
    kpis: [
      { label: "Productos", value: String(lines.length), tone: "blue" },
      ...(showCost ? [{ label: "Inversión estimada", value: money(total, ctx.currency), tone: "gold" as const }] : []),
    ],
  }
}

export async function applyRequirement(ctx: TenantContext, lines: { productId: string; quantity: string }[]) {
  await saveRequirement(ctx, lines)
}

/* ───────────── Caja: ingresos, egresos, retiros ───────────── */

export type CashOrder = { type: "INCOME" | "EXPENSE" | "WITHDRAWAL" | "DEPOSIT"; amount: number; reason: string }

export function parseCash(m: string, original: string): CashOrder | null {
  const x = m.match(/^(?:pix )?(?:registra|registrar|anota|anotar|pon|agrega|hubo|hice|saque|saca|ingresa|mete|meti)?(?: un| una| el)? ?(gasto|egreso|pago|salida|retiro|ingreso|entrada|deposito)(?: de caja)?(?: de| por)? (?:s\/ ?)?(\d+(?:\.\d+)?)(?: soles| sol)?(?:\s+(?:de|por|para|en)\s+(.+))?$/)
  if (!x) return null
  const kind = x[1]
  const type = kind === "retiro" ? "WITHDRAWAL" : kind === "ingreso" || kind === "entrada" ? "INCOME" : kind === "deposito" ? "DEPOSIT" : "EXPENSE"
  const amount = Number(x[2])
  if (!(amount > 0)) return null
  const reasonFolded = (x[3] ?? "").trim()
  const reason = reasonFolded ? restoreOriginal(original, reasonFolded) ?? reasonFolded : ""
  return { type, amount, reason }
}

const CASH_LABEL = { INCOME: "Ingreso", EXPENSE: "Egreso (gasto)", WITHDRAWAL: "Retiro", DEPOSIT: "Depósito" } as const

export async function checkCash(ctx: TenantContext, order: CashOrder): Promise<OpPreview> {
  const errors: string[] = []
  if (!has(ctx, "cash")) errors.push("Tu usuario no tiene permiso de Caja.")
  if (order.type === "WITHDRAWAL" && !has(ctx, "cashClose")) errors.push("Los retiros necesitan permiso de cierre de caja.")
  if (!order.reason) errors.push("Me falta el motivo, por ejemplo «registra un gasto de 20 soles **de luz**».")
  const session = has(ctx, "cash") ? await currentSession(ctx) : null
  if (has(ctx, "cash") && !session) errors.push("No hay una caja abierta en tu caja. Ábrela en Caja y vuelve a pedírmelo.")
  const lines = [
    `Voy a registrar este movimiento de caja 👇`,
    "",
    `- **Tipo:** ${CASH_LABEL[order.type]}`,
    `- **Monto:** ${soles(order.amount)}`,
    `- **Motivo:** ${order.reason || "—"}`,
    ...(session ? [`- **Caja:** ${session.register.name}`] : []),
  ]
  if (order.amount >= 500) lines.push("", "**⚠️ Revisa antes de aplicar:**", `- Es un monto alto (${soles(order.amount)}). Confirma que no falte o sobre un cero.`)
  if (errors.length) lines.push("", "**❌ No lo puedo registrar:**", ...errors.map((e) => `- ${e}`))
  else lines.push("", order.type === "INCOME" || order.type === "DEPOSIT" ? "Se suma al efectivo esperado del cierre. Pulsa **Registrar**." : "Se resta del efectivo esperado del cierre. Pulsa **Registrar**.")
  return { ok: errors.length === 0, text: lines.join("\n"), label: "Registrar" }
}

/* ───────────── Mermas ───────────── */

export type LossOrder = { target: string; quantity: number; type: LossType; cause: string }

const CAUSES: [RegExp, LossType, string][] = [
  [/vencid|caducad/, "SHRINKAGE", "Vencido"],
  [/deteriorad|malograd|podrid|echad|en mal estado|se malogr/, "SHRINKAGE", "Deteriorado"],
  [/rot[oa]s?\b|roto|danad|quebrad|rompi|se rompi|reventad/, "SHRINKAGE", "Roto o dañado"],
  [/robad|robaron|robo|hurt/, "LOSS", "Robo"],
  [/perdid|faltante|falt[oa]|extravi/, "LOSS", "Extravío o faltante"],
  [/consumo|consumio|consumimos|comio|comimos|tomo|tomamos|personal/, "INTERNAL", "Consumo del personal"],
  [/degustacion|muestra/, "INTERNAL", "Muestra o degustación"],
  [/donacion|done|regal/, "INTERNAL", "Donación"],
  [/merma natural|se seco|evapor/, "SHRINKAGE", "Merma natural"],
]

export function parseLoss(m: string): LossOrder | null {
  if (!/merma|vencid|caducad|malograd|deteriorad|podrid|rot[oa]s?\b|roto|danad|quebrad|rompi|robaron|robad|perdid|extravi|faltante|consumo interno|consumio el personal|consumo del personal|degustacion|donacion/.test(m)) return null
  if (!/^(?:pix )?(?:registra|registrar|anota|anotar|da de baja|dar de baja|baja|saca|sacar|pon|hubo|se|tengo|tuve|tenemos|me|nos|merma|perdida|consumo)/.test(m)) return null
  if (/^(?:pix )?(?:que|cuanto|cuales|como|cuantas|cuantos|dime|muestra|ver)\b/.test(m)) return null
  const qty = m.match(/\b(\d+(?:\.\d+)?)\s*(?:und|unidades|kg|kilos|g|gramos|l|litros|ml)?\b/)
  if (!qty) return null
  const cause = CAUSES.find(([re]) => re.test(m))
  const type: LossType = cause?.[1] ?? "SHRINKAGE"
  // El producto: lo que sigue a la cantidad, sin las palabras de la causa.
  const after = m.slice(m.indexOf(qty[0]) + qty[0].length)
  const target = after
    .replace(/\b(?:de|del|como|por|por estar|porque|que|se|estan|esta|estaban|fueron|y|la|el|los|las|una?|merma|mermas|perdida|consumo interno|del personal|vencid\w*|caducad\w*|malograd\w*|deteriorad\w*|podrid\w*|rot[oa]s?|danad\w*|quebrad\w*|robad\w*|perdid\w*|extraviad\w*|faltante\w*|robaron|rompieron|consumio|consumimos|regal\w*|donad\w*|kilos?|kg|und|unidades|gramos|litros?)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!target) return null
  return { target, quantity: Number(qty[1]), type, cause: cause?.[2] ?? "Deteriorado" }
}

export async function checkLoss(ctx: TenantContext, order: LossOrder): Promise<OpPreview & { productId?: string; unitId?: string }> {
  if (!has(ctx, "inventoryMove")) return { ok: false, text: "Tu usuario no tiene permiso de «Entradas y salidas» para registrar mermas." }
  const terms = searchTerms(order.target, ["merma", "mermas"])
  const singular = (s: string) => s.replace(/(es|s)$/, "")
  let found = terms.length ? await searchProducts(ctx, terms) : []
  // «leches», «botellas de aceite»: se prueba también en singular.
  if (!found.length && terms.length) found = await searchProducts(ctx, terms.map((t) => (t.length > 4 ? singular(t) : t)))
  const exact = found.filter((p) => fold(p.name) === fold(order.target) || singular(fold(p.name)) === singular(fold(order.target)))
  const pick = exact.length === 1 ? exact : found
  if (!pick.length) return { ok: false, text: `No encontré «${order.target}» en tu catálogo.` }
  if (pick.length > 1) return { ok: false, options: pick.slice(0, 6).map((p) => p.name), text: [`Encontré ${pick.length} productos. ¿Cuál fue?`, ...pick.slice(0, 8).map((p) => `- ${p.name}`)].join("\n") }
  const p = pick[0]
  const product = await prisma.product.findUniqueOrThrow({ where: { id: p.id }, select: { costPrice: true, baseUnitId: true } })
  const balance = (await prisma.stockBalance.findUnique({ where: { warehouseId_productId: { warehouseId: ctx.warehouseId, productId: p.id } } }))?.quantity ?? 0
  const qty = Math.round(order.quantity * 10000)
  const cost = mulScale(product.costPrice, qty)
  const errors: string[] = []
  if (qty > balance) errors.push(`En ${ctx.warehouseName} solo hay ${qtyText(balance)} ${p.baseUnit.symbol}; no puedo dar de baja ${order.quantity}.`)
  const lines = [
    `Voy a registrar esta ${LOSS_TYPES[order.type].toLowerCase()} 👇`,
    "",
    `- **Producto:** ${p.name}`,
    `- **Cantidad:** ${order.quantity} ${p.baseUnit.symbol} (sale de ${ctx.warehouseName})`,
    `- **Tipo y causa:** ${LOSS_TYPES[order.type]} · ${order.cause}`,
    `- **Costo perdido:** ${money(cost, ctx.currency)}`,
  ]
  if (errors.length) lines.push("", "**❌ No lo puedo registrar:**", ...errors.map((e) => `- ${e}`))
  else lines.push("", "Baja el stock, queda en el kardex y se descuenta de la ganancia. Si la causa no es esa, dímelo con otras palabras («… porque se rompieron»). Pulsa **Registrar merma**.")
  return { ok: errors.length === 0, text: lines.join("\n"), label: "Registrar merma", productId: p.id, unitId: product.baseUnitId, kpis: [{ label: "Costo perdido", value: money(cost, ctx.currency), tone: "red" }, { label: "Stock que queda", value: `${qtyText(Math.max(0, balance - qty))} ${p.baseUnit.symbol}`, tone: "slate" }] }
}

export async function applyLoss(ctx: TenantContext, productId: string, unitId: string, order: LossOrder) {
  await registerLoss(ctx, { productId, presentationId: `unit:${unitId}`, quantity: String(order.quantity), type: order.type, cause: order.cause, note: "Registrado con PIX" })
}

/* ───────────── Clientes ───────────── */

export type CustomerOrder = { name: string; document?: string; phone?: string; email?: string; address?: string; limit?: number }

export function parseCustomer(m: string, original: string): CustomerOrder | null {
  const x = m.match(/^(?:pix )?(?:crea|crear|creame|registra|registrar|agrega|agregar|anade|nuevo)(?: un| el| una)?(?: nuevo)? cliente(?: llamado| que se llama)?\s+(.+)$/)
  if (!x) return null
  let rest = ` ${x[1]} `
  const take = (re: RegExp) => {
    const hit = rest.match(re)
    if (!hit) return undefined
    rest = rest.replace(hit[0], " ")
    return hit[1]
  }
  const document = take(/\s(?:dni|ruc|documento|doc)\s*(?:es|=|:)?\s*(\d{8}|\d{11})\b/) ?? take(/\s(\d{8}|\d{11})\b(?!\s*(?:soles))/)
  const phone = take(/\s(?:telefono|celular|cel|whatsapp|fono)\s*(?:es|=|:)?\s*(\+?\d[\d ]{6,14}\d)/)
  const limit = take(/\s(?:limite|credito|limite de credito)(?: de)?\s*(?:s\/ ?)?(\d+(?:\.\d+)?)/)
  const email = take(/\s(?:correo|email)\s*(?:es|=|:)?\s*(\S+@\S+)/)
  const address = take(/\s(?:direccion|vive en)\s*(?:es|=|:)?\s*(.+?)(?=\s+(?:dni|ruc|telefono|celular|limite|correo)\b|\s*$)/)
  const name = rest.replace(/\s(?:con|y)\s*$/, "").replace(/\s+/g, " ").trim()
  if (!name) return null
  return {
    name: restoreOriginal(original, name) ?? name,
    document,
    phone: phone?.replace(/\s/g, ""),
    email,
    address: address ? restoreOriginal(original, address) ?? address : undefined,
    limit: limit != null ? Number(limit) : undefined,
  }
}

export async function checkCustomer(ctx: TenantContext, c: CustomerOrder): Promise<OpPreview> {
  const errors: string[] = []
  const warnings: string[] = []
  if (!has(ctx, "customers")) errors.push("Tu usuario no tiene permiso de Clientes.")
  if (c.name.length < 3) errors.push("Me falta el nombre del cliente.")
  const all = await prisma.customer.findMany({ where: { businessId: ctx.businessId }, select: { name: true, document: true } })
  if (c.document) {
    const same = all.find((x) => x.document === c.document)
    if (same) errors.push(`Ya está registrado ${same.name} con el documento ${c.document}.`)
  }
  const sameName = all.find((x) => fold(x.name) === fold(c.name))
  if (sameName) warnings.push(`Ya hay un cliente llamado **${sameName.name}**${sameName.document ? ` (doc. ${sameName.document})` : ""}. ¿No es el mismo?`)
  if (c.document && c.document.length === 11 && !/^(10|15|16|17|20)/.test(c.document)) warnings.push("Ese RUC no empieza como un RUC peruano (10, 15, 16, 17 o 20). Revísalo.")
  if (c.limit && c.limit > 0 && !ctx.allowCredit) warnings.push("El negocio no tiene activado el crédito; el límite se guarda pero no podrá fiársele hasta activarlo en Configuración.")
  const lines = [
    "Voy a registrar este cliente 👇",
    "",
    `- **Nombre:** ${c.name}`,
    `- **Documento:** ${c.document ?? "—"}`,
    `- **Teléfono:** ${c.phone ?? "—"}`,
    ...(c.email ? [`- **Correo:** ${c.email}`] : []),
    ...(c.address ? [`- **Dirección:** ${c.address}`] : []),
    `- **Límite de crédito:** ${c.limit ? soles(c.limit) : "sin crédito"}`,
  ]
  if (warnings.length) lines.push("", "**⚠️ Revisa antes de aplicar:**", ...warnings.map((w) => `- ${w}`))
  if (errors.length) lines.push("", "**❌ No lo puedo registrar:**", ...errors.map((e) => `- ${e}`))
  else lines.push("", "Pulsa **Registrar cliente**.")
  return { ok: errors.length === 0, text: lines.join("\n"), label: "Registrar cliente" }
}

export async function applyCustomer(ctx: TenantContext, c: CustomerOrder) {
  return saveCustomer(ctx, { name: c.name, document: c.document, phone: c.phone, email: c.email, address: c.address, creditLimit: c.limit != null ? c.limit.toFixed(2) : undefined })
}

/* ───────────── Abonos ───────────── */

export type AbonoOrder = { target: string; amount: number; method: "CASH" | "TRANSFER" | "CARD" }

function methodOf(m: string): AbonoOrder["method"] {
  if (/yape|plin|transferencia|deposito/.test(m)) return "TRANSFER"
  if (/tarjeta|visa|pos\b/.test(m)) return "CARD"
  return "CASH"
}

export function parseAbono(m: string): AbonoOrder | null {
  const tail = "(?:\\s+(?:con|en|por)\\s+(?:yape|plin|efectivo|tarjeta|transferencia|deposito))?"
  const a = m.match(new RegExp(`^(?:pix )?(?:registra|registrar|anota|anotar|cobra|cobre|cobrar)?(?: un| el)? ?(?:abono|pago)(?: de)? (?:s\\/ ?)?(\\d+(?:\\.\\d+)?)(?: soles)?(?: de| del| para| a)(?: la| el)?(?: cliente)? (.+?)${tail}$`))
  if (a) return { target: a[2], amount: Number(a[1]), method: methodOf(m) }
  const b = m.match(new RegExp(`^(?:pix )?(?:el |la )?(?:cliente )?(.+?) (?:pago|abono|me pago|me abono|dejo|cancelo|deposito|yapeo)(?: a cuenta)?(?: de)? (?:s\\/ ?)?(\\d+(?:\\.\\d+)?)(?: soles)?${tail}$`))
  if (b) return { target: b[1], amount: Number(b[2]), method: methodOf(m) }
  const c = m.match(new RegExp(`^(?:pix )?(?:abona|abonale|cobrale|cobra) (?:s\\/ ?)?(\\d+(?:\\.\\d+)?)(?: soles)? (?:a|al|de) (?:la |el )?(?:cliente )?(.+?)${tail}$`))
  if (c) return { target: c[2], amount: Number(c[1]), method: methodOf(m) }
  return null
}

const METHOD_LABEL = { CASH: "Efectivo", TRANSFER: "Transferencia / Yape / Plin", CARD: "Tarjeta" }

export async function checkAbono(ctx: TenantContext, order: AbonoOrder): Promise<OpPreview & { customerId?: string }> {
  if (!has(ctx, "customers")) return { ok: false, text: "Tu usuario no tiene permiso de Clientes para registrar abonos." }
  const terms = fold(order.target).split(" ").filter((w) => w.length > 1)
  const customers = await prisma.customer.findMany({ where: { businessId: ctx.businessId, isActive: true }, select: { id: true, name: true, balance: true, document: true } })
  const exact = customers.filter((c) => fold(c.name) === fold(order.target) || c.document === order.target)
  const found = exact.length ? exact : customers.filter((c) => terms.every((t) => fold(`${c.name} ${c.document ?? ""}`).includes(t)))
  if (!found.length) return { ok: false, text: `No encontré al cliente «${order.target}».` }
  if (found.length > 1) return { ok: false, options: found.slice(0, 6).map((c) => c.name), text: [`Encontré ${found.length} clientes. ¿Cuál es?`, ...found.slice(0, 8).map((c) => `- ${c.name} (debe ${money(c.balance, ctx.currency)})`)].join("\n") }
  const c = found[0]
  const errors: string[] = []
  const cents = Math.round(order.amount * 100)
  if (c.balance <= 0) errors.push(`${c.name} no tiene deuda pendiente.`)
  else if (cents > c.balance) errors.push(`El abono (${soles(order.amount)}) es mayor que lo que debe (${money(c.balance, ctx.currency)}).`)
  const session = await currentSession(ctx)
  if (!session) errors.push("Abre una caja para cobrar: el abono entra como ingreso de la caja abierta.")
  const lines = [
    "Voy a registrar este abono 👇",
    "",
    `- **Cliente:** ${c.name}`,
    `- **Debe ahora:** ${money(c.balance, ctx.currency)}`,
    `- **Abono:** ${soles(order.amount)} · ${METHOD_LABEL[order.method]}`,
    `- **Quedará debiendo:** ${money(Math.max(0, c.balance - cents), ctx.currency)}`,
  ]
  if (errors.length) lines.push("", "**❌ No lo puedo registrar:**", ...errors.map((e) => `- ${e}`))
  else lines.push("", "Se aplica a sus ventas a crédito más antiguas primero. Pulsa **Registrar abono**.")
  return {
    ok: errors.length === 0,
    text: lines.join("\n"),
    label: "Registrar abono",
    customerId: c.id,
    kpis: [
      { label: "Debe ahora", value: money(c.balance, ctx.currency), tone: "gold" },
      { label: "Quedará debiendo", value: money(Math.max(0, c.balance - cents), ctx.currency), tone: c.balance - cents <= 0 ? "green" : "blue" },
    ],
  }
}

export async function applyAbono(ctx: TenantContext, customerId: string, order: AbonoOrder) {
  await registerAbono(ctx, customerId, order.amount.toFixed(2), undefined, order.method)
}
