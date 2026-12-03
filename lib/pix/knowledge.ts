/**
 * Conocimiento de PIX sobre cada función de Punto Fadey (no solo los módulos del menú: cada botón,
 * ventana y opción). Cada ficha dice dónde está, para qué sirve, cómo se usa y qué permiso necesita.
 * `findHelp` elige la ficha que mejor responde la pregunta y `helpText` arma la respuesta según
 * lo que se preguntó: «¿dónde está…?», «¿para qué sirve…?», «¿cómo hago…?» o «¿qué es…?».
 */
import { can, type Permission } from "@/lib/roles"
import type { TenantContext } from "@/lib/types"
import { fold } from "@/lib/pix/text"

export type Feature = {
  id: string
  title: string
  /** Ruta del menú hasta la función, para «¿dónde está?». */
  where: string
  href: string
  permission?: Permission
  anyOf?: Permission[]
  keywords: string[]
  what: string
  how: string[]
  tips?: string[]
}

export const FEATURES: Feature[] = [
  /* ───────────── Caja y ventas ───────────── */
  {
    id: "abrir-caja",
    title: "Abrir la caja",
    where: "Menú → Ventas → Caja (panel de cajas)",
    href: "/ventas",
    anyOf: ["cash", "sell"],
    keywords: ["abrir caja", "abrir la caja", "apertura", "apertura de caja", "efectivo inicial", "monto inicial", "iniciar turno", "empezar a vender", "caja cerrada", "entrar a la caja", "panel de cajas"],
    what: "Empieza el turno de una caja física con el efectivo inicial. Sin caja abierta no se puede cobrar.",
    how: ["Entra a Caja: verás el panel con las cajas de tu sucursal.", "En tu caja pulsa **Abrir** y escribe el efectivo inicial (el sencillo con el que empiezas).", "Si la caja ya está abierta por otro usuario, pulsa **Entrar** para trabajar en ella."],
    tips: ["Cada caja tiene una sola sesión abierta a la vez. El cajero solo usa su caja asignada; el dueño y el administrador pueden entrar a cualquiera.", "Las cajas se crean en Configuración → Sucursales y cajas."],
  },
  {
    id: "vender",
    title: "Vender en Caja",
    where: "Menú → Ventas → Caja",
    href: "/ventas",
    permission: "sell",
    keywords: ["vender", "hacer una venta", "registrar venta", "agregar al carrito", "carrito", "buscar producto en caja", "tarjetas de productos", "venta rapida", "cobrar una venta", "nueva venta"],
    what: "La pantalla de venta: busca o escanea productos, arma el carrito y cobra.",
    how: ["Busca por nombre o código (Enter), usa la **Cámara** o el **Lector** de código, o toca la tarjeta del producto.", "Ajusta las cantidades en el carrito (en teléfono, botón **Ver carrito**).", "Pulsa **Cobrar**, elige el método de pago y el comprobante, y confirma."],
    tips: ["Cada tarjeta muestra la foto, el precio y el stock; la franja de color es la de su marca.", "Si un producto está agotado, la tarjeta lo indica."],
  },
  {
    id: "venta-peso",
    title: "Vender por peso o por monto (kg, g, L)",
    where: "Caja → tocar un producto que se vende por kg, g, L o ml",
    href: "/ventas",
    permission: "sell",
    keywords: ["vender por peso", "vender por kilo", "vender kilo", "vender gramos", "vender por litro", "por kilo", "por kilos", "medio kilo", "cuarto de kilo", "por monto", "vender por soles", "decimales", "gramos", "venta a granel", "granel", "pesar", "balanza", "3 soles de", "vender soles", "vender por monto"],
    what: "Los productos cuya unidad es kg, g, L, ml o m aceptan cantidades con decimales, y también se pueden vender por monto (por ejemplo «S/ 3 de azúcar»).",
    how: ["Toca el producto en Caja: se abre la ventana de cantidad.", "Usa los botones rápidos (¼, ½, 1, 2, 5 kg), escribe la cantidad (ej. 0.750) o elige **Por monto (S/)** y escribe cuánto pide el cliente.", "El sistema calcula la cantidad (ej. S/ 3 → 0.714 kg) y descuenta del stock en la unidad base."],
  },
  {
    id: "presentaciones",
    title: "Presentaciones (caja, paquete, saco, medio kilo…)",
    where: "Productos y marcas → producto → Presentaciones de venta; en Caja se eligen al agregar",
    href: "/productos",
    keywords: ["presentacion", "presentaciones", "caja x12", "paquete", "costal", "six pack", "docena", "vender por caja", "vender por paquete", "precio por caja", "unidad de venta", "medio kilo", "factor"],
    what: "Formas de vender un mismo producto (unidad, caja de 12, saco de 50 kg…), cada una con su precio. Todas descuentan del stock en la unidad base.",
    how: ["En el producto, sección **Presentaciones de venta**: nombre, cuánto contiene en la unidad base y su precio.", "Si dejas el precio vacío, se calcula precio de venta × cantidad; escribe uno para darle precio especial (ej. el saco más barato).", "La marcada como **Principal** es la que sale primero en Caja. Al vender, si hay varias, Caja pregunta cuál."],
    tips: ["A PIX puedes pedirle: «agrega al aceite la caja x12 a 60»."],
  },
  {
    id: "cobrar",
    title: "Cobrar: métodos de pago, vuelto y pagos combinados",
    where: "Caja → Cobrar",
    href: "/ventas",
    permission: "sell",
    keywords: ["cobrar", "metodo de pago", "medio de pago", "vuelto", "efectivo recibido", "pagar con yape", "pagar con tarjeta", "pago mixto", "pago combinado", "dos metodos", "exacto", "billetes sugeridos", "confirmar cobro"],
    what: "Registra cómo pagó el cliente y calcula el vuelto.",
    how: ["Pulsa **Cobrar** y elige el **Método de pago** (efectivo, Yape, tarjeta, transferencia… según Configuración → Medios de pago).", "En efectivo escribe el **monto recibido** o toca un billete sugerido / **Exacto**: muestra el vuelto.", "Puedes combinar varios medios; el vuelto solo puede salir del efectivo. Pulsa **Confirmar cobro**."],
    tips: ["Solo el efectivo suma al efectivo esperado del cierre; los demás medios se confirman en el arqueo."],
  },
  {
    id: "descuento",
    title: "Descuento en una venta",
    where: "Caja → Cobrar → Descuento",
    href: "/ventas",
    permission: "sell",
    keywords: ["descuento", "descontar", "rebaja en la venta", "porcentaje de descuento", "descuento en soles", "tope de descuento", "hacer descuento"],
    what: "Rebaja el total de la venta en soles o en porcentaje.",
    how: ["En el cobro, en **Descuento** elige el **Tipo de descuento** (S/ o %) y escribe el valor.", "El total se recalcula; en los informes el descuento se reparte entre los productos."],
    tips: ["Hay un tope de descuento por negocio; pasarlo requiere el permiso «Descuentos sobre el tope»."],
  },
  {
    id: "comprobante",
    title: "Nota de venta, boleta o factura al cobrar",
    where: "Caja → Cobrar → Comprobante",
    href: "/ventas",
    permission: "sell",
    keywords: ["boleta", "factura", "nota de venta", "comprobante", "emitir boleta", "sacar boleta", "sacar factura", "boleta dni", "factura ruc", "emitir factura", "ruc del cliente", "dni del cliente", "ticket", "imprimir ticket", "sunat al cobrar"],
    what: "Elige el documento de la venta: nota de venta (interna), boleta o factura electrónica.",
    how: ["Al cobrar elige **Nota de venta**, **Boleta** o **Factura**.", "Para factura escribe el RUC (y razón social/dirección); para boleta de monto alto, el DNI.", "Al confirmar, el asistente de esta PC (Fadey Impresión) firma la boleta/factura, la envía a SUNAT y la imprime."],
    tips: ["Requiere el asistente local y los datos SUNAT en Configuración → Impresión y SUNAT.", "El ticket muestra la dirección, teléfono y correo del negocio."],
  },
  {
    id: "poner-a-cuenta",
    title: "Poner a cuenta (fiado) o dejar en espera",
    where: "Caja → Cobrar → Tipo de cobro: Poner a cuenta",
    href: "/ventas",
    permission: "sell",
    keywords: ["poner a cuenta", "a cuenta", "fiar", "fiado", "credito", "vender al credito", "venta a credito", "anotar en la cuenta", "cuaderno", "deber", "dejar debiendo", "en espera", "venta en espera", "pausar venta", "guardar carrito", "atender a otro cliente", "retomar venta"],
    what: "Guarda la venta sin cobrarla ahora, para cobrarla después. Hay dos formas: **por nombre** (ej. «Sra. Rosa»), que queda guardada en este equipo y no mueve stock ni caja hasta que se cobra (sirve también para dejar una venta en espera y atender a otro cliente); o a un **cliente registrado**, que es una venta a crédito: baja el stock y queda como deuda del cliente.",
    how: ["En el cobro elige **Poner a cuenta**.", "Escribe el nombre o elige un **cliente registrado**.", "Pulsa **Guardar a cuenta**. Las cuentas por nombre aparecen arriba en Caja («📒 cuentas pendientes · toca para cobrar») y todas están en **Cuentas pendientes**."],
    tips: ["Con cliente registrado se respeta su límite de crédito (se configura en Clientes) y hace falta el permiso de créditos.", "«Ocultar aviso» solo esconde el aviso: la cuenta sigue en Cuentas pendientes.", "Las cuentas por nombre viven en ese equipo: cóbralas desde la misma caja."],
  },
  {
    id: "cuentas-pendientes",
    title: "Cuentas pendientes (cobrar lo fiado)",
    where: "Caja → Accesos de caja → Cuentas pendientes",
    href: "/ventas",
    permission: "sell",
    keywords: ["cuentas pendientes", "cobrar deuda", "cobrar fiado", "cobrar lo que me deben", "pago de deuda", "abono", "abonar", "cobrar a cuenta", "quien me debe en caja", "cobrar deber", "cobrar al que me debe", "cobrar senora deber"],
    what: "Lista de quienes deben (a cuenta por nombre y clientes registrados) para cobrarles total o parcialmente.",
    how: ["En Caja pulsa **Cuentas pendientes**.", "Elige la persona o el cliente registrado y escribe el monto.", "El cobro se aplica primero a la deuda más antigua; el efectivo entra a la caja abierta."],
    tips: ["También puedes decirle a PIX: «cliente norte pagó 20 con yape».", "Al cobrar una venta a un cliente que debe, Caja ofrece cobrar también su deuda."],
  },
  {
    id: "sin-conexion",
    title: "Vender sin internet (modo sin conexión)",
    where: "Automático; las ventas pendientes se ven en el contador «por sincronizar» del encabezado",
    href: "/ventas/sincronizar",
    permission: "sell",
    keywords: ["internet", "sin internet", "sin conexion", "offline", "se va el internet", "se corta el internet", "se fue el internet", "no hay internet", "sincronizar", "por sincronizar", "venta pendiente de envio", "ticket provisional"],
    what: "Si se corta el internet, Caja sigue vendiendo: las ventas se guardan en el equipo y se envían solas al volver la conexión.",
    how: ["Vende normal; el encabezado muestra «Sin red».", "Cada venta sale con ticket provisional.", "Al volver la conexión se envían; el botón **⟳ por sincronizar** muestra las pendientes para enviar, reintentar o descartar."],
    tips: ["Para usarlo, el equipo debe haber entrado al menos una vez con conexión."],
  },
  {
    id: "ingreso-egreso",
    title: "Ingresos y egresos de caja",
    where: "Menú → Ventas → Ingreso de caja / Egreso de caja",
    href: "/caja/egreso",
    permission: "cash",
    keywords: ["ingreso de caja", "egreso de caja", "gasto", "registrar gasto", "sacar dinero", "meter dinero", "sencillo", "pago de luz", "retiro", "salida de dinero", "entrada de dinero", "movimiento de caja"],
    what: "Registra dinero que entra o sale de la caja sin ser una venta (sencillo, gastos, pagos menores).",
    how: ["Abre **Ingreso de caja** o **Egreso de caja**.", "Escribe el monto y el motivo, y guarda.", "Se suma o resta del efectivo esperado del cierre."],
    tips: ["Necesita la caja abierta. A PIX: «registra un gasto de 20 soles de luz»."],
  },
  {
    id: "cierre-caja",
    title: "Arqueo y cierre de caja",
    where: "Caja → Accesos de caja → Cierre de caja",
    href: "/caja/cierre",
    permission: "cashClose",
    keywords: ["cerrar caja", "cierre de caja", "arqueo", "cuadrar caja", "cuadre", "contar billetes", "contar el dinero", "terminar turno", "diferencia de caja", "faltante de caja", "sobrante de caja"],
    what: "Cierra el turno: cuentas el efectivo, confirmas cada medio de pago y ves la diferencia con lo esperado (apertura + ventas en efectivo + ingresos − egresos).",
    how: ["Entra a **Cierre de caja**.", "Cuenta billetes y monedas (el conteo rápido empieza en S/ 200 y avanza de mayor a menor).", "Confirma Yape, tarjeta, transferencia… con tu app o voucher.", "Revisa los movimientos y productos vendidos del turno, escribe una nota si hace falta y cierra."],
    tips: ["El historial de cierres está en Caja → Historial de caja."],
  },
  {
    id: "historial-caja",
    title: "Historial de caja",
    where: "Caja → Accesos de caja → Historial de caja",
    href: "/caja/historial",
    anyOf: ["cash", "cashClose"],
    keywords: ["historial de caja", "cierres anteriores", "turnos anteriores", "cajas cerradas"],
    what: "Lista de aperturas y cierres de caja con usuario, monto inicial, esperado y estado.",
    how: ["Abre **Historial de caja** y filtra por fechas (Desde / Hasta)."],
  },

  /* ───────────── Historial de ventas, anulaciones y devoluciones ───────────── */
  {
    id: "historial-ventas",
    title: "Historial de ventas",
    where: "Menú → Ventas → Historial",
    href: "/ventas/historial",
    permission: "sell",
    keywords: ["historial de ventas", "ventas anteriores", "buscar una venta", "ver ventas", "reimprimir", "reimprimir ticket", "detalle de venta"],
    what: "Todas las ventas con filtros tipo Excel; un selector cambia entre **Ventas**, **Devoluciones** y **Anulaciones**.",
    how: ["Filtra por fecha, cliente, producto, medio de pago o usuario.", "Abre una venta para ver el detalle, reimprimir el ticket, devolver o anular."],
  },
  {
    id: "anular-venta",
    title: "Anular una venta",
    where: "Ventas → Historial → abrir la venta → Anular venta",
    href: "/ventas/historial",
    permission: "voidSale",
    keywords: ["anular venta", "anular una venta", "cancelar venta", "venta mal registrada", "error de cobro", "eliminar venta", "borrar venta", "cobrar mal", "venta mal", "me equivoque al cobrar"],
    what: "Deja la venta con la etiqueta Anulada: ya no suma en los totales.",
    how: ["Abre la venta en el Historial y pulsa **Anular venta**.", "Elige **Devolver stock** (regresa los productos al almacén) o **Mantener stock** (no mueve inventario).", "Escribe el motivo (ej. «Error de cobro») y confirma."],
    tips: ["Si la venta fue a crédito y ya tiene abonos, usa la devolución en vez de anular."],
  },
  {
    id: "devolucion",
    title: "Devolución de productos",
    where: "Ventas → Historial → abrir la venta → Devolver",
    href: "/ventas/historial",
    permission: "returnSale",
    keywords: ["devolucion", "devolver", "devolver producto", "cliente devolvio", "cambio de producto", "reembolso", "regresar plata"],
    what: "Devuelve parte o todo de una venta: el stock regresa y se reembolsa en efectivo o se descuenta del crédito.",
    how: ["Abre la venta y elige **Devolver**.", "Marca las cantidades a devolver.", "Elige **Devolver efectivo** (sale de la caja) o **Descontar del crédito** si fue fiado, y confirma."],
  },

  /* ───────────── Productos ───────────── */
  {
    id: "nuevo-producto",
    title: "Crear un producto",
    where: "Menú → Productos → Productos y marcas → Nuevo producto",
    href: "/productos/nuevo",
    permission: "catalogWrite",
    keywords: ["nuevo producto", "crear producto", "precio mayorista", "precio minorista", "precio por mayor", "stock maximo", "unidad base", "agregar producto", "registrar producto", "dar de alta producto", "producto nuevo"],
    what: "Registra un producto con sus datos, precios, stock y presentaciones.",
    how: ["**Datos:** nombre, marca (elige o escribe una nueva), unidad base, impuesto (Exonerado por defecto) y código de barras (cámara, lector o a mano).", "**Precios:** costo, precio de venta, mayorista y minorista; muestra la ganancia y el margen.", "**Stock:** cantidad inicial (entra al kardex), stock mínimo (alerta) y máximo (tope del requerimiento).", "**Presentaciones** si se vende por caja, paquete, saco… y **Guardar**."],
    tips: ["Nombres y marcas se guardan en mayúsculas.", "También puedes decirle a PIX: «crea el producto galleta soda marca field precio 1.50 costo 1»."],
  },
  {
    id: "editar-producto",
    title: "Editar un producto (precio, costo, mínimo…)",
    where: "Productos y marcas → tocar el producto",
    href: "/productos",
    permission: "catalogWrite",
    keywords: ["editar producto", "modificar producto", "cambiar precio", "actualizar precio", "subir precio", "bajar precio", "cambiar costo", "cambiar stock minimo", "cambiar nombre del producto", "cambiar marca"],
    what: "Cambia cualquier dato del producto: nombre, marca, precios, impuesto, mínimo, máximo, códigos y presentaciones.",
    how: ["En Productos y marcas toca el producto.", "Cambia lo que necesites y pulsa **Guardar**."],
    tips: ["Cambiar precios requiere el permiso «Modificar precios».", "A PIX: «al arroz ponle precio 3.50 y costo 2.80»; o por marca: «sube 5 % los precios de la marca gloria»."],
  },
  {
    id: "anular-producto",
    title: "Eliminar (anular) y restaurar productos",
    where: "Productos y marcas → producto → Eliminar · botón Ver anulados",
    href: "/productos",
    permission: "catalogWrite",
    keywords: ["eliminar producto", "borrar producto", "anular producto", "desactivar producto", "restaurar producto", "ver anulados", "productos eliminados", "recuperar producto"],
    what: "Eliminar no borra: desactiva el producto (deja de salir en Caja) y conserva su historial. Se puede restaurar.",
    how: ["Para eliminar: abre el producto y pulsa **Eliminar**.", "Para restaurar: en Productos y marcas pulsa **Ver anulados** y **Restaurar**."],
    tips: ["A PIX: «anula el producto X» o «restaura el producto X»."],
  },
  {
    id: "marcas",
    title: "Marcas",
    where: "Productos y marcas → lista de marcas a la izquierda · botón Añadir nueva marca",
    href: "/productos",
    permission: "catalogWrite",
    keywords: ["marca", "marcas", "nueva marca", "crear marca", "renombrar marca", "unir marcas", "juntar marcas", "marca repetida", "color de la marca"],
    what: "El catálogo se organiza por marcas (filtran productos, Caja e informes). Cada marca tiene su color.",
    how: ["Pulsa **Añadir nueva marca** (en la lista de marcas).", "Para renombrar, edita la marca; si le pones el nombre de otra existente, se **unen** (los productos pasan a la existente).", "Se guardan en mayúsculas."],
  },
  {
    id: "plantilla-productos",
    title: "Plantilla Excel de productos (carga masiva)",
    where: "Productos y marcas → Descargar plantilla / Subir plantilla",
    href: "/productos",
    permission: "catalogWrite",
    keywords: ["plantilla de productos", "excel de productos", "subir excel", "cargar productos", "importar productos", "carga masiva", "descargar plantilla", "subir plantilla", "muchos productos a la vez", "actualizar precios en excel"],
    what: "Un Excel con todos tus productos y filas vacías para nuevos: cambias precios, costos, marcas, mínimos o agregas productos y lo subes.",
    how: ["Pulsa **Descargar plantilla** y ábrela en Excel.", "Cambia lo que necesites o llena filas nuevas (no borres la columna ID).", "Pulsa **Subir plantilla**: verás lo nuevo y lo modificado; solo eso se guarda."],
    tips: ["El stock inicial solo vale para productos nuevos; el stock se ajusta con la plantilla de stock de Almacenes.", "También puedes subirla en el chat de PIX con el clip 📎: revisa errores antes de aplicar."],
  },
  {
    id: "codigos-barras",
    title: "Códigos de barras, cámara y lector",
    where: "Producto → Datos del producto → Código de barras · Configuración → Lector de código",
    href: "/productos",
    permission: "catalogWrite",
    keywords: ["codigo de barras", "codigos", "vincular codigo", "escanear", "camara", "lector", "lector de codigo", "pistola", "scanner", "escaner", "leer codigo", "codigo no lee"],
    what: "Cada producto (o presentación) puede tener códigos de barras para buscarlo escaneando con la cámara o con un lector USB/Bluetooth.",
    how: ["En el producto usa **Cámara**, **Lector** o **Escribir el código a mano**.", "Si un código ya está vinculado, el sistema avisa a qué producto pertenece."],
    tips: ["El lector se activa en Configuración → Lector de código (modo teclado HID con Enter al final)."],
  },
  {
    id: "impuesto",
    title: "Impuesto del producto (gravado, exonerado, inafecto)",
    where: "Producto → Datos del producto → Impuesto",
    href: "/productos",
    permission: "catalogWrite",
    keywords: ["impuesto", "igv", "gravado", "exonerado", "inafecto", "afectacion", "con igv", "sin igv", "18%"],
    what: "Define cómo va el IGV en boletas y facturas: **Gravado** (el precio incluye IGV), **Exonerado** (sin IGV por ley) o **Inafecto** (no afecto).",
    how: ["En el producto elige el **Impuesto**; los nuevos vienen como Exonerado.", "Para muchos a la vez, usa la columna Impuesto de la plantilla."],
  },

  /* ───────────── Inventario ───────────── */
  {
    id: "almacenes",
    title: "Almacenes: stock por almacén y valor del inventario",
    where: "Menú → Inventario y almacén → Almacenes",
    href: "/inventario/almacenes",
    keywords: ["almacen", "almacenes", "stock por almacen", "valor del inventario", "inversion inventario", "cuanto vale mi mercaderia", "productos del almacen", "deposito"],
    what: "Cuadros por almacén con el stock de cada producto, el valor a costo y a precio de venta, y alerta de bajo stock.",
    how: ["Elige el almacén en los cuadros de arriba (o Todos).", "Busca el producto; usa **Mover a almacén** o **Ajustar** en su fila."],
    tips: ["Los almacenes se crean en Configuración → Almacenes."],
  },
  {
    id: "transferencias",
    title: "Mover mercadería entre almacenes (transferencias)",
    where: "Almacenes → Mover a almacén (en el producto)",
    href: "/inventario/almacenes",
    permission: "transfer",
    keywords: ["transferencia", "transferir", "mover stock", "mover mercaderia", "pasar de un almacen a otro", "traslado", "trasladar"],
    what: "Pasa productos de un almacén a otro: se envía y se recibe al instante, y queda en el kardex de ambos almacenes.",
    how: ["En Almacenes busca el producto y pulsa **Mover a almacén**.", "Elige el almacén de origen y el de destino y la cantidad, y confirma."],
    tips: ["Los movimientos aparecen en Informes de inventario → Transferencias."],
  },
  {
    id: "ajustar-stock",
    title: "Ajustar el stock",
    where: "Almacenes → Ajustar (en el producto) · plantilla de stock",
    href: "/inventario/almacenes",
    permission: "adjust",
    keywords: ["ajustar stock", "ajuste de stock", "corregir stock", "stock mal", "cambiar cantidad", "poner stock", "stock real", "ajuste"],
    what: "Pone la cantidad real de un producto en un almacén; la diferencia queda en el kardex como ajuste con su motivo.",
    how: ["En Almacenes pulsa **Ajustar** en el producto.", "Escribe el stock nuevo y el motivo, y guarda."],
    tips: ["Para muchos productos usa la plantilla de stock. A PIX: «pon el stock de cebolla en 40»."],
  },
  {
    id: "plantilla-stock",
    title: "Plantilla Excel de stock",
    where: "Almacenes → Plantilla de stock / Subir plantilla de stock",
    href: "/inventario/almacenes",
    permission: "adjust",
    keywords: ["plantilla de stock", "excel de stock", "subir stock", "cargar stock", "inventario en excel", "stock masivo"],
    what: "Excel con tus productos y una columna amarilla por almacén: cambias las cantidades y al subirlo se ajusta el stock.",
    how: ["Pulsa **Plantilla de stock** y ábrela en Excel.", "Cambia las cantidades en las columnas amarillas.", "**Subir plantilla de stock**: vista previa de cambios y aplicar; cada ajuste queda en el kardex."],
  },
  {
    id: "entradas",
    title: "Entradas de stock sin compra",
    where: "Inventario → Entradas (desde Recepción)",
    href: "/compras/recepcion",
    permission: "inventoryMove",
    keywords: ["entrada de stock", "entradas", "saldo inicial", "stock inicial", "produccion", "donacion recibida", "ingreso de mercaderia sin compra", "sobrante"],
    what: "Mete stock que no viene de una compra: saldo inicial, producción, donación, devolución o sobrante.",
    how: ["Elige **Registrar entrada**, busca el producto (o pasa el lector), escribe la cantidad y el motivo."],
  },
  {
    id: "toma-inventario",
    title: "Toma de inventario (ciego, corrección, faltas y sobras)",
    where: "Menú → Inventario y almacén → Inventario y kardex → Toma de inventario",
    href: "/inventario/conteo",
    permission: "inventoryMove",
    keywords: ["toma de inventario", "inventario", "contar", "conteo", "hacer inventario", "inventario ciego", "correccion de stock", "faltas y sobras", "cuadre de inventario", "inventario fisico", "contar productos"],
    what: "Cuenta lo que hay físicamente y lo compara con el sistema. Tres tipos: **Inventario ciego** (cuentan sin ver el stock; solo informa), **Corrección de stock** (ajusta cada producto y queda en el kardex) y **Faltas y sobras** (informa lo que falta y sobra con su valor, sin modificar).",
    how: ["Pulsa **Iniciar inventario**, elige el tipo y qué contar (todos o una marca).", "Cuenta con la cámara, el lector o escribiendo el código (cada lectura suma 1).", "Termina para ver diferencias, faltante, sobrante y su valor; cada tipo tiene su informe."],
    tips: ["Solo puede haber un inventario en curso a la vez."],
  },
  {
    id: "kardex",
    title: "Kardex",
    where: "Inventario y kardex → Kardex",
    href: "/inventario/conteo?v=kardex",
    keywords: ["kardex", "movimientos de stock", "historial del producto", "entradas y salidas", "saldo del producto", "por que bajo el stock", "quien movio"],
    what: "Cada entrada y salida de un producto (ventas, compras, ajustes, mermas, transferencias) con el saldo después de cada movimiento.",
    how: ["Abre **Kardex** y busca el producto."],
  },
  {
    id: "mermas",
    title: "Mermas y pérdidas",
    where: "Inventario y kardex → Mermas y pérdidas → Registrar merma",
    href: "/inventario/conteo?v=mermas",
    permission: "inventoryMove",
    keywords: ["merma", "mermas", "perdida", "perdidas", "producto vencido", "producto danado", "roto", "robo", "consumo interno", "dar de baja", "botar producto", "registrar producto vencido", "registrar vencido", "producto malogrado"],
    what: "Registra productos vencidos, dañados, robados o de consumo interno: baja el stock, queda en el kardex y se descuenta de la ganancia.",
    how: ["Pulsa **Registrar merma**.", "1) Producto, 2) Tipo y causa (Merma: vencido, deteriorado, roto; Pérdida: robo, extravío; Consumo interno), 3) Cantidad y nota.", "Ves el valor de la pérdida antes de guardar."],
    tips: ["Se pueden anular. A PIX: «registra 2 leches vencidas como merma»."],
  },
  {
    id: "alertas-stock",
    title: "Alertas de stock y vencimientos",
    where: "Menú → Inventario y almacén → Alertas de stock",
    href: "/inventario/alertas",
    keywords: ["alertas de stock", "stock bajo", "agotados", "por vencer", "vencimientos", "productos por vencer", "que falta", "reponer", "notificaciones"],
    what: "Productos con stock bajo (bajo su mínimo) o agotados, y lotes por vencer en los próximos 30 días.",
    how: ["Revísala cada día y pasa lo que falta a Compras → Requerimiento."],
    tips: ["La campana del encabezado avisa vencimientos a 30 y 15 días y stock bajo."],
  },
  {
    id: "vencimientos",
    title: "Fechas de vencimiento (lotes)",
    where: "Recepción → Vence (opcional) · Informes de inventario → Productos a vencer → Corrección de informe",
    href: "/inventario/alertas",
    keywords: ["fecha de vencimiento", "vencimiento", "lote", "lotes", "caducidad", "productos a vencer", "correccion de informe", "corregir vencimientos"],
    what: "Al recibir una compra puedes poner la fecha de vencimiento: cada compra queda como un grupo aparte, se descuenta primero lo que vence antes y avisa a 30 y 15 días.",
    how: ["En Recepción completa **Vence** en el producto.", "Si el informe no coincide, en Productos a vencer usa **Corrección de informe** para ajustar o agregar lotes."],
    tips: ["Los lotes con fecha nunca suman más que el stock; lo demás queda «sin fecha»."],
  },

  /* ───────────── Compras ───────────── */
  {
    id: "proveedores",
    title: "Proveedores",
    where: "Menú → Compras y proveedores → Proveedores",
    href: "/compras/proveedores",
    permission: "purchases",
    keywords: ["proveedor", "proveedores", "nuevo proveedor", "ruc del proveedor", "distribuidor", "contado o credito proveedor", "dias de credito"],
    what: "Registro de proveedores con RUC (consulta automática), contacto y condición de pago (contado o crédito con días).",
    how: ["**Nuevo proveedor** → escribe el RUC y pulsa Buscar (trae razón social y dirección).", "Completa nombre comercial, contacto, teléfono y condición de pago, y guarda."],
  },
  {
    id: "requerimiento",
    title: "Requerimiento de compra (qué pedir)",
    where: "Menú → Compras y proveedores → Requerimiento",
    href: "/compras/requerimiento",
    permission: "purchases",
    keywords: ["requerimiento", "que pedir", "pedido", "lista de compras", "orden de compra", "que comprar", "pedido al proveedor", "reponer"],
    what: "Arma la lista de lo que hay que comprar: sugiere por stock bajo, por marca o lo agregas a mano; luego se recibe en Recepción.",
    how: ["En **¿Qué pedir?** elige las opciones (stock bajo, marcas) o **Agregar producto a mano**.", "Ajusta la **Cantidad a pedir** en la lista de trabajo.", "Genera el requerimiento; se puede cancelar o rehacer."],
    tips: ["A PIX: «arma el requerimiento» lo llena con lo que se te acaba según tus ventas."],
  },
  {
    id: "recepcion",
    title: "Recepción de compras",
    where: "Menú → Compras y proveedores → Recepción",
    href: "/compras/recepcion",
    permission: "purchases",
    keywords: ["recepcion", "recibir mercaderia", "registrar compra", "compra", "llego la mercaderia", "ingresar compra", "factura del proveedor", "guia", "recibir stock proveedor", "recibir pedido"],
    what: "Registra la mercadería que llega: suma stock, actualiza el costo y, si quieres, el precio de venta y la fecha de vencimiento.",
    how: ["Sale del requerimiento (o agrega productos): anota cantidad comprada, presentación y costo.", "Opcional: nuevo precio de venta y **Vence**.", "Indica si **la mercadería ya llegó**, el número de factura o guía y el **pago** (efectivo sale de caja; lo no pagado queda en Pago pendiente)."],
  },
  {
    id: "pago-pendiente",
    title: "Pago pendiente a proveedores",
    where: "Proveedores → Pago pendiente (o Compras → Por pagar)",
    href: "/compras/por-pagar",
    permission: "purchases",
    keywords: ["pago pendiente", "por pagar", "cuentas por pagar", "deuda con proveedores", "pagar al proveedor", "registrar pago a proveedor", "compras pendientes de recibir", "deber proveedor", "lo que le debo a los proveedores"],
    what: "Lo que debes a proveedores (por proveedor y por compra) y las compras que aún no llegan.",
    how: ["Abre **Pago pendiente** y elige la compra.", "Pulsa **Registrar pago** con monto y medio; el efectivo sale de tu caja abierta como egreso."],
  },
  {
    id: "historial-compras",
    title: "Historial de compras",
    where: "Menú → Compras y proveedores → Historial",
    href: "/compras/historial",
    permission: "purchases",
    keywords: ["historial de compras", "compras anteriores", "ver compras", "detalle de compra"],
    what: "Todas las compras con proveedor, documento, estado, total y deuda.",
    how: ["Filtra por fecha o proveedor/documento y abre el detalle para ver productos, recepción y pagos."],
  },

  /* ───────────── Clientes ───────────── */
  {
    id: "clientes",
    title: "Clientes y límite de crédito",
    where: "Menú → Clientes → Clientes",
    href: "/clientes",
    permission: "customers",
    keywords: ["clientes", "nuevo cliente", "registrar cliente", "limite de credito", "dni del cliente", "datos del cliente", "cliente frecuente"],
    what: "Registro de clientes con DNI/RUC (consulta automática), teléfono, correo, dirección, límite de crédito y deuda.",
    how: ["**Nuevo cliente** → documento → completa y guarda.", "En Caja también puedes crearlo al vuelo desde **Elegir cliente**."],
    tips: ["A PIX: «crea el cliente Juan Pérez dni 12345678 límite 200»."],
  },
  {
    id: "historial-clientes",
    title: "Historial de clientes",
    where: "Menú → Clientes → Historial",
    href: "/clientes/historial",
    permission: "customers",
    keywords: ["historial de clientes", "historial cliente", "historial de un cliente", "compras del cliente", "que compro el cliente", "abonos del cliente"],
    what: "Compras, créditos y abonos de cada cliente por fechas.",
    how: ["Filtra por fecha y cliente."],
  },

  /* ───────────── Facturación e informes ───────────── */
  {
    id: "facturacion",
    title: "Comprobantes electrónicos (SUNAT)",
    where: "Menú → Facturación electrónica → Comprobantes",
    href: "/facturacion",
    permission: "billing",
    keywords: ["comprobantes", "facturacion electronica", "sunat", "cdr", "xml", "boleta rechazada", "rechazar boleta", "rechazar factura", "sunat rechazar", "estado sunat", "reenviar comprobante", "nota de credito", "serie", "series", "emitir comprobante"],
    what: "Comprobantes emitidos con su estado ante SUNAT (en cola, enviado, aceptado, rechazado), XML, CDR y PDF; también se emiten desde aquí.",
    how: ["Revisa los que están en cola o con error y reintenta.", "**Emitir comprobante** para una venta que no lo tuvo.", "Las series (B001, F001…) se configuran aquí; una serie con comprobantes ya no se cambia."],
    tips: ["La aceptación real es el CDR de SUNAT. Falta configurar: RUC del negocio y envío (asistente local o proveedor)."],
  },
  {
    id: "informes",
    title: "Informes",
    where: "Menú → Informes",
    href: "/informes",
    permission: "reports",
    keywords: ["informes", "reportes", "reporte de ventas", "ventas por dia", "ventas por producto", "ventas por marca", "ver ventas por marca", "ventas por usuario", "ventas por medio de pago", "rentabilidad", "utilidad", "exportar", "excel", "pdf", "estadisticas", "graficos"],
    what: "Ventas (por día, producto, marca, medio de pago, usuario), Rentabilidad, Compras (por proveedor, fecha, documentos), Inventario, Caja (medios de pago, movimientos, cierres) y Clientes (mejores clientes, créditos), con gráfico y totales.",
    how: ["Elige el tipo en el panel lateral, el rango (Ayer, Últimos 7 días, Este mes, Mes anterior o fechas) y filtros.", "Exporta a Excel/CSV o PDF."],
  },
  {
    id: "informes-inventario",
    title: "Informes de inventario",
    where: "Menú → Inventario y almacén → Informes de inventario",
    href: "/inventario/informes",
    permission: "reports",
    keywords: ["informes de inventario", "existencias", "informe de mermas", "informe de ajustes", "informe de transferencias", "informe de conteo", "productos a vencer informe"],
    what: "Existencias, entradas, salidas, transferencias, ajustes, mermas, inventario ciego, corrección, faltas y sobras y productos a vencer.",
    how: ["Elige el informe y filtra por fechas o almacén."],
  },
  {
    id: "panel",
    title: "Panel principal",
    where: "Menú → General → Panel principal",
    href: "/",
    keywords: ["panel principal", "inicio", "dashboard", "pantalla de inicio", "resumen", "ganancia estimada", "ventas del dia"],
    what: "Resumen del día: ventas y operaciones (vs. ayer), ingresos y egresos de caja, ganancia estimada, productos, stock bajo y agotados, ventas de 7 días, estado de caja, medios de pago, últimas ventas y compras recientes.",
    how: ["Se actualiza solo; toca un cuadro para ir al detalle."],
  },

  /* ───────────── Configuración ───────────── */
  {
    id: "conf-negocio",
    title: "Datos del negocio, logo y portada",
    where: "Configuración → Negocio",
    href: "/configuracion",
    permission: "settings",
    keywords: ["datos del negocio", "nombre del negocio", "ruc del negocio", "logo", "portada", "direccion del negocio", "telefono del negocio", "moneda", "datos del ticket"],
    what: "Nombre, RUC, moneda, dirección, teléfono, correo (salen en el ticket), logo y portada de la pantalla de inicio de sesión.",
    how: ["Configuración → **Negocio**, cambia y guarda. Logo cuadrado (PNG/JPG); portada horizontal (1600 × 900)."],
  },
  {
    id: "conf-apariencia",
    title: "Apariencia (color del sistema)",
    where: "Configuración → Apariencia",
    href: "/configuracion",
    permission: "settings",
    keywords: ["apariencia", "color del sistema", "tema", "cambiar color", "modo oscuro", "negro", "azul", "morado"],
    what: "Cambia el color del menú y del sistema (azul, celeste, verde claro, negro, morado, violeta).",
    how: ["Configuración → **Apariencia** y elige el color."],
  },
  {
    id: "conf-medios-pago",
    title: "Medios de pago",
    where: "Configuración → Medios de pago",
    href: "/configuracion",
    permission: "settings",
    keywords: ["medios de pago", "agregar yape", "agregar plin", "metodo de pago nuevo", "formas de pago", "tarjeta", "transferencia"],
    what: "Los métodos que aparecen al cobrar: efectivo, Yape, Plin, tarjeta, transferencia… puedes agregar los tuyos.",
    how: ["Configuración → **Medios de pago** → Nuevo método (ej. Yape) y guarda."],
  },
  {
    id: "conf-sucursales",
    title: "Sucursales y cajas",
    where: "Configuración → Sucursales y cajas",
    href: "/configuracion",
    permission: "settings",
    keywords: ["sucursal", "sucursales", "nueva sucursal", "local", "otro local", "crear caja", "cajas", "nueva caja", "cambiar de sucursal", "lugar de trabajo"],
    what: "Tus locales con sus cajas. Una sucursal nueva se crea con su almacén y su caja. También eliges dónde estás trabajando.",
    how: ["Configuración → **Sucursales y cajas** → Nueva sucursal o agrega cajas.", "Para cambiar tu lugar de trabajo, elige la sucursal."],
  },
  {
    id: "conf-almacenes",
    title: "Crear almacenes",
    where: "Configuración → Almacenes",
    href: "/configuracion",
    permission: "settings",
    keywords: ["crear almacen", "nuevo almacen", "agregar almacen", "elegir almacen", "almacen principal"],
    what: "Crea almacenes y elige el que usas.",
    how: ["Configuración → **Almacenes** → crea o elige."],
  },
  {
    id: "conf-unidades",
    title: "Unidades y conversiones",
    where: "Configuración → Unidades",
    href: "/configuracion",
    permission: "settings",
    keywords: ["unidades", "unidad de medida", "kilogramo", "gramo", "litro", "conversion", "nueva unidad", "crear unidad"],
    what: "Unidades de peso, volumen y conteo (und, kg, g, L, ml, m…) y sus conversiones.",
    how: ["Configuración → **Unidades**: agrega símbolo y nombre."],
  },
  {
    id: "conf-usuarios",
    title: "Usuarios, roles y permisos",
    where: "Configuración → Usuarios y permisos",
    href: "/configuracion",
    permission: "users",
    keywords: ["usuarios", "crear usuario", "nuevo usuario", "permisos", "roles", "cajero", "vendedor", "almacenero", "encargado", "administrador", "contrasena", "cambiar contrasena", "dar permiso", "quitar permiso", "asignar caja"],
    what: "Usuarios del negocio con su rol (Dueño, Administrador, Encargado, Cajero, Almacenero, Vendedor), su caja y sus permisos.",
    how: ["Configuración → **Usuarios y permisos** → nuevo usuario con nombre, usuario, contraseña y rol.", "Asígnale su caja.", "Ajusta permisos por rol o personales (si tiene permisos personalizados, no usa los del rol)."],
    tips: ["Solo el dueño o un administrador gestionan usuarios. El dueño tiene acceso total y no se puede eliminar."],
  },
  {
    id: "conf-impresion",
    title: "Impresión y SUNAT (asistente Fadey Impresión)",
    where: "Configuración → Impresión y SUNAT",
    href: "/configuracion",
    permission: "settings",
    keywords: ["ticketera", "impresora", "imprimir", "no imprime", "asistente de impresion", "fadey impresion", "papel 80mm", "58mm", "certificado digital", "clave sol", "usuario sol", "configurar sunat", "asistente local"],
    what: "Conecta la ticketera (USB o red) y los datos SUNAT (usuario y clave SOL, certificado .pfx) del asistente local que imprime y emite boletas y facturas.",
    how: ["Instala y abre el asistente (Fadey Impresión / Resto FADEY) en la PC.", "Configuración → **Impresión y SUNAT**: elige la ticketera, el ancho del papel (58, 72 u 80 mm) y completa los datos SUNAT."],
    tips: ["Si dice «en espera (sin usuarios en el sistema)», usa «Reintentar servicio de impresión» en el ícono junto al reloj."],
  },
  {
    id: "conf-lector",
    title: "Activar el lector de código",
    where: "Configuración → Lector de código",
    href: "/configuracion",
    permission: "settings",
    keywords: ["activar lector", "activar lector de codigo", "activar pistola", "lector usb", "lector bluetooth", "configurar lector", "probar lector", "pistola de codigo"],
    what: "Activa el lector USB o Bluetooth; aparece el botón verde **Lector** junto a Cámara en todas las pantallas.",
    how: ["Marca **Activar lector de código**.", "El lector debe estar en modo teclado (HID) con Enter al final.", "Haz la prueba: toca el campo y escanea un código."],
  },
  {
    id: "conf-copias",
    title: "Copias de seguridad",
    where: "Configuración → Copias de seguridad",
    href: "/configuracion",
    permission: "backup",
    keywords: ["copia de seguridad", "backup", "respaldo", "descargar copia", "restaurar copia", "guardar informacion", "guardar copia", "copia informacion"],
    what: "Descarga una copia de toda la información. El servidor también hace una copia automática diaria y guarda las últimas 7.",
    how: ["Configuración → **Copias de seguridad** → crea y descarga la copia (.db); guárdala en un lugar seguro (ej. Google Drive)."],
    tips: ["Restaurar se pide al soporte de Fadey Solutions (el servidor debe estar detenido)."],
  },
  {
    id: "conf-borrar",
    title: "Borrar todos los datos",
    where: "Configuración → Copias de seguridad → Borrar todos los datos",
    href: "/configuracion",
    permission: "backup",
    keywords: ["borrar todos los datos", "empezar de cero", "reiniciar sistema", "limpiar datos", "eliminar todo"],
    what: "Zona de peligro: vacía todo el sistema. Pide la contraseña de configuración y una confirmación.",
    how: ["Saca antes una copia de seguridad.", "Configuración → Copias de seguridad → **Borrar todos los datos**, contraseña de configuración y confirmar."],
  },
  {
    id: "academia",
    title: "Academia (videos tutoriales)",
    where: "Menú → Capacitación → Academia",
    href: "/academia",
    keywords: ["academia", "fadey academia", "capacitacion", "capacitarme", "tutorial", "tutoriales", "video tutorial", "videos", "ver video", "aprender", "aprender a usar", "curso", "clases", "como aprendo", "induccion", "entrenar personal", "capacitar cajero", "capacitar", "capacito", "capacitar personal", "capacito a un cajero", "capacitar a un cajero", "capacitar a mi personal", "ensenar a usar", "entrenar al cajero"],
    what: "20 videos cortos de Punto Fadey, uno por módulo, que se ven dentro del sistema. Cada usuario tiene su propio avance.",
    how: [
      "Entra a **Academia** en el menú.",
      "Pulsa **Continuar aprendiendo** (te lleva al siguiente video sin completar) o busca el tema y toca la tarjeta.",
      "Al terminar el video se marca solo como completado; también puedes pulsar **Marcar como completado** o **Volver a ver**.",
    ],
    tips: ["Videos: 1 Panel principal · 2 Caja · 3 Ingreso de caja · 4 Egreso de caja · 5 Historial de ventas · 6 Productos y marcas · 7 Almacenes · 8 Inventario y kardex · 9 Alertas de stock · 10 Informes de inventario · 11 Proveedores · 12 Requerimiento · 13 Recepción · 14 Historial de compras · 15 Clientes · 16 Historial de clientes · 17 Comprobantes · 18 Informes · 19 Configuración · 20 PIX.", "Para capacitar a un cajero nuevo: que entre con su usuario y siga la Academia; su avance queda guardado."],
  },
  {
    id: "academia-admin",
    title: "Administrar los videos de la Academia",
    where: "Academia → Administrar (solo en modo configuración)",
    href: "/academia",
    keywords: ["agregar video", "subir video", "cambiar video", "editar video", "ocultar video", "ordenar videos", "administrar academia", "enlace de youtube"],
    what: "Agregar, editar, ordenar, ocultar o cambiar el enlace de YouTube de los videos. Solo lo puede hacer el administrador maestro (modo configuración); el dueño y los demás usuarios solo se capacitan.",
    how: ["Entra en modo configuración (usuario vacío y contraseña de configuración).", "Academia → **Administrar** → Agregar video, Pegar lista, Editar, Enlace, flechas para ordenar o Activo/Inactivo."],
  },
  {
    id: "pix",
    title: "PIX, el asistente",
    where: "Botón PIX del encabezado",
    href: "/",
    keywords: ["pix", "asistente", "que es pix", "como uso pix", "la ia", "chat"],
    what: "Tu asistente: responde con los datos del negocio, explica cada función, da consejos para crecer, busca precios del mercado y hace cambios con tu confirmación. El número en su botón son las alertas del día.",
    how: ["Toca **PIX** y escribe con tus palabras, o toca una sugerencia.", "Para cambios (productos, caja, mermas, clientes) te muestra una vista previa y aplica solo si pulsas el botón."],
  },
]

