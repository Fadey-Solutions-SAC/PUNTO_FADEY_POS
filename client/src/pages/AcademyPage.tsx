import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { Link, useSearchParams } from "react-router-dom"
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  ClipboardPaste,
  Eye,
  EyeOff,
  GraduationCap,
  Link2,
  ListVideo,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  SkipForward,
  Sparkles,
  Trash2,
  X,
} from "lucide-react"
import {
  createAcademyVideo,
  deleteAcademyVideo,
  getAcademy,
  getAcademyAdmin,
  importAcademyVideos,
  reorderAcademyVideos,
  saveAcademyProgress,
  setAcademyVideoActive,
  updateAcademyVideo,
  type AcademyAdminData,
  type AcademyAdminVideo,
  type AcademyData,
  type AcademyImportRow,
  type AcademyVideo,
  type AcademyVideoForm,
} from "../api"

const WELCOME_KEY = "pf-academy-welcome-hidden"

function errorText(err: unknown, fallback = "Error") {
  return err instanceof Error ? err.message : fallback
}

/** Igual que en el servidor (lib/academy.ts): código de 11 caracteres de cualquier enlace de YouTube. */
function youtubeIdOf(input: string): string | null {
  const value = input.trim()
  const ID = /^[A-Za-z0-9_-]{11}$/
  if (!value) return null
  if (ID.test(value)) return value
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`)
    const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, "")
    let candidate: string | null = null
    if (host === "youtu.be") candidate = url.pathname.split("/")[1] ?? null
    else if (host === "youtube.com" || host === "youtube-nocookie.com") {
      candidate = url.pathname === "/watch" ? url.searchParams.get("v") : (url.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?#]+)/)?.[1] ?? null)
    }
    return candidate && ID.test(candidate) ? candidate : null
  } catch {
    return null
  }
}

function thumb(youtubeId: string) {
  return `https://i.ytimg.com/vi/${youtubeId}/mqdefault.jpg`
}

function readWelcomeHidden() {
  try {
    return localStorage.getItem(WELCOME_KEY) === "1"
  } catch {
    return false
  }
}

function ProgressBar({ percent, className = "" }: { percent: number; className?: string }) {
  return (
    <div className={`h-2.5 overflow-hidden rounded-full bg-white/20 ${className}`} role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-gradient-to-r from-emerald-300 to-teal-200 transition-[width] duration-500" style={{ width: `${percent}%` }} />
    </div>
  )
}

/**
 * Reproductor de YouTube dentro del sistema (youtube-nocookie). Escucha al reproductor
 * por postMessage para saber cuándo terminó el video, sin cargar scripts externos.
 */
function Player({ video, replayKey, onEnded }: { video: AcademyVideo; replayKey: number; onEnded: () => void }) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const endedRef = useRef(onEnded)
  endedRef.current = onEnded

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!/^https:\/\/(www\.)?youtube(-nocookie)?\.com$/.test(event.origin)) return
      if (event.source !== frameRef.current?.contentWindow) return
      let data: { event?: string; info?: unknown } | null = null
      try {
        data = typeof event.data === "string" ? JSON.parse(event.data) : event.data
      } catch {
        return
      }
      if (!data) return
      const ended =
        (data.event === "onStateChange" && data.info === 0) ||
        (data.event === "infoDelivery" && typeof data.info === "object" && data.info !== null && (data.info as { playerState?: number }).playerState === 0)
      if (ended) endedRef.current()
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [])

  function listen() {
    const target = frameRef.current?.contentWindow
    if (!target) return
    target.postMessage(JSON.stringify({ event: "listening", id: video.id, channel: "widget" }), "*")
    target.postMessage(JSON.stringify({ event: "command", func: "addEventListener", args: ["onStateChange"], id: video.id, channel: "widget" }), "*")
  }

  const origin = typeof window !== "undefined" ? window.location.origin : ""
  const src = `https://www.youtube-nocookie.com/embed/${video.youtubeId}?autoplay=1&rel=0&modestbranding=1&playsinline=1&enablejsapi=1&origin=${encodeURIComponent(origin)}`
  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black">
      <iframe
        key={`${video.id}-${replayKey}`}
        ref={frameRef}
        src={src}
        title={video.title}
        className="absolute inset-0 size-full"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        referrerPolicy="strict-origin-when-cross-origin"
        allowFullScreen
        onLoad={listen}
      />
    </div>
  )
}

