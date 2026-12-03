// Análisis del bundle del cliente (tarea 14.5, Requisitos 15.4 y 15.5). Funciones puras: reciben el contenido de los archivos y
// devuelven hallazgos. No leen el disco, no ejecutan nada y no usan la red, así que se prueban con archivos en memoria.
//
// No usa un analizador de JavaScript (decisión de la tarea: sin dependencias nuevas). Por eso cada regla se apoya en algo que sí
// se puede comprobar con seguridad en texto: valores literales, URL literales, nombres de las interfaces de red y la procedencia
// de los módulos que declara el source map. Una URL armada en tiempo de ejecución no se puede ver con este análisis: lo respalda
// la CSP (`connect-src 'self'` en public/_headers).
import { posix, relative, resolve, sep } from 'node:path';
import {
  EXCEPCIONES_RED,
  EXTENSIONES_DE_CODIGO,
  EXTENSIONES_JS,
  FUENTES_PERMITIDAS,
  FUENTES_VIRTUALES_VITE,
  HOSTS_RESUMIDOR_IA,
  LONGITUD_MINIMA_VALOR_ENTORNO,
  NAMESPACES_PERMITIDOS,
  PAQUETES_DE_IA,
  PREFIJO_CANARIO,
  RUTAS_DE_SERVIDOR,
  VARIABLES_SOLO_SERVIDOR,
} from './constantes.ts';

export type Regla =
  | 'sin_archivos'
  | 'clave_pem'
  | 'clave_jwk_privada'
  | 'canario'
  | 'variable_servidor'
  | 'valor_servidor'
  | 'resumidor_ia'
  | 'destino_externo'
  | 'red_fetch'
  | 'red_xmlhttprequest'
  | 'red_sendbeacon'
  | 'red_websocket'
  | 'red_eventsource'
  | 'red_importscripts'
  | 'import_dinamico'
  | 'sourcemap_en_artefacto'
  | 'modulo_no_permitido';

export interface Hallazgo {
  readonly regla: Regla;
  /** Ruta relativa del archivo, con `/`. `(bundle)` cuando el hallazgo no es de un archivo. */
  readonly archivo: string;
  readonly linea: number;
  readonly columna: number;
  /** Texto para el equipo. Nunca incluye el valor de un secreto ni la ruta ni la consulta de una URL. */
  readonly detalle: string;
}

export interface ArchivoBundle {
  /** Ruta relativa a la carpeta del bundle, con `/`. */
  readonly ruta: string;
  readonly contenido: string;
}

export interface OpcionesAnalisis {
  /** Entorno del proceso. Si una variable del servidor tiene valor, se busca ese valor en el bundle. */
  readonly entorno?: Readonly<Record<string, string | undefined>>;
  /** En la compilación temporal los source maps son esperados. En el artefacto final son una infracción. */
  readonly esCompilacionTemporal?: boolean;
}

const EN_BUNDLE = '(bundle)';

function posicion(texto: string, indice: number): { linea: number; columna: number } {
  let linea = 1;
  let inicioLinea = 0;
  for (let i = texto.indexOf('\n'); i !== -1 && i < indice; i = texto.indexOf('\n', i + 1)) {
    linea += 1;
    inicioLinea = i + 1;
  }
  return { linea, columna: indice - inicioLinea + 1 };
}

const extensionDe = (ruta: string): string => {
  const nombre = ruta.slice(ruta.lastIndexOf('/') + 1);
  const punto = nombre.lastIndexOf('.');
  return punto <= 0 ? '' : nombre.slice(punto).toLowerCase();
};

const hallazgo = (regla: Regla, archivo: string, texto: string, indice: number, detalle: string): Hallazgo => ({
  regla,
  archivo,
  ...posicion(texto, indice),
  detalle,
});

const escaparRegExp = (texto: string): string => texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------------------------------------------------------------------
// Secretos
// ---------------------------------------------------------------------------------------------------------------------------

/** Cabecera de una clave privada PEM (RSA, EC, PKCS#8, OpenSSH, PGP...). */
const CABECERA_PEM = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g;
/**
 * Parámetro privado `d` de un JWK: entre comillas o como clave de un objeto, con 43 o más caracteres base64url (una clave P-256
 * mide 43). Las rutas SVG tienen espacios, puntos o comas, así que no coinciden. Además se exige `kty` cerca: un `"d"` sin
 * `kty` no es una clave.
 */
