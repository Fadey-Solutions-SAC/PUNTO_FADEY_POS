import { prisma } from "@/lib/db"
import { AppError } from "@/lib/errors"
import { assertNoCode } from "@/lib/guard"
import type { TenantContext } from "@/lib/types"

/**
 * FADEY Academia: videos tutoriales de YouTube por negocio y el avance de cada usuario.
 * Todos los usuarios con sesión ven los videos activos y guardan su avance;
 * solo el administrador maestro (modo configuración) agrega, edita, ordena, activa o desactiva videos;
 * el dueño y los demás usuarios solo se capacitan.
 */

export const ACADEMY_LIMITS = { title: 120, description: 600, category: 40 }

export function canManageAcademy(ctx: Pick<TenantContext, "configMode">) {
  return ctx.configMode === true
}

export function assertManageAcademy(ctx: Pick<TenantContext, "configMode">) {
  if (!canManageAcademy(ctx)) throw new AppError("Solo el administrador maestro (modo configuración) puede administrar la Academia")
}

const ID = /^[A-Za-z0-9_-]{11}$/

/** Saca el código de 11 caracteres de cualquier enlace de YouTube (watch, youtu.be, shorts, embed, live) o del código solo. */
export function parseYouTubeId(input: string): string | null {
  const value = input.trim()
  if (!value) return null
  if (ID.test(value)) return value
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`)
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, "")
  let candidate: string | null = null
  if (host === "youtu.be") {
    candidate = url.pathname.split("/")[1] ?? null
  } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (url.pathname === "/watch") candidate = url.searchParams.get("v")
    else {
      const match = url.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?#]+)/)
      candidate = match?.[1] ?? null
    }
  }
  return candidate && ID.test(candidate) ? candidate : null
}

export function watchUrl(youtubeId: string) {
  return `https://www.youtube.com/watch?v=${youtubeId}`
}

export type AcademyVideoInput = {
  url: string
  title: string
  description?: string
  category?: string
  isActive?: boolean
}

function clean(input: AcademyVideoInput) {
  const youtubeId = parseYouTubeId(input.url ?? "")
  if (!youtubeId) throw new AppError("El enlace no es de un video de YouTube. Copia el enlace desde «Compartir» en YouTube.")
  const title = (input.title ?? "").trim().replace(/\s+/g, " ")
  const description = (input.description ?? "").trim()
  const category = (input.category ?? "").trim().replace(/\s+/g, " ") || "General"
  if (!title) throw new AppError("Escribe el título del video")
  if (title.length > ACADEMY_LIMITS.title) throw new AppError(`El título admite hasta ${ACADEMY_LIMITS.title} caracteres`)
  if (description.length > ACADEMY_LIMITS.description) throw new AppError(`La descripción admite hasta ${ACADEMY_LIMITS.description} caracteres`)
  if (category.length > ACADEMY_LIMITS.category) throw new AppError(`La categoría admite hasta ${ACADEMY_LIMITS.category} caracteres`)
  for (const text of [title, category]) assertNoCode(text)
  // La descripción admite «;» y puntuación normal; solo se rechaza código.
  if (/<\s*\/?\s*[a-z]|javascript\s*:/i.test(description)) throw new AppError("No se permiten caracteres de código")
  return { youtubeId, url: watchUrl(youtubeId), title, description, category, isActive: input.isActive ?? true }
}

