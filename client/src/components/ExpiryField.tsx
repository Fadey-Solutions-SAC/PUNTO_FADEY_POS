import { useEffect, useState } from "react"
import { getExpiryGroups, type ExpiryProduct } from "../api"

/** Fechas que ya hay en stock de cada producto (almacén actual), para comparar al recibir mercadería. */
export function useExpiryInfo() {
  const [info, setInfo] = useState<Map<string, ExpiryProduct>>(new Map())
  useEffect(() => {
    getExpiryGroups()
      .then((data) => setInfo(new Map(data.products.map((item) => [item.productId, item]))))
      .catch(() => setInfo(new Map()))
  }, [])
  return info
}

function label(iso: string) {
  const [y, m, d] = iso.split("-")
  return `${d}/${m}/${y}`
}

function daysUntil(iso: string) {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  return Math.round((new Date(`${iso}T00:00:00`).getTime() - today.getTime()) / 86_400_000)
}

/** Avisos de una fecha nueva frente a lo que ya hay. */
export function expiryHints(value: string, item?: ExpiryProduct) {
  const dates = (item?.lots ?? []).map((lot) => lot.expiresAt).filter(Boolean).sort()
  const hints: { tone: "warn" | "info"; text: string }[] = []
  if (!value) {
    if (dates.length) hints.push({ tone: "warn", text: "Este producto maneja fechas: pon la de esta compra." })
    return hints
  }
  const days = daysUntil(value)
  if (days < 0) hints.push({ tone: "warn", text: "Esta fecha ya pasó." })
  else if (days <= 15) hints.push({ tone: "warn", text: `Vence en ${days} día${days === 1 ? "" : "s"}.` })
  if (dates.length && value < dates[0] && days >= 0) hints.push({ tone: "info", text: `Vence antes que lo que ya tienes (${label(dates[0])}).` })
  return hints
}

/** Campo de fecha de vencimiento con lo que ya hay en stock y avisos claros. */
export function ExpiryField({
  value,
  onChange,
  item,
  name,
  className = "h-10 rounded-xl border border-amber-300 bg-amber-50/50 px-2 text-sm",
}: {
  value: string
  onChange: (value: string) => void
  item?: ExpiryProduct
  name: string
  className?: string
}) {
  const lots = [...(item?.lots ?? [])].filter((lot) => lot.expiresAt).sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))
  const hints = expiryHints(value, item)
  return (
    <div className="space-y-1">
      <input type="date" aria-label={`Vencimiento de ${name}`} className={className} value={value} onChange={(event) => onChange(event.target.value)} />
      {lots.length ? (
        <p className="text-[11px] leading-tight text-slate-500">
          Ya tienes:{" "}
          {lots
            .slice(0, 2)
            .map((lot) => `${Number(lot.quantity)} ${item?.unit ?? ""} · ${label(lot.expiresAt)}`)
            .join(" | ")}
          {lots.length > 2 ? ` | +${lots.length - 2} más` : ""}
        </p>
      ) : null}
      {hints.map((hint) => (
        <p key={hint.text} className={`text-[11px] font-semibold leading-tight ${hint.tone === "warn" ? "text-amber-700" : "text-sky-700"}`}>
          {hint.tone === "warn" ? "⚠ " : "ℹ "}
          {hint.text}
        </p>
      ))}
    </div>
  )
}

/** Antes de recibir: productos que manejan fechas y quedaron sin fecha, o fechas ya vencidas. Devuelve el texto a confirmar. */
export function expiryConfirmText(rows: { name: string; value: string; item?: ExpiryProduct }[]) {
  const missing = rows.filter((row) => !row.value && (row.item?.lots ?? []).some((lot) => lot.expiresAt)).map((row) => row.name)
  const past = rows.filter((row) => row.value && daysUntil(row.value) < 0).map((row) => row.name)
  const parts: string[] = []
  if (missing.length) parts.push(`Sin fecha de vencimiento (estos productos suelen tenerla): ${missing.join(", ")}.`)
  if (past.length) parts.push(`Con fecha ya vencida: ${past.join(", ")}.`)
  return parts.length ? `${parts.join("\n")}\n\n¿Recibir igual?` : ""
}