function VideoCard({ video, active, onOpen }: { video: AcademyVideo; active: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`group flex h-full flex-col overflow-hidden rounded-2xl border bg-white text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pf-accent)] ${
        active ? "border-[var(--pf-accent)] ring-2 ring-[var(--pf-accent)]/30" : "border-slate-200"
      }`}
    >
      <div className="relative aspect-video w-full overflow-hidden bg-slate-100">
        <img src={thumb(video.youtubeId)} alt="" loading="lazy" className="size-full object-cover transition duration-300 group-hover:scale-105" />
        <span className="absolute inset-0 grid place-items-center bg-black/10 transition group-hover:bg-black/25">
          <span className="grid size-11 place-items-center rounded-full bg-white/90 text-[var(--pf-navy)] shadow-lg transition group-hover:scale-110">
            {video.completed ? <RotateCcw size={18} /> : <Play size={18} className="translate-x-0.5" fill="currentColor" />}
          </span>
        </span>
        <span className="absolute left-2 top-2 grid min-w-8 place-items-center rounded-lg bg-[var(--pf-navy)] px-2 py-1 text-xs font-bold text-white shadow">
          {video.number}
        </span>
        {video.completed ? (
          <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-emerald-500 px-2 py-0.5 text-[11px] font-semibold text-white shadow">
            <CheckCircle2 size={12} /> Completado
          </span>
        ) : video.watched ? (
          <span className="absolute right-2 top-2 rounded-full bg-amber-400 px-2 py-0.5 text-[11px] font-semibold text-amber-950 shadow">Visto</span>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-3.5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--pf-accent)]">{video.category}</p>
        <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-[var(--pf-navy)]">{video.title}</h3>
        {video.description ? <p className="line-clamp-3 text-xs leading-relaxed text-slate-500">{video.description}</p> : null}
        <span className="mt-auto inline-flex items-center gap-1 pt-2 text-xs font-semibold text-[var(--pf-accent)]">
          {video.completed ? "Volver a ver" : video.watched ? "Seguir viendo" : "Ver video"}
          <ChevronRight size={14} />
        </span>
      </div>
    </button>
  )
}

