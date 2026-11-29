/**
 * PIX como asesor de operaciones retail de PUNTO FADEY (by FADEY Solutions):
 * - Precios del sistema: nunca se inventan; se deriva al asesor comercial.
 * - Funciones que el sistema NO tiene: se dice con honestidad, se da la alternativa que sí existe
 *   y se deja anotado el pedido para el equipo de FADEY Solutions (queda en «preguntas sin respuesta»).
 * - Objeciones (Excel, cuaderno, sistema lento o que se cae): empatía y cómo lo resuelve Punto Fadey.
 * - Normativa peruana (comprobantes, DNI en boleta, IGV, notas de crédito, guías de remisión).
 * - Retail y centros comerciales: reporte de ventas para el mall, UPT, productos «hueso», cierre X/Z, FAQ.
 * Todo lo que se afirma aquí está verificado contra el sistema; lo fiscal es orientación general.
 */
import type { TenantContext } from "@/lib/types"
import type { Kpi, Link } from "@/lib/pix/data"
import { metrics } from "@/lib/pix/advisor"
import { recordMiss } from "@/lib/pix/proactive"
import { money } from "@/lib/pix/text"

export type RetailReply = { text: string; links: Link[]; kpis?: Kpi[]; source: string }

const NL = String.fromCharCode(10)
const join = (lines: string[]) => lines.join(NL)

/* ───────────── Precio del sistema ───────────── */

export function pricingQuestion(m: string): RetailReply | null {
  const aboutSystem = /(punto fadey|el sistema|este sistema|la licencia|el pos|pix|fadey solutions|el software|la app)/.test(m)
  const asksPrice = /(cuanto cuesta|cuanto vale|cuanto sale|precio|precios|tarifa|plan|planes|mensualidad|suscripcion|cotizacion|cotizar|cuanto cobran|cuanto pago|descuento por)/.test(m)
  const otherCaja = /(otra caja|mas cajas|otro local|otra tienda|otra sucursal|franquicia)/.test(m) && /(cuesta|precio|pago|cobran|plan)/.test(m)
  if (!((aboutSystem && asksPrice) || otherCaja)) return null
  return {
    text: join([
      "**Planes de PUNTO FADEY** 💼",
      "Los planes se arman según tu operación: **cantidad de cajas, locales y almacenes**, y los módulos que uses (facturación electrónica, varias sucursales…). Por eso no te doy una cifra aquí: prefiero que sea exacta.",
      "",
      "- Tu asesor comercial de **FADEY Solutions** te envía una **cotización a medida**.",
      "- Si vas a abrir otra caja o local, dile cuántos y desde cuándo para que lo incluya.",
      "",
      "Dejé anotado tu pedido de cotización para el equipo de **FADEY Solutions** (lo ve el dueño en «preguntas sin respuesta»). ¿Te ayudo con algo más mientras tanto?",
    ]),
    links: [],
    source: "retail_pricing",
  }
}

/* ───────────── Funciones que el sistema no tiene ───────────── */

type Gap = { re: RegExp; title: string; today: string; alt: string[] }

