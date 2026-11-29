/**
 * Modo sin conexión.
 *
 * - Las ventas que no llegan al servidor (sin internet o Render reiniciando) se guardan en este
 *   dispositivo con su clave de idempotencia y se envían solas cuando vuelve la conexión.
 * - El servidor recalcula precios y stock al recibirlas. Si la misma clave llega dos veces,
 *   devuelve la venta ya registrada: reintentar nunca duplica stock ni dinero.
 * - Si el servidor rechaza una venta (stock insuficiente, caja cerrada…), queda marcada con
 *   el motivo para reintentarla o descartarla a mano; no se pierde.
 * - Además de ventas, la cola guarda operaciones (abrir/cerrar caja, ingresos y egresos, clientes nuevos,
 *   abonos y comprobantes pendientes). Todo se envía en el mismo orden en que se hizo, con una clave
 *   (X-Offline-Key) para que el servidor no lo repita si llega dos veces.
 * - La cola se guarda en el navegador y también en IndexedDB: si se borra una copia, se recupera de la otra.
 */
import { confirmSale, HttpError, isOfflineError, OfflineError, type SaleProduct } from "./api"

const QUEUE_KEY = "pf-offline-sales-v1"
const OPS_KEY = "pf-offline-ops-v1"
const IDMAP_KEY = "pf-offline-idmap-v1"
const SEQ_KEY = "pf-offline-seq-v1"
const PRODUCTS_KEY = "pf-offline-products-v1"
/** Claves que se respaldan en IndexedDB. */
const DURABLE = [QUEUE_KEY, OPS_KEY, IDMAP_KEY, SEQ_KEY, "pf-offline-synced-v1", PRODUCTS_KEY]
export const OFFLINE_EVENT = "pf-offline-change"

export type SaleInput = Parameters<typeof confirmSale>[0]

export type QueuedLine = { productId?: string; name: string; presentationName: string; quantity: number; unitPriceCents: number }

export type QueuedSale = {
  id: string
  createdAt: string
  input: SaleInput
  lines: QueuedLine[]
  totalCents: number
  discountCents: number
  receivedCents: number
  changeCents: number
  currency: string
  status: "pending" | "error"
  error?: string
  attempts: number
  saleId?: string
  /** Orden en la cola (junto con las operaciones). */
  seq?: number
  /** Boleta o factura pedida al cobrar sin conexión: se crea al enviar la venta. */
  document?: { docType: string; buyerDocument?: string; buyerName?: string; buyerAddress?: string }
}

export type OpKind = "cash.open" | "cash.movement" | "cash.close" | "customer.create" | "customer.abono" | "billing.issue"

export type QueuedOp = {
  id: string
  seq: number
  kind: OpKind
  label: string
  path: string
  body: Record<string, unknown>
  createdAt: string
  status: "pending" | "error"
  error?: string
  attempts: number
  /** Cliente creado sin conexión: id provisional que se cambia por el real al enviarlo. */
  tempId?: string
  /** Monto en céntimos (para mostrar y para el cuadre estimado). */
  amountCents?: number
}

// ---- Respaldo en IndexedDB ----

let dbPromise: Promise<IDBDatabase | null> | null = null

function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const open = indexedDB.open("pf-offline", 1)
        open.onupgradeneeded = () => open.result.createObjectStore("kv")
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
  }
  return dbPromise
}

function diskPut(key: string, value: string) {
  void db().then((database) => {
    if (!database) return
    try {
      database.transaction("kv", "readwrite").objectStore("kv").put(value, key)
    } catch {
      /* noop */
    }
  })
}

function diskGet(key: string) {
  return db().then(
    (database) =>
      new Promise<string | null>((resolve) => {
        if (!database) return resolve(null)
        try {
          const req = database.transaction("kv", "readonly").objectStore("kv").get(key)
          req.onsuccess = () => resolve(typeof req.result === "string" ? req.result : null)
          req.onerror = () => resolve(null)
        } catch {
          resolve(null)
        }
      }),
  )
}

