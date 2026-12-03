import type { Express, Response } from "express"
import {
  academyAdminList,
  academyForUser,
  canManageAcademy,
  createAcademyVideo,
  deleteAcademyVideo,
  importAcademyVideos,
  reorderAcademyVideos,
  saveAcademyProgress,
  setAcademyVideoActive,
  updateAcademyVideo,
  type AcademyVideoInput,
} from "../../lib/academy"
import { AppError, errorMessage } from "../../lib/errors"
import { requireApiTenant, type AuthedRequest } from "../tenant"

function fail(res: Response, error: unknown) {
  res.status(error instanceof AppError ? 400 : 500).json({ error: errorMessage(error) })
}

function videoInput(body: unknown): AcademyVideoInput {
  const value = (body ?? {}) as Record<string, unknown>
  return {
    url: String(value.url ?? ""),
    title: String(value.title ?? ""),
    description: String(value.description ?? ""),
    category: String(value.category ?? ""),
    isActive: typeof value.isActive === "boolean" ? value.isActive : undefined,
  }
}

/** FADEY Academia: ver videos y avance (todos con sesión) y administración (solo el administrador maestro, modo configuración). */
export function registerAcademyRoutes(app: Express) {
  app.get("/api/academy", requireApiTenant, async (req: AuthedRequest, res) => {
    try {
      res.json(await academyForUser(req.tenant!))
    } catch (error) {
      fail(res, error)
    }
  })

  app.post("/api/academy/:id/progress", requireApiTenant, async (req: AuthedRequest, res) => {
    try {
      const action = String(req.body?.action ?? "")
      if (action !== "watch" && action !== "complete" && action !== "uncomplete") throw new AppError("Acción no válida")
      res.json(await saveAcademyProgress(req.tenant!, String(req.params.id), action))
    } catch (error) {
      fail(res, error)
    }
  })

  // Administración.
  app.use("/api/academy/admin", requireApiTenant, (req: AuthedRequest, res, next) => {
    if (!canManageAcademy(req.tenant!)) {
      res.status(403).json({ error: "Solo el administrador maestro (modo configuración) puede administrar la Academia" })
      return
    }
    next()
  })

  app.get("/api/academy/admin", async (req: AuthedRequest, res) => {
    try {
      res.json(await academyAdminList(req.tenant!))
    } catch (error) {
      fail(res, error)
    }
  })

  app.post("/api/academy/admin/videos", async (req: AuthedRequest, res) => {
    try {
      res.json(await createAcademyVideo(req.tenant!, videoInput(req.body)))
    } catch (error) {
      fail(res, error)
    }
  })

  app.put("/api/academy/admin/videos/:id", async (req: AuthedRequest, res) => {
    try {
      res.json(await updateAcademyVideo(req.tenant!, String(req.params.id), videoInput(req.body)))
    } catch (error) {
      fail(res, error)
    }
  })

  app.post("/api/academy/admin/videos/:id/active", async (req: AuthedRequest, res) => {
    try {
      res.json(await setAcademyVideoActive(req.tenant!, String(req.params.id), req.body?.isActive === true))
    } catch (error) {
      fail(res, error)
    }
  })

  app.delete("/api/academy/admin/videos/:id", async (req: AuthedRequest, res) => {
    try {
      res.json(await deleteAcademyVideo(req.tenant!, String(req.params.id)))
    } catch (error) {
      fail(res, error)
    }
  })

  app.post("/api/academy/admin/order", async (req: AuthedRequest, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String) : []
      res.json(await reorderAcademyVideos(req.tenant!, ids))
    } catch (error) {
      fail(res, error)
    }
  })

  app.post("/api/academy/admin/import", async (req: AuthedRequest, res) => {
    try {
      res.json(await importAcademyVideos(req.tenant!, String(req.body?.text ?? ""), req.body?.dryRun === true))
    } catch (error) {
      fail(res, error)
    }
  })
}