const GAPS: Gap[] = [
  {
    re: /guia(s)? de remision|\bgre\b|guia electronica/,
    title: "Guías de remisión electrónicas",
    today: "Hoy Punto Fadey **no emite guías de remisión** (GRE).",
    alt: ["Los traslados entre almacenes se registran con **Mover a almacén** y quedan en el kardex de ambos.", "La GRE emítela por ahora desde SUNAT (SEE-SOL) o tu proveedor de facturación."],
  },
  {
    re: /dolar(es)?|\busd\b|doble moneda|dos monedas|tipo de cambio/,
    title: "Cobrar en dólares",
    today: "Hoy cada negocio trabaja en **una sola moneda** (la de Configuración → Negocio); no hay cobro en dólares con tipo de cambio dentro de la misma venta.",
    alt: ["Si te pagan en dólares, conviértelo a soles y regístralo como efectivo, o agrega un medio de pago «Dólares» en Configuración → Medios de pago para identificarlo en el cierre."],
  },
  {
    re: /puntos (de|por) (compra|fidelidad|cliente)|acumular puntos|programa de puntos|tarjeta de puntos|canje de puntos/,
    title: "Programa de puntos",
    today: "Hoy Punto Fadey **no tiene programa de puntos** automático.",
    alt: ["Registra a tus clientes frecuentes y pídeme «mejores clientes» para premiarlos.", "Pídeme «ideas para fidelizar clientes» y te doy un plan con tus números."],
  },
  {
    re: /2x1|3x2|2 x 1|3 x 2|cupon(es)?|promocion(es)? programada|descuento programado|promo con fecha|oferta automatica/,
    title: "Promociones automáticas (2x1, 3x2, cupones, fechas)",
    today: "Hoy no hay promociones automáticas (2x1, 3x2, cupones o descuentos con fecha de inicio y fin).",
    alt: ["**Descuento en la venta** en S/ o % al cobrar (con tope por negocio).", "**Presentaciones con precio propio** (ej. «pack x3 a S/ 10») para combos fijos.", "**Precio por mayor** en el producto."],
  },
  {
    re: /numero(s)? de serie|\bimei\b|\bserial(es)?\b|control por serie/,
    title: "Control por número de serie (IMEI)",
    today: "Hoy Punto Fadey **no controla números de serie** por unidad.",
    alt: ["El stock se controla por cantidad, con kardex de cada movimiento. Puedes anotar la serie en la nota de la venta."],
  },
  {
    re: /imprimir etiquetas|etiquetas (de|con) (codigo|precio)|etiquetadora|generar codigo(s)? de barra|crear codigo(s)? de barra/,
    title: "Impresión de etiquetas y códigos propios",
    today: "Hoy el sistema **no imprime etiquetas** ni genera códigos de barras para productos sin código.",
    alt: ["Cada producto tiene su **código interno** y puedes registrar cualquier código de barras (cámara, lector o a mano).", "Los productos sin código se venden buscándolos por nombre en Caja."],
  },
  {
    re: /gaveta|cajon de dinero|cajon monedero|cash drawer/,
    title: "Gaveta de dinero automática",
    today: "La apertura automática de gaveta **no está confirmada** en Punto Fadey: depende de la ticketera y del asistente de impresión.",
    alt: ["La ticketera térmica y el lector de código sí están soportados (Configuración → Impresión y SUNAT, Lector de código)."],
  },
  {
    re: /(enviar|mandar) (el |la )?(comprobante|boleta|factura|ticket) (por|al) (whatsapp|correo|email)|comprobante por (whatsapp|correo)/,
    title: "Envío del comprobante por WhatsApp o correo",
    today: "Hoy el sistema **no envía** los comprobantes por WhatsApp ni correo automáticamente.",
    alt: ["En Facturación puedes descargar el PDF y el XML del comprobante y enviarlo tú."],
  },
  {
    re: /comision(es)?|vendedor comisionista|pagar comision/,
    title: "Comisiones de vendedores",
    today: "Hoy no se calculan comisiones automáticas.",
    alt: ["Sí tienes **ventas por usuario** en Informes y puedes pedirme «¿quién vendió más este mes?» para calcularlas."],
  },
  {
    re: /talla(s)?|tallas y colores|variante(s)?|por color|subcategoria(s)?/,
    title: "Variantes (talla, color) y subcategorías",
    today: "Hoy el catálogo se organiza por **marca** y cada talla o color se registra como un producto aparte; no hay matriz de variantes ni subcategorías.",
    alt: ["Ponle a cada producto un nombre claro (ej. «POLO BÁSICO NEGRO M») y su código de barras.", "Para cargar muchos a la vez usa la **plantilla de productos**."],
  },
  {
    re: /costo promedio|promedio ponderado|costeo promedio/,
    title: "Costo promedio ponderado",
    today: "Hoy, al recibir una compra, el costo del producto pasa a ser **el de esa última compra** (no un promedio ponderado).",
    alt: ["Si compras a distintos precios, revisa el margen después de cada recepción: pídeme «margen bajo»."],
  },
  {
    re: /\berp\b|sap|integracion con|conectar con (otro|mi) sistema|api externa|contabilidad (externa|siscont|concar)/,
    title: "Integraciones con otros sistemas",
    today: "Esa configuración específica **requiere validación técnica** con el equipo de implementación de FADEY Solutions.",
    alt: ["Mientras tanto puedes exportar informes a Excel o CSV desde Informes."],
  },
]

