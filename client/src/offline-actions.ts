/**
 * Operaciones que también funcionan sin conexión: si el servidor no responde, quedan en la cola
 * (offline.ts) y se envían solas al volver internet, en el mismo orden en que se hicieron.
 */
import {
  addCashMovement,
  closeCash,
  getCashStatus,
  isOfflineError,
  isServerReachable,
  openCash,
  postCustomerAbono,
  saveCustomer,
  searchSaleCustomers,
  type CashStatus,
  type ClosePreview,
  type SaleCustomer,
  type MoneyOut,
} from "./api"
import { enqueueOp, listQueuedOps, listQueuedSales, pendingCount, queuedCashState, syncQueuedSales, tempId, type OpKind } from "./offline"

const CASH_STATUS_KEY = "pf-offline-cash-status-v1"
const NEW_CUSTOMERS_KEY = "pf-offline-new-customers-v1"

export type OfflineResult<T> = (T & { offline?: undefined }) | { offline: true; id: string }

function toCents(value: string) {
  const raw = Number(String(value).replace(",", ".") || 0)
  return Number.isFinite(raw) ? Math.round(raw * 100) : 0
}

function money(cents: number, currency = "PEN"): MoneyOut {
  const amount = (cents / 100).toFixed(2)
  return { cents, amount, label: `${currency === "USD" ? "$" : "S/"} ${amount}` }
}

/**
 * Hace la operación en el servidor; sin conexión (o si ya hay cosas en cola, para no desordenarlas)
 * la deja en la cola y devuelve `offline: true`.
 */
async function runOrQueue<T extends object>(call: () => Promise<T>, op: { kind: OpKind; label: string; path: string; body: Record<string, unknown>; tempId?: string; amountCents?: number }): Promise<OfflineResult<T>> {
  if (pendingCount() > 0) await syncQueuedSales().catch(() => undefined)
  if (pendingCount() === 0 && !JSON.stringify(op.body).includes("tmp-")) {
    try {
      return (await call()) as T & { offline?: undefined }
    } catch (error) {
      if (!isOfflineError(error)) throw error
    }
  }
  const queued = enqueueOp(op)
  return { offline: true, id: op.tempId ?? queued.id }
}

/** Estado de la caja; sin conexión usa la última copia y le suma lo hecho en cola (apertura, ingresos, egresos, cierre). */
export async function getCashStatusOffline(): Promise<CashStatus & { offlineView?: boolean }> {
  let status: CashStatus
  try {
    status = await getCashStatus()
    if (isServerReachable()) {
      try {
        localStorage.setItem(CASH_STATUS_KEY, JSON.stringify(status))
      } catch {
        /* noop */
      }
      return status
    }
  } catch (error) {
    if (!isOfflineError(error)) throw error
    const raw = localStorage.getItem(CASH_STATUS_KEY)
    if (!raw) throw error
    status = JSON.parse(raw) as CashStatus
  }
  const { state, moves } = queuedCashState()
  const view: CashStatus & { offlineView?: boolean } = { ...status, offlineView: true }
  if (state) {
    view.session = state.open
      ? {
          id: "sin-conexion",
          registerName: state.registerName,
          openedAt: state.openedAt,
          opening: money(state.openingCents, status.currency),
          expected: null,
          byMethod: {},
          income: null,
          expense: null,
          movements: [],
        }
      : null
    view.board = (status.board ?? []).map((register) =>
      register.id === state.registerId || (!state.open && register.current)
        ? { ...register, open: state.open, current: state.open, openedBy: state.open ? "sin conexión" : register.openedBy, openedAtLabel: state.open ? "pendiente de envío" : register.openedAtLabel }
        : register,
    )
    if (state.open) view.currentRegisterId = state.registerId
  }
  if (view.session && moves.length) {
    view.session = {
      ...view.session,
      movements: [
        ...moves.map((op) => ({
          id: op.id,
          type: String(op.body.type ?? ""),
          typeLabel: `${op.body.type === "INCOME" ? "Ingreso" : op.body.type === "WITHDRAWAL" ? "Retiro" : "Egreso"} (pendiente)`,
          reason: String(op.body.reason ?? ""),
          createdAt: op.createdAt,
          createdAtLabel: new Date(op.createdAt).toLocaleString("es-PE", { hour: "2-digit", minute: "2-digit" }),
          amount: money(op.amountCents ?? 0, status.currency),
        })),
        ...view.session.movements,
      ],
    }
  }
  return view
}

