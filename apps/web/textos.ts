// Catálogo de textos de interfaz del armazón (tarea 7.4, bloque 1). Requisitos 5.1, 5.4, 5.5, 5.6, 5.7, 5.9, 6.8, 9.1, 9.4, 10.1, 14.9, 18.4 y 18.7.
//
// Son solo datos: cadenas congeladas, sin funciones, sin plantillas y sin importaciones. Ningún componente escribe a mano un texto de interfaz de la tarea 7.4; lo
// toma de aquí, para que el literal exacto de un requisito exista una sola vez y para poder comprobar en una prueba que cada oración tiene 25 palabras o menos
// (Requisito 18.7; design.md, "Pruebas unitarias y de ejemplo").
//
// No se repite nada que ya exista:
//   - "No disponible" es `NO_DISPONIBLE` de `format/dates.ts` (Requisitos 9.3 y 9.5). Quien lo necesite lo importa de allí.
//   - "Sin dato" es `SIN_DATO` de `format/money.ts` y los textos del Indicador_de_Datos están en `meter/datos.ts`: no son de esta tarea.
//   - Los textos de la Portada (por ejemplo "Página no disponible", Requisito 1.5), de las alertas, del mapa y de la sincronización son de sus tareas.
//
// Los textos con un valor que cambia (el número de página, una fecha, un nombre) no son plantillas de este archivo: la vista concatena el valor con el texto fijo. Un
// texto externo (título, fuente, referencia) nunca pasa por aquí ni se inserta como HTML; Preact lo escapa (ver `format/sanitize.ts`).

/** Nombre de la aplicación. Es el mismo que muestra la pantalla de carga en `index.html` (una prueba lo comprueba). */
export const NOMBRE_DE_LA_APLICACION = 'Teletexto 2.0';

/**
 * Etiqueta_de_Prueba: texto EXACTO que exige el Requisito 10.1 (también 10.4 a 10.7). Con guion simple, mayúsculas y un solo espacio entre palabras.
 * Es la única definición de este literal en el código del cliente.
 */
export const ETIQUETA_DE_PRUEBA = 'DATOS DE PRUEBA - NO OFICIAL';

export const TEXTOS = Object.freeze({
  /** Controles de navegación: teclado numérico en pantalla y acciones "Inicio" y "Atrás" (Requisitos 5.1, 5.6, 5.7 y 5.9). */
  navegacion: Object.freeze({
    /** Nombre accesible del grupo de teclas 0 a 9 (Requisito 5.1). */
    tecladoNumerico: 'Teclado numérico',
    /** Nombre accesible de lo que se va digitando, con marcadores en los dígitos que faltan (Requisito 5.9). */
    numeroQueSeIngresa: 'Número que se está ingresando',
    /** Acción que lleva a la Portada (Requisito 5.6). */
    inicio: 'Inicio',
    /** Acción que vuelve a la página anterior de la sesión (Requisitos 5.7 y 5.8). */
    atras: 'Atrás',
  }),

  /** Estructura de una página y sus Metadatos_de_Página (Requisitos 9.1, 9.4 y 18.4). */
  pagina: Object.freeze({
    /** Nombre accesible del Número_de_Página, el primero que anuncia un lector de pantalla (Requisito 18.4). */
    numeroDePagina: 'Número de página',
    /** Nombre accesible del bloque de metadatos, el último de los tres (Requisito 18.4). */
    metadatos: 'Metadatos de la página',
    /** Etiquetas de los tres metadatos que debe mostrar toda página (Requisito 9.1). */
    fuenteOficial: 'Fuente oficial',
    fechaDePublicacion: 'Fecha de publicación',
    fechaDeActualizacion: 'Fecha de última actualización',
    /** Texto del enlace al documento oficial original (Requisito 9.4). */
    verDocumentoOriginal: 'Ver documento original',
    /** Aviso para lectores de pantalla: el enlace abre una pestaña nueva (Requisito 9.4). */
    seAbreEnPestanaNueva: 'Se abre en una pestaña nueva',
  }),

  /** Estados y errores de la pantalla (Requisitos 5.4, 5.5, 6.8 y 14.9). */
  mensajes: Object.freeze({
    /** Mientras se pide una página. */
    cargando: 'Cargando la página',
    /** Título del mensaje cuando el número no corresponde a ninguna página (Requisitos 5.4 y 5.13). */
    paginaNoEncontrada: 'Página no encontrada',
    /** Explica que la página no existe (Requisitos 6.8 y 1.6). */
    paginaNoExiste: 'Esa página no existe.',
    /** Acción para volver a la Portada desde el mensaje anterior (Requisitos 5.4 y 1.6). */
    volverAPortada: 'Volver a Portada',
    /** Fallo de carga de la página pedida (Requisito 5.5). */
    noSePudoCargar: 'No se pudo cargar la página.',
    /** Fallo definitivo sin copia guardada (Requisito 14.9). */
    sinConexionNiContenido: 'No hay conexión ni contenido guardado para esta página.',
    /** Acción para reintentar a mano (Requisitos 5.5 y 14.9). */
    reintentar: 'Reintentar',
  }),
});
