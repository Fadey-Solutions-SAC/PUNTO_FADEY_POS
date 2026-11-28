/**
 * Crear y modificar productos escribiendo en PIX, sin errores:
 * 1. `parseCreate` / `parseEdit` entienden la orden («crea galleta soda marca field precio 1.50 costo 1 caja x12 a 15»,
 *    «al arroz ponle precio 3.50 y por mayor 3.20», «pon el stock de cebolla en 40 en el almacén secundario»).
 * 2. `checkCreate` / `checkEdit` validan contra la base (nombre y código únicos, unidad, almacén, permisos) y avisan
 *    lo que suele ser un error (precio bajo el costo, margen muy bajo, saltos de precio, por mayor más caro que el
 *    normal, presentación más cara que las unidades sueltas, código de barras con dígito de control inválido).
 *    Si hay un error, no se ofrece «Aplicar».
 * 3. `applyCreate` / `applyEdit` guardan con las mismas funciones que la pantalla de Productos (`saveProduct`)
 *    y Almacenes (`setStock`), volviendo a leer el producto para no pisar otros cambios.
 */
import { getProductForm, saveProduct, type PresentationInput } from "@/lib/catalog"
import { prisma } from "@/lib/db"
import { setStock } from "@/lib/inventory"
import { can, type Permission } from "@/lib/roles"
import type { TenantContext } from "@/lib/types"
import { searchProducts, type Kpi } from "@/lib/pix/data"
import { fold, qtyText, searchTerms } from "@/lib/pix/text"

export type PresentationDraft = { name: string; factor: number; price?: number }

export type Fields = {
  name?: string
  price?: number
  cost?: number
  wholesale?: number
  min?: number
  max?: number
  stock?: number
  /** Almacén donde se ajusta el stock (si no, el de la sesión). */
  warehouse?: string
  brand?: string
  barcode?: string
  tax?: "GRAVADO" | "EXONERADO" | "INAFECTO"
  unit?: string
  presentations?: PresentationDraft[]
}

/** Margen bajo el cual PIX avisa (referencia para productos que no son «gancho»). */
export const MIN_MARGIN = 10
/** Cambio de precio (en %) a partir del cual PIX pregunta si no es un error de tipeo. */
export const PRICE_JUMP = 40

const TAX_LABEL = { GRAVADO: "Gravado (IGV)", EXONERADO: "Exonerado", INAFECTO: "Inafecto" } as const
const NUM = "(?:s\\/ ?)?(\\d+(?:\\.\\d+)?)"
const LINK = "(?:\\s+(?:de|a|en|es|sera|por|=))?\\s+"
const PACK = "(?:caja|cajas|paquete|paquetes|pack|six ?pack|docena|media docena|tira|bolsa|saco|fardo|plancha|display|blister|botella|bidon|galonera|lata|sixpack|cajita|bandeja|ciento)"
/** Palabras con las que empieza un dato (para cortar el nombre del producto o de la marca). */
const FIELD_START = `(?:precio|costo|compra|venta|pvp|por mayor|al por mayor|mayorista|stock|minimo|maximo|cantidad|existencia|existencias|marca|unidad|codigo|ean|barras|impuesto|exonerad\\w*|gravad\\w*|inafect\\w*|con igv|sin igv|nombre|se vende|por kilo|por kg|por litro|por unidad|a s\\/|a \\d|${PACK} (?:de |x ?)?\\d|docena|en el almacen|en almacen)`

const has = (ctx: TenantContext, permission: Permission) => can(ctx.role, permission, ctx.grants)

function num(raw: string | undefined) {
  if (raw == null) return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

const UNIT_WORDS: [RegExp, string][] = [
  [/^(kilo|kilos|kg|kgs|kilogramo|kilogramos)$/, "kg"],
  [/^(gramo|gramos|g|gr|grs)$/, "g"],
  [/^(litro|litros|l|lt|lts)$/, "l"],
  [/^(mililitro|mililitros|ml)$/, "ml"],
  [/^(unidad|unidades|und|un|u)$/, "und"],
  [/^(metro|metros|m)$/, "m"],
]

function unitWord(word: string) {
  return UNIT_WORDS.find(([re]) => re.test(word))?.[1]
}

/** Dígito de control de EAN-8, UPC-A (12) y EAN-13. Otros largos se aceptan sin revisar. */
export function barcodeLooksValid(code: string) {
  if (!/^\d+$/.test(code) || ![8, 12, 13].includes(code.length)) return true
  const digits = code.split("").map(Number)
  const check = digits.pop()!
  const sum = digits.reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0)
  return (10 - (sum % 10)) % 10 === check
}