/** Capacitación → FADEY Academia: videos tutoriales con avance por usuario. */
export function AcademyPage() {
  const [data, setData] = useState<AcademyData | null>(null)
  const [error, setError] = useState("")
  const [query, setQuery] = useState("")
  const [category, setCategory] = useState("")
  const [onlyPending, setOnlyPending] = useState(false)
  const [replayKey, setReplayKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [justFinished, setJustFinished] = useState(false)
  const [welcomeHidden, setWelcomeHidden] = useState(readWelcomeHidden)
  const [params, setParams] = useSearchParams()
  const playerRef = useRef<HTMLDivElement>(null)
  const selectedId = params.get("v") ?? ""
  const [scrollTick, setScrollTick] = useState(0)

  // Al abrir un video, sube hasta el reproductor. Si la página se redibuja y corta el
  // desplazamiento suave (pasa en celulares), lo corrige al instante.
  useEffect(() => {
    if (!scrollTick) return
    const frame = window.requestAnimationFrame(() => playerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }))
    const check = window.setTimeout(() => {
      const top = playerRef.current?.getBoundingClientRect().top
      if (top !== undefined && (top < 0 || top > 160)) playerRef.current?.scrollIntoView({ behavior: "auto", block: "start" })
    }, 700)
    return () => {
      window.cancelAnimationFrame(frame)
      window.clearTimeout(check)
    }
  }, [scrollTick])

  useEffect(() => {
    getAcademy()
      .then(setData)
      .catch((err: unknown) => setError(errorText(err, "No se pudo cargar la Academia")))
  }, [])

  const videos = useMemo(() => data?.videos ?? [], [data])
  const selected = videos.find((item) => item.id === selectedId) ?? null
  const categories = useMemo(() => [...new Set(videos.map((item) => item.category))], [videos])
  const nextVideo = videos.find((item) => item.id === data?.nextId) ?? null
  const afterSelected = selected ? (videos.find((item) => item.number > selected.number && !item.completed) ?? videos.find((item) => item.number > selected.number) ?? null) : null

  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase("es")
    return videos.filter((item) => {
      if (category && item.category !== category) return false
      if (onlyPending && item.completed) return false
      if (!term) return true
      return `${item.number} ${item.title} ${item.description} ${item.category}`.toLocaleLowerCase("es").includes(term)
    })
  }, [videos, query, category, onlyPending])

  const groups = useMemo(() => {
    const map = new Map<string, AcademyVideo[]>()
    for (const item of filtered) map.set(item.category, [...(map.get(item.category) ?? []), item])
    return [...map.entries()]
  }, [filtered])

  const open = useCallback(
    (video: AcademyVideo) => {
      setJustFinished(false)
      setReplayKey((value) => value + 1)
      setParams({ v: video.id }, { replace: false })
      setScrollTick((value) => value + 1)
      saveAcademyProgress(video.id, "watch")
        .then(setData)
        .catch(() => undefined)
    },
    [setParams],
  )

  function close() {
    setJustFinished(false)
    setParams({}, { replace: false })
  }

  async function setCompleted(video: AcademyVideo, completed: boolean) {
    setBusy(true)
    setError("")
    try {
      setData(await saveAcademyProgress(video.id, completed ? "complete" : "uncomplete"))
      if (completed) setJustFinished(true)
    } catch (err) {
      setError(errorText(err, "No se pudo guardar el avance"))
    } finally {
      setBusy(false)
    }
  }

  const onEnded = useCallback(() => {
    if (!selected) return
    setJustFinished(true)
    if (!selected.completed) {
      saveAcademyProgress(selected.id, "complete")
        .then(setData)
        .catch(() => undefined)
    }
  }, [selected])

  function hideWelcome() {
    setWelcomeHidden(true)
    try {
      localStorage.setItem(WELCOME_KEY, "1")
    } catch {
      /* noop */
    }
  }

  if (!data && !error) {
    return (
      <div className="space-y-4">
        <div className="h-40 animate-pulse rounded-2xl bg-slate-200/60" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="h-60 animate-pulse rounded-2xl bg-slate-200/60" />
          ))}
        </div>
      </div>
    )
  }

  const progress = data?.progress ?? { done: 0, total: 0, percent: 0 }
  const allDone = progress.total > 0 && progress.done === progress.total
  const firstName = (data?.userName ?? "").split(" ")[0]

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      {/* Encabezado */}
      <section className="relative overflow-clip rounded-2xl bg-gradient-to-br from-[var(--pf-navy)] via-[#0f3b5f] to-[var(--pf-accent)] p-5 text-white shadow-sm sm:p-6">
        <GraduationCap aria-hidden size={180} strokeWidth={1} className="pointer-events-none absolute -right-8 -top-8 text-white/10" />
        <div className="relative flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl">
            <p className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.14em]">
              <GraduationCap size={14} /> Capacitación
            </p>
            <h2 className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl">FADEY Academia</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-white/85">
              Aprende a usar Punto FADEY paso a paso con videos cortos. Míralos aquí mismo, a tu ritmo, y marca cada uno al terminarlo.
            </p>
          </div>
          <div className="w-full shrink-0 rounded-xl bg-white/10 p-4 ring-1 ring-white/15 backdrop-blur-sm lg:w-80">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-sm font-medium text-white/90">Tu avance</p>
              <p className="text-2xl font-bold">{progress.percent}%</p>
            </div>
            <ProgressBar percent={progress.percent} className="mt-2" />
            <p className="mt-2 text-xs text-white/80">
              {progress.total === 0 ? "Aún no hay videos." : `${progress.done} de ${progress.total} videos completados`}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {progress.total > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    const target = allDone ? videos[0] : nextVideo
                    if (target) open(target)
                  }}
                  className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-xl bg-white px-4 text-sm font-semibold text-[var(--pf-navy)] shadow hover:bg-slate-100"
                >
                  {allDone ? <RotateCcw size={16} /> : <Play size={16} fill="currentColor" />}
                  {allDone ? "Repasar desde el inicio" : progress.done === 0 && !videos.some((item) => item.watched) ? "Empezar a aprender" : "Continuar aprendiendo"}
                </button>
              ) : null}
              {data?.canManage ? (
                <Link
                  to="/academia/administrar"
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-white/15 px-3 text-sm font-semibold text-white ring-1 ring-white/25 hover:bg-white/25"
                  aria-label="Administrar videos"
                  title="Administrar videos"
                >
                  <Settings2 size={16} /> <span className="hidden sm:inline lg:hidden xl:inline">Administrar</span>
                </Link>
              ) : null}
            </div>
          </div>
        </div>
      </section>

      {error ? <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}

      {/* Bienvenida */}
      {!welcomeHidden && progress.total > 0 ? (
        <section className="relative rounded-2xl border border-teal-100 bg-gradient-to-r from-teal-50 to-sky-50 p-4 sm:p-5">
          <button type="button" onClick={hideWelcome} className="absolute right-2 top-2 rounded-lg p-1.5 text-slate-400 hover:bg-white hover:text-slate-600" aria-label="Ocultar bienvenida">
            <X size={16} />
          </button>
          <p className="flex items-center gap-2 pr-8 text-base font-semibold text-[var(--pf-navy)]">
            <Sparkles size={18} className="text-[var(--pf-accent)]" />
            {firstName ? `¡Bienvenido a la Academia, ${firstName}!` : "¡Bienvenido a la Academia!"}
          </p>
          <ol className="mt-3 grid gap-2 text-sm text-slate-600 sm:grid-cols-3">
            {[
              ["Elige un video", "Por número o buscando el tema que necesitas."],
              ["Míralo aquí mismo", "Se reproduce dentro del sistema, sin salir de Punto FADEY."],
              ["Márcalo como completado", "Al terminar se marca solo; tu avance queda guardado en tu usuario."],
            ].map(([title, detail], index) => (
              <li key={title} className="flex gap-2.5 rounded-xl bg-white/70 p-3">
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-[var(--pf-accent)] text-xs font-bold text-white">{index + 1}</span>
                <span>
                  <span className="block font-semibold text-[var(--pf-navy)]">{title}</span>
                  <span className="text-xs leading-relaxed">{detail}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {/* Reproductor */}
      {selected ? (
        <section ref={playerRef} className="scroll-mt-4 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <Player video={selected} replayKey={replayKey} onEnded={onEnded} />
            <div className="flex min-w-0 flex-col gap-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--pf-accent)]">
                    Video {selected.number} de {videos.length} · {selected.category}
                  </p>
                  <h3 className="mt-1 text-lg font-semibold leading-snug text-[var(--pf-navy)]">{selected.title}</h3>
                </div>
                <button type="button" onClick={close} className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600" aria-label="Cerrar video">
                  <X size={18} />
                </button>
              </div>
              {selected.description ? <p className="whitespace-pre-line text-sm leading-relaxed text-slate-600">{selected.description}</p> : null}

              {justFinished || selected.completed ? (
                <p className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-700">
                  <CheckCircle2 size={16} /> {justFinished ? "¡Bien hecho! Video completado." : "Ya completaste este video."}
                </p>
              ) : null}

              <div className="mt-auto grid gap-2">
                {selected.completed ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setCompleted(selected, false)}
                    className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-60"
                  >
                    Desmarcar completado
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setCompleted(selected, true)}
                    className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-3 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                  >
                    <CheckCircle2 size={16} /> Marcar como completado
                  </button>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setJustFinished(false)
                      setReplayKey((value) => value + 1)
                    }}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <RotateCcw size={15} /> Volver a ver
                  </button>
                  <button
                    type="button"
                    disabled={!afterSelected}
                    onClick={() => afterSelected && open(afterSelected)}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[var(--pf-button)] px-3 text-sm font-semibold text-[var(--pf-button-ink)] hover:opacity-90 disabled:opacity-40"
                  >
                    Siguiente <SkipForward size={15} />
                  </button>
                </div>
                {afterSelected ? (
                  <p className="truncate text-xs text-slate-500">
                    Sigue: {afterSelected.number}. {afterSelected.title}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* Sin videos */}
      {progress.total === 0 ? (
        <section className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
          <ListVideo size={40} className="mx-auto text-slate-300" />
          <p className="mt-3 text-base font-semibold text-[var(--pf-navy)]">Todavía no hay videos en la Academia</p>
          {data?.canManage ? (
            <>
              <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
                Carga los videos tutoriales de YouTube desde el panel de administración: puedes agregarlos uno por uno o pegar la lista completa.
              </p>
              <Link
                to="/academia/administrar"
                className="mt-4 inline-flex h-10 items-center gap-2 rounded-xl bg-[var(--pf-button)] px-4 text-sm font-semibold text-[var(--pf-button-ink)] hover:opacity-90"
              >
                <Plus size={16} /> Cargar videos
              </Link>
            </>
          ) : (
            <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">Pronto se cargarán los videos tutoriales. Vuelve más tarde.</p>
          )}
        </section>
      ) : (
        <>
          {/* Buscador y filtros */}
          <section className="space-y-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <label className="relative min-w-0 flex-1">
                <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Buscar un tema: venta, caja, stock…"
                  className="h-11 w-full rounded-xl border border-slate-200 pl-9 pr-9 text-sm shadow-sm"
                  aria-label="Buscar videos"
                />
                {query ? (
                  <button type="button" onClick={() => setQuery("")} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-600" aria-label="Borrar búsqueda">
                    <X size={14} />
                  </button>
                ) : null}
              </label>
              <label className="inline-flex h-11 shrink-0 cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-600 shadow-sm">
                <input type="checkbox" checked={onlyPending} onChange={(event) => setOnlyPending(event.target.checked)} className="size-4 accent-[var(--pf-accent)]" />
                Solo pendientes
              </label>
            </div>
            {categories.length > 1 ? (
              <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
                {["", ...categories].map((item) => {
                  const list = item ? videos.filter((video) => video.category === item) : videos
                  const done = list.filter((video) => video.completed).length
                  const active = category === item
                  return (
                    <button
                      key={item || "todas"}
                      type="button"
                      onClick={() => setCategory(item)}
                      className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                        active ? "bg-[var(--pf-navy)] text-white shadow" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      {item || "Todas"} <span className={active ? "text-white/70" : "text-slate-400"}>{done}/{list.length}</span>
                    </button>
                  )
                })}
              </div>
            ) : null}
          </section>

          {/* Tarjetas por categoría */}
          {groups.length === 0 ? (
            <p className="rounded-2xl border border-slate-200 bg-white px-4 py-10 text-center text-sm text-slate-500">
              {onlyPending && !query ? "¡Completaste todos los videos de esta categoría!" : "No hay videos que coincidan con tu búsqueda."}
            </p>
          ) : (
            groups.map(([name, list]) => {
              const all = videos.filter((item) => item.category === name)
              const done = all.filter((item) => item.completed).length
              return (
                <section key={name} className="space-y-2.5">
                  <div className="flex items-end justify-between gap-2">
                    <h2 className="text-base font-semibold text-[var(--pf-navy)]">{name}</h2>
                    <p className="text-xs text-slate-500">
                      {done} de {all.length} completados
                    </p>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {list.map((video) => (
                      <VideoCard key={video.id} video={video} active={video.id === selectedId} onOpen={() => open(video)} />
                    ))}
                  </div>
                </section>
              )
            })
          )}
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Administración (solo el administrador maestro, modo configuración)
// ---------------------------------------------------------------------------

const EMPTY_FORM: AcademyVideoForm = { url: "", title: "", description: "", category: "", isActive: true }

function VideoEditor({
  initial,
  editing,
  categories,
  focusUrl,
  onCancel,
  onSaved,
}: {
  initial: AcademyVideoForm
  editing: AcademyAdminVideo | null
  categories: string[]
  focusUrl: boolean
  onCancel: () => void
  onSaved: (data: AcademyAdminData, message: string) => void
}) {
  const [form, setForm] = useState(initial)
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const [preview, setPreview] = useState(false)
  const urlRef = useRef<HTMLInputElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const youtubeId = youtubeIdOf(form.url)

  useEffect(() => {
    if (focusUrl) urlRef.current?.select()
    else if (editing) titleRef.current?.focus()
    else urlRef.current?.focus()
  }, [focusUrl, editing])

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError("")
    setSaving(true)
    try {
      const data = editing ? await updateAcademyVideo(editing.id, form) : await createAcademyVideo(form)
      onSaved(data, editing ? `Video «${form.title.trim()}» actualizado` : `Video «${form.title.trim()}» agregado`)
    } catch (err) {
      setError(errorText(err, "No se pudo guardar"))
    } finally {
      setSaving(false)
    }
  }

  const field = "h-11 w-full rounded-xl border border-slate-200 px-3 text-sm"
  return (
    <form onSubmit={onSubmit} className="rounded-2xl border border-[var(--pf-accent)]/40 bg-white p-4 shadow-sm sm:p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-[var(--pf-navy)]">{editing ? `Editar video ${editing.number ?? ""}`.trim() : "Agregar video"}</h3>
        <button type="button" onClick={onCancel} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Cerrar">
          <X size={18} />
        </button>
      </div>
      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-slate-600">Enlace de YouTube</span>
            <input
              ref={urlRef}
              value={form.url}
              onChange={(event) => setForm({ ...form, url: event.target.value })}
              placeholder="https://youtu.be/… o https://www.youtube.com/watch?v=…"
              className={field}
              inputMode="url"
              required
            />
            <span className={`mt-1 block text-xs ${form.url && !youtubeId ? "text-red-600" : "text-slate-500"}`}>
              {form.url && !youtubeId ? "Ese enlace no es de un video de YouTube." : "En YouTube: Compartir → Copiar enlace. También sirve el enlace de un Short."}
            </span>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-slate-600">Título</span>
            <input ref={titleRef} value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} maxLength={120} className={field} required />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-slate-600">Categoría</span>
            <input
              value={form.category}
              onChange={(event) => setForm({ ...form, category: event.target.value })}
              list="academy-categories"
              maxLength={40}
              placeholder="Por ejemplo, el tema del video"
              className={field}
            />
            <datalist id="academy-categories">
              {categories.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
            <span className="mt-1 block text-xs text-slate-500">Los videos de la misma categoría se muestran juntos. Si la dejas vacía queda en «General».</span>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-slate-600">Descripción</span>
            <textarea
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
              maxLength={600}
              rows={3}
              placeholder="Qué aprenderá el usuario con este video"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={form.isActive} onChange={(event) => setForm({ ...form, isActive: event.target.checked })} className="size-4 accent-[var(--pf-accent)]" />
            Visible para los usuarios
          </label>
        </div>
        <div className="space-y-2">
          <span className="block text-xs font-semibold text-slate-600">Vista previa</span>
          {youtubeId ? (
            preview ? (
              <div className="relative aspect-video overflow-hidden rounded-xl bg-black">
                <iframe
                  src={`https://www.youtube-nocookie.com/embed/${youtubeId}?rel=0&modestbranding=1&playsinline=1`}
                  title="Vista previa"
                  className="absolute inset-0 size-full"
                  allow="autoplay; encrypted-media; picture-in-picture"
                  allowFullScreen
                />
              </div>
            ) : (
              <button type="button" onClick={() => setPreview(true)} className="group relative block aspect-video w-full overflow-hidden rounded-xl bg-slate-100">
                <img src={thumb(youtubeId)} alt="" className="size-full object-cover" />
                <span className="absolute inset-0 grid place-items-center bg-black/20 text-xs font-semibold text-white group-hover:bg-black/35">
                  <span className="inline-flex items-center gap-1 rounded-full bg-black/60 px-3 py-1.5">
                    <Play size={13} fill="currentColor" /> Probar aquí
                  </span>
                </span>
              </button>
            )
          ) : (
            <div className="grid aspect-video place-items-center rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 text-center text-xs text-slate-400">
              Pega el enlace para ver la miniatura
            </div>
          )}
        </div>
      </div>
      {error ? <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" onClick={onCancel} className="h-10 rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-600 hover:bg-slate-50">
          Cancelar
        </button>
        <button
          type="submit"
          disabled={saving || !youtubeId || !form.title.trim()}
          className="h-10 rounded-xl bg-[var(--pf-button)] px-5 text-sm font-semibold text-[var(--pf-button-ink)] hover:opacity-90 disabled:opacity-50"
        >
          {saving ? "Guardando…" : editing ? "Guardar cambios" : "Agregar video"}
        </button>
      </div>
    </form>
  )
}

function ImportPanel({ onCancel, onDone }: { onCancel: () => void; onDone: (data: AcademyAdminData, message: string) => void }) {
  const [text, setText] = useState("")
  const [rows, setRows] = useState<AcademyImportRow[] | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const valid = rows?.filter((row) => !row.error).length ?? 0

  async function check() {
    setError("")
    setBusy(true)
    try {
      setRows((await importAcademyVideos(text, true)).rows)
    } catch (err) {
      setRows(null)
      setError(errorText(err, "No se pudo revisar la lista"))
    } finally {
      setBusy(false)
    }
  }

  async function load() {
    setError("")
    setBusy(true)
    try {
      const result = await importAcademyVideos(text, false)
      if (result.admin) onDone(result.admin, `${result.imported} video(s) cargados`)
    } catch (err) {
      setError(errorText(err, "No se pudo cargar la lista"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="rounded-2xl border border-[var(--pf-accent)]/40 bg-white p-4 shadow-sm sm:p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-[var(--pf-navy)]">Pegar lista de videos</h3>
        <button type="button" onClick={onCancel} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Cerrar">
          <X size={18} />
        </button>
      </div>
      <p className="text-sm text-slate-600">
        Una línea por video, en este orden: <b>Título | enlace | categoría | descripción</b>. La categoría y la descripción son opcionales. También puedes copiar las columnas desde Excel.
      </p>
      <textarea
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setRows(null)
        }}
        rows={8}
        placeholder={"Título del video 1 | https://youtu.be/… | Categoría | Descripción\nTítulo del video 2 | https://www.youtube.com/watch?v=… | Categoría"}
        className="mt-3 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs leading-relaxed"
      />
      {error ? <p className="mt-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
      {rows ? (
        <div className="mt-3 overflow-hidden rounded-xl border border-slate-200">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50">
              <tr>
                <th className="px-3 py-2">Línea</th>
                <th className="px-3 py-2">Video</th>
                <th className="px-3 py-2">Categoría</th>
                <th className="px-3 py-2">Estado</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.line}>
                  <td className="px-3 py-2 text-slate-500">{row.line}</td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      {row.youtubeId ? <img src={thumb(row.youtubeId)} alt="" className="h-9 w-16 shrink-0 rounded object-cover" /> : null}
                      <span className="min-w-0 truncate font-medium">{row.title || "(sin título)"}</span>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-slate-600">{row.category}</td>
                  <td className="px-3 py-2">
                    {row.error ? (
                      <span className="text-xs text-red-600">{row.error}</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                        <CheckCircle2 size={13} /> Lista
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" onClick={onCancel} className="h-10 rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-600 hover:bg-slate-50">
          Cancelar
        </button>
        {rows && valid > 0 ? (
          <button type="button" disabled={busy} onClick={load} className="h-10 rounded-xl bg-[var(--pf-button)] px-5 text-sm font-semibold text-[var(--pf-button-ink)] hover:opacity-90 disabled:opacity-50">
            {busy ? "Cargando…" : `Cargar ${valid} video(s)${rows.length > valid ? ` (se omiten ${rows.length - valid})` : ""}`}
          </button>
        ) : (
          <button type="button" disabled={busy || !text.trim()} onClick={check} className="h-10 rounded-xl bg-[var(--pf-button)] px-5 text-sm font-semibold text-[var(--pf-button-ink)] hover:opacity-90 disabled:opacity-50">
            {busy ? "Revisando…" : "Revisar lista"}
          </button>
        )}
      </div>
    </section>
  )
}

/** Capacitación → FADEY Academia → Administrar: agregar, editar, ordenar, activar o desactivar y cambiar enlaces. */
export function AcademyAdminPage() {
  const [data, setData] = useState<AcademyAdminData | null>(null)
  const [error, setError] = useState("")
  const [message, setMessage] = useState("")
  const [panel, setPanel] = useState<{ kind: "new" } | { kind: "edit"; video: AcademyAdminVideo; focusUrl: boolean } | { kind: "import" } | null>(null)
  const [busyId, setBusyId] = useState("")
  const topRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    getAcademyAdmin()
      .then(setData)
      .catch((err: unknown) => setError(errorText(err, "No se pudo cargar")))
  }, [])

  function show(next: typeof panel) {
    setMessage("")
    setError("")
    setPanel(next)
    window.setTimeout(() => topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 30)
  }

  function done(next: AcademyAdminData, text: string) {
    setData(next)
    setPanel(null)
    setMessage(text)
  }

  async function run(id: string, action: () => Promise<AcademyAdminData>, text: string) {
    setBusyId(id)
    setError("")
    setMessage("")
    try {
      setData(await action())
      setMessage(text)
    } catch (err) {
      setError(errorText(err, "No se pudo guardar"))
    } finally {
      setBusyId("")
    }
  }

  function move(index: number, delta: number) {
    if (!data) return
    const ids = data.videos.map((item) => item.id)
    const target = index + delta
    if (target < 0 || target >= ids.length) return
    ;[ids[index], ids[target]] = [ids[target], ids[index]]
    void run(data.videos[index].id, () => reorderAcademyVideos(ids), "Orden guardado")
  }

  const videos = data?.videos ?? []
  const active = videos.filter((item) => item.isActive).length

  return (
    <div className="mx-auto max-w-5xl space-y-4" ref={topRef}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <Link to="/academia" className="inline-flex items-center gap-1 text-sm font-medium text-[var(--pf-accent)] hover:underline">
            <ArrowLeft size={15} /> Volver a la Academia
          </Link>
          <p className="mt-1 text-sm text-slate-500">
            {data ? `${videos.length} video(s) · ${active} visibles para los usuarios. ` : ""}
            Los cambios se ven al momento en la Academia de todos los usuarios.
          </p>
        </div>
        <div className={`flex-wrap gap-2 sm:shrink-0 sm:flex-nowrap ${data ? "flex" : "hidden"}`}>
          <button
            type="button"
            onClick={() => show({ kind: "import" })}
            className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50 sm:flex-none"
          >
            <ClipboardPaste size={16} /> Pegar lista
          </button>
          <button
            type="button"
            onClick={() => show({ kind: "new" })}
            className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--pf-button)] px-4 text-sm font-semibold text-[var(--pf-button-ink)] shadow-sm hover:opacity-90 sm:flex-none"
          >
            <Plus size={16} /> Agregar video
          </button>
        </div>
      </div>

      {error ? <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
      {message ? <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{message}</p> : null}

      {panel?.kind === "new" ? (
        <VideoEditor key="new" initial={EMPTY_FORM} editing={null} categories={data?.categories ?? []} focusUrl={false} onCancel={() => setPanel(null)} onSaved={done} />
      ) : null}
      {panel?.kind === "edit" ? (
        <VideoEditor
          key={`${panel.video.id}-${panel.focusUrl}`}
          initial={{ url: panel.video.url, title: panel.video.title, description: panel.video.description, category: panel.video.category, isActive: panel.video.isActive }}
          editing={panel.video}
          categories={data?.categories ?? []}
          focusUrl={panel.focusUrl}
          onCancel={() => setPanel(null)}
          onSaved={done}
        />
      ) : null}
      {panel?.kind === "import" ? <ImportPanel onCancel={() => setPanel(null)} onDone={done} /> : null}

      {!data && !error ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="h-20 animate-pulse rounded-2xl bg-slate-200/60" />
          ))}
        </div>
      ) : videos.length === 0 ? (
        <section className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
          <ListVideo size={36} className="mx-auto text-slate-300" />
          <p className="mt-2 font-semibold text-[var(--pf-navy)]">Aún no hay videos</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
            Usa «Agregar video» para cargarlos uno por uno, o «Pegar lista» para cargar los 20 de una vez (Título | enlace | categoría | descripción).
          </p>
        </section>
      ) : (
        <ul className="space-y-2">
          {videos.map((video, index) => (
            <li
              key={video.id}
              className={`flex flex-col gap-3 rounded-2xl border bg-white p-3 shadow-sm lg:flex-row lg:items-center ${video.isActive ? "border-slate-200" : "border-dashed border-slate-300 bg-slate-50"}`}
            >
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <span
                  className={`grid size-9 shrink-0 place-items-center rounded-lg text-sm font-bold ${video.isActive ? "bg-[var(--pf-navy)] text-white" : "bg-slate-200 text-slate-500"}`}
                  title={video.isActive ? `Número ${video.number}` : "Oculto"}
                >
                  {video.isActive ? video.number : <EyeOff size={15} />}
                </span>
                <img src={thumb(video.youtubeId)} alt="" loading="lazy" className={`h-12 w-20 shrink-0 rounded-lg object-cover ${video.isActive ? "" : "opacity-50 grayscale"}`} />
                <div className="min-w-0">
                  <p className={`truncate text-sm font-semibold ${video.isActive ? "text-[var(--pf-navy)]" : "text-slate-500"}`}>{video.title}</p>
                  <p className="truncate text-xs text-slate-500">
                    {video.category} · {video.completedBy === 1 ? "1 usuario lo completó" : `${video.completedBy} usuarios lo completaron`}
                    {video.isActive ? "" : " · Oculto"}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 lg:shrink-0">
                <button type="button" disabled={index === 0 || Boolean(busyId)} onClick={() => move(index, -1)} className="grid size-9 place-items-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-30" aria-label="Subir" title="Subir">
                  <ArrowUp size={15} />
                </button>
                <button type="button" disabled={index === videos.length - 1 || Boolean(busyId)} onClick={() => move(index, 1)} className="grid size-9 place-items-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-30" aria-label="Bajar" title="Bajar">
                  <ArrowDown size={15} />
                </button>
                <button
                  type="button"
                  disabled={Boolean(busyId)}
                  onClick={() => run(video.id, () => setAcademyVideoActive(video.id, !video.isActive), video.isActive ? `«${video.title}» quedó oculto` : `«${video.title}» ya está visible`)}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold disabled:opacity-50 ${
                    video.isActive ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100" : "bg-slate-100 text-slate-600 ring-1 ring-slate-200 hover:bg-slate-200"
                  }`}
                  title={video.isActive ? "Ocultar a los usuarios" : "Mostrar a los usuarios"}
                >
                  {video.isActive ? <Eye size={14} /> : <EyeOff size={14} />}
                  {video.isActive ? "Activo" : "Inactivo"}
                </button>
                <button type="button" onClick={() => show({ kind: "edit", video, focusUrl: false })} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                  <Pencil size={14} /> Editar
                </button>
                <button type="button" onClick={() => show({ kind: "edit", video, focusUrl: true })} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50" title="Reemplazar el enlace de YouTube">
                  <Link2 size={14} /> Enlace
                </button>
                <button
                  type="button"
                  disabled={Boolean(busyId)}
                  onClick={() => {
                    if (!window.confirm(`¿Eliminar «${video.title}»? También se borra el avance de los usuarios en este video. Si solo quieres ocultarlo, usa «Activo».`)) return
                    void run(video.id, () => deleteAcademyVideo(video.id), `«${video.title}» eliminado`)
                  }}
                  className="grid size-9 place-items-center rounded-lg border border-red-100 text-red-600 hover:bg-red-50 disabled:opacity-50"
                  aria-label="Eliminar"
                  title="Eliminar"
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