export function openCashOffline(registerId: string, registerName: string, openingAmount: string) {
  return runOrQueue(() => openCash(registerId, openingAmount), {
    kind: "cash.open",
    label: `Apertura de ${registerName} con ${openingAmount || "0"}`,
    path: "/api/cash/open",
    body: { cashRegisterId: registerId, openingAmount, registerName },
    amountCents: toCents(openingAmount),
  })
}

export function addCashMovementOffline(type: string, amount: string, reason: string) {
  const label = type === "INCOME" ? "Ingreso" : type === "WITHDRAWAL" ? "Retiro" : "Egreso"
  return runOrQueue(() => addCashMovement(type, amount, reason), {
    kind: "cash.movement",
    label: `${label} de ${amount}: ${reason}`,
    path: "/api/cash/movement",
    body: { type, amount, reason },
    amountCents: toCents(amount),
  })
}

export function closeCashOffline(input: Parameters<typeof closeCash>[0]) {
  return runOrQueue(() => closeCash(input), {
    kind: "cash.close",
    label: `Cierre de caja (contado ${input.counted})`,
    path: "/api/cash/close",
    body: input as unknown as Record<string, unknown>,
    amountCents: toCents(input.counted),
  })
}

export type OfflineCustomer = { id: string; name: string; document: string; phone: string }

/** Clientes creados sin conexión (para poder elegirlos mientras tanto). */
export function offlineCustomers(): OfflineCustomer[] {
  try {
    const list = JSON.parse(localStorage.getItem(NEW_CUSTOMERS_KEY) ?? "[]") as OfflineCustomer[]
    const pending = new Set(listQueuedOps().filter((op) => op.kind === "customer.create").map((op) => op.tempId))
    return list.filter((item) => pending.has(item.id))
  } catch {
    return []
  }
}

export async function saveCustomerOffline(input: Parameters<typeof saveCustomer>[0]): Promise<OfflineResult<{ ok: true; id: string }>> {
  const id = tempId()
  const result = await runOrQueue(() => saveCustomer(input), {
    kind: "customer.create",
    label: `Cliente nuevo: ${input.name}`,
    path: "/api/customers",
    body: input as unknown as Record<string, unknown>,
    tempId: id,
  })
  if (result.offline) {
    const record = input as unknown as { name?: string; document?: string; phone?: string }
    const list = (() => {
      try {
        return JSON.parse(localStorage.getItem(NEW_CUSTOMERS_KEY) ?? "[]") as OfflineCustomer[]
      } catch {
        return []
      }
    })()
    list.push({ id, name: String(record.name ?? ""), document: String(record.document ?? ""), phone: String(record.phone ?? "") })
    try {
      localStorage.setItem(NEW_CUSTOMERS_KEY, JSON.stringify(list.slice(-200)))
    } catch {
      /* noop */
    }
  }
  return result
}

export function postAbonoOffline(input: Parameters<typeof postCustomerAbono>[0] & { customerName?: string }) {
  const { customerName, ...body } = input
  return runOrQueue(() => postCustomerAbono(body), {
    kind: "customer.abono",
    label: `Abono de ${body.amount}${customerName ? ` de ${customerName}` : ""}`,
    path: "/api/customers/credits/abono",
    body,
    amountCents: toCents(body.amount),
  })
}

const CUSTOMERS_KEY = "pf-offline-customers-v1"

/** Buscar clientes para la venta; sin conexión busca en la última lista guardada y en los creados sin conexión. */
export async function searchCustomersOffline(q: string): Promise<{ customers: SaleCustomer[] }> {
  const pending: SaleCustomer[] = offlineCustomers().map((item) => ({
    id: item.id,
    name: `${item.name} (sin enviar)`,
    document: item.document,
    phone: item.phone,
    balanceCents: 0,
    balance: "0.00",
    limitCents: 0,
    limit: "0.00",
  }))
  const text = q.trim().toLowerCase()
  const match = (item: SaleCustomer) => !text || item.name.toLowerCase().includes(text) || item.document.includes(text) || item.phone.includes(text)
  try {
    const data = await searchSaleCustomers(q)
    if (isServerReachable()) {
      if (!text) {
        try {
          localStorage.setItem(CUSTOMERS_KEY, JSON.stringify(data.customers))
        } catch {
          /* noop */
        }
      }
      return { customers: [...pending.filter(match), ...data.customers] }
    }
  } catch (error) {
    if (!isOfflineError(error)) throw error
  }
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(CUSTOMERS_KEY) ?? "[]") as SaleCustomer[]
    } catch {
      return []
    }
  })()
  return { customers: [...pending, ...saved].filter(match) }
}

