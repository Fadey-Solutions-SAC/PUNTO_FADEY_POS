/**
 * Revisión del catálogo y fotos de referencia para los productos que no tienen imagen.
 * Fuentes (en este orden):
 * 1. Open Food Facts por código de barras y, si no, por nombre (base abierta, licencia libre).
 * 2. La foto del producto en Plaza Vea, Wong o Metro (búsqueda pública de sus tiendas web).
 *    Son fotos publicadas por esas tiendas: se usan solo como referencia interna en el POS.
 * Nada se guarda en la vista previa: PIX muestra cada foto encontrada y se aplican al pulsar «Aplicar»
 * (el usuario puede quitar las que no correspondan). Se guardan con `saveProductImage`, igual que en el formulario.
 */
import { saveProductImage } from "@/lib/catalog"
import { prisma } from "@/lib/db"
import { can } from "@/lib/roles"
import type { TenantContext } from "@/lib/types"
import type { Kpi } from "@/lib/pix/data"
import { sizeNorm } from "@/lib/pix/external"
import { fold } from "@/lib/pix/text"

export type PhotoCandidate = { productId: string; name: string; url: string; source: string; matched: string; sizeNote?: string }
export type GalleryItem = { id: string; src: string; label: string; sub: string }

const UA = { "User-Agent": "PuntoFadeyPOS/1.0 (asistente PIX)", Accept: "application/json" }
const BATCH = 60

export function wantsPhotos(m: string) {
  return /(foto|fotos|imagen|imagenes|image)/.test(m) && /(pon|poner|ponle|agrega|agregar|coloca|colocar|busca|buscar|asigna|falta|faltan|sin foto|sin imagen|completa|completar|referencia|carga|cargar|verifica|revisa)/.test(m)
}

export function wantsCatalogCheck(m: string) {
  return /^(?:pix )?(?:verifica|revisa|chequea|audita|analiza)(?:r)?(?: mis| los| el)? (?:productos|catalogo)/.test(m) || /que (le )?falta a (mis|los) productos/.test(m)
}