/** Lee todos los datos que aparezcan en el texto (ya normalizado con `foldKeepNumbers`). */
export function parseFields(input: string): Fields {
  let m = ` ${input} `
  const f: Fields = {}
  const take = (re: RegExp, set: (match: RegExpMatchArray) => void) => {
    const match = m.match(re)
    if (!match) return
    set(match)
    m = m.replace(match[0], " ")
  }
  // Presentaciones: «caja x12 a 15», «paquete de 6 a 8.50», «docena a 10», «saco de 50 kg a 150».
  const packs: PresentationDraft[] = []
  const packRe = new RegExp(`\\s(media docena|docena|ciento|${PACK})(?:\\s+(?:de|x)\\s*|\\s+x|\\s*x)?(\\d+(?:\\.\\d+)?)?(?:\\s*(?:und|unidades|kg|kilos|g|gramos|l|litros|ml))?(?:\\s+(?:a|en|por|precio|=))?\\s+(?:s\\/ ?)?(\\d+(?:\\.\\d+)?)(?: soles)?(?=\\s)`, "g")
  for (const x of [...m.matchAll(packRe)]) {
    const word = x[1]
    const factor = word === "docena" ? 12 : word === "media docena" ? 6 : word === "ciento" ? 100 : num(x[2])
    if (!factor || factor <= 1) continue
    const label = word === "docena" || word === "media docena" || word === "ciento" ? word : `${word} x${x[2]}`
    packs.push({ name: label.toLocaleUpperCase("es-PE"), factor, price: num(x[3]) })
    m = m.replace(x[0], " ")
  }
  if (packs.length) f.presentations = packs
  // El orden importa: «precio de compra», «por mayor» y «stock mínimo/máximo» antes que «precio» y «stock».
  take(new RegExp(`\\s(?:costo(?: unitario)?|precio de compra|compra)${LINK}${NUM}`), (x) => (f.cost = num(x[1])))
  take(new RegExp(`\\s(?:precio )?(?:al por mayor|por mayor|mayorista|x mayor)${LINK}${NUM}`), (x) => (f.wholesale = num(x[1])))
  take(new RegExp(`\\s(?:stock )?minimo${LINK}(\\d+(?:\\.\\d+)?)`), (x) => (f.min = num(x[1])))
  take(new RegExp(`\\s(?:stock )?maximo${LINK}(\\d+(?:\\.\\d+)?)`), (x) => (f.max = num(x[1])))
  take(new RegExp(`\\s(?:precio(?: de venta)?|venta|pvp)${LINK}${NUM}`), (x) => (f.price = num(x[1])))
  take(new RegExp(`\\s(?:stock(?: inicial| actual)?|cantidad|existencias?)${LINK}(\\d+(?:\\.\\d+)?)`), (x) => (f.stock = num(x[1])))
  take(/\s(?:en (?:el )?almacen|almacen)\s+(.+?)(?=\s+(?:y|con|precio|costo|stock|minimo|maximo|marca)\s|\s*$)/, (x) => (f.warehouse = x[1].trim()))
  take(/\s(?:codigo(?: de barras)?|ean|barras)(?:\s+(?:es|=))?\s+(\d{6,14})\b/, (x) => (f.barcode = x[1]))
  take(new RegExp(`\\smarca(?:\\s+(?:es|=))?\\s+(.+?)(?=\\s+(?:y\\s+)?${FIELD_START}|\\s+y\\s|\\s*$)`), (x) => (f.brand = x[1].trim()))
  take(/\s(?:unidad(?: de medida)?(?:\s+(?:es|=|en))?|se vende por|por)\s+([a-z]+)\b/, (x) => {
    const unit = unitWord(x[1])
    if (unit) f.unit = unit
    else if (/unidad/.test(x[0])) f.unit = x[1]
  })
  if (/\bexonerad/.test(m)) f.tax = "EXONERADO"
  else if (/\binafect/.test(m)) f.tax = "INAFECTO"
  else if (/\bgravad|\bcon igv\b|\bafecto al igv\b/.test(m)) f.tax = "GRAVADO"
  return f
}

/**
 * Las órdenes se analizan sin tildes; para guardar el nombre o la marca se recupera cómo lo escribió
 * el usuario («azúcar rubia» y no «azucar rubia»).
 */
export function restoreOriginal(original: string, folded: string | undefined) {
  if (!folded) return folded
  const words = original.replace(/[¿?¡!"“”(),;:]/g, " ").split(/\s+/).filter(Boolean)
  const target = fold(folded)
  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j <= words.length; j++) {
      const chunk = words.slice(i, j).join(" ")
      const f = fold(chunk)
      if (f === target) return chunk
      if (f.length > target.length) break
    }
  }
  return folded
}

/* ───────────── Crear ───────────── */

const CREATE = /^(?:pix )?(?:crea|crear|creame|agrega|agregar|agregame|registra|registrar|registrame|anade|anadir|ingresa|ingresar|da de alta|dar de alta|nuevo)(?: un| el| una)?(?: nuevo)? producto(?: nuevo)?(?: llamado| que se llama| con nombre| de nombre)?\s+(.+)$/

export function parseCreate(m: string): Fields | null {
  const match = m.match(CREATE)
  if (!match) return null
  const rest = ` ${match[1]} `
  const cut = rest.search(new RegExp(`\\s(?:y\\s+)?${FIELD_START}(?![a-z])`))
  const name = (cut > 0 ? rest.slice(0, cut) : rest).trim()
  const fields = parseFields(cut > 0 ? rest.slice(cut) : "")
  // «a 1.50» o «a s/ 1.50» después del nombre = precio de venta.
  if (fields.price == null) {
    const at = rest.slice(cut > 0 ? cut : 0).match(/^\s+a (?:s\/ ?)?(\d+(?:\.\d+)?)(?: soles)?\b/)
    if (at) fields.price = num(at[1])
  }
  return { ...fields, name }
}

/* ───────────── Modificar ───────────── */