/** Si el navegador perdió la cola (limpieza, otro usuario de Windows…), la recupera de IndexedDB. */
export async function restoreOfflineData() {
  try {
    await navigator.storage?.persist?.()
  } catch {
    /* noop */
  }
  let restored = false
  for (const key of DURABLE) {
    let current: string | null = null
    try {
      current = localStorage.getItem(key)
    } catch {
      current = null
    }
    if (current) {
      diskPut(key, current)
      continue
    }
    const saved = await diskGet(key)
    if (saved) {
      try {
        localStorage.setItem(key, saved)
        restored = true
      } catch {
        /* noop */
      }
    }
  }
  if (restored) notify()
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function write(key: string, value: unknown) {
  const text = JSON.stringify(value)
  try {
    localStorage.setItem(key, text)
  } catch {
    /* almacenamiento lleno o bloqueado: queda la copia de IndexedDB */
  }
  if (DURABLE.includes(key)) diskPut(key, text)
}

function nextSeq() {
  const value = read<number>(SEQ_KEY, 0) + 1
  write(SEQ_KEY, value)
  return value
}

function notify() {
  window.dispatchEvent(new Event(OFFLINE_EVENT))
}

export function listQueuedSales(): QueuedSale[] {
  return read<QueuedSale[]>(QUEUE_KEY, [])
}

export function getQueuedSale(id: string) {
  return listQueuedSales().find((item) => item.id === id) ?? null
}

function saveQueue(items: QueuedSale[]) {
  write(QUEUE_KEY, items)
  notify()
}

export function pendingCount() {
  return listQueuedSales().length + listQueuedOps().length
}

// ---- Operaciones en cola (caja, clientes, abonos, comprobantes) ----

export function listQueuedOps(): QueuedOp[] {
  return read<QueuedOp[]>(OPS_KEY, [])
}

function saveOps(items: QueuedOp[]) {
  write(OPS_KEY, items)
  notify()
}

export function enqueueOp(op: { kind: OpKind; label: string; path: string; body: Record<string, unknown>; tempId?: string; amountCents?: number }) {
  const item: QueuedOp = { ...op, id: crypto.randomUUID(), seq: nextSeq(), createdAt: new Date().toISOString(), status: "pending", attempts: 0 }
  saveOps([...listQueuedOps(), item])
  return item
}

export function discardQueuedOp(id: string) {
  saveOps(listQueuedOps().filter((item) => item.id !== id))
}

/** Id provisional para algo creado sin conexión (p. ej. un cliente). */
export function tempId() {
  return `tmp-${crypto.randomUUID()}`
}

export function isTempId(id: string | undefined | null) {
  return Boolean(id && id.startsWith("tmp-"))
}

/** Cambia los ids provisionales por los reales ya enviados. */
function resolveTemp<T>(value: T): T {
  const map = read<Record<string, string>>(IDMAP_KEY, {})
  if (!Object.keys(map).length) return value
  return JSON.parse(JSON.stringify(value).replace(/tmp-[0-9a-f-]{36}/g, (id) => map[id] ?? id)) as T
}

/** Envía una operación con su clave: si ya se había aplicado, el servidor devuelve la misma respuesta. */
async function sendOp(op: QueuedOp) {
  let res: Response
  try {
    res = await fetch(op.path, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", "X-Offline-Key": op.id },
      body: JSON.stringify(resolveTemp(op.body)),
    })
  } catch {
    throw new OfflineError("Sin conexión")
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; id?: string }
  if (!res.ok) {
    if (!data.error && [502, 503, 504].includes(res.status)) throw new OfflineError("El sistema se está actualizando")
    throw new HttpError(data.error || `Error ${res.status}`, res.status)
  }
  return data
}

