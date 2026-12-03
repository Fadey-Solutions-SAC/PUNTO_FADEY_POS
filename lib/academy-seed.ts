import { prisma } from "@/lib/db"
import { watchUrl } from "@/lib/academy"

/**
 * Videos iniciales de FADEY Academia: los 20 tutoriales del canal FADEY SOLUTIONS SAC
 * («Punto Fadey · Tutorial 01…20», ocultos en YouTube), en orden y por módulo del menú.
 */
export const ACADEMY_DEFAULT_VIDEOS: { youtubeId: string; title: string; category: string; description: string }[] = [
  { youtubeId: "Dlo0S5FVQw0", title: "Panel principal", category: "General", description: "Leer en un minuto cómo va el día: ventas, caja, stock y compras." },
  { youtubeId: "8YkuFQABh1s", title: "Caja", category: "Ventas", description: "Vender y cobrar rápido, con lector, cámara o búsqueda, e imprimir el ticket." },
  { youtubeId: "SeThpkXZviI", title: "Ingreso de caja", category: "Ventas", description: "Registrar dinero que entra a la caja sin ser venta." },
  { youtubeId: "88n_nX8K9aE", title: "Egreso de caja", category: "Ventas", description: "Registrar dinero que sale de la caja: gastos, pagos o retiros." },
  { youtubeId: "K9-Atd_bHWI", title: "Historial de ventas", category: "Ventas", description: "Consultar ventas, exportarlas y hacer devoluciones." },
  { youtubeId: "HnLnBNj7j84", title: "Productos y marcas", category: "Productos", description: "Crear y mantener el catálogo de productos agrupado por marca." },
  { youtubeId: "3Tg2Aoi1c1A", title: "Almacenes", category: "Inventario y almacén", description: "Ver el stock y su valor por almacén, mover mercadería y ajustar." },
  { youtubeId: "zahoIBpDFmQ", title: "Inventario y kardex", category: "Inventario y almacén", description: "Hacer tomas de inventario, revisar el kardex y registrar mermas." },
  { youtubeId: "JLeXxuRNMZY", title: "Alertas de stock", category: "Inventario y almacén", description: "Detectar a tiempo lo que se agota y lo que está por vencer." },
  { youtubeId: "aEcmJVPYLTo", title: "Informes de inventario", category: "Inventario y almacén", description: "Analizar existencias y movimientos del almacén por periodo y exportarlos." },
  { youtubeId: "iU7_gMisXjA", title: "Proveedores", category: "Compras y proveedores", description: "Registrar proveedores y controlar lo que se les debe." },
  { youtubeId: "HaSinKUoNqE", title: "Requerimiento", category: "Compras y proveedores", description: "Armar la lista de lo que hay que pedir al proveedor." },
  { youtubeId: "H-rYm4q5UgY", title: "Recepción", category: "Compras y proveedores", description: "Registrar la compra que llega y actualizar stock y costo." },
  { youtubeId: "HUAQuRbipLk", title: "Historial de compras", category: "Compras y proveedores", description: "Consultar compras registradas y su deuda." },
  { youtubeId: "_VypsND4F2k", title: "Clientes", category: "Clientes", description: "Registrar clientes y controlar su crédito." },
  { youtubeId: "mAGw85XTyBk", title: "Historial de clientes", category: "Clientes", description: "Ver las compras de cada cliente, al contado o al crédito." },
  { youtubeId: "bFfCbHdhKvc", title: "Comprobantes (Facturación electrónica)", category: "Facturación electrónica", description: "Emitir boletas, facturas y notas a partir de una venta." },
  { youtubeId: "IuO4z4gLOp8", title: "Informes", category: "Informes", description: "Analizar ventas, rentabilidad, compras, caja y clientes por periodo." },
  { youtubeId: "5eRbh9xs-eE", title: "Configuración", category: "Configuración", description: "Ajustar negocio, pagos, cajas, usuarios, ticketera y SUNAT." },
  { youtubeId: "84OmmccqYlE", title: "PIX, el asistente IA", category: "Asistente PIX", description: "Consultar al asistente IA el resumen del día, alertas y datos del negocio." },
]

/**
 * Carga los videos iniciales una sola vez por negocio. Si el negocio ya tenía videos, solo deja la marca.
 * Después, lo que el dueño o el administrador borren u oculten no se vuelve a crear.
 */
export async function seedAcademyDefaults() {
  const [businesses, seeded] = await Promise.all([
    prisma.business.findMany({ select: { id: true } }),
    prisma.academySetting.findMany({ select: { businessId: true } }),
  ])
  const done = new Set(seeded.map((row) => row.businessId))
  let loaded = 0
  for (const { id: businessId } of businesses) {
    if (done.has(businessId)) continue
    const existing = await prisma.academyVideo.count({ where: { businessId } })
    await prisma.$transaction([
      ...(existing === 0
        ? ACADEMY_DEFAULT_VIDEOS.map((video, index) =>
            prisma.academyVideo.create({ data: { ...video, url: watchUrl(video.youtubeId), businessId, position: index + 1 } }),
          )
        : []),
      prisma.academySetting.create({ data: { businessId } }),
    ])
    if (existing === 0) loaded += 1
  }
  return loaded
}