const VERB = "(?:cambia|cambiale|cambiar|pon|ponle|poner|sube|subele|subir|baja|bajale|bajar|actualiza|actualizale|actualizar|modifica|modificale|modificar|ajusta|ajustale|ajustar|corrige|corregir|corrigele|edita|editar|editale|asigna|asignale|deja|dejale|fija|fijale|agrega|agregale|anade|anadele)"
const FIELD_WORD = "(precio de venta|precio de compra|precio por mayor|precio al por mayor|por mayor|precio|costo|stock minimo|minimo|stock maximo|maximo|stock|nombre|marca|codigo de barras|codigo|impuesto|unidad)"

export type EditOrder = { target: string; fields: Fields }

function fieldFromWord(word: string, raw: string): Fields {
  const value = raw.trim()
  const money = (v: string) => num(v.replace(/^s\/ ?/, "").replace(/ soles$/, ""))
  switch (word) {
    case "nombre":
      return { name: value }
    case "marca":
      return { brand: value }
    case "codigo":
    case "codigo de barras":
      return /^\d{6,14}$/.test(value.replace(/\s/g, "")) ? { barcode: value.replace(/\s/g, "") } : {}
    case "impuesto":
      return parseFields(` ${value} `).tax ? { tax: parseFields(` ${value} `).tax } : {}
    case "unidad":
      return { unit: unitWord(value) ?? value }
    case "precio de compra":
    case "costo":
      return { cost: money(value) }
    case "precio por mayor":
    case "precio al por mayor":
    case "por mayor":
      return { wholesale: money(value) }
    case "stock minimo":
    case "minimo":
      return { min: num(value.split(" ")[0]) }
    case "stock maximo":
    case "maximo":
      return { max: num(value.split(" ")[0]) }
    case "stock": {
      const [amount, ...rest] = value.split(" ")
      const where = rest.join(" ").match(/^(?:en )?(?:el )?almacen (.+)$/)
      return { stock: num(amount), ...(where ? { warehouse: where[1].trim() } : {}) }
    }
    default:
      return { price: money(value) }
  }
}

const clean = (f: Fields) => Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== "")) as Fields

export function parseEdit(m: string): EditOrder | null {
  // «agrega el código 7751234567890 al aceite»
  const code = m.match(/^(?:pix )?(?:agrega|agregale|anade|asigna|asignale|pon|ponle|vincula)(?: el| un)? (?:codigo(?: de barras)?|ean) (\d{6,14}) (?:al|a la|a los|a|para el|para la|para|del|de la|de) (.+)$/)
  if (code) return { target: code[2], fields: { barcode: code[1] } }

  // «agrega al aceite la caja x12 a 60», «agrega caja x12 a 60 al aceite»
  const pack1 = m.match(new RegExp(`^(?:pix )?(?:agrega|agregale|anade|crea|pon|ponle)(?: la| una| el| un)? ((?:media docena|docena|ciento|${PACK}).+?) (?:al|a la|a los|para el|para la|del|de la) (.+)$`))
  if (pack1) {
    const fields = clean(parseFields(` ${pack1[1]} `))
    if (fields.presentations?.length) return { target: pack1[2], fields }
  }
  const pack3 = m.match(new RegExp(`^(?:pix )?(?:agrega|agregale|anade|crea|pon|ponle)(?: al| a la| a los) (.+?) (?:la |una |el |un )?((?:media docena|docena|ciento|${PACK}).+)$`))
  if (pack3) {
    const fields = clean(parseFields(` ${pack3[2]} `))
    if (fields.presentations?.length) return { target: pack3[1], fields }
  }
  const pack2 = m.match(new RegExp(`^(?:pix )?(?:al|a la|a los) (.+?) (?:agregale|anadele|ponle|crea(?:le)?)(?: la| una| el| un)? ((?:media docena|docena|ciento|${PACK}).+)$`))
  if (pack2) {
    const fields = clean(parseFields(` ${pack2[2]} `))
    if (fields.presentations?.length) return { target: pack2[1], fields }
  }

  // «renombra X a Y» / «renombra X como Y»
  const rename = m.match(/^(?:pix )?(?:renombra|renombrar|renombrale)(?: el producto| a)? (.+?) (?:a|como|por) (.+)$/)
  if (rename) return { target: rename[1], fields: { name: rename[2].trim() } }

  // A) «cambia el precio de aceite a 5.80», «pon la marca del arroz en costeño»
  const a = m.match(new RegExp(`^(?:pix )?${VERB} (?:el |la |los |su )?${FIELD_WORD} (?:de |del |de la |de los |al |a la |a )?(.+)$`))
  if (a) {
    // El nombre del producto puede tener «a» o «en» («agua en botella»): se prueba cada separador.
    // Para precios y cantidades gana el último separador; para nombre y marca, el primero.
    const word = a[1]
    let rest = a[2]
    // «pon el stock de cebolla en 40 en el almacén secundario»: el almacén se separa antes.
    let warehouse: string | undefined
    const wh = rest.match(/^(.+?)\s+en (?:el )?almacen (.+)$/)
    if (word === "stock" && wh) {
      rest = wh[1]
      warehouse = wh[2].trim()
    }
    const seps = [...rest.matchAll(/\s(?:a|en|por|como|=)\s/g)].map((s) => ({ at: s.index!, len: s[0].length }))
    const order = word === "nombre" || word === "marca" ? seps : [...seps].reverse()
    for (const sep of order) {
      const target = rest.slice(0, sep.at).trim()
      const value = rest.slice(sep.at + sep.len).trim().replace(/^s\/ ?/, "")
      if (!target || !value) continue
      const fields = clean(fieldFromWord(word, value))
      // «… a 3.50 y costo 2.80»: datos extra después del primero.
      const extra = value.match(new RegExp(`^(\\S+(?: soles)?)\\s+(?:y\\s+)?(${FIELD_START}.*)$`))
      if (extra && word !== "nombre" && word !== "marca") Object.assign(fields, clean(fieldFromWord(word, extra[1])), clean(parseFields(` ${extra[2]} `)))
      if (warehouse) fields.warehouse = warehouse
      if (Object.keys(fields).length && !(Object.keys(fields).length === 1 && fields.warehouse)) return { target, fields }
    }
  }

  // B) «al arroz ponle precio 3.50 y costo 2.80»
  const b = m.match(new RegExp(`^(?:pix )?(?:al|a la|a los|a) (.+?) ${VERB} (.+)$`))
  if (b) {
    const fields = clean(parseFields(` ${b[2]} `))
    if (Object.keys(fields).length) return { target: b[1], fields }
  }

  // C) «actualiza arroz precio 3.50 costo 2.80», «modifica el producto aceite: marca primor»
  const c = m.match(new RegExp(`^(?:pix )?${VERB}(?: el producto| producto| el| la)? (.+?)\\s+(${FIELD_START}.*)$`))
  if (c) {
    const fields = clean(parseFields(` ${c[2]} `))
    if (Object.keys(fields).length) return { target: c[1], fields }
  }
  return null
}