/** Caja según lo que quedó en cola: abierta/cerrada y los ingresos y egresos hechos sin conexión. */
export function queuedCashState() {
  let state: { open: boolean; openingCents: number; openedAt: string; registerId: string; registerName: string } | null = null
  const moves: QueuedOp[] = []
  for (const op of listQueuedOps()) {
    if (op.kind === "cash.open") {
      state = {
        open: true,
        openingCents: op.amountCents ?? 0,
        openedAt: op.createdAt,
        registerId: String(op.body.cashRegisterId ?? ""),
        registerName: String(op.body.registerName ?? "Caja"),
      }
      moves.length = 0
    } else if (op.kind === "cash.close") {
      state = { open: false, openingCents: 0, openedAt: op.createdAt, registerId: "", registerName: "" }
      moves.length = 0
    } else if (op.kind === "cash.movement") moves.push(op)
  }
  return { state, moves }
}

function stamp(date: Date) {
  return date.toLocaleString("es-PE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
}

export function enqueueSale(sale: Omit<QueuedSale, "status" | "attempts" | "createdAt">) {
  const createdAt = new Date()
  const note = `Venta sin conexión del ${stamp(createdAt)}`
  const input = { ...sale.input, notes: [sale.input.notes, note].filter(Boolean).join(" · ") }
  const items = listQueuedSales().filter((item) => item.id !== sale.id)
  items.push({ ...sale, input, createdAt: createdAt.toISOString(), status: "pending", attempts: 0, seq: nextSeq() })
  saveQueue(items)
  return items[items.length - 1]
}

export function discardQueuedSale(id: string) {
  saveQueue(listQueuedSales().filter((item) => item.id !== id))
}

/**
 * Cobra en el servidor y, si no hay conexión, guarda la venta para enviarla después.
 * Devuelve `offline: true` cuando quedó en cola.
 */
export async function confirmSaleOrQueue(
  input: SaleInput,
  local: Omit<QueuedSale, "status" | "attempts" | "createdAt" | "input" | "id">,
): Promise<{ offline: false; saleId: string } | { offline: true; id: string }> {
  // Si hay cosas en cola (p. ej. la caja abierta sin conexión), primero se envían para respetar el orden.
  if (pendingCount() > 0) await syncQueuedSales().catch(() => undefined)
  const mustQueue = pendingCount() > 0 || JSON.stringify(input).includes("tmp-")
  try {
    if (mustQueue) throw new OfflineError("Hay operaciones pendientes de envío")
    const result = await confirmSale(input)
    return { offline: false, saleId: result.saleId }
  } catch (error) {
    if (!isOfflineError(error)) throw error
    const queued = enqueueSale({ ...local, id: input.idempotencyKey, input: input as SaleInput })
    adjustCachedStock(local.lines)
    return { offline: true, id: queued.id }
  }
}

let syncing: Promise<SyncResult> | null = null

export type SyncResult = { sent: number; failed: number; pending: number; offline: boolean }

/** Envía la cola en orden. Para al primer corte de red; un rechazo del servidor marca la venta y sigue. */
export function syncQueuedSales(options: { retryErrors?: boolean } = {}): Promise<SyncResult> {
  if (syncing) return syncing
  syncing = (async () => {
    let sent = 0
    let failed = 0
    let offline = false
    type Entry = { type: "sale"; item: QueuedSale } | { type: "op"; item: QueuedOp }
    const order = (entry: Entry) => entry.item.seq ?? Date.parse(entry.item.createdAt) / 1e9
    const entries: Entry[] = [
      ...listQueuedSales().map((item) => ({ type: "sale" as const, item })),
      ...listQueuedOps().map((item) => ({ type: "op" as const, item })),
    ].sort((a, b) => order(a) - order(b))
    for (const entry of entries) {
      if (entry.item.status === "error" && !options.retryErrors) continue
      if (entry.type === "op") {
        const op = entry.item
        try {
          const data = await sendOp(op)
          if (op.tempId && data.id) write(IDMAP_KEY, { ...read<Record<string, string>>(IDMAP_KEY, {}), [op.tempId]: data.id })
          sent += 1
          saveOps(listQueuedOps().filter((row) => row.id !== op.id))
        } catch (error) {
          if (isOfflineError(error) || (error instanceof HttpError && error.status === 401)) {
            offline = true
            break
          }
          // La caja ya estaba abierta (otra persona la abrió con internet): no hace falta repetirlo.
          if (op.kind === "cash.open" && error instanceof Error && /abierta/i.test(error.message)) {
            saveOps(listQueuedOps().filter((row) => row.id !== op.id))
            continue
          }
          failed += 1
          const message = error instanceof Error ? error.message : "Rechazada por el servidor"
          saveOps(listQueuedOps().map((row) => (row.id === op.id ? { ...row, status: "error", error: message, attempts: row.attempts + 1 } : row)))
        }
        continue
      }
      const item = entry.item
      try {
        const result = await confirmSale(resolveTemp(item.input))
        sent += 1
        const rest = listQueuedSales().filter((row) => row.id !== item.id)
        saveQueue(rest)
        rememberSynced(item.id, result.saleId)
        if (item.document) {
          // Boleta o factura pedida sin conexión: se crea ahora; si falla, queda en la cola para reintentar.
          const op: QueuedOp = {
            id: `${item.id}-doc`,
            seq: item.seq ?? 0,
            kind: "billing.issue",
            label: `${item.document.docType === "FACTURA" ? "Factura" : "Boleta"} de la venta ${item.id.slice(0, 8).toUpperCase()}`,
            path: "/api/billing/issue",
            body: { saleId: result.saleId, ...item.document },
            createdAt: new Date().toISOString(),
            status: "pending",
            attempts: 0,
            amountCents: item.totalCents,
          }
          try {
            await sendOp(op)
          } catch (docError) {
            const message = docError instanceof Error ? docError.message : "No se pudo crear el comprobante"
            saveOps([...listQueuedOps(), { ...op, status: isOfflineError(docError) ? "pending" : "error", error: message }])
          }
        }
      } catch (error) {
        if (isOfflineError(error)) {
          offline = true
          break
        }
        if (error instanceof HttpError && error.status === 401) {
          // Sesión vencida: se reintenta tras volver a entrar, sin marcarla como fallida.
          offline = true
          break
        }
        failed += 1
        const message = error instanceof Error ? error.message : "Rechazada por el servidor"
        saveQueue(
          listQueuedSales().map((row) =>
            row.id === item.id ? { ...row, status: "error", error: message, attempts: row.attempts + 1 } : row,
          ),
        )
      }
    }
    return { sent, failed, pending: pendingCount(), offline }
  })().finally(() => {
    syncing = null
  })
  return syncing
}

const SYNCED_KEY = "pf-offline-synced-v1"

function rememberSynced(id: string, saleId: string) {
  const map = read<Record<string, string>>(SYNCED_KEY, {})
  map[id] = saleId
  const entries = Object.entries(map).slice(-50)
  write(SYNCED_KEY, Object.fromEntries(entries))
}

/** Si una venta en cola ya se sincronizó, devuelve el id real de la venta. */
export function syncedSaleId(id: string) {
  return read<Record<string, string>>(SYNCED_KEY, {})[id] ?? null
}

let started = false
let snapshotsAt = 0

/**
 * Actualiza las copias que usa el modo sin conexión (estado de caja y de venta, cuadre, clientes, deudas
 * y catálogo). El service worker guarda cada respuesta; así, si se corta internet, lo guardado está al día.
 */
export async function refreshOfflineSnapshots(force = false) {
  if (!force && Date.now() - snapshotsAt < 4 * 60_000) return
  snapshotsAt = Date.now()
  const reads = ["/api/sales/status", "/api/cash/status", "/api/cash/close-preview", "/api/customers/credits", "/api/sales/customers"]
  await Promise.all(reads.map((path) => fetch(path, { credentials: "include", cache: "no-store" }).catch(() => undefined)))
  await refreshOfflineCatalog(force)
}

/** Sincroniza al volver la conexión, al abrir la app y cada 30 s mientras haya cola. */
export function startOfflineSync() {
  if (started) return
  started = true
  void restoreOfflineData()
  const run = () => {
    if (navigator.onLine === false) return
    if (pendingCount() > 0) {
      void syncQueuedSales().then((result) => {
        if (!result.offline && result.sent) void refreshOfflineSnapshots(true)
      })
    } else void refreshOfflineSnapshots()
  }
  window.addEventListener("online", run)
  window.setInterval(run, 30_000)
  window.setTimeout(run, 1500)
}

// ---- Catálogo para vender sin conexión ----

let catalogLoadedAt = 0

/** Guarda todos los productos (no solo los 40 de la pantalla) para vender sin conexión. Como mucho cada 5 min. */
export async function refreshOfflineCatalog(force = false) {
  if (!force && Date.now() - catalogLoadedAt < 5 * 60_000) return
  catalogLoadedAt = Date.now()
  try {
    const res = await fetch("/api/sales/products?all=1", { credentials: "include", cache: "no-store" })
    if (!res.ok || res.headers.get("X-PF-Offline") === "1") return
    const data = (await res.json()) as { currency: string; products: SaleProduct[] }
    // Lo vendido sin conexión y aún no enviado se sigue descontando de la copia.
    cacheProducts(data.currency, data.products)
    const pending = listQueuedSales().flatMap((sale) => sale.lines)
    if (pending.length) adjustCachedStock(pending)
  } catch {
    catalogLoadedAt = 0
  }
}

type CachedProducts = { savedAt: string; currency: string; products: (SaleProduct & { barcodes?: string[] })[] }

export function cacheProducts(currency: string, products: SaleProduct[]) {
  write(PRODUCTS_KEY, { savedAt: new Date().toISOString(), currency, products } satisfies CachedProducts)
}

export function cachedProducts(): CachedProducts | null {
  return read<CachedProducts | null>(PRODUCTS_KEY, null)
}

export function searchCachedProducts(q: string, brandId?: string) {
  const cache = cachedProducts()
  if (!cache) return null
  const text = q.trim().toLowerCase()
  return {
    currency: cache.currency,
    products: cache.products.filter((product) => {
      if (brandId && product.brandId !== brandId) return false
      if (!text) return true
      return (
        product.name.toLowerCase().includes(text) ||
        product.code?.toLowerCase().includes(text) ||
        (product.barcodes ?? []).some((code) => code.toLowerCase().includes(text))
      )
    }),
  }
}

export function lookupCachedProduct(code: string) {
  const cache = cachedProducts()
  if (!cache) return null
  const text = code.trim().toLowerCase()
  return (
    cache.products.find(
      (product) => product.code?.toLowerCase() === text || (product.barcodes ?? []).some((item) => item.toLowerCase() === text),
    ) ?? null
  )
}

/** Descuenta en la copia local el stock de lo vendido sin conexión (solo para mostrarlo). */
function adjustCachedStock(lines: (QueuedLine & { productId?: string })[]) {
  const cache = cachedProducts()
  if (!cache) return
  const sold = new Map<string, number>()
  for (const line of lines) if (line.productId) sold.set(line.productId, (sold.get(line.productId) ?? 0) + line.quantity)
  cache.products = cache.products.map((product) => {
    const qty = sold.get(product.id)
    if (!qty || typeof product.stock !== "number") return product
    const stock = product.stock - qty
    return { ...product, stock, stockLabel: String(Math.round(stock * 10000) / 10000) }
  })
  write(PRODUCTS_KEY, cache)
}

/** Al cerrar sesión: borra la copia local de datos del negocio (no la cola de ventas). */
export function clearOfflineCache() {
  try {
    localStorage.removeItem(PRODUCTS_KEY)
  } catch {
    /* noop */
  }
  navigator.serviceWorker?.controller?.postMessage({ type: "clear-api-cache" })
}