export async function gapQuestion(ctx: TenantContext, m: string, original: string): Promise<RetailReply | null> {
  // Solo si pregunta si existe / cómo se hace (no si menciona la palabra en un dato).
  if (!/(tiene|tienen|hay|se puede|puedo|puede|como|soporta|maneja|permite|acepta|existe|funciona|hace|emite|imprime|controla|calcula|genera|envia|cobra|abre|usa|trabaja con|sirve para)/.test(m)) return null
  const gap = GAPS.find((g) => g.re.test(m))
  if (!gap) return null
  await recordMiss(ctx, `[PEDIDO DE FUNCIÓN] ${original}`).catch(() => undefined)
  return {
    text: join([
      `**${gap.title}**`,
      gap.today,
      "",
      "**Lo que sí puedes hacer hoy:**",
      ...gap.alt.map((a) => `- ${a}`),
      "",
      "Dejé anotado tu pedido para el equipo de **FADEY Solutions** (lo ve el dueño en «preguntas sin respuesta»). ¿Te ayudo con la alternativa ahora?",
    ]),
    links: [],
    source: "retail_gap",
  }
}

/* ───────────── Objeciones ───────────── */

export function objection(m: string): RetailReply | null {
  const excel = /(uso|usamos|llevo|llevamos|tengo|anoto|anotamos) (todo )?(en )?(excel|un cuaderno|cuaderno|libreta|papel|hojas)|en excel me va bien|prefiero (el )?(excel|cuaderno)/.test(m)
  const slow = /(mi|el|nuestro) (otro )?sistema (es lento|se cae|se cuelga|falla)|se cae en (hora|horas) punta|hay colas|mucha cola|se demora en cobrar|cobrar es lento/.test(m)
  const why = /por que (usar|usaria|deberia usar) (punto fadey|este sistema|el sistema)|ventajas de punto fadey|que gano con (punto fadey|el sistema)|vale la pena (punto fadey|el sistema)/.test(m)
  if (!excel && !slow && !why) return null
  const lines: string[] = []
  if (excel) lines.push("Te entiendo: el Excel o el cuaderno funcionan… hasta que un día no cuadra la caja o descubres que se acabó el producto que más vendes. 📒", "")
  else if (slow) lines.push("Ese es el peor momento para que falle el sistema: hora punta, cola larga y clientes que se van al local de al lado. 😓", "")
  else lines.push("Buena pregunta. Esto es lo que cambia en el día a día:", "")
  lines.push(
    "**Cómo lo resuelve PUNTO FADEY:**",
    "- **Cobro en segundos:** escaneas con lector o cámara, eliges Yape/tarjeta/efectivo (o mezclas) y sale el comprobante.",
    "- **Stock en tiempo real:** cada venta descuenta al instante y te aviso antes de que se acabe lo que más rota.",
    "- **Sin internet sigue vendiendo:** las ventas se guardan en el equipo y se envían solas al volver la conexión.",
    "- **Caja que cuadra:** arqueo por billetes y por medio de pago, con la diferencia exacta.",
    "- **Números claros:** ventas por hora, por producto y por vendedor, margen y ticket promedio, sin fórmulas.",
    "",
    excel ? "¿Quieres que te ayude a pasar tus productos del Excel con la plantilla?" : "¿Quieres que revisemos juntos cómo te fue esta semana?",
  )
  return { text: join(lines), links: [], source: "retail_objection" }
}

/* ───────────── Normativa peruana ───────────── */

