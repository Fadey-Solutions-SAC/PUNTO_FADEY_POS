import { readPrefs, type PaperWidth } from "./local-assistant"

/** Ancho imprimible real de cada rollo (el cabezal no llega al borde). */
const PRINTABLE_MM: Record<PaperWidth, number> = { 58: 48, 72: 64, 80: 72 }

function escape(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/**
 * «Imprimir en esta PC» (diálogo de Windows) con el mismo ancho que la ticketera: el texto ya viene
 * armado en columnas (32, 42 o 48) y la letra se ajusta para que cada línea quepa en el rollo.
 */
export function printTicketInBrowser(text: string, options: { title?: string; paperWidth?: PaperWidth } = {}) {
  const width = options.paperWidth ?? readPrefs().paperWidth
  const printable = PRINTABLE_MM[width]
  const frame = document.createElement("iframe")
  frame.setAttribute("aria-hidden", "true")
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0"
  document.body.appendChild(frame)
  const doc = frame.contentDocument
  const win = frame.contentWindow
  if (!doc || !win) {
    frame.remove()
    return
  }
  // Monoespaciada: cada carácter mide ~0.6 de la letra; 2.4 mm deja entrar 32/42/48 columnas en 48/64/72 mm.
  doc.open()
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escape(options.title ?? "Ticket")}</title>
<style>
@page{margin:0}
html,body{margin:0;padding:0;background:#fff;color:#000}
body{width:${width}mm;font-family:Consolas,"Courier New",ui-monospace,monospace;font-size:2.4mm;line-height:1.25}
.t{white-space:pre;width:${printable}mm;margin:0 auto;padding:3mm 0 6mm;overflow:hidden}
</style></head><body><div class="t">${escape(text)}</div></body></html>`)
  doc.close()
  window.setTimeout(() => {
    win.focus()
    win.print()
    window.setTimeout(() => frame.remove(), 1000)
  }, 50)
}