/** Videos activos en orden, con el avance del usuario. El número es la posición entre los activos. */
export async function academyForUser(ctx: TenantContext) {
  const [videos, progress] = await Promise.all([
    prisma.academyVideo.findMany({
      where: { businessId: ctx.businessId, isActive: true },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    }),
    prisma.academyProgress.findMany({ where: { businessId: ctx.businessId, userId: ctx.userId } }),
  ])
  const byVideo = new Map(progress.map((item) => [item.videoId, item]))
  const list = videos.map((video, index) => {
    const mine = byVideo.get(video.id)
    return {
      id: video.id,
      number: index + 1,
      title: video.title,
      description: video.description,
      category: video.category,
      youtubeId: video.youtubeId,
      url: video.url,
      watched: Boolean(mine && mine.views > 0),
      completed: Boolean(mine?.completed),
      completedAt: mine?.completedAt?.toISOString() ?? null,
      lastWatchedAt: mine && mine.views > 0 ? mine.lastWatchedAt.toISOString() : null,
    }
  })
  const done = list.filter((item) => item.completed).length
  const next = list.find((item) => !item.completed) ?? null
  const last = [...list].filter((item) => item.lastWatchedAt).sort((a, b) => (b.lastWatchedAt! > a.lastWatchedAt! ? 1 : -1))[0] ?? null
  return {
    userName: ctx.userName,
    canManage: canManageAcademy(ctx),
    videos: list,
    progress: { done, total: list.length, percent: list.length ? Math.round((done / list.length) * 100) : 0 },
    nextId: next?.id ?? null,
    lastId: last?.id ?? null,
  }
}

/** Abrir un video (cuenta como visto) o marcarlo/desmarcarlo como completado. */
export async function saveAcademyProgress(ctx: TenantContext, videoId: string, action: "watch" | "complete" | "uncomplete") {
  const video = await prisma.academyVideo.findFirst({ where: { id: videoId, businessId: ctx.businessId, isActive: true } })
  if (!video) throw new AppError("Ese video ya no está disponible")
  const now = new Date()
  const where = { userId_videoId: { userId: ctx.userId, videoId } }
  const base = { businessId: ctx.businessId, userId: ctx.userId, videoId }
  if (action === "watch") {
    await prisma.academyProgress.upsert({
      where,
      create: { ...base, views: 1, lastWatchedAt: now },
      update: { views: { increment: 1 }, lastWatchedAt: now },
    })
  } else {
    const completed = action === "complete"
    await prisma.academyProgress.upsert({
      where,
      create: { ...base, views: 1, completed, completedAt: completed ? now : null, lastWatchedAt: now },
      update: { completed, completedAt: completed ? now : null },
    })
  }
  return academyForUser(ctx)
}

/** Administración: todos los videos (también los desactivados) con cuántos usuarios los completaron. */
export async function academyAdminList(ctx: TenantContext) {
  assertManageAcademy(ctx)
  const [videos, done] = await Promise.all([
    prisma.academyVideo.findMany({
      where: { businessId: ctx.businessId },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    }),
    prisma.academyProgress.groupBy({
      by: ["videoId"],
      where: { businessId: ctx.businessId, completed: true },
      _count: { _all: true },
    }),
  ])
  const counts = new Map(done.map((row) => [row.videoId, row._count._all]))
  let active = 0
  return {
    videos: videos.map((video) => ({
      id: video.id,
      number: video.isActive ? ++active : null,
      title: video.title,
      description: video.description,
      category: video.category,
      youtubeId: video.youtubeId,
      url: video.url,
      isActive: video.isActive,
      completedBy: counts.get(video.id) ?? 0,
      updatedAt: video.updatedAt.toISOString(),
    })),
    categories: [...new Set(videos.map((video) => video.category))].sort((a, b) => a.localeCompare(b, "es")),
  }
}

async function nextPosition(businessId: string) {
  const last = await prisma.academyVideo.findFirst({ where: { businessId }, orderBy: { position: "desc" }, select: { position: true } })
  return (last?.position ?? 0) + 1
}

export async function createAcademyVideo(ctx: TenantContext, input: AcademyVideoInput) {
  assertManageAcademy(ctx)
  const data = clean(input)
  await prisma.academyVideo.create({ data: { ...data, businessId: ctx.businessId, position: await nextPosition(ctx.businessId) } })
  return academyAdminList(ctx)
}