export function fiscal(m: string): RetailReply | null {
  // «¿Cómo saco boleta con DNI?» es una pregunta de uso del sistema: la responde la guía de Caja.
  if (/^(?:y )?como /.test(m)) return null
  const boletaMin = /(desde|a partir de) (que|cuanto) (monto )?(es obligatorio|debo|tengo que) (dar|emitir|entregar)|(es obligatorio|obligacion de) (dar|emitir|entregar) (boleta|comprobante)|cuando (debo|tengo que) (dar|emitir|entregar) (boleta|comprobante)|boleta (desde|por) 5 soles|montos menores a 5/.test(m)
  const dni = /(boleta|comprobante).*(con|sin|pedir|piden) dni|dni (en|para) (la )?boleta|700 soles|desde cuanto (se pide|piden|pido) (el )?dni|boleta sin dni/.test(m)
  const igv = /(cuanto es|que es|cual es|como se calcula|porcentaje del?) (el )?igv|igv (de|del) 18|\b18 ?%/.test(m)
  const nc = /(cambio|devolucion|anular).*(nota de credito)|cuando (se emite|emito|uso) (una )?nota de (credito|debito)|para que (sirve|es) (la )?nota de (credito|debito)/.test(m)
  if (!boletaMin && !dni && !igv && !nc) return null
  const lines: string[] = ["**Normativa en Perú (orientación general)** 🇵🇪", ""]
  if (boletaMin) lines.push("- **Comprobante obligatorio** en ventas **mayores a S/ 5.00**; en montos menores, se entrega si el cliente lo pide (y al final del día se puede emitir una boleta resumen de esas ventas menores).")
  if (dni) lines.push("- **Boleta con DNI (o CE):** obligatorio identificar al cliente cuando el importe es **igual o mayor a S/ 700.00**. En Caja, al elegir Boleta, escribe el DNI y el sistema completa el nombre.")
  if (igv) lines.push("- **IGV 18 %** (16 % IGV + 2 % IPM). En Punto Fadey cada producto es **Gravado** (el precio incluye IGV), **Exonerado** o **Inafecto**, y el comprobante desglosa el impuesto solo.")
  if (nc) lines.push("- **Nota de crédito:** corrige o anula una boleta/factura aceptada (devoluciones, cambios, descuentos posteriores). **Nota de débito:** aumenta el importe. En Punto Fadey se emiten en **Facturación** y siempre se refieren al comprobante original.")
  lines.push("", "_Confirma tu caso con tu contador o con SUNAT: los montos y reglas pueden cambiar._", "", "¿Te explico cómo emitirlo en el sistema?")
  return { text: join(lines), links: [{ label: "Comprobantes", href: "/facturacion" }], source: "retail_fiscal" }
}

/* ───────────── Retail, centros comerciales y FAQ ───────────── */