/** Nombre de la pantalla de cada ruta (para el botón «Ir a …»). */
export const SCREEN: Record<string, string> = {
  "/": "Panel principal",
  "/ventas": "Caja",
  "/caja/egreso": "Egreso de caja",
  "/caja/ingreso": "Ingreso de caja",
  "/caja/cierre": "Cierre de caja",
  "/caja/historial": "Historial de caja",
  "/ventas/historial": "Historial de ventas",
  "/ventas/sincronizar": "Ventas por sincronizar",
  "/productos": "Productos y marcas",
  "/productos/nuevo": "Nuevo producto",
  "/inventario/almacenes": "Almacenes",
  "/inventario/conteo": "Inventario y kardex",
  "/inventario/conteo?v=kardex": "Kardex",
  "/inventario/conteo?v=mermas": "Mermas y pérdidas",
  "/inventario/alertas": "Alertas de stock",
  "/inventario/informes": "Informes de inventario",
  "/compras/proveedores": "Proveedores",
  "/compras/requerimiento": "Requerimiento",
  "/compras/recepcion": "Recepción",
  "/compras/por-pagar": "Pago pendiente",
  "/compras/historial": "Historial de compras",
  "/clientes": "Clientes",
  "/clientes/historial": "Historial de clientes",
  "/facturacion": "Comprobantes",
  "/informes": "Informes",
  "/configuracion": "Configuración",
  "/academia": "Academia",
}