/* ───────────── Validación y vista previa ───────────── */

export type Check = { ok: boolean; text: string; kpis?: Kpi[]; errors: string[]; productId?: string; productName?: string; options?: string[] }

async function unitBySymbol(ctx: TenantContext, raw: string) {
  const units = await prisma.unit.findMany({ where: { businessId: ctx.businessId } })
  const t = fold(raw)
  return units.find((u) => fold(u.symbol) === t || fold(u.name) === t) ?? null
}

async function brandExists(ctx: TenantContext, name: string) {
  const brands = await prisma.brand.findMany({ where: { businessId: ctx.businessId }, select: { name: true } })
  return brands.some((b) => fold(b.name) === fold(name))
}

async function barcodeOwner(ctx: TenantContext, code: string) {
  return prisma.productBarcode.findFirst({ where: { businessId: ctx.businessId, code }, include: { product: { select: { id: true, name: true } } } })
}

export async function warehouseByName(ctx: TenantContext, raw: string) {
  const list = await prisma.warehouse.findMany({ where: { businessId: ctx.businessId, isActive: true }, select: { id: true, name: true } })
  const t = fold(raw)
  return list.find((w) => fold(w.name) === t) ?? list.find((w) => fold(w.name).includes(t) || t.includes(fold(w.name))) ?? null
}

const upper = (s: string) => s.trim().toLocaleUpperCase("es-PE")
const soles = (n: number) => `S/ ${n.toFixed(2)}`
const pctChange = (from: number, to: number) => ((to - from) / from) * 100

/** Avisos comunes de precios (crear y modificar). */
function priceWarnings(p: { price: number; cost: number; wholesale: number; unit: string; presentations: PresentationDraft[] }) {
  const out: string[] = []
  if (p.price > 0 && p.cost > 0) {
    if (p.price < p.cost) out.push(`El precio (${soles(p.price)}) es **menor que el costo** (${soles(p.cost)}): perderías ${soles(p.cost - p.price)} por ${p.unit}.`)
    else {
      const margin = ((p.price - p.cost) / p.price) * 100
      if (margin < MIN_MARGIN) out.push(`El margen queda en **${margin.toFixed(1)} %** (menos de ${MIN_MARGIN} %). Está bien si es un producto gancho; si no, revisa el precio.`)
    }
  }
  if (p.wholesale > 0) {
    if (p.price > 0 && p.wholesale >= p.price) out.push(`El precio por mayor (${soles(p.wholesale)}) no es menor que el normal (${soles(p.price)}).`)
    if (p.cost > 0 && p.wholesale < p.cost) out.push(`El precio por mayor (${soles(p.wholesale)}) queda **por debajo del costo**.`)
  }
  for (const pres of p.presentations) {
    if (pres.price == null) continue
    const perUnit = pres.price / pres.factor
    if (p.price > 0 && perUnit > p.price) out.push(`La ${pres.name.toLowerCase()} (${soles(pres.price)}) sale más cara que ${pres.factor} ${p.unit} sueltas (${soles(p.price * pres.factor)}).`)
    if (p.cost > 0 && perUnit < p.cost) out.push(`La ${pres.name.toLowerCase()} deja cada ${p.unit} a ${soles(perUnit)}, **por debajo del costo**.`)
  }
  return out
}

function presentationLines(list: PresentationDraft[], unit: string) {
  return list.map((p) => `${p.name} (${p.factor} ${unit})${p.price != null ? ` a ${soles(p.price)}` : " sin precio propio"}`)
}