export async function retailFaq(ctx: TenantContext, m: string): Promise<RetailReply | null> {
  // Reporte de ventas para la administración del mall (renta variable).
  if (/(centro comercial|mall|renta variable|administracion del (mall|centro)|ventas brutas)/.test(m) && /(reporte|informe|ventas|liquidacion|auditoria|declarar|enviar|mandar)/.test(m)) {
    return {
      text: join([
        "**Ventas para la administración del centro comercial** 🏬",
        "- En **Informes → Ventas → Por día** eliges el mes (o el rango que te piden) y lo **exportas a Excel o PDF**: son tus ventas brutas por día con el total.",
        "- Si te piden por medio de pago, usa **Informes → Caja → Medios de pago**.",
        "- Las devoluciones ya están descontadas; si el mall pide ventas sin IGV, revisa el desglose de la boleta/factura en Facturación.",
        "",
        "¿Quieres que te diga ahora cuánto vendiste este mes?",
      ]),
      links: [{ label: "Informes", href: "/informes" }],
      source: "retail_mall",
    }
  }
  // UPT y ticket promedio.
  if (/\bupt\b|unidades por (transaccion|ticket|venta)|productos por (venta|ticket)|ticket promedio/.test(m) && !/(como|para que)/.test(m.slice(0, 12))) {
    if (!(ctx.role === "OWNER" || ctx.role === "ADMIN" || ctx.role === "MANAGER")) return null
    const mt = await metrics(ctx)
    return {
      text: join([
        "**Ticket promedio y UPT (últimos 30 días)**",
        `- **Ticket promedio:** ${money(mt.ticket, ctx.currency)} por venta.`,
        `- **UPT (unidades por transacción):** ${mt.itemsPerTicket.toFixed(1)} productos por venta.`,
        "",
        mt.itemsPerTicket < 2.5
          ? "Tu UPT está bajo: pon impulso junto a la caja, sugiere el complemento al cobrar y arma combos con lo que ya se lleva junto."
          : "Buen UPT. Para subir el ticket, trabaja precios de impulso y combos de mayor margen.",
        "",
        "¿Te armo ideas de promociones con tus productos?",
      ]),
      links: [],
      kpis: [
        { label: "Ticket promedio", value: money(mt.ticket, ctx.currency), tone: "gold" },
        { label: "UPT", value: mt.itemsPerTicket.toFixed(1), hint: "meta: 2.5 o más", tone: mt.itemsPerTicket < 2.5 ? "red" : "green" },
      ],
      source: "retail_upt",
    }
  }
  // Cierre X / Z.
  if (/cierre (x|z)\b|corte (x|z)\b|reporte (x|z)\b|lectura (x|z)\b/.test(m)) {
    return {
      text: join([
        "**Cierre X y Z en PUNTO FADEY**",
        "- **Como un «X» (parcial):** pídeme «¿cuánto hay en caja?» o mira el Panel principal: ves lo cobrado por medio de pago y el efectivo esperado sin cerrar el turno.",
        "- **Como un «Z» (cierre del turno):** **Cierre de caja** → cuentas billetes y monedas, confirmas Yape/Plin/tarjeta contra tu app y vouchers, y cierras con la diferencia exacta. Queda en el Historial de caja.",
        "",
        "¿Quieres que te diga cómo va tu caja ahora?",
      ]),
      links: [{ label: "Cierre de caja", href: "/caja/cierre" }],
      source: "retail_xz",
    }
  }
  // Cambio de talla / producto sin ticket.
  if (/(perdio|perdi|no tiene|sin) (el |su )?(ticket|boleta|comprobante)/.test(m) || /cambio de talla|cambiar (una |la )?talla|cambiar un producto/.test(m)) {
    return {
      text: join([
        "**Cambio sin ticket** 🔄",
        "1. En **Ventas → Historial** busca la venta por **cliente** (si se registró) o por **fecha** y producto.",
        "2. Abre la venta → **Devolver**: marca lo que regresa; el stock vuelve al almacén y el dinero sale en efectivo o se descuenta del crédito.",
        "3. Si fue boleta o factura, emite la **nota de crédito** en Facturación referida a ese comprobante.",
        "4. Vende el producto nuevo normalmente.",
        "",
        "¿Te ayudo a encontrar la venta? Dime la fecha o el cliente.",
      ]),
      links: [{ label: "Historial de ventas", href: "/ventas/historial" }],
      source: "retail_exchange",
    }
  }
  // Hora punta / campañas: velocidad.
  if (/(como|que hago para) (atender|atiendo|cobrar|cobro|vender|vendo) (mas rapido|rapido)|(filas|colas) (en|de) (hora|horas) punta|campana (fuerte|grande)|black friday|cyber (day|days|wow)|dia de la madre|fiestas patrias|navidad/.test(m) && /(como|que hago|prepar|consejo|tips|ideas)/.test(m)) {
    return {
      text: join([
        "**Hora punta y campañas fuertes** ⚡",
        "- **Antes:** pídeme «¿qué debo comprar?» 7–10 días antes y «arma el requerimiento»; revisa precios y que todo tenga código de barras.",
        "- **Durante:** activa el **lector de código** (cobra mucho más rápido que buscar), ten sencillo y el QR de Yape/Plin a la vista, y usa **Poner a cuenta** para no frenar la cola.",
        "- **Reposición:** pídeme «¿qué productos están por agotarse?» cada pocas horas.",
        "- **Después:** «¿a qué hora vendo más?» y «productos más vendidos» para planificar la próxima.",
        "",
        "¿Quieres ver tus horas punta de los últimos 30 días?",
      ]),
      links: [],
      source: "retail_peak",
    }
  }
  return null
}