/* ───────────── Búsqueda ───────────── */

function allowed(ctx: TenantContext, f: Feature) {
  if (f.anyOf?.length) return f.anyOf.some((p) => can(ctx.role, p, ctx.grants))
  return !f.permission || can(ctx.role, f.permission, ctx.grants)
}

/** Verbos conjugados → infinitivo («abro la caja» = «abrir caja», «fío» = «fiar»). */
const VERBS: Record<string, string> = {
  abro: "abrir", abre: "abrir", abrimos: "abrir", cierro: "cerrar", cierra: "cerrar", cerramos: "cerrar", vendo: "vender", vende: "vender", vendemos: "vender",
  cobro: "cobrar", cobra: "cobrar", cobramos: "cobrar", fio: "fiar", fia: "fiar", fiamos: "fiar", anulo: "anular", anula: "anular", devuelvo: "devolver", devuelve: "devolver",
  creo: "crear", crea: "crear", creamos: "crear", cambio: "cambiar", cambia: "cambiar", elimino: "eliminar", elimina: "eliminar", borro: "borrar", borra: "borrar",
  subo: "subir", sube: "subir", cargo: "cargar", carga: "cargar", vinculo: "vincular", vincula: "vincular", paso: "pasar", pasa: "pasar", muevo: "mover", mueve: "mover",
  corrijo: "corregir", corrige: "corregir", ajusto: "ajustar", ajusta: "ajustar", armo: "armar", arma: "armar", pago: "pagar", paga: "pagar", pagamos: "pagar",
  registro: "registrar", registra: "registrar", agrego: "agregar", agrega: "agregar", anado: "agregar", quito: "quitar", quita: "quitar", activo: "activar", activa: "activar",
  reimprimo: "reimprimir", imprimo: "imprimir", imprime: "imprimir", dejo: "dejar", deja: "dejar", saco: "sacar", saca: "sacar", pongo: "poner", pone: "poner",
  emito: "emitir", emite: "emitir", hago: "hacer", hace: "hacer", hacemos: "hacer", doy: "dar", da: "dar", junto: "juntar", uno: "unir", une: "unir", configuro: "configurar",
  restauro: "restaurar", recupero: "recuperar", exporto: "exportar", descargo: "descargar", cuento: "contar", empiezo: "empezar", inicio: "iniciar", entro: "entrar",
  recibo: "recibir", recibe: "recibir", recibimos: "recibir", debo: "deber", debe: "deber", deben: "deber", debemos: "deber", guardo: "guardar", guarda: "guardar",
  uso: "usar", usa: "usar", consulto: "consultar", reviso: "revisar", revisa: "revisar", compro: "comprar", compra: "comprar", vencio: "vencer", vencieron: "vencer", vencidos: "vencido",
  edito: "editar", modifico: "modificar", actualizo: "actualizar", escaneo: "escanear", leo: "leer", veo: "ver", busco: "buscar", rechaza: "rechazar", rechazo: "rechazar",
}