const PARAMETRO_D_JWK = /(?<![\w$])["']?d["']?\s*:\s*["']([A-Za-z0-9_-]{43,})["']/g;
const KTY_JWK = /["']?kty["']?\s*:/;
const VENTANA_JWK = 1000;
const CANARIO_CUALQUIERA = new RegExp(`${escaparRegExp(PREFIJO_CANARIO)}[A-Za-z0-9_-]*`, 'g');

function variantesDelValor(valor: string): string[] {
  const buffer = Buffer.from(valor, 'utf8');
  const variantes = new Set<string>([
    valor,
    JSON.stringify(valor).slice(1, -1),
    encodeURIComponent(valor),
    buffer.toString('base64'),
    buffer.toString('base64url'),
  ]);
  return [...variantes].filter((variante) => variante.length >= LONGITUD_MINIMA_VALOR_ENTORNO);
}

function analizarSecretos(archivo: ArchivoBundle, entorno: Readonly<Record<string, string | undefined>>): Hallazgo[] {
  const { ruta, contenido } = archivo;
  const encontrados: Hallazgo[] = [];

  for (const m of contenido.matchAll(CABECERA_PEM)) {
    encontrados.push(hallazgo('clave_pem', ruta, contenido, m.index, 'Cabecera de clave privada PEM.'));
  }

  for (const m of contenido.matchAll(PARAMETRO_D_JWK)) {
    const ventana = contenido.slice(Math.max(0, m.index - VENTANA_JWK), m.index + m[0].length + VENTANA_JWK);
    if (KTY_JWK.test(ventana)) {
      encontrados.push(
        hallazgo('clave_jwk_privada', ruta, contenido, m.index, `Parámetro privado «d» de un JWK (${m[1]?.length ?? 0} caracteres).`),
      );
    }
  }

  for (const m of contenido.matchAll(CANARIO_CUALQUIERA)) {
    encontrados.push(hallazgo('canario', ruta, contenido, m.index, `Valor canario de prueba «${m[0].slice(PREFIJO_CANARIO.length)}».`));
  }

  for (const variable of VARIABLES_SOLO_SERVIDOR) {
    const nombre = new RegExp(`(?<![A-Za-z0-9_])${escaparRegExp(variable)}(?![A-Za-z0-9_])`, 'g');
    for (const m of contenido.matchAll(nombre)) {
      encontrados.push(hallazgo('variable_servidor', ruta, contenido, m.index, `Nombre de la variable del servidor ${variable}.`));
    }
    const valor = entorno[variable];
    if (valor === undefined || valor.length < LONGITUD_MINIMA_VALOR_ENTORNO) continue;
    for (const variante of variantesDelValor(valor)) {
      const indice = contenido.indexOf(variante);
      if (indice !== -1) {
        encontrados.push(hallazgo('valor_servidor', ruta, contenido, indice, `Valor de la variable del servidor ${variable} (no se muestra).`));
        break;
      }
    }
  }
  return encontrados;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Destinos externos
// ---------------------------------------------------------------------------------------------------------------------------

const URL_ABSOLUTA = /\b(?:https?|wss?|ftp):\/\/[^\s"'`<>()\\{}|^,;]+/gi;
/** `//host/ruta` como valor de un atributo HTML o dentro de `url(...)` y `@import` de CSS. */
const URL_SIN_ESQUEMA = /(?:\b(?:src|href|action|poster|data|formaction|srcset)\s*=\s*["']?|url\(\s*["']?|@import\s*["']?)(\/\/[^\s"'>)]+)/gi;

function origenDe(url: string): string {
  try {
    return new URL(url.startsWith('//') ? `https:${url}` : url).origin;
  } catch {
    return 'destino no analizable';
  }
}
function hostDe(url: string): string {
  try {
    return new URL(url.startsWith('//') ? `https:${url}` : url).hostname;
  } catch {
    return '';
  }
}

function analizarDestinos(archivo: ArchivoBundle): Hallazgo[] {
  const { ruta, contenido } = archivo;
  const encontrados: Hallazgo[] = [];
  const registrar = (url: string, indice: number): void => {
    if (NAMESPACES_PERMITIDOS.includes(url)) return;
    const esIA = HOSTS_RESUMIDOR_IA.some((patron) => patron.test(hostDe(url)));
    encontrados.push(
      hallazgo(
        esIA ? 'resumidor_ia' : 'destino_externo',
        ruta,
        contenido,
        indice,
        esIA
          ? `Solicitud directa a un proveedor de IA (${origenDe(url)}). El cliente no puede invocar al Resumidor_IA (Requisito 15.5).`
          : `Destino externo no autorizado (${origenDe(url)}).`,
      ),
    );
  };
  for (const m of contenido.matchAll(URL_ABSOLUTA)) registrar(m[0], m.index);
  for (const m of contenido.matchAll(URL_SIN_ESQUEMA)) {
    const url = m[1];
    if (url !== undefined) registrar(url, m.index + m[0].length - url.length);
  }
  return encontrados;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Mecanismos de red
// ---------------------------------------------------------------------------------------------------------------------------

/** `fetch` como identificador o propiedad (`self.fetch`, `window.fetch`, `fetch(`, `const f = fetch`). */
const IDENTIFICADOR_FETCH = /(?<![\w$])fetch(?![\w$])/g;
/** `self['fetch']` y variantes con corchetes. */
const FETCH_CON_CORCHETES = /\[\s*(["'`])fetch\1\s*\]/g;
const MECANISMOS_SIMPLES: ReadonlyArray<{ regla: Regla; patron: RegExp; nombre: string }> = [
  { regla: 'red_xmlhttprequest', patron: /(?<![\w$])XMLHttpRequest(?![\w$])/g, nombre: 'XMLHttpRequest' },
  { regla: 'red_sendbeacon', patron: /(?<![\w$])sendBeacon(?![\w$])/g, nombre: 'sendBeacon' },
  { regla: 'red_websocket', patron: /(?<![\w$])WebSocket(?![\w$])/g, nombre: 'WebSocket' },
  { regla: 'red_eventsource', patron: /(?<![\w$])EventSource(?![\w$])/g, nombre: 'EventSource' },
  { regla: 'red_importscripts', patron: /(?<![\w$])importScripts(?![\w$])/g, nombre: 'importScripts' },
];
/** `import(...)`. No coincide con `import.meta` ni con una propiedad llamada `import`. */
const IMPORT_DINAMICO = /(?<![\w$.])import\s*\(/g;

/** Rangos del texto cubiertos por una excepción de red concreta. Cada excepción exige su función y su contexto. */
function rangosExceptuados(contenido: string, mecanismo: 'fetch'): Array<readonly [number, number]> {
  const rangos: Array<readonly [number, number]> = [];
  for (const excepcion of EXCEPCIONES_RED) {
    if (excepcion.mecanismo !== mecanismo || !excepcion.contexto.test(contenido)) continue;
    for (const m of contenido.matchAll(excepcion.funcion)) rangos.push([m.index, m.index + m[0].length]);
  }
  return rangos;
}

function analizarRed(archivo: ArchivoBundle): Hallazgo[] {
  const { ruta, contenido } = archivo;
  const encontrados: Hallazgo[] = [];
  const exceptuados = rangosExceptuados(contenido, 'fetch');
  const enExcepcion = (indice: number): boolean => exceptuados.some(([desde, hasta]) => indice >= desde && indice < hasta);

  for (const m of contenido.matchAll(IDENTIFICADOR_FETCH)) {
    const antes = contenido[m.index - 1];
    const despues = contenido[m.index + 5];
    // `"fetch"` solo, como cadena (por ejemplo el nombre del evento de un service worker), no es una llamada.
    const esCadenaSola = antes !== undefined && despues === antes && (antes === '"' || antes === "'" || antes === '`');
    if (esCadenaSola || enExcepcion(m.index)) continue;
    encontrados.push(hallazgo('red_fetch', ruta, contenido, m.index, 'Uso de fetch fuera de las excepciones aprobadas.'));
  }
  for (const m of contenido.matchAll(FETCH_CON_CORCHETES)) {
    encontrados.push(hallazgo('red_fetch', ruta, contenido, m.index, 'Acceso a fetch con corchetes.'));
  }
  for (const { regla, patron, nombre } of MECANISMOS_SIMPLES) {
    for (const m of contenido.matchAll(patron)) {
      encontrados.push(hallazgo(regla, ruta, contenido, m.index, `Uso de ${nombre} en el cliente.`));
    }
  }
  for (const m of contenido.matchAll(IMPORT_DINAMICO)) {
    encontrados.push(hallazgo('import_dinamico', ruta, contenido, m.index, 'Import dinámico: no se puede comprobar su destino.'));
  }
  return encontrados;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Bundle completo
// ---------------------------------------------------------------------------------------------------------------------------

const SOURCEMAP_URL = /[#@]\s*sourceMappingURL\s*=/g;

/**
 * Analiza todos los archivos de un bundle. Lista vacía, o sin ningún archivo de código, es un hallazgo: un análisis que no vio
 * nada no puede dar por bueno el bundle.
 */
export function analizarArchivos(archivos: readonly ArchivoBundle[], opciones: OpcionesAnalisis = {}): Hallazgo[] {
  const entorno = opciones.entorno ?? {};
  const encontrados: Hallazgo[] = [];
  const conCodigo = archivos.filter((a) => EXTENSIONES_DE_CODIGO.includes(extensionDe(a.ruta)));
  if (archivos.length === 0) {
    return [{ regla: 'sin_archivos', archivo: EN_BUNDLE, linea: 0, columna: 0, detalle: 'No hay archivos que analizar.' }];
  }
  if (conCodigo.length === 0) {
    return [{ regla: 'sin_archivos', archivo: EN_BUNDLE, linea: 0, columna: 0, detalle: 'No hay ningún archivo de código (JS, HTML, CSS) que analizar.' }];
  }

  for (const archivo of archivos) {
    const extension = extensionDe(archivo.ruta);
    if (extension === '.map') {
      if (opciones.esCompilacionTemporal !== true) {
        encontrados.push({ regla: 'sourcemap_en_artefacto', archivo: archivo.ruta, linea: 0, columna: 0, detalle: 'Source map en el artefacto final.' });
      }
      continue;
    }
    encontrados.push(...analizarSecretos(archivo, entorno));
    if (opciones.esCompilacionTemporal !== true) {
      for (const m of archivo.contenido.matchAll(SOURCEMAP_URL)) {
        encontrados.push(hallazgo('sourcemap_en_artefacto', archivo.ruta, archivo.contenido, m.index, 'Referencia a un source map en el artefacto final.'));
      }
    }
    if (!EXTENSIONES_DE_CODIGO.includes(extension)) continue;
    encontrados.push(...analizarDestinos(archivo));
    if (EXTENSIONES_JS.includes(extension) || extension === '.html' || extension === '.htm') encontrados.push(...analizarRed(archivo));
  }
  return encontrados;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Procedencia de los módulos (source maps de la compilación temporal)
// ---------------------------------------------------------------------------------------------------------------------------

export type ClasificacionFuente =
  | { readonly permitida: true; readonly justificacion: string }
  | { readonly permitida: false; readonly motivo: string };

/** Decide si una fuente (ruta relativa a la raíz del repositorio, con `/`) puede estar en el bundle del cliente. */
export function clasificarFuente(fuente: string): ClasificacionFuente {
  if (fuente.startsWith('virtual:')) {
    const nombre = fuente.slice('virtual:'.length);
    return FUENTES_VIRTUALES_VITE.includes(nombre)
      ? { permitida: true, justificacion: 'Módulo interno de Vite.' }
      : { permitida: false, motivo: `Módulo virtual no aprobado (${nombre}).` };
  }
  if (fuente.startsWith('../') || posix.isAbsolute(fuente)) {
    return { permitida: false, motivo: 'La fuente está fuera del repositorio.' };
  }
  for (const permitida of FUENTES_PERMITIDAS) {
    if (fuente.startsWith(permitida.prefijo) && !permitida.excluir.some((patron) => patron.test(fuente))) {
      return { permitida: true, justificacion: permitida.justificacion };
    }
  }
  if (RUTAS_DE_SERVIDOR.some((patron) => patron.test(fuente))) {
    return { permitida: false, motivo: 'Código de servidor o herramienta interna dentro del cliente.' };
  }
  if (PAQUETES_DE_IA.some((patron) => patron.test(fuente))) {
    return { permitida: false, motivo: 'SDK de un proveedor de IA dentro del cliente (Requisito 15.5).' };
  }
  return { permitida: false, motivo: 'Módulo no aprobado. Solo se admiten la aplicación web, packages/modelo, Preact y los módulos internos de Vite.' };
}

/**
 * Convierte una entrada `sources` de un source map en una ruta relativa a la raíz del repositorio. `carpetaMapa` es la carpeta
 * del `.map`, donde el mapa resuelve sus rutas. Los módulos virtuales de Vite se devuelven como `virtual:<nombre>`.
 */
export function normalizarFuente(fuente: string, carpetaMapa: string, raiz: string): string {
  const sinMarca = fuente.replace(/^\0/, '');
  if (FUENTES_VIRTUALES_VITE.includes(sinMarca)) return `virtual:${sinMarca}`;
  const relativa = relative(resolve(raiz), resolve(carpetaMapa, fuente));
  return relativa.split(sep).join('/');
}

/** Hallazgos por cada fuente no permitida. Un mapa sin fuentes también es un hallazgo: no se pudo comprobar nada. */
export function analizarFuentes(fuentes: ReadonlyArray<{ readonly mapa: string; readonly fuente: string }>): Hallazgo[] {
  if (fuentes.length === 0) {
    return [{ regla: 'sin_archivos', archivo: EN_BUNDLE, linea: 0, columna: 0, detalle: 'Los source maps no declaran ningún módulo: no se puede comprobar la procedencia.' }];
  }
  const encontrados: Hallazgo[] = [];
  for (const { mapa, fuente } of fuentes) {
    const clasificacion = clasificarFuente(fuente);
    if (!clasificacion.permitida) {
      encontrados.push({ regla: 'modulo_no_permitido', archivo: mapa, linea: 0, columna: 0, detalle: `${fuente}: ${clasificacion.motivo}` });
    }
  }
  return encontrados;
}