export async function checkCreate(ctx: TenantContext, f: Fields): Promise<Check> {
  const errors: string[] = []
  const warnings: string[] = []
  const name = upper(f.name ?? "")
  if (!has(ctx, "catalogWrite")) errors.push("Tu usuario no tiene permiso de «Editar catálogo» para crear productos.")
  if (name.length < 2) errors.push("Me falta el nombre del producto.")
  if (f.price == null || f.price <= 0) errors.push("Me falta el **precio de venta** (por ejemplo «… precio 2.50»). No creo productos a S/ 0.00.")
  else if (!has(ctx, "priceWrite")) errors.push("Tu usuario no tiene permiso de «Modificar precios».")
  if (f.stock != null && f.stock > 0 && !has(ctx, "inventoryMove")) errors.push("Tu usuario no puede poner stock inicial (permiso «Entradas y salidas»).")
  if (f.warehouse) errors.push("Al crear, el stock inicial entra en el almacén donde estás trabajando. Para otro almacén, créalo y luego dime «pon el stock de … en … en el almacén …».")
  if (name.length >= 2) {
    // Igual aunque cambien tildes o espacios («AZÚCAR» = «AZUCAR»).
    const same = (await prisma.product.findMany({ where: { businessId: ctx.businessId }, select: { name: true, isActive: true } }))
      .filter((p) => fold(p.name).replace(/\s+/g, " ") === fold(name).replace(/\s+/g, " "))
      .sort((a, b) => Number(b.isActive) - Number(a.isActive))[0]
    if (same) errors.push(same.isActive ? `Ya existe **${name}**. Si quieres cambiarlo, dime por ejemplo «cambia el precio de ${name.toLowerCase()} a …».` : `**${name}** existe pero está anulado. Dime «restaura el producto ${name.toLowerCase()}» para volver a usarlo.`)
    else {
      const similar = await similarNames(ctx, name)
      if (similar.length) warnings.push(`Se parece a ${similar.map((s) => `**${s}**`).join(", ")}. ¿No es el mismo producto?`)
    }
  }
  let unitLabel = "und"
  if (f.unit) {
    const unit = await unitBySymbol(ctx, f.unit)
    if (!unit) errors.push(`La unidad «${f.unit}» no está registrada (Configuración → Unidades).`)
    else unitLabel = unit.symbol
  }
  if (f.barcode) {
    const owner = await barcodeOwner(ctx, f.barcode)
    if (owner) errors.push(`El código de barras ${f.barcode} ya es de **${owner.product.name}**.`)
    else if (!barcodeLooksValid(f.barcode)) warnings.push(`El código ${f.barcode} no pasa la verificación de dígito de control: revisa que esté bien copiado.`)
  }
  if (f.max != null && f.min != null && f.max < f.min) errors.push("El stock máximo no puede ser menor que el mínimo.")
  if (f.cost == null) warnings.push("Sin precio de compra no puedo calcular tu ganancia; puedes agregarlo después.")
  warnings.push(...priceWarnings({ price: f.price ?? 0, cost: f.cost ?? 0, wholesale: f.wholesale ?? 0, unit: unitLabel, presentations: f.presentations ?? [] }))
  if (f.brand && !(await brandExists(ctx, f.brand))) warnings.push(`La marca **${upper(f.brand)}** es nueva: se creará.`)
  const margin = f.price && f.cost != null ? ((f.price - f.cost) / f.price) * 100 : null
  const lines = [
    `Voy a crear este producto 👇`,
    "",
    `- **Nombre:** ${name || "—"}`,
    `- **Marca:** ${f.brand ? upper(f.brand) : "sin marca"}`,
    `- **Unidad:** ${unitLabel}`,
    `- **Precio de venta:** ${f.price != null ? soles(f.price) : "—"}${f.wholesale ? ` · por mayor ${soles(f.wholesale)}` : ""}`,
    `- **Precio de compra:** ${f.cost != null ? soles(f.cost) : "—"}`,
    `- **Impuesto:** ${TAX_LABEL[f.tax ?? "EXONERADO"]}${f.tax ? "" : " (por defecto)"}`,
    `- **Stock inicial:** ${f.stock ? `${f.stock} ${unitLabel} en ${ctx.warehouseName}` : "0"}`,
    `- **Stock mínimo / máximo:** ${f.min ?? 0} / ${f.max ?? "sin máximo"}`,
    ...(f.presentations?.length ? [`- **Presentaciones:** ${presentationLines(f.presentations, unitLabel).join(" · ")}`] : []),
    ...(f.barcode ? [`- **Código de barras:** ${f.barcode}`] : []),
  ]
  if (warnings.length) lines.push("", "**⚠️ Revisa antes de aplicar:**", ...warnings.map((w) => `- ${w}`))
  if (errors.length) lines.push("", "**❌ No lo puedo crear todavía:**", ...errors.map((e) => `- ${e}`), "", "Corrige el dato y vuelve a escribirme la orden completa.")
  else lines.push("", "Si todo está bien, pulsa **Crear producto**.")
  const kpis: Kpi[] = [
    { label: "Precio de venta", value: f.price != null ? soles(f.price) : "falta", hint: f.wholesale ? `por mayor ${soles(f.wholesale)}` : undefined, tone: f.price ? "blue" : "red" },
    { label: "Margen", value: margin != null ? `${margin.toFixed(1)} %` : "—", hint: f.cost != null ? `costo ${soles(f.cost)}` : "sin costo", tone: margin == null ? "slate" : margin < MIN_MARGIN ? "red" : "green" },
  ]
  return { ok: errors.length === 0, text: lines.join("\n"), kpis, errors }
}

/** Distancia de edición (para nombres parecidos y errores de tipeo). */
export function editDistance(a: string, b: string) {
  if (a === b) return 0
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]
    prev[0] = i
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1))
      diag = tmp
    }
  }
  return prev[b.length]
}