/** Palabras que no ayudan a elegir la función. */
const STOPS = new Set("el la los las un una unos unas de del al a y o mi mis su sus tu tus lo le les se me nos que con por para en es".split(" "))

const SYN: Record<string, string> = {
  fiado: "fiar", fiados: "fiar", boletas: "boleta", facturas: "factura", impresora: "ticketera", pistola: "lector", escaner: "lector", scanner: "lector",
  bodega: "almacen", deposito: "almacen", mercaderia: "stock", existencias: "stock", reporte: "informe", reportes: "informes", plata: "dinero",
}

/** Normaliza: sin tildes, verbos en infinitivo, sinónimos y sin artículos. */
function normalize(text: string) {
  return fold(text)
    .split(" ")
    .map((w) => VERBS[w] ?? SYN[w] ?? w)
    .filter((w) => w && !STOPS.has(w))
}

const singular = (w: string) => (w.length > 4 && w.endsWith("es") && !w.endsWith("ses") ? w.slice(0, -2) : w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w)

/** Índice: cada palabra clave normalizada (en singular) por función. */
const INDEX = FEATURES.map((f) => ({
  f,
  keys: [...new Map(f.keywords.map((k) => normalize(k).map(singular)).filter((k) => k.length).map((k) => [k.join(" "), k])).values()],
  title: normalize(f.title).map(singular),
}))

