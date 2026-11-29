import { useEffect, useState } from "react"
import { discardQueuedOp, listQueuedOps, OFFLINE_EVENT, type QueuedOp } from "../offline"

const KIND_LABEL: Record<QueuedOp["kind"], string> = {
  "cash.open": "Apertura de caja",
  "cash.movement": "Ingreso / egreso",
  "cash.close": "Cierre de caja",
  "customer.create": "Cliente nuevo",
  "customer.abono": "Abono de cliente",
  "billing.issue": "Comprobante",
}

/** Operaciones hechas sin conexión (caja, clientes, abonos, comprobantes) que esperan enviarse. */
export function QueuedOpsList({ busy, onRetry }: { busy: boolean; onRetry: () => void }) {
  const [ops, setOps] = useState(() => listQueuedOps())

  useEffect(() => {
    const sync = () => setOps(listQueuedOps())
    window.addEventListener(OFFLINE_EVENT, sync)
    window.addEventListener("storage", sync)
    return () => {
      window.removeEventListener(OFFLINE_EVENT, sync)
      window.removeEventListener("storage", sync)
    }
  }, [])

  if (!ops.length) return null
  const sorted = [...ops].sort((a, b) => a.seq - b.seq)
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-600">
          {ops.length} operación{ops.length === 1 ? "" : "es"} de caja y clientes · se envían en el mismo orden en que se hicieron
        </p>
        {ops.some((op) => op.status === "error") ? (
          <button
            type="button"
            disabled={busy}
            onClick={onRetry}
            className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-[var(--pf-navy)] shadow-sm disabled:opacity-60"
          >
            Reintentar con error
          </button>
        ) : null}
      </div>
      <ul className="space-y-2">
        {sorted.map((op) => (
          <li key={op.id} className={`rounded-2xl border bg-white p-3 shadow-sm ${op.status === "error" ? "border-red-200" : "border-slate-200"}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold text-[var(--pf-navy)]">
                  <span className="mr-2 rounded-md bg-sky-50 px-1.5 py-0.5 text-xs font-semibold text-sky-700">{KIND_LABEL[op.kind]}</span>
                  {op.label}
                </p>
                <p className="text-xs text-slate-500">{new Date(op.createdAt).toLocaleString("es-PE")}</p>
                {op.status === "error" ? (
                  <p className="mt-1 text-xs font-medium text-red-700">
                    Rechazada: {op.error} (intentos: {op.attempts})
                  </p>
                ) : (
                  <p className="mt-1 text-xs font-medium text-amber-700">Pendiente de envío</p>
                )}
              </div>
              {op.status === "error" ? (
                <button
                  type="button"
                  className="rounded-lg px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
                  onClick={() => {
                    if (window.confirm("¿Descartar esta operación? No se registrará en el sistema.")) discardQueuedOp(op.id)
                  }}
                >
                  Descartar
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