/** Productos activos con nombre casi igual (plural, una letra de diferencia, espacios). */
export async function similarNames(ctx: TenantContext, name: string, exceptId?: string) {
  const all = await prisma.product.findMany({ where: { businessId: ctx.businessId, isActive: true, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { name: true } })
  const t = fold(name).replace(/\s+/g, "")
  return all
    .filter((p) => {
      const o = fold(p.name).replace(/\s+/g, "")
      if (o === t) return true
      const limit = Math.min(t.length, o.length) <= 6 ? 1 : 2
      return Math.abs(o.length - t.length) <= limit && editDistance(o, t) <= limit
    })
    .map((p) => p.name)
    .slice(0, 3)
}

/** Busca el producto de la orden. Con varios parecidos, prefiere el nombre exacto; si no, pide elegir. */
async function resolveProduct(ctx: TenantContext, target: string) {
  const terms = searchTerms(target, ["producto", "el", "la", "los", "las"])
  if (!terms.length) return { product: null, options: [] as string[] }
  const found = await searchProducts(ctx, terms)
  const exact = found.filter((p) => fold(p.name) === fold(target) || fold(`${p.brand?.name ?? ""} ${p.name}`) === fold(target))
  if (exact.length === 1) return { product: exact[0], options: [] }
  if (found.length === 1) return { product: found[0], options: [] }
  return { product: null, options: found.map((p) => p.name) }
}

export async function checkEdit(ctx: TenantContext, order: EditOrder): Promise<Check> {
  const { product, options } = await resolveProduct(ctx, order.target)
  if (!product) {
    if (options.length) {
      return { ok: false, errors: ["ambiguo"], options, text: [`Encontré ${options.length} productos parecidos a «${order.target}». ¿Cuál quieres cambiar?`, ...options.slice(0, 8).map((o) => `- ${o}`), "", "Toca una opción o repite la orden con el nombre completo."].join("\n") }
    }
    return { ok: false, errors: ["no encontrado"], text: `No encontré «${order.target}» en tu catálogo. Escribe el nombre como aparece en Productos y marcas (o pídeme «crea el producto …» si es nuevo).` }
  }
  const f = order.fields
  const errors: string[] = []
  const warnings: string[] = []
  const changes: string[] = []
  const unit = product.baseUnit.symbol
  const full = await prisma.product.findUniqueOrThrow({ where: { id: product.id }, select: { taxType: true, wholesalePrice: true, maxStock: true } })
  const cur = { price: product.salePrice / 100, cost: product.costPrice / 100, wholesale: full.wholesalePrice / 100 }
  const needsCatalog = ["name", "price", "cost", "wholesale", "min", "max", "brand", "barcode", "tax", "unit", "presentations"].some((k) => k in f)
  if (needsCatalog && !has(ctx, "catalogWrite")) errors.push("Tu usuario no tiene permiso de «Editar catálogo».")
  if ((f.price != null || f.cost != null || f.wholesale != null || f.presentations?.some((p) => p.price != null)) && !has(ctx, "priceWrite")) errors.push("Tu usuario no tiene permiso de «Modificar precios».")
  if (f.stock != null && !has(ctx, "adjust")) errors.push("Tu usuario no tiene permiso de «Ajustes de stock».")

  if (f.name != null) {
    const name = upper(f.name)
    if (name.length < 2) errors.push("El nombre nuevo es muy corto.")
    else if (name === product.name) warnings.push("El nombre ya es ese.")
    else {
      const same = (await prisma.product.findMany({ where: { businessId: ctx.businessId, id: { not: product.id } }, select: { name: true } })).find((p) => fold(p.name) === fold(name))
      if (same) errors.push(`Ya hay otro producto llamado **${same.name}**.`)
      else changes.push(`Nombre: ${product.name} → **${name}**`)
    }
  }
  const moneyChange = (label: string, before: number, next: number | undefined, jumpCheck: boolean) => {
    if (next == null) return
    if (next < 0) errors.push(`El ${label.toLowerCase()} no puede ser negativo.`)
    else if (label === "Precio de venta" && next === 0) errors.push("El precio de venta debe ser mayor que cero.")
    else if (Math.round(next * 100) === Math.round(before * 100)) warnings.push(`El ${label.toLowerCase()} ya es ${soles(next)}.`)
    else {
      changes.push(`${label}: ${soles(before)} → **${soles(next)}**`)
      if (jumpCheck && before > 0 && Math.abs(pctChange(before, next)) >= PRICE_JUMP) {
        const jump = pctChange(before, next)
        warnings.push(`El ${label.toLowerCase()} cambia **${jump >= 0 ? "+" : "−"}${Math.abs(jump).toFixed(0)} %** (de ${soles(before)} a ${soles(next)}).${Math.abs(jump) >= 100 ? " ¿Seguro que no es un error de tipeo?" : ""}`)
      }
    }
  }
  moneyChange("Precio de venta", cur.price, f.price, true)
  moneyChange("Precio de compra", cur.cost, f.cost, true)
  moneyChange("Precio por mayor", cur.wholesale, f.wholesale, false)
  const next = { price: f.price ?? cur.price, cost: f.cost ?? cur.cost, wholesale: f.wholesale ?? cur.wholesale }
  if (f.price != null || f.cost != null || f.wholesale != null || f.presentations?.length) {
    warnings.push(...priceWarnings({ ...next, unit, presentations: f.presentations ?? [] }))
  }
  if (f.min != null) {
    if (f.min < 0) errors.push("El stock mínimo no puede ser negativo.")
    else if (Math.round(f.min * 10000) === product.minStock) warnings.push(`El mínimo ya es ${f.min}.`)
    else changes.push(`Stock mínimo: ${qtyText(product.minStock)} → **${f.min} ${unit}**`)
  }
  if (f.max != null) {
    const min = f.min ?? product.minStock / 10000
    if (f.max < min) errors.push(`El stock máximo (${f.max}) no puede ser menor que el mínimo (${min}).`)
    else changes.push(`Stock máximo: ${full.maxStock == null ? "sin máximo" : qtyText(full.maxStock)} → **${f.max} ${unit}**`)
  }
  if (f.brand != null) {
    const brand = upper(f.brand)
    if (brand === (product.brand?.name ?? "")) warnings.push("La marca ya es esa.")
    else {
      changes.push(`Marca: ${product.brand?.name ?? "sin marca"} → **${brand}**`)
      if (!(await brandExists(ctx, brand))) warnings.push(`La marca **${brand}** es nueva: se creará.`)
    }
  }
  if (f.barcode) {
    const owner = await barcodeOwner(ctx, f.barcode)
    if (owner && owner.product.id !== product.id) errors.push(`El código ${f.barcode} ya es de **${owner.product.name}**.`)
    else if (owner) warnings.push("Ese código de barras ya es de este producto.")
    else {
      changes.push(`Código de barras: **${f.barcode}** (se agrega)`)
      if (!barcodeLooksValid(f.barcode)) warnings.push(`El código ${f.barcode} no pasa la verificación de dígito de control: revisa que esté bien copiado.`)
    }
  }
  if (f.tax) {
    if (full.taxType === f.tax) warnings.push(`El impuesto ya es ${TAX_LABEL[f.tax]}.`)
    else changes.push(`Impuesto: ${TAX_LABEL[full.taxType as keyof typeof TAX_LABEL] ?? full.taxType} → **${TAX_LABEL[f.tax]}**`)
  }
  if (f.presentations?.length) {
    const existing = await prisma.presentation.findMany({ where: { productId: product.id, isActive: true }, select: { name: true, factorToBase: true, price: true } })
    for (const p of f.presentations) {
      const same = existing.find((e) => fold(e.name) === fold(p.name))
      if (same) {
        if (Math.round(same.factorToBase / 10000) !== p.factor) errors.push(`Ya existe la presentación ${same.name} con ${qtyText(same.factorToBase)} ${unit}; no cambio su contenido por chat.`)
        else if (p.price != null && same.price !== Math.round(p.price * 100)) changes.push(`Precio de ${same.name}: ${same.price == null ? "sin precio" : soles(same.price / 100)} → **${soles(p.price)}**`)
        else warnings.push(`La presentación ${same.name} ya está así.`)
      } else changes.push(`Nueva presentación: **${presentationLines([p], unit)[0]}**`)
    }
  }
  if (f.unit) errors.push("La unidad base no se cambia por chat porque cambia el significado del stock; hazlo en Productos y marcas.")
  if (f.stock != null) {
    const wh = f.warehouse ? await warehouseByName(ctx, f.warehouse) : { id: ctx.warehouseId, name: ctx.warehouseName }
    if (!wh) errors.push(`No encontré el almacén «${f.warehouse}».`)
    else if (f.stock < 0) errors.push("El stock no puede ser negativo.")
    else {
      const balance = (await prisma.stockBalance.findUnique({ where: { warehouseId_productId: { warehouseId: wh.id, productId: product.id } } }))?.quantity ?? 0
      const target = Math.round(f.stock * 10000)
      if (target === balance) warnings.push(`El stock en ${wh.name} ya es ${f.stock} ${unit}.`)
      else {
        const diff = target - balance
        changes.push(`Stock en **${wh.name}**: ${qtyText(balance)} → **${f.stock} ${unit}** (${diff > 0 ? "+" : "−"}${qtyText(Math.abs(diff))}, queda en el kardex como ajuste)`)
        if (balance > 0 && Math.abs(diff) / balance >= 0.5 && Math.abs(diff) >= 10 * 10000) warnings.push(`Es un ajuste grande (${diff > 0 ? "+" : "−"}${qtyText(Math.abs(diff))} ${unit}). Si es mercadería que llegó, mejor regístrala en Recepción para que quede la compra.`)
      }
    }
  }
  const lines = [`Voy a cambiar **${product.name}**${product.brand ? ` (${product.brand.name})` : ""} 👇`, ""]
  if (changes.length) lines.push(...changes.map((c) => `- ${c}`))
  else lines.push("- No hay nada distinto a lo que ya tiene.")
  if (warnings.length) lines.push("", "**⚠️ Revisa antes de aplicar:**", ...warnings.map((w) => `- ${w}`))
  if (errors.length) lines.push("", "**❌ No lo puedo aplicar:**", ...errors.map((e) => `- ${e}`))
  else if (changes.length) lines.push("", "Si está bien, pulsa **Aplicar cambios**.")
  const margin = next.price > 0 ? ((next.price - next.cost) / next.price) * 100 : 0
  const kpis: Kpi[] = f.price != null || f.cost != null
    ? [
        { label: "Precio de venta", value: soles(next.price), hint: f.price != null ? `antes ${soles(cur.price)}` : undefined, tone: "blue" },
        { label: "Margen", value: `${margin.toFixed(1)} %`, hint: `costo ${soles(next.cost)}`, tone: margin < MIN_MARGIN ? "red" : "green" },
      ]
    : []
  return { ok: errors.length === 0 && changes.length > 0, text: lines.join("\n"), kpis, errors, productId: product.id, productName: product.name }
}

/* ───────────── Aplicar ───────────── */

const fixed = (n: number) => n.toFixed(2)

export async function applyCreate(ctx: TenantContext, f: Fields) {
  // Se vuelve a validar: entre la vista previa y el clic pudo crearse otro producto igual.
  const check = await checkCreate(ctx, f)
  if (!check.ok) throw new Error(check.errors.join(" "))
  const unit = f.unit ? await unitBySymbol(ctx, f.unit) : (await unitBySymbol(ctx, "und")) ?? (await prisma.unit.findFirst({ where: { businessId: ctx.businessId } }))
  if (!unit) throw new Error("No hay unidades registradas.")
  // Con presentaciones extra, la unidad base va primero y es la predeterminada (como en el formulario).
  const presentations: PresentationInput[] = f.presentations?.length
    ? [{ name: unit.name, factorToBase: "1", isDefault: true }, ...f.presentations.map((p) => ({ name: p.name, factorToBase: String(p.factor), price: p.price != null ? fixed(p.price) : undefined, isDefault: false }))]
    : []
  await saveProduct(ctx, {
    name: upper(f.name!),
    brandName: f.brand ? upper(f.brand) : undefined,
    baseUnitId: unit.id,
    costPrice: fixed(f.cost ?? 0),
    salePrice: fixed(f.price!),
    wholesalePrice: fixed(f.wholesale ?? 0),
    retailPrice: "0",
    minStock: String(f.min ?? 0),
    maxStock: f.max != null ? String(f.max) : undefined,
    taxType: f.tax ?? "EXONERADO",
    initialQuantity: f.stock ? String(f.stock) : undefined,
    trackLots: false,
    isActive: true,
    barcodes: f.barcode ? [f.barcode] : [],
    presentations,
  })
}

export async function applyEdit(ctx: TenantContext, productId: string, f: Fields) {
  const { values: current } = await getProductForm(ctx, productId)
  const catalogChange = ["name", "price", "cost", "wholesale", "min", "max", "brand", "barcode", "tax", "presentations"].some((k) => k in f)
  if (catalogChange) {
    const barcodes = [...current.barcodes]
    if (f.barcode && !barcodes.includes(f.barcode)) barcodes.push(f.barcode)
    const presentations: PresentationInput[] = current.presentations.map((p) => ({ ...p, unitId: p.unitId || undefined, price: p.price || undefined, barcode: p.barcode || undefined }))
    for (const p of f.presentations ?? []) {
      const same = presentations.find((e) => fold(e.name) === fold(p.name))
      if (same) {
        if (p.price != null) same.price = fixed(p.price)
      } else presentations.push({ name: p.name, factorToBase: String(p.factor), price: p.price != null ? fixed(p.price) : undefined, isDefault: false })
    }
    await saveProduct(ctx, {
      ...current,
      categoryId: current.categoryId || undefined,
      maxStock: f.max != null ? String(f.max) : current.maxStock || undefined,
      name: f.name ? upper(f.name) : current.name,
      brandName: f.brand ? upper(f.brand) : current.brandName,
      salePrice: f.price != null ? fixed(f.price) : current.salePrice,
      costPrice: f.cost != null ? fixed(f.cost) : current.costPrice,
      wholesalePrice: f.wholesale != null ? fixed(f.wholesale) : current.wholesalePrice,
      minStock: f.min != null ? String(f.min) : current.minStock,
      taxType: f.tax ?? current.taxType,
      barcodes,
      presentations,
    })
  }
  if (f.stock != null) {
    const wh = f.warehouse ? await warehouseByName(ctx, f.warehouse) : { id: ctx.warehouseId, name: ctx.warehouseName }
    if (!wh) throw new Error(`No encontré el almacén «${f.warehouse}».`)
    const product = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { baseUnitId: true } })
    const balance = await prisma.stockBalance.findUnique({ where: { warehouseId_productId: { warehouseId: wh.id, productId } } })
    if ((balance?.quantity ?? 0) !== Math.round(f.stock * 10000)) {
      await setStock({ ...ctx, warehouseId: wh.id, warehouseName: wh.name }, { productId, presentationId: `unit:${product.baseUnitId}`, quantity: String(f.stock), reason: "Ajuste pedido a PIX" })
    }
  }
}

export function describe(f: Fields) {
  const parts: string[] = []
  if (f.name) parts.push(`nombre ${upper(f.name)}`)
  if (f.price != null) parts.push(`precio ${fixed(f.price)}`)
  if (f.cost != null) parts.push(`costo ${fixed(f.cost)}`)
  if (f.wholesale != null) parts.push(`por mayor ${fixed(f.wholesale)}`)
  if (f.min != null) parts.push(`mínimo ${f.min}`)
  if (f.max != null) parts.push(`máximo ${f.max}`)
  if (f.stock != null) parts.push(`stock ${f.stock}${f.warehouse ? ` en el almacén ${f.warehouse}` : ""}`)
  if (f.brand) parts.push(`marca ${upper(f.brand)}`)
  if (f.barcode) parts.push(`código ${f.barcode}`)
  if (f.tax) parts.push(TAX_LABEL[f.tax].toLowerCase())
  for (const p of f.presentations ?? []) parts.push(`${p.name.toLowerCase()}${p.price != null ? ` a ${fixed(p.price)}` : ""}`)
  return parts.join(", ")
}