const DENOMS: ClosePreview["denoms"] = [
  { key: "b200", label: "S/ 200", value: 200, kind: "bill" },
  { key: "b100", label: "S/ 100", value: 100, kind: "bill" },
  { key: "b50", label: "S/ 50", value: 50, kind: "bill" },
  { key: "b20", label: "S/ 20", value: 20, kind: "bill" },
  { key: "b10", label: "S/ 10", value: 10, kind: "bill" },
  { key: "m5", label: "S/ 5", value: 5, kind: "coin" },
  { key: "m2", label: "S/ 2", value: 2, kind: "coin" },
  { key: "m1", label: "S/ 1", value: 1, kind: "coin" },
  { key: "c50", label: "S/ 0.50", value: 0.5, kind: "coin" },
  { key: "c20", label: "S/ 0.20", value: 0.2, kind: "coin" },
  { key: "c10", label: "S/ 0.10", value: 0.1, kind: "coin" },
]

/**
 * Cierre sin conexión: parte del último cuadre guardado (o de la caja abierta sin conexión) y le suma
 * lo hecho en cola: ventas en efectivo, a crédito, ingresos y egresos. Es un estimado; el cuadre exacto
 * lo hace el servidor al recibir el cierre.
 */
export function offlineClosePreview(cached: ClosePreview | null): ClosePreview | null {
  const { state, moves } = queuedCashState()
  const ops = listQueuedOps()
  const openOp = [...ops].reverse().find((op) => op.kind === "cash.open")
  const openedOffline = Boolean(state?.open && openOp)
  if (!cached && !openedOffline) return null
  const currency = cached?.currency ?? "PEN"
  const base: ClosePreview = openedOffline
    ? {
        currency,
        denoms: cached?.denoms ?? DENOMS,
        registerName: state!.registerName,
        opening: money(state!.openingCents, currency),
        expectedCash: money(state!.openingCents, currency),
        income: money(0, currency),
        expense: money(0, currency),
        byMethod: {},
        posRows: (cached?.posRows ?? []).map((row) => ({ ...row, expected: money(0, currency) })),
        userName: "sin conexión",
        openedAtLabel: new Date(state!.openedAt).toLocaleString("es-PE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }),
        shift: undefined,
      }
    : cached!
  const since = openedOffline ? openOp!.seq : 0
  const sales = listQueuedSales().filter((sale) => (sale.seq ?? 0) > since)
  let cash = 0
  let credit = 0
  let salesTotal = 0
  for (const sale of sales) {
    salesTotal += sale.totalCents
    if (sale.input.saleType === "CREDIT") credit += sale.totalCents
    for (const pay of sale.input.payments ?? []) if (pay.method === "CASH") cash += toCents(pay.amount) - sale.changeCents
  }
  const income = moves.filter((op) => op.body.type === "INCOME").reduce((sum, op) => sum + (op.amountCents ?? 0), 0)
  const expense = moves.filter((op) => op.body.type !== "INCOME").reduce((sum, op) => sum + (op.amountCents ?? 0), 0)
  return {
    ...base,
    expectedCash: money(base.expectedCash.cents + cash + income - expense, currency),
    income: money(base.income.cents + income, currency),
    expense: money(base.expense.cents + expense, currency),
    shift: base.shift
      ? {
          ...base.shift,
          salesCount: base.shift.salesCount + sales.length,
          salesTotal: money(base.shift.salesTotal.cents + salesTotal, currency),
          creditTotal: money(base.shift.creditTotal.cents + credit, currency),
        }
      : {
          salesCount: sales.length,
          salesTotal: money(salesTotal, currency),
          creditTotal: money(credit, currency),
          voidedCount: 0,
          voidedTotal: money(0, currency),
          returnsCount: 0,
          returnsTotal: money(0, currency),
          movements: [],
        },
  }
}