async function getJson(url: string, timeout = 8000, browser = false) {
  const res = await fetch(url, { headers: browser ? { "User-Agent": "Mozilla/5.0", Accept: "application/json" } : UA, signal: AbortSignal.timeout(timeout) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json() as Promise<unknown>
}

/** Palabras que deben aparecer en el nombre encontrado (sin tamaños ni palabras muy cortas). */
function keyWords(name: string) {
  return sizeNorm(name)
    .split(" ")
    .filter((w) => w.length >= 3 && !/^\d/.test(w) && !["und", "unidad", "pack", "por", "con", "sin", "para"].includes(w))
}

function sizeOf(name: string) {
  return sizeNorm(name).split(" ").find((w) => /^\d+(?:\.\d+)?(?:l|kg|g|ml)$/.test(w))
}

function matches(candidate: string, words: string[], brand: string | null) {
  const c = sizeNorm(candidate)
  if (!words.every((w) => c.includes(w))) return false
  return !brand || c.includes(fold(brand))
}

async function fromOffByCode(code: string): Promise<{ url: string; matched: string } | null> {
  try {
    const d = (await getJson(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=product_name,image_front_url,image_url`)) as { status?: number; product?: { product_name?: string; image_front_url?: string; image_url?: string } }
    const url = d.product?.image_front_url || d.product?.image_url
    return d.status === 1 && url ? { url, matched: d.product?.product_name || code } : null
  } catch {
    return null
  }
}

async function fromOffByName(name: string, brand: string | null): Promise<{ url: string; matched: string } | null> {
  try {
    const words = keyWords(name)
    if (!words.length) return null
    const q = [brand && !fold(name).includes(fold(brand)) ? brand : "", name].join(" ").trim()
    const d = (await getJson(`https://search.openfoodfacts.org/search?q=${encodeURIComponent(q)}&page_size=6&fields=code,product_name,brands`)) as { hits?: { code?: string; product_name?: string; brands?: string[] | string }[] }
    const hit = (d.hits ?? []).find((h) => {
      const b = Array.isArray(h.brands) ? h.brands.join(" ") : h.brands ?? ""
      return h.code && h.product_name && matches(`${h.product_name} ${b}`, words, brand) && fold(h.product_name).startsWith(words[0])
    })
    return hit?.code ? fromOffByCode(hit.code) : null
  } catch {
    return null
  }
}

const STORES = [
  { name: "Plaza Vea", host: "https://www.plazavea.com.pe" },
  { name: "Wong", host: "https://www.wong.pe" },
  { name: "Metro", host: "https://www.metro.pe" },
]

type Vtex = { productName?: string; items?: { images?: { imageUrl?: string }[] }[] }

/** URL de VTEX en 500 × 500 (más liviana que la original). */
function vtexSmall(url: string) {
  return url.replace(/\/ids\/(\d+)\//, "/ids/$1-500-500/").replace(/\?.*$/, "")
}

async function fromStores(name: string, brand: string | null): Promise<{ url: string; matched: string; source: string; sizeNote?: string } | null> {
  const words = keyWords(name)
  if (!words.length) return null
  const size = sizeOf(name)
  const q = [brand && !fold(name).includes(fold(brand)) ? brand : "", ...words].join(" ").trim()
  for (const store of STORES) {
    try {
      const list = (await getJson(`${store.host}/api/catalog_system/pub/products/search?ft=${encodeURIComponent(q)}&_from=0&_to=9`, 7000, true)) as Vtex[]
      const good = (Array.isArray(list) ? list : []).filter((p) => p.productName && p.items?.[0]?.images?.[0]?.imageUrl && matches(p.productName, words, brand))
      if (!good.length) continue
      // Primero el mismo tamaño; luego el que empieza por lo buscado.
      const rank = (p: Vtex) => (size && sizeNorm(p.productName!).split(" ").includes(size) ? 0 : 10) + Math.min(9, Math.max(0, sizeNorm(p.productName!).indexOf(words[0])))
      const best = good.sort((a, b) => rank(a) - rank(b))[0]
      const sameSize = !size || sizeNorm(best.productName!).split(" ").includes(size)
      return { url: vtexSmall(best.items![0].images![0].imageUrl!), matched: best.productName!, source: store.name, sizeNote: sameSize ? undefined : "otra presentación" }
    } catch {
      continue
    }
  }
  return null
}

/** Revisión del catálogo: qué le falta a cada producto activo. */
export async function catalogCheck(ctx: TenantContext) {
  const products = await prisma.product.findMany({
    where: { businessId: ctx.businessId, isActive: true, variants: { none: {} } },
    select: { id: true, name: true, imagePath: true, costPrice: true, salePrice: true, brandId: true, barcodes: { select: { code: true }, take: 1 } },
  })
  const noPhoto = products.filter((p) => !p.imagePath)
  const noCost = products.filter((p) => !p.costPrice)
  const noPrice = products.filter((p) => !p.salePrice)
  const belowCost = products.filter((p) => p.costPrice && p.salePrice && p.salePrice < p.costPrice)
  const noBrand = products.filter((p) => !p.brandId)
  const noBarcode = products.filter((p) => !p.barcodes.length)
  return { products, noPhoto, noCost, noPrice, belowCost, noBrand, noBarcode }
}

export async function catalogCheckText(ctx: TenantContext) {
  const c = await catalogCheck(ctx)
  const list = (rows: { name: string }[]) => rows.slice(0, 6).map((p) => p.name).join(", ") + (rows.length > 6 ? `… (+${rows.length - 6})` : "")
  const lines = [`**Revisé tus ${c.products.length} productos activos** 👇`, ""]
  const item = (icon: string, rows: { name: string }[], label: string, fix: string) => {
    if (rows.length) lines.push(`- ${icon} **${rows.length} ${label}:** ${list(rows)}. ${fix}`)
  }
  item("🔴", c.noPrice, "sin precio de venta", "Se venderían a S/ 0.00: ponles precio.")
  item("🔴", c.belowCost, "con precio menor al costo", "Pídeme «margen bajo» para verlos.")
  item("🟡", c.noCost, "sin precio de compra", "Sin costo no puedo calcular la ganancia.")
  item("🟡", c.noPhoto, "sin foto", "Dime «pon fotos a los productos que no tienen» y busco una de referencia.")
  item("🔵", c.noBarcode, "sin código de barras", "Agrégalo para venderlos escaneando.")
  item("🔵", c.noBrand, "sin marca", "La marca ordena el catálogo y los informes.")
  if (lines.length === 2) lines.push("¡Todo completo! Cada producto tiene precio, costo, foto, código y marca. ✅")
  const kpis: Kpi[] = [
    { label: "Productos", value: String(c.products.length), tone: "blue" },
    { label: "Sin foto", value: String(c.noPhoto.length), tone: c.noPhoto.length ? "gold" : "green" },
    { label: "Sin costo", value: String(c.noCost.length), tone: c.noCost.length ? "gold" : "green" },
    { label: "Precio < costo", value: String(c.belowCost.length), tone: c.belowCost.length ? "red" : "green" },
  ]
  return { text: lines.join("\n"), kpis }
}

async function inBatches<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>) {
  const out: R[] = []
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))))
  return out
}

/** Busca una foto para cada producto sin imagen (hasta 60 por vez). */
export type PhotoSearch = { total: number; checked: number; found: PhotoCandidate[]; missing: PhotoCandidate[] }

