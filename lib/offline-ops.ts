import type { NextFunction, Request, Response } from "express"
import { prisma } from "@/lib/db"

/** Rutas que la app puede reenviar desde su cola sin conexión (con la cabecera X-Offline-Key). */
const REPLAYABLE = new Set([
  "/api/cash/open",
  "/api/cash/movement",
  "/api/cash/close",
  "/api/customers",
  "/api/customers/credits/abono",
  "/api/billing/issue",
])

/**
 * Idempotencia para la cola sin conexión: la primera vez se ejecuta la operación y se guarda su respuesta;
 * si la misma clave llega otra vez (corte de red justo al responder), se devuelve lo guardado sin repetirla.
 */
export function offlineReplay(req: Request, res: Response, next: NextFunction) {
  const key = String(req.get("X-Offline-Key") ?? "").trim()
  if (req.method !== "POST" || !key || key.length > 80 || !REPLAYABLE.has(req.path)) {
    next()
    return
  }
  void (async () => {
    const done = await prisma.offlineOp.findUnique({ where: { key } }).catch(() => null)
    if (done) {
      res.setHeader("X-Offline-Replayed", "1")
      res.status(done.status).type("application/json").send(done.response)
      return
    }
    const json = res.json.bind(res)
    res.json = (body: unknown) => {
      const status = res.statusCode
      const businessId = (req as Request & { tenant?: { businessId?: string } }).tenant?.businessId
      if (status < 400 && businessId) {
        void prisma.offlineOp
          .create({ data: { key, businessId, path: req.path, status, response: JSON.stringify(body ?? {}) } })
          .catch(() => undefined)
      }
      return json(body)
    }
    next()
  })().catch(next)
}