export async function updateAcademyVideo(ctx: TenantContext, id: string, input: AcademyVideoInput) {
  assertManageAcademy(ctx)
  const current = await prisma.academyVideo.findFirst({ where: { id, businessId: ctx.businessId } })
  if (!current) throw new AppError("No se encontró el video")
  const data = clean({ ...input, isActive: input.isActive ?? current.isActive })
  await prisma.academyVideo.update({ where: { id }, data })
  return academyAdminList(ctx)
}

export async function setAcademyVideoActive(ctx: TenantContext, id: string, isActive: boolean) {
  assertManageAcademy(ctx)
  const result = await prisma.academyVideo.updateMany({ where: { id, businessId: ctx.businessId }, data: { isActive } })
  if (!result.count) throw new AppError("No se encontró el video")
  return academyAdminList(ctx)
}

export async function deleteAcademyVideo(ctx: TenantContext, id: string) {
  assertManageAcademy(ctx)
  const result = await prisma.academyVideo.deleteMany({ where: { id, businessId: ctx.businessId } })
  if (!result.count) throw new AppError("No se encontró el video")
  await prisma.academyProgress.deleteMany({ where: { videoId: id, businessId: ctx.businessId } })
  return academyAdminList(ctx)
}

/** Nuevo orden: lista completa de ids en el orden deseado. */
export async function reorderAcademyVideos(ctx: TenantContext, ids: string[]) {
  assertManageAcademy(ctx)
  const videos = await prisma.academyVideo.findMany({ where: { businessId: ctx.businessId }, select: { id: true } })
  const known = new Set(videos.map((video) => video.id))
  const ordered = [...new Set(ids)].filter((id) => known.has(id))
  // Los que no vinieron en la lista quedan al final, en su orden actual.
  for (const video of videos) if (!ordered.includes(video.id)) ordered.push(video.id)
  await prisma.$transaction(ordered.map((id, index) => prisma.academyVideo.update({ where: { id }, data: { position: index + 1 } })))
  return academyAdminList(ctx)
}

export type AcademyImportRow = { line: number; title: string; url: string; category: string; description: string; youtubeId: string | null; error: string | null }

/**
 * Cargar varios videos pegando una lista: una línea por video,
 * «Título | enlace | categoría | descripción» (categoría y descripción son opcionales).
 * También acepta tabulaciones (copiado de Excel). Con dryRun solo devuelve la vista previa.
 */
export async function importAcademyVideos(ctx: TenantContext, text: string, dryRun: boolean) {
  assertManageAcademy(ctx)
  const rows: AcademyImportRow[] = []
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim()
    if (!line) return
    const parts = (line.includes("|") ? line.split("|") : line.split("\t")).map((part) => part.trim())
    // Permite el enlace primero o el título primero.
    const linkAt = parts.findIndex((part) => /youtu/i.test(part))
    const url = linkAt >= 0 ? parts[linkAt] : ""
    const rest = parts.filter((_, at) => at !== linkAt)
    const [title = "", category = "", ...descParts] = rest
    const row: AcademyImportRow = {
      line: index + 1,
      title,
      url,
      category: category || "General",
      description: descParts.join(" | "),
      youtubeId: parseYouTubeId(url),
      error: null,
    }
    try {
      clean(row)
    } catch (error) {
      row.error = error instanceof Error ? error.message : "Línea no válida"
    }
    rows.push(row)
  })
  if (rows.length === 0) throw new AppError("Pega al menos una línea: Título | enlace | categoría | descripción")
  if (rows.length > 100) throw new AppError("Carga hasta 100 videos a la vez")
  const valid = rows.filter((row) => !row.error)
  if (dryRun) return { rows, imported: 0, admin: null }
  if (valid.length === 0) throw new AppError("Ninguna línea es válida. Revisa los enlaces y los títulos.")
  let position = await nextPosition(ctx.businessId)
  await prisma.$transaction(
    valid.map((row) => prisma.academyVideo.create({ data: { ...clean(row), businessId: ctx.businessId, position: position++ } })),
  )
  return { rows, imported: valid.length, admin: await academyAdminList(ctx) }
}
