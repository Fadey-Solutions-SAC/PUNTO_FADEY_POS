import express, { type Express } from "express"
import { errorMessage } from "../../lib/errors"
import { cancelAction, isPending, previewFile, runAction } from "../../lib/pix/actions"
import { answer, ASSISTANT_NAME, checkRate, suggestionsFor } from "../../lib/pix/engine"
import { clearHistory, getHistory, pruneHistory, saveMessage } from "../../lib/pix/history"
import { dailyBriefing, pixAlerts, recordMiss } from "../../lib/pix/proactive"
import { prisma } from "../../lib/db"
import { requireApiTenant, type AuthedRequest } from "../tenant"

/** Asistente PIX: historial, preguntas, archivos (plantillas) y acciones con confirmación. Todo se resuelve en el servidor. */
export function registerPixRoutes(app: Express) {
  app.get("/api/pix", requireApiTenant, async (req: AuthedRequest, res) => {
    try {
      const ctx = req.tenant!
      // Primer ingreso del día: PIX deja su resumen con las alertas (una vez por día y usuario).
      const today = new Date()
      today.setHours(0, 0, 0, 0)
      const already = await prisma.assistantMessage.findFirst({
        where: { businessId: ctx.businessId, userId: ctx.userId, role: "assistant", createdAt: { gte: today }, sourcesJson: { contains: '"daily_briefing"' } },
        select: { id: true },
      })
      let briefingSuggestions: string[] = []
      if (!already) {
        try {
          const brief = await dailyBriefing(ctx)
          briefingSuggestions = brief.suggestions
          await saveMessage(ctx, "assistant", brief.text, { source: "daily_briefing", kpis: brief.kpis, links: [] })
        } catch (error) {
          console.error("[pix] resumen del día:", errorMessage(error))
        }
      }
      const messages = (await getHistory(ctx)).map((message) => {
        // El botón «Aplicar» solo sigue activo si la acción aún está pendiente.
        const sources = message.sources as { action?: { id: string } } | null
        if (sources?.action && !isPending(sources.action.id)) return { ...message, sources: { ...sources, action: undefined } }
        return message
      })
      res.json({ name: ASSISTANT_NAME, messages, suggestions: [...new Set([...briefingSuggestions, ...suggestionsFor(ctx)])] })
    } catch (error) {
      res.status(500).json({ error: errorMessage(error) })
    }
  })

  // Contador del botón de PIX: alertas del momento según el rol (con caché de 5 minutos).
  app.get("/api/pix/alerts", requireApiTenant, async (req: AuthedRequest, res) => {
    try {
      const alerts = await pixAlerts(req.tenant!)
      res.json({ count: alerts.length, urgent: alerts.some((a) => a.level === "red"), alerts })
    } catch (error) {
      res.status(500).json({ error: errorMessage(error) })
    }
  })

  app.post("/api/pix/chat", requireApiTenant, async (req: AuthedRequest, res) => {
    try {
      const ctx = req.tenant!
      const message = String(req.body?.message ?? "").trim()
      if (!message) {
        res.status(400).json({ error: "Escribe una pregunta." })
        return
      }
      if (!checkRate(ctx.userId)) {
        res.status(429).json({ error: "Demasiadas preguntas seguidas. Espera un minuto." })
        return
      }
      await saveMessage(ctx, "user", message.slice(0, 600))
      let result
      try {
        result = await answer(ctx, message)
      } catch (error) {
        console.error("[pix]", errorMessage(error))
        result = { reply: "Tuve un problema al consultar eso. Intenta de nuevo o pregunta de otra forma.", links: [], suggestions: [], source: "error" }
      }
      const id = await saveMessage(ctx, "assistant", result.reply, { links: result.links, source: result.source, action: result.action, kpis: "kpis" in result ? result.kpis : undefined, gallery: "gallery" in result ? result.gallery : undefined })
      // Lo que PIX no supo responder se guarda para revisarlo y enseñárselo después.
      if (result.source === "fallback" || result.source === "product_not_found") recordMiss(ctx, message).catch(() => undefined)
      pruneHistory(ctx).catch(() => undefined)
      res.json({ ...result, id })
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) })
    }
  })

  // Archivo subido al chat (plantilla de productos o de stock): PIX muestra la vista previa y deja el cambio pendiente.
  app.post("/api/pix/file", requireApiTenant, express.raw({ type: () => true, limit: "8mb" }), async (req: AuthedRequest, res) => {
    try {
      const ctx = req.tenant!
      const file = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
      const name = decodeURIComponent(String(req.query.name ?? "archivo.xlsx")).slice(0, 120)
      if (!file.length) throw new Error("El archivo está vacío.")
      await saveMessage(ctx, "user", `📎 ${name}`)
      let result
      try {
        result = await previewFile(ctx, file, name)
      } catch (error) {
        result = { reply: `No pude usar ese archivo: ${errorMessage(error)}`, links: [], source: "file_error" }
      }
      const id = await saveMessage(ctx, "assistant", result.reply, { links: result.links, source: result.source, action: result.action, kpis: "kpis" in result ? result.kpis : undefined })
      res.json({ ...result, suggestions: [], id })
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) })
    }
  })

  app.post("/api/pix/action/:id", requireApiTenant, async (req: AuthedRequest, res) => {
    try {
      const ctx = req.tenant!
      const cancel = req.body?.cancel === true
      await saveMessage(ctx, "user", cancel ? "Cancelar" : "Aplicar cambios")
      let result
      try {
        const exclude = Array.isArray(req.body?.exclude) ? (req.body.exclude as unknown[]).map(String).slice(0, 500) : []
        result = cancel ? cancelAction(ctx, req.params.id) : await runAction(ctx, req.params.id, { exclude })
      } catch (error) {
        result = { reply: `No se pudo aplicar: ${errorMessage(error)}`, links: [], source: "action_error" }
      }
      const id = await saveMessage(ctx, "assistant", result.reply, { links: result.links, source: result.source })
      res.json({ ...result, suggestions: [], id })
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) })
    }
  })

  app.delete("/api/pix", requireApiTenant, async (req: AuthedRequest, res) => {
    try {
      await clearHistory(req.tenant!)
      res.json({ ok: true })
    } catch (error) {
      res.status(500).json({ error: errorMessage(error) })
    }
  })
}