export async function findPhotos(ctx: TenantContext): Promise<PhotoSearch | { error: string }> {
  if (!can(ctx.role, "catalogWrite", ctx.grants)) return { error: "Tu usuario no tiene permiso de «Editar catálogo» para poner fotos a los productos." }
  const products = await prisma.product.findMany({
    where: { businessId: ctx.businessId, isActive: true, imagePath: null, variants: { none: {} } },
    select: { id: true, name: true, brand: { select: { name: true } }, barcodes: { select: { code: true } } },
    orderBy: { name: "asc" },
  })
  const batch = products.slice(0, BATCH)
  const results = await inBatches(batch, 4, async (p) => {
    const brand = p.brand?.name ?? null
    for (const code of p.barcodes.map((b) => b.code).filter((c) => /^\d{8,14}$/.test(c))) {
      const hit = await fromOffByCode(code)
      if (hit) return { productId: p.id, name: p.name, url: hit.url, matched: hit.matched, source: "Open Food Facts (código)" } as PhotoCandidate
    }
    const byName = await fromOffByName(p.name, brand)
    if (byName) return { productId: p.id, name: p.name, url: byName.url, matched: byName.matched, source: "Open Food Facts", sizeNote: brand ? undefined : "referencia genérica, revisa" } as PhotoCandidate
    const store = await fromStores(p.name, brand)
    if (store) return { productId: p.id, name: p.name, url: store.url, matched: store.matched, source: store.source, sizeNote: [store.sizeNote, brand ? "" : "referencia genérica, revisa"].filter(Boolean).join(" · ") || undefined } as PhotoCandidate
    return { productId: p.id, name: p.name, url: "", matched: "", source: "" } as PhotoCandidate
  })
  return { total: products.length, checked: batch.length, found: results.filter((r) => r.url), missing: results.filter((r) => !r.url) }
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }

/** Descarga y guarda las fotos elegidas. No pisa una foto que alguien haya puesto mientras tanto. */
export async function applyPhotos(ctx: TenantContext, items: PhotoCandidate[]) {
  let saved = 0
  const failed: string[] = []
  await inBatches(items, 4, async (item) => {
    try {
      const current = await prisma.product.findFirst({ where: { id: item.productId, businessId: ctx.businessId }, select: { imagePath: true } })
      if (!current || current.imagePath) return
      const res = await fetch(item.url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(12000) })
      if (!res.ok) throw new Error(`la imagen no respondió (${res.status})`)
      const type = (res.headers.get("content-type") ?? "").split(";")[0].trim()
      if (!EXT[type]) throw new Error("el archivo no es una imagen JPG, PNG o WebP")
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > 2_000_000) throw new Error("la imagen pesa más de 2 MB")
      await saveProductImage(ctx, item.productId, new File([buf], `referencia.${EXT[type]}`, { type }))
      saved++
    } catch (error) {
      failed.push(`${item.name}: ${error instanceof Error ? error.message : "no se pudo guardar"}`)
    }
  })
  if (saved) {
    await prisma.auditLog.create({ data: { businessId: ctx.businessId, userId: ctx.userId, action: "product.photos", entity: "Product", detail: `${saved} foto(s) de referencia (vía PIX)` } }).catch(() => undefined)
  }
  return { saved, failed }
}

export function photosPreview(result: { total: number; checked: number; found: PhotoCandidate[]; missing: PhotoCandidate[] }) {
  const lines = [
    result.total === 0
      ? "¡Todos tus productos activos ya tienen foto! 📸✅"
      : `De **${result.total}** producto(s) sin foto revisé ${result.checked}: encontré foto de referencia para **${result.found.length}** 👇`,
  ]
  if (result.found.length) {
    lines.push(
      "",
      "Revisa las fotos de abajo: **toca una para quitarla** si no corresponde. Marco con ⚠️ las de otra presentación y las «genéricas» (productos sin marca, la foto es de una marca cualquiera).",
      "",
      `- De Open Food Facts: ${result.found.filter((f) => f.source.startsWith("Open")).length} · de supermercados: ${result.found.filter((f) => !f.source.startsWith("Open")).length}`,
    )
  }
  if (result.missing.length) lines.push("", `**Sin foto encontrada (${result.missing.length}):** ${result.missing.slice(0, 12).map((m) => m.name).join(", ")}${result.missing.length > 12 ? "…" : ""}. Para esos, sube una foto desde el producto.`)
  if (result.total > result.checked) lines.push("", `Quedan ${result.total - result.checked} más: cuando apliques estas, pídemelo otra vez.`)
  if (result.found.length) lines.push("", "_Fotos de Open Food Facts y de las tiendas web de Plaza Vea, Wong y Metro, como referencia interna para tu POS._", "", "Pulsa **Aplicar fotos** para guardarlas.")
  const gallery: GalleryItem[] = result.found.map((f) => ({ id: f.productId, src: f.url, label: f.name, sub: `${f.source}${f.sizeNote ? ` · ⚠️ ${f.sizeNote}` : ""} · ${f.matched}` }))
  return { text: lines.join("\n"), gallery }
}