function score(entry: (typeof INDEX)[number], words: Set<string>) {
  // Gana la frase clave más precisa que aparezca completa (en cualquier orden); cada otra coincidencia suma poco.
  const hits = entry.keys.filter((key) => key.every((w) => words.has(w))).map((key) => 8 + key.length * 6)
  if (!hits.length) return 0
  let s = Math.max(...hits) + (hits.length - 1)
  // Palabras del título que aparecen en la pregunta.
  const titleHits = entry.title.filter((w) => w.length > 3 && words.has(w)).length
  s += titleHits
  return s
}

export type HelpHit = { feature: Feature; allowed: boolean; score: number }

export function findHelp(ctx: TenantContext, question: string): HelpHit | null {
  const words = new Set(normalize(question).map(singular))
  let best: HelpHit | null = null
  for (const entry of INDEX) {
    const s = score(entry, words)
    if (s > 0 && (!best || s > best.score)) best = { feature: entry.f, allowed: allowed(ctx, entry.f), score: s }
  }
  return best && best.score >= 14 ? best : null
}

export type HelpKind = "where" | "purpose" | "how" | "general"

export function helpKind(question: string): HelpKind {
  const q = fold(question)
  if (/^donde\b|\bdonde (esta|estan|encuentro|veo|se ve|queda|hay)|\ben que (parte|menu|pantalla|modulo)\b|\bcomo (llego|entro|encuentro)\b/.test(q)) return "where"
  if (/para que (sirve|sirven|es|se usa)|que (es|son|hace|significa)\b|que funcion/.test(q)) return "purpose"
  if (/\bcomo\b|\bpasos\b|ensena|explica|\bprocedimiento\b/.test(q)) return "how"
  return "general"
}

/** Respuesta según lo que se preguntó. */
export function helpText(f: Feature, kind: HelpKind) {
  const where = `📍 **Dónde:** ${f.where}`
  const steps = f.how.map((h, i) => `${i + 1}. ${h}`)
  const tips = (f.tips ?? []).map((t) => `💡 ${t}`)
  if (kind === "where") return [`**${f.title}**`, where, "", f.what].join("\n")
  if (kind === "purpose") return [`**${f.title}** — ${f.what}`, "", where, "", "**Cómo se usa:**", ...steps.slice(0, 2), ...(tips.length ? ["", tips[0]] : [])].join("\n")
  return [`**${f.title}**`, f.what, "", "**Cómo se hace:**", ...steps, "", where, ...(tips.length ? ["", ...tips] : [])].join("\n")
}
