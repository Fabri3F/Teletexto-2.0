// Generadores de fast-check para las pruebas de propiedades de la ingesta (tareas 2.2 y 2.3).
// SOLO PARA PRUEBAS: ningún módulo de producción de `tools/ingest` importa este archivo.
//
// Contenido:
//   - `arbPage` y `arbDataset`: contenido VÁLIDO por construcción (esquemas de @teletexto/modelo y reglas de fechas del Parser).
//   - `arbConjuntoValido` y `archivosDe`: conjuntos de archivos válidos para `loadAll`.
//   - `arbMutacion` y `construirEscenario`: conjuntos con archivos INVÁLIDOS por construcción, con el archivo culpable y el campo esperado.
//   - `permutarClaves`: reordena las claves de un objeto para probar que el impresor es canónico.
//
// Precauciones (tareas 2.2 y 2.3):
//   - Las fechas se generan desde enteros acotados a los años 0000-9999, nunca con `fc.date()` sin límites. Siempre existen en el calendario.
//   - Los textos se miden y se cortan por puntos de código Unicode, no por unidades UTF-16, y nunca llevan sustitutos sueltos.
//   - Los enteros nunca son `-0` (el impresor escribe `0` y se pierde el signo: límite conocido, no se prueba aquí).
//   - Un archivo de más de 1 MiB no se guarda como cadena en el contraejemplo: el escenario lleva solo un descriptor y el texto
//     se arma dentro de `construirEscenario`.
//   - No se generan como inválidos: `esDatoDePrueba` ausente o no booleano (se normaliza a `true`) ni una vigencia con fin igual a inicio.
import {
  CODIGOS_DEPARTAMENTO,
  FUENTES_ALERTA,
  FUENTES_METADATOS,
  MAX_NOMBRE_MENU,
  MAX_REFERENCIA,
  MAX_TITULO_ALERTA,
  MAX_TITULO_PAGINA,
  NIVELES_RIESGO,
  NUMERO_PAGINA_MAXIMO,
  NUMERO_PAGINA_MINIMO,
  type DatasetAlertas,
  type Page,
} from '@teletexto/modelo';
import fc from 'fast-check';
import { TAMANO_MAXIMO_ARCHIVO_BYTES } from './parser.ts';
import { printAlertas, printPage } from './printer.ts';
import type { ContentSet, FileInput, ParseError } from './tipos.ts';

// ------------------------------------------------------------------------------------------------
// Azar reproducible
// ------------------------------------------------------------------------------------------------

/** Generador pseudoaleatorio determinista (mulberry32) para permutar y mezclar a partir de una semilla entera. */
export function crearAzar(semilla: number): () => number {
  let estado = semilla >>> 0;
  return () => {
    estado = (estado + 0x6d2b79f5) >>> 0;
    let t = estado;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mezclar<T>(lista: readonly T[], azar: () => number): T[] {
  const copia = [...lista];
  for (let i = copia.length - 1; i > 0; i--) {
    const j = Math.floor(azar() * (i + 1));
    const auxiliar = copia[i] as T;
    copia[i] = copia[j] as T;
    copia[j] = auxiliar;
  }
  return copia;
}

/**
 * Copia profunda con las claves de cada objeto en otro orden (según `azar`). Las listas conservan su orden y los valores no cambian.
 * Sirve para comprobar que el Pretty_Printer produce el mismo texto sin importar el orden de las claves de entrada.
 */
export function permutarClaves<T>(valor: T, azar: () => number): T {
  if (Array.isArray(valor)) return valor.map((elemento) => permutarClaves(elemento, azar)) as T;
  if (typeof valor === 'object' && valor !== null) {
    const entradas = mezclar(Object.entries(valor), azar).map(([clave, hijo]) => [clave, permutarClaves(hijo, azar)] as const);
    return Object.fromEntries(entradas) as T;
  }
  return valor;
}

// ------------------------------------------------------------------------------------------------
// Textos, enteros y fechas
// ------------------------------------------------------------------------------------------------

// Cada elemento es UN punto de código. Incluye comillas, barra invertida, saltos de línea, separadores Unicode, BOM, nulo y no BMP.
const ESPECIALES = ['"', '\\', '\n', '\r', '\t', '\u0000', '\u007f', '\u2028', '\u2029', '\u00a0', '\ufeff', ' ', '/', '<', '>', '&', "'", 'ñ', 'Ñ', 'á', 'é', 'ü', '日', '本', '😀', '𝒳', '\u{10FFFF}'];

const unidadTexto: fc.Arbitrary<string> = fc.oneof(
  { weight: 6, arbitrary: fc.integer({ min: 0x20, max: 0x7e }).map((n) => String.fromCodePoint(n)) },
  { weight: 3, arbitrary: fc.constantFrom(...ESPECIALES) },
  { weight: 2, arbitrary: fc.integer({ min: 0xa0, max: 0xd7ff }).map((n) => String.fromCodePoint(n)) },
  { weight: 1, arbitrary: fc.integer({ min: 0xe000, max: 0xfffd }).map((n) => String.fromCodePoint(n)) },
  { weight: 1, arbitrary: fc.integer({ min: 0x10000, max: 0x10ffff }).map((n) => String.fromCodePoint(n)) },
);

/** Texto de 1 a `max` PUNTOS DE CÓDIGO (no unidades UTF-16), bien formado. */
export const arbTexto = (max: number): fc.Arbitrary<string> =>
  fc
    .oneof(
      { weight: 4, arbitrary: fc.array(unidadTexto, { minLength: 1, maxLength: max }) },
      // Con frecuencia exacta el largo máximo, para ejercitar el límite del esquema (40, 100, 200 puntos de código...).
      { weight: 1, arbitrary: fc.array(unidadTexto, { minLength: max, maxLength: max }) },
    )
    .map((unidades) => unidades.join(''));

/**
 * `fc.record` sin prototipo nulo. Por defecto fast-check puede generar objetos con prototipo nulo, y `toStrictEqual` los distingue
 * de los objetos normales que devuelve `JSON.parse`: sería un falso fallo de la propiedad.
 */
function registro<T extends Record<string, unknown>>(modelo: { [K in keyof T]: fc.Arbitrary<T[K]> }): fc.Arbitrary<T> {
  return fc.record(modelo, { noNullPrototype: true }) as fc.Arbitrary<T>;
}
/** Verdadero si el texto no tiene sustitutos UTF-16 sueltos, es decir, si se puede escribir como UTF-8 sin perder nada. */
export const estaBienFormado = (texto: string): boolean => !/\p{Cs}/u.test(texto);
/** Entero en [min, max] que nunca es `-0`. */
const entero = (min: number, max: number): fc.Arbitrary<number> => fc.integer({ min, max }).map((n) => (Object.is(n, -0) ? 0 : n));

export type Digitos = 0 | 1 | 2 | 3;

/** Primer instante representable con el formato de `comun.schema.json`: 0000-01-01T00:00:00Z. */
export const MS_MINIMO = Date.parse('0000-01-01T00:00:00.000Z');
/** Tope de los instantes base: deja años de margen antes de 9999 para sumar vigencias. */
export const MS_MAXIMO_BASE = Date.parse('9990-01-01T00:00:00.000Z');

/** AAAA-MM-DDTHH:mm:ss[.s[s[s]]]Z de un instante que ya es múltiplo del paso de `digitos`. */
export function formatearUtc(ms: number, digitos: Digitos): string {
  const iso = new Date(ms).toISOString();
  const base = iso.slice(0, 19);
  return digitos === 0 ? `${base}Z` : `${base}.${iso.slice(20, 20 + digitos)}Z`;
}

export interface InstanteUtc {
  /** Instante exacto representado por `texto`. */
  ms: number;
  digitos: Digitos;
  texto: string;
}

const arbMs = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: MS_MINIMO, max: MS_MAXIMO_BASE }) },
  { weight: 5, arbitrary: fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2035, 0, 1) }) },
);
const arbDigitos = fc.constantFrom<Digitos>(0, 1, 2, 3);

/** Fecha y hora UTC con 0 a 3 dígitos de fracción, siempre existente en el calendario, con el texto que representa exactamente `ms`. */
export const arbInstante: fc.Arbitrary<InstanteUtc> = fc.tuple(arbMs, arbDigitos).map(([ms, digitos]) => {
  const paso = 10 ** (3 - digitos);
  const exacto = Math.floor(ms / paso) * paso;
  return { ms: exacto, digitos, texto: formatearUtc(exacto, digitos) };
});

const arbFechaHora = arbInstante.map((instante) => instante.texto);

/** Fecha de calendario AAAA-MM-DD existente. */
const arbFechaCalendario = arbMs.map((ms) => new Date(ms).toISOString().slice(0, 10));

/** Vigencia válida: `fin` es igual o posterior a `inicio` (se admite igual). */
const arbVigencia = fc
  .tuple(arbInstante, arbDigitos, fc.integer({ min: 0, max: 1000 }), fc.boolean(), fc.integer({ min: 0, max: 3650 }))
  .map(([inicio, digitos, pasos, saltoGrande, dias]) => {
    const paso = 10 ** (3 - digitos);
    const piso = Math.ceil(inicio.ms / paso) * paso;
    const fin = piso + pasos * paso + (saltoGrande ? dias * 86_400_000 : 0);
    return { inicio: inicio.texto, fin: formatearUtc(fin, digitos) };
  });

// ------------------------------------------------------------------------------------------------
// Páginas
// ------------------------------------------------------------------------------------------------

const arbId = arbTexto(30);

const arbMetadatos = registro({
  fuente: fc.constantFrom(...FUENTES_METADATOS),
  publicadoEn: arbFechaHora,
  actualizadoEn: arbFechaHora,
});

const arbNumeroPagina = entero(NUMERO_PAGINA_MINIMO, NUMERO_PAGINA_MAXIMO);

const arbEntradaMenu = registro({
  id: arbId,
  esDatoDePrueba: fc.boolean(),
  numero: arbNumeroPagina,
  nombre: arbTexto(MAX_NOMBRE_MENU),
});

const arbPrecio = registro({
  id: arbId,
  esDatoDePrueba: fc.boolean(),
  producto: arbTexto(60),
  mercado: arbTexto(60),
  unidad: arbTexto(20),
  precioCentimos: fc.oneof({ weight: 1, arbitrary: fc.constant(null) }, { weight: 4, arbitrary: entero(0, 100_000_000) }),
  fecha: arbFechaCalendario,
});

const arbCabeceraPagina = registro({
  numero: arbNumeroPagina,
  titulo: arbTexto(MAX_TITULO_PAGINA),
  esDatoDePrueba: fc.boolean(),
  umbralHoras: entero(1, 100_000),
  metadatos: arbMetadatos,
});

const arbPortada = fc
  .tuple(arbCabeceraPagina, fc.array(arbEntradaMenu, { minLength: 1, maxLength: 8 }))
  .map(([cabecera, registros]) => ({ ...cabecera, tipo: 'portada', registros }) as unknown as Page);

const arbPrecios = fc
  .tuple(arbCabeceraPagina, fc.array(arbPrecio, { minLength: 1, maxLength: 15 }))
  .map(([cabecera, registros]) => ({ ...cabecera, tipo: 'precios', registros }) as unknown as Page);

const arbPaginaDeAlertas = fc
  .tuple(arbCabeceraPagina, fc.constantFrom('alertas', 'mapa'))
  .map(([cabecera, tipo]) => ({ ...cabecera, tipo, datos: 'alertas' }) as unknown as Page);

/** Página válida de cualquiera de los cuatro tipos (portada, precios, alertas o mapa). */
export const arbPage: fc.Arbitrary<Page> = fc.oneof(arbPortada, arbPrecios, arbPaginaDeAlertas);

/** Páginas válidas con números distintos entre sí. */
export const arbPaginasUnicas = (minLength: number, maxLength: number): fc.Arbitrary<Page[]> =>
  fc.uniqueArray(arbPage, { minLength, maxLength, selector: (pagina) => pagina.numero });

// ------------------------------------------------------------------------------------------------
// Conjunto de alertas
// ------------------------------------------------------------------------------------------------

const PALABRA = [...'abcxyzABCXYZ0189.,;:!?-_()', 'ñ', 'á', '日', '😀', '𝒳'];
const SEPARADORES = [' ', '  ', '\t', '\n', ' \n '];

/** Texto de resumen: de 1 a 60 palabras (sin espacios dentro), separadas por espacios, y sin espacios al inicio ni al final. */
const arbPalabra = fc.array(fc.constantFrom(...PALABRA), { minLength: 1, maxLength: 12 }).map((letras) => letras.join(''));
const arbTextoResumen = fc
  .oneof(
    { weight: 4, arbitrary: fc.array(arbPalabra, { minLength: 1, maxLength: 60 }) },
    // Con frecuencia, exactamente 60 palabras (el límite de MAX_PALABRAS_RESUMEN).
    { weight: 1, arbitrary: fc.array(arbPalabra, { minLength: 60, maxLength: 60 }) },
  )
  .chain((palabras) =>
    fc
      .array(fc.constantFrom(...SEPARADORES), { minLength: palabras.length - 1, maxLength: palabras.length - 1 })
      .map((separadores) => palabras.map((palabra, i) => (i < palabras.length - 1 ? palabra + (separadores[i] ?? ' ') : palabra)).join('')),
  );

const arbResumen = registro({
  texto: arbTextoResumen,
  hashFuente: fc.array(fc.constantFrom(...'0123456789abcdef'), { minLength: 64, maxLength: 64 }).map((c) => c.join('')),
  verificacion: registro({ estado: fc.constant('aprobado'), verificadoEn: arbFechaHora }),
});

const CARACTERES_URL = [...'abcdefghijklmnopqrstuvwxyz0123456789/._~-?#=&%:@', 'ñ', '日'];
const arbUrl = fc
  .tuple(fc.constantFrom('http://', 'https://'), fc.array(fc.constantFrom(...CARACTERES_URL), { minLength: 1, maxLength: 40 }))
  .map(([esquema, resto]) => esquema + resto.join(''));
const arbReferencia = arbTexto(MAX_REFERENCIA);

/** Referencia verificable del aviso: solo `urlOriginal`, solo `referencia` o las dos (Requisito 4.14). */
const arbEnlace = fc.oneof(
  arbUrl.map((urlOriginal) => ({ urlOriginal })),
  arbReferencia.map((referencia) => ({ referencia })),
  fc.tuple(arbUrl, arbReferencia).map(([urlOriginal, referencia]) => ({ urlOriginal, referencia })),
);

const arbRecomendacion = registro({
  clave: arbTexto(30),
  frases: fc.array(arbTexto(60), { minLength: 1, maxLength: 3 }),
});

const arbAviso = fc
  .tuple(arbId, arbTexto(300), arbEnlace, fc.array(arbRecomendacion, { maxLength: 3 }), fc.option(arbResumen, { nil: undefined }))
  .map(([id, textoOriginal, enlace, recomendaciones, resumen]) => ({
    id,
    textoOriginal,
    ...enlace,
    recomendaciones,
    ...(resumen === undefined ? {} : { resumen }),
  }));

const arbAlerta = registro({
  id: arbId,
  esDatoDePrueba: fc.boolean(),
  titulo: arbTexto(MAX_TITULO_ALERTA),
  tipoRiesgo: arbTexto(30),
  nivel: fc.constantFrom(...NIVELES_RIESGO),
  nivelOficial: registro({ texto: arbTexto(20), esMaximo: fc.boolean() }),
  departamentos: fc.oneof(
    { weight: 4, arbitrary: fc.uniqueArray(fc.constantFrom(...CODIGOS_DEPARTAMENTO), { minLength: 1, maxLength: 25 }) },
    // Con frecuencia, los 25 Departamentos (el máximo).
    { weight: 1, arbitrary: fc.shuffledSubarray([...CODIGOS_DEPARTAMENTO], { minLength: 25, maxLength: 25 }) },
  ),
  vigencia: arbVigencia,
  publicadoEn: arbFechaHora,
  actualizadoEn: arbFechaHora,
  fuente: fc.constantFrom(...FUENTES_ALERTA),
  aviso: arbAviso,
});

const datasetCon = (minAlertas: number): fc.Arbitrary<DatasetAlertas> =>
  registro({
      metadatos: arbMetadatos,
      esDatoDePrueba: fc.boolean(),
      alertas: fc.array(arbAlerta, { minLength: minAlertas, maxLength: 5 }),
    })
    .map((dataset) => dataset as unknown as DatasetAlertas);

/** Conjunto de alertas válido, con 0 a 5 alertas. */
export const arbDataset: fc.Arbitrary<DatasetAlertas> = datasetCon(0);
/** Conjunto de alertas válido con al menos una alerta. */
export const arbDatasetConAlertas: fc.Arbitrary<DatasetAlertas> = datasetCon(1);

// ------------------------------------------------------------------------------------------------
// Archivos válidos
// ------------------------------------------------------------------------------------------------

export type Estilo = 'canonico' | 'compacto' | 'conBom';
const PREFIJOS = ['', 'datos/', 'datos\\'] as const;

export interface ConjuntoValido {
  /** Páginas con números distintos. */
  paginas: Page[];
  alertas: DatasetAlertas | undefined;
  /** Cómo se escribe cada archivo: texto canónico, JSON compacto o canónico con BOM. */
  estilo: Estilo;
  /** Carpeta que antecede al nombre de cada archivo. */
  prefijo: (typeof PREFIJOS)[number];
  /** Semilla del orden en que se entregan los archivos. */
  orden: number;
}

const arbEstilo = fc.constantFrom<Estilo>('canonico', 'compacto', 'conBom');
const arbPrefijo = fc.constantFrom(...PREFIJOS);

/** Conjunto de archivos válido. Con `conAlertas: 'siempre'` el conjunto de alertas existe y tiene al menos una alerta. */
export function arbConjuntoValido(opciones: { minPaginas?: number; conAlertas?: 'siempre' | 'opcional' } = {}): fc.Arbitrary<ConjuntoValido> {
  const { minPaginas = 0, conAlertas = 'opcional' } = opciones;
  const alertas = conAlertas === 'siempre' ? arbDatasetConAlertas : fc.option(arbDataset, { nil: undefined });
  return registro({
      paginas: arbPaginasUnicas(minPaginas, 5),
      alertas,
      estilo: arbEstilo,
      prefijo: arbPrefijo,
      orden: fc.integer({ min: 0, max: 0xffffffff }),
    })
    .map((c) => c as ConjuntoValido);
}

function serializar(objeto: Page | DatasetAlertas, tipo: 'pagina' | 'alertas', estilo: Estilo): string {
  const canonico = tipo === 'pagina' ? printPage(objeto as Page) : printAlertas(objeto as DatasetAlertas);
  if (estilo === 'compacto') return JSON.stringify(objeto);
  return estilo === 'conBom' ? `\uFEFF${canonico}` : canonico;
}

const nombrePagina = (c: Pick<ConjuntoValido, 'prefijo'>, pagina: Page): string => `${c.prefijo}${pagina.numero}.json`;
const nombreAlertas = (c: Pick<ConjuntoValido, 'prefijo'>): string => `${c.prefijo}alertas.json`;

/** Archivos del conjunto válido, en un orden que depende de `orden`. */
export function archivosDe(c: ConjuntoValido): FileInput[] {
  const archivos: FileInput[] = c.paginas.map((pagina) => ({ nombre: nombrePagina(c, pagina), texto: serializar(pagina, 'pagina', c.estilo) }));
  if (c.alertas !== undefined) archivos.push({ nombre: nombreAlertas(c), texto: serializar(c.alertas, 'alertas', c.estilo) });
  return mezclar(archivos, crearAzar(c.orden));
}

/** Contenido que `loadAll` debe devolver para el conjunto: páginas ordenadas por número y, si existe, las alertas. */
export function contenidoEsperado(c: ConjuntoValido): ContentSet {
  const paginas = [...c.paginas].sort((a, b) => a.numero - b.numero);
  return c.alertas === undefined ? { paginas } : { paginas, alertas: c.alertas };
}

// ------------------------------------------------------------------------------------------------
// Mutaciones inválidas por construcción
// ------------------------------------------------------------------------------------------------

export const CATEGORIAS = [
  'vacio',
  'soloBom',
  'grande',
  'jsonRoto',
  'raizNoObjeto',
  'propiedadDesconocida',
  'requeridaAusente',
  'tipoIncorrecto',
  'numeroPaginaInvalido',
  'paginaRepetida',
  'segundoAlertas',
  'departamentoInvalido',
  'nivelInvalido',
  'vigenciaInvalida',
  'fechaInexistente',
  'finAnteriorAInicio',
  'sinEnlaceNiReferencia',
  'metadatosAusentes',
  'metadatosInvalidos',
] as const;
export type Categoria = (typeof CATEGORIAS)[number];

/** A qué archivo se aplica la mutación: una página, el conjunto de alertas, o `global` (agrega un archivo). */
export type Objetivo = 'pagina' | 'alertas' | 'global';

/**
 * Descriptor pequeño de una mutación. No lleva textos grandes: el archivo de más de 1 MiB se arma en `construirEscenario`.
 * `sel` y `val` son selectores que se resuelven con módulo sobre las opciones disponibles; `extra` y `texto` completan algunos casos.
 */
export interface Mutacion {
  categoria: Categoria;
  objetivo: Objetivo;
  sel: number;
  val: number;
  extra: number;
  texto: string;
}

const nat = fc.nat({ max: 1_000_000 });
const BLANCOS = [' ', '\t', '\n', '\r', '\u00a0', '\u2028', '\u2029', '\u3000', '\u1680'];
const arbBlancos = (max: number) => fc.array(fc.constantFrom(...BLANCOS), { maxLength: max }).map((b) => b.join(''));
const arbObjetivoArchivo = fc.constantFrom<Objetivo>('pagina', 'alertas');

const mutacion = (categoria: Categoria, objetivo: Objetivo, partes: Partial<Mutacion> = {}): Mutacion => ({
  categoria,
  objetivo,
  sel: 0,
  val: 0,
  extra: 0,
  texto: '',
  ...partes,
});

/** Arbitrario de mutaciones de una sola categoría. */
export function arbMutacionDe(categoria: Categoria): fc.Arbitrary<Mutacion> {
  const conObjetivo = (parte: (objetivo: Objetivo) => fc.Arbitrary<Partial<Mutacion>>) =>
    arbObjetivoArchivo.chain((objetivo) => parte(objetivo).map((p) => mutacion(categoria, objetivo, p)));
  const fija = (objetivo: Objetivo, partes: fc.Arbitrary<Partial<Mutacion>>) => partes.map((p) => mutacion(categoria, objetivo, p));
  switch (categoria) {
    case 'vacio':
      return conObjetivo(() => arbBlancos(30).map((texto) => ({ texto })));
    case 'soloBom':
      return conObjetivo(() => arbBlancos(10).map((blancos) => ({ texto: `\uFEFF${blancos}` })));
    case 'grande':
      return conObjetivo(() =>
        fc.tuple(fc.integer({ min: 1, max: 4096 }), fc.constantFrom(' ', '\n', '\t', '\r')).map(([val, texto]) => ({ val, texto })),
      );
    case 'jsonRoto':
      return conObjetivo(() => fc.tuple(fc.integer({ min: 0, max: 12 }), nat).map(([sel, val]) => ({ sel, val })));
    case 'raizNoObjeto':
      return conObjetivo(() => fc.integer({ min: 0, max: 20 }).map((sel) => ({ sel })));
    case 'propiedadDesconocida':
      return conObjetivo(() =>
        fc.tuple(nat, fc.constantFrom('extra', 'desconocida', 'campoNuevo', 'x', 'Numero', 'titulo2')).map(([sel, texto]) => ({ sel, texto })),
      );
    case 'requeridaAusente':
    case 'metadatosAusentes':
    case 'metadatosInvalidos':
    case 'fechaInexistente':
      return conObjetivo(() => fc.tuple(nat, nat, nat).map(([sel, val, extra]) => ({ sel, val, extra })));
    case 'tipoIncorrecto':
      return conObjetivo(() => fc.tuple(nat, nat).map(([sel, val]) => ({ sel, val })));
    case 'numeroPaginaInvalido':
      return fija('pagina', fc.nat({ max: 100 }).map((val) => ({ val })));
    case 'paginaRepetida':
      return fija('global', fc.nat({ max: 100 }).map((sel) => ({ sel })));
    case 'segundoAlertas':
      return fija('global', fc.nat({ max: 100 }).map((sel) => ({ sel })));
    case 'departamentoInvalido':
    case 'nivelInvalido':
    case 'vigenciaInvalida':
      return fija('alertas', fc.tuple(nat, nat, nat).map(([sel, val, extra]) => ({ sel, val, extra })));
    case 'sinEnlaceNiReferencia':
      return fija('alertas', nat.map((sel) => ({ sel })));
    case 'finAnteriorAInicio':
      return fija(
        'alertas',
        fc
          .tuple(nat, fc.integer({ min: MS_MINIMO + 20_000_000_000, max: MS_MAXIMO_BASE }), fc.integer({ min: 1, max: 20_000_000_000 }))
          .map(([sel, val, extra]) => ({ sel, val, extra })),
      );
  }
}

/** Mutación de cualquier categoría. */
export const arbMutacion: fc.Arbitrary<Mutacion> = fc.oneof(...CATEGORIAS.map((categoria) => arbMutacionDe(categoria)));

/** Mutaciones que se pueden aplicar al conjunto de alertas sin tocar ninguna página. */
const CATEGORIAS_DE_ALERTAS = CATEGORIAS.filter((categoria) => !['numeroPaginaInvalido', 'paginaRepetida', 'segundoAlertas'].includes(categoria));
const arbMutacionSobreAlertas: fc.Arbitrary<Mutacion> = fc
  .oneof(...CATEGORIAS_DE_ALERTAS.map((categoria) => arbMutacionDe(categoria)))
  .map((m) => (m.objetivo === 'pagina' ? { ...m, objetivo: 'alertas' as const } : m));

// ------------------------------------------------------------------------------------------------
// Tablas de valores inválidos
// ------------------------------------------------------------------------------------------------

type Ruta = readonly (string | number)[];
type Clase =
  | 'page'
  | 'metadatos'
  | 'entradaMenu'
  | 'precio'
  | 'dataset'
  | 'alerta'
  | 'nivelOficial'
  | 'vigencia'
  | 'aviso'
  | 'recomendacion'
  | 'resumen'
  | 'verificacion';

const FECHAS_FORMATO_INVALIDO: readonly unknown[] = [
  '',
  'mañana',
  '2026-01-01',
  '2026-01-01T00:00:00',
  '2026-01-01T00:00:00-05:00',
  '2026-13-01T00:00:00Z',
  '2026-01-32T00:00:00Z',
  '2026-01-01T24:00:00Z',
  '2026-01-01T00:60:00Z',
  '2026-01-01T00:00:60Z',
  '2026-01-01T00:00:00.1234Z',
  null,
  20260101,
  true,
  {},
  [],
];
const FECHAS_INEXISTENTES: readonly string[] = [
  '2026-02-30T00:00:00Z',
  '2026-02-29T12:00:00Z',
  '2100-02-29T00:00:00Z',
  '1900-02-29T00:00:00Z',
  '2026-04-31T00:00:00Z',
  '2026-06-31T00:00:00Z',
  '2026-09-31T00:00:00Z',
  '2026-11-31T00:00:00Z',
];
const CALENDARIO_INVALIDO: readonly unknown[] = ['', '2026-1-1', '2026-01-01T00:00:00Z', 'hoy', 20260101, null, '2026-13-01', '2026-00-10', '2026-01-32'];
const CALENDARIO_INEXISTENTE: readonly string[] = ['2026-02-30', '2026-02-29', '2100-02-29', '1900-02-29', '2026-04-31'];
const TEXTO_INVALIDO: readonly unknown[] = ['', 5, null, true, [], {}];
const DEPARTAMENTOS_INVALIDOS: readonly unknown[] = [
  [],
  ['26'],
  ['00'],
  ['1'],
  ['001'],
  ['AA'],
  [''],
  [7],
  [null],
  ['01', '01'],
  ['01', '02', '01'],
  [...CODIGOS_DEPARTAMENTO, '01'],
  'texto',
  null,
  5,
  {},
];
const OBJETO_INVALIDO: readonly unknown[] = [null, 5, 'x', []];
const URLS_INVALIDAS: readonly unknown[] = ['javascript:alert(1)', 'ftp://example.com', 'http://', 'https://a b', '', 5, 'ejemplo.com', '//example.com', null];
const RECOMENDACIONES_INVALIDAS: readonly unknown[] = [
  'x',
  null,
  5,
  {},
  [5],
  [null],
  [{}],
  [{ clave: 'a', frases: [] }],
  [{ clave: 'a' }],
  [{ clave: 'a', frases: [''] }],
  [{ frases: ['a'] }],
  [{ clave: '', frases: ['a'] }],
];

/** Valores inválidos para cada propiedad de cada clase de objeto. Excluye a propósito `esDatoDePrueba` (se normaliza a `true`). */
const VALORES_INVALIDOS: Record<Clase, Record<string, readonly unknown[]>> = {
  page: {
    numero: [99, 1000, 0, -100, 100.5, '100', null, true, 'cien'],
    titulo: [...TEXTO_INVALIDO, 'x'.repeat(41), '\u{1F600}'.repeat(41)],
    tipo: ['salud', 'Portada', '', 5, null, ['portada']],
    umbralHoras: [0, -1, 1.5, '24', null, true, []],
    metadatos: [...OBJETO_INVALIDO, {}],
    datos: ['otro', 'Alertas', 5, null, true],
    registros: [[], 'x', null, 5, {}],
  },
  metadatos: {
    fuente: ['OTRA', 'senamhi', '', 5, null],
    publicadoEn: FECHAS_FORMATO_INVALIDO,
    actualizadoEn: FECHAS_FORMATO_INVALIDO,
  },
  entradaMenu: {
    id: TEXTO_INVALIDO,
    numero: [99, 1000, '101', null, 100.5],
    nombre: [...TEXTO_INVALIDO, 'x'.repeat(41)],
  },
  precio: {
    id: TEXTO_INVALIDO,
    producto: TEXTO_INVALIDO,
    mercado: TEXTO_INVALIDO,
    unidad: TEXTO_INVALIDO,
    precioCentimos: [-1, 1.5, '5', true, {}, [], 'Sin dato', -0.5],
    fecha: CALENDARIO_INVALIDO,
  },
  dataset: { alertas: ['x', null, 5, {}, [null], [5]] },
  alerta: {
    id: TEXTO_INVALIDO,
    titulo: [...TEXTO_INVALIDO, 'x'.repeat(101)],
    tipoRiesgo: TEXTO_INVALIDO,
    nivel: [null, '', 'bajo', 'MUY ALTO', 'Rojo', 'Extremo', 1, 'Muy Alto', ' Alto'],
    nivelOficial: OBJETO_INVALIDO,
    departamentos: DEPARTAMENTOS_INVALIDOS,
    vigencia: [...OBJETO_INVALIDO, {}],
    publicadoEn: FECHAS_FORMATO_INVALIDO,
    actualizadoEn: FECHAS_FORMATO_INVALIDO,
    fuente: ['MIDAGRI', 'senamhi', '', 5, null, 'VARIAS'],
    aviso: [...OBJETO_INVALIDO, {}],
  },
  nivelOficial: { texto: TEXTO_INVALIDO, esMaximo: ['true', 1, null, 0, 'false'] },
  vigencia: { inicio: FECHAS_FORMATO_INVALIDO, fin: FECHAS_FORMATO_INVALIDO },
  aviso: {
    id: TEXTO_INVALIDO,
    textoOriginal: TEXTO_INVALIDO,
    urlOriginal: URLS_INVALIDAS,
    referencia: ['', 5, 'x'.repeat(201), null],
    recomendaciones: RECOMENDACIONES_INVALIDAS,
    resumen: [...OBJETO_INVALIDO, {}],
  },
  recomendacion: { clave: TEXTO_INVALIDO, frases: ['x', [], [''], [5], null, {}] },
  resumen: {
    texto: ['', ' a', 'a ', 'a\u00a0', 5, null, Array.from({ length: 61 }, () => 'a').join(' ')],
    hashFuente: ['abc', 'A'.repeat(64), 'g'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 5, null, ''],
    verificacion: [...OBJETO_INVALIDO, {}],
  },
  verificacion: { estado: ['rechazado', 'no_verificado', 'Aprobado', '', null, 5], verificadoEn: FECHAS_FORMATO_INVALIDO },
};

/** Propiedades obligatorias de cada clase (sin `esDatoDePrueba`, que se normaliza). `page` agrega `registros` o `datos` si existen. */
const OBLIGATORIAS: Record<Clase, readonly string[]> = {
  page: ['numero', 'titulo', 'tipo', 'umbralHoras', 'metadatos'],
  metadatos: ['fuente', 'publicadoEn', 'actualizadoEn'],
  entradaMenu: ['id', 'numero', 'nombre'],
  precio: ['id', 'producto', 'mercado', 'unidad', 'precioCentimos', 'fecha'],
  dataset: ['metadatos', 'alertas'],
  alerta: ['id', 'titulo', 'tipoRiesgo', 'nivel', 'nivelOficial', 'departamentos', 'vigencia', 'publicadoEn', 'actualizadoEn', 'fuente', 'aviso'],
  nivelOficial: ['texto', 'esMaximo'],
  vigencia: ['inicio', 'fin'],
  aviso: ['id', 'textoOriginal', 'recomendaciones'],
  recomendacion: ['clave', 'frases'],
  resumen: ['texto', 'hashFuente', 'verificacion'],
  verificacion: ['estado', 'verificadoEn'],
};

// ------------------------------------------------------------------------------------------------
// Recorrido de un objeto válido
// ------------------------------------------------------------------------------------------------

interface Nodo {
  clase: Clase;
  ruta: Ruta;
}

type Objeto = Record<string, unknown>;

function nodosDePagina(pagina: Page): Nodo[] {
  const nodos: Nodo[] = [
    { clase: 'page', ruta: [] },
    { clase: 'metadatos', ruta: ['metadatos'] },
  ];
  (pagina.registros ?? []).forEach((_, i) => nodos.push({ clase: pagina.tipo === 'portada' ? 'entradaMenu' : 'precio', ruta: ['registros', i] }));
  return nodos;
}

function nodosDeAlertas(dataset: DatasetAlertas): Nodo[] {
  const nodos: Nodo[] = [
    { clase: 'dataset', ruta: [] },
    { clase: 'metadatos', ruta: ['metadatos'] },
  ];
  dataset.alertas.forEach((alerta, i) => {
    const r: Ruta = ['alertas', i];
    nodos.push(
      { clase: 'alerta', ruta: r },
      { clase: 'nivelOficial', ruta: [...r, 'nivelOficial'] },
      { clase: 'vigencia', ruta: [...r, 'vigencia'] },
      { clase: 'aviso', ruta: [...r, 'aviso'] },
    );
    alerta.aviso.recomendaciones.forEach((_, j) => nodos.push({ clase: 'recomendacion', ruta: [...r, 'aviso', 'recomendaciones', j] }));
    if (alerta.aviso.resumen !== undefined) {
      nodos.push({ clase: 'resumen', ruta: [...r, 'aviso', 'resumen'] }, { clase: 'verificacion', ruta: [...r, 'aviso', 'resumen', 'verificacion'] });
    }
  });
  return nodos;
}

function obtener(raiz: unknown, ruta: Ruta): unknown {
  let actual = raiz;
  for (const segmento of ruta) actual = (actual as Record<string | number, unknown>)[segmento];
  return actual;
}

/** `alertas[0].vigencia.fin`: el mismo formato que usa el Parser en `ParseError.campo`. */
export function formatearRuta(ruta: Ruta): string {
  return ruta.reduce<string>((texto, segmento) => {
    if (typeof segmento === 'number') return `${texto}[${segmento}]`;
    return texto === '' ? segmento : `${texto}.${segmento}`;
  }, '');
}

const elegir = <T>(lista: readonly T[], selector: number): T => lista[selector % lista.length] as T;

/** Propiedades obligatorias que tiene ahora el nodo (para `page`, `registros` o `datos` según el tipo). */
function obligatoriasDe(nodo: Nodo, valor: Objeto): string[] {
  const base = [...OBLIGATORIAS[nodo.clase]];
  if (nodo.clase === 'page') for (const extra of ['registros', 'datos']) if (extra in valor) base.push(extra);
  return base.filter((clave) => clave in valor);
}

/** Lugares donde hay una fecha: su ruta y si es de calendario (AAAA-MM-DD) o fecha y hora. */
function lugaresDeFecha(nodos: readonly Nodo[], raiz: unknown): { ruta: Ruta; calendario: boolean }[] {
  const lugares: { ruta: Ruta; calendario: boolean }[] = [];
  for (const nodo of nodos) {
    const claves =
      nodo.clase === 'metadatos' || nodo.clase === 'alerta'
        ? ['publicadoEn', 'actualizadoEn']
        : nodo.clase === 'vigencia'
          ? ['inicio', 'fin']
          : nodo.clase === 'verificacion'
            ? ['verificadoEn']
            : nodo.clase === 'precio'
              ? ['fecha']
              : [];
    for (const clave of claves) if (clave in (obtener(raiz, nodo.ruta) as Objeto)) lugares.push({ ruta: [...nodo.ruta, clave], calendario: nodo.clase === 'precio' });
  }
  return lugares;
}

// ------------------------------------------------------------------------------------------------
// Aplicación de una mutación
// ------------------------------------------------------------------------------------------------

/** Cómo debe aparecer el archivo culpable en la lista de errores de `loadAll`. */
export interface Culpable {
  archivo: string;
  /** `archivo`: error de todo el archivo (sin campo, con causa). `exacto`: el campo es `campo`. `prefijo`: `campo` o uno de sus descendientes. */
  modo: 'archivo' | 'exacto' | 'prefijo';
  campo: string;
}

/** Verdadero si el error cumple lo esperado para ese culpable. */
export function coincide(error: ParseError, culpable: Culpable): boolean {
  if (error.archivo !== culpable.archivo) return false;
  if (culpable.modo === 'archivo') return error.campo === undefined && typeof error.causa === 'string' && error.causa.length > 0;
  if (error.campo === undefined) return false;
  if (culpable.modo === 'exacto') return error.campo === culpable.campo;
  return error.campo === culpable.campo || error.campo.startsWith(`${culpable.campo}.`) || error.campo.startsWith(`${culpable.campo}[`);
}

/** Raíces JSON válidas que no son un objeto. `{}` no está: es un objeto, y se rechaza por las propiedades que le faltan. */
const RAICES_NO_OBJETO = ['[]', 'null', '42', '"texto"', 'true', 'false', '[{}]', '0', '-1', '1.5', '[1,2]', '[[]]', '""', '1e3', '[null]', '[0]', '"{}"', '123456789', '-0', '[true]', '["a"]'];

function textoJsonRoto(canonico: string, variante: number, valor: number): string {
  const recortado = canonico.trimEnd();
  switch (variante) {
    case 0:
      return recortado.slice(0, recortado.length - (1 + (valor % (recortado.length - 1))));
    case 1:
      return `${recortado}}`;
    case 2:
      return `{${recortado}`;
    case 3:
      return recortado + recortado;
    case 4:
      return 'esto no es JSON';
    case 5:
      return '{"a": 1,}';
    case 6:
      return "{'a': 1}";
    case 7:
      return '{a: 1}';
    case 8:
      return 'undefined';
    case 9:
      return 'NaN';
    case 10:
      return '{"a":1}{"b":2}';
    case 11:
      return recortado.replace('"', '');
    default:
      return '[1,2';
  }
}

interface Aplicada {
  texto: string;
  culpable: Omit<Culpable, 'archivo'>;
}

function escribirJson(objeto: unknown, estilo: Estilo): string {
  const texto = estilo === 'compacto' ? JSON.stringify(objeto) : JSON.stringify(objeto, null, 2);
  return estilo === 'conBom' ? `\uFEFF${texto}` : texto;
}

/**
 * Aplica una mutación de un solo archivo. `objeto` es el contenido VÁLIDO de ese archivo. Devuelve el texto inválido y cómo debe
 * aparecer el error. Cada rama produce un archivo que el Parser DEBE rechazar; `esDatoDePrueba` nunca se toca.
 */
function aplicar(m: Mutacion, objeto: Page | DatasetAlertas, tipo: 'pagina' | 'alertas', estilo: Estilo): Aplicada {
  const canonico = tipo === 'pagina' ? printPage(objeto as Page) : printAlertas(objeto as DatasetAlertas);
  const nodos = tipo === 'pagina' ? nodosDePagina(objeto as Page) : nodosDeAlertas(objeto as DatasetAlertas);
  const clon = structuredClone(objeto) as unknown as Objeto;
  const raiz: Objeto = clon;
  const enArchivo = (modo: Culpable['modo'], campo = ''): Aplicada['culpable'] => ({ modo, campo });
  const finalizar = (modo: Culpable['modo'], ruta: Ruta): Aplicada => ({ texto: escribirJson(clon, estilo), culpable: enArchivo(modo, formatearRuta(ruta)) });
  const padreDe = (ruta: Ruta): Objeto => obtener(clon, ruta.slice(0, -1)) as Objeto;
  const ultimo = (ruta: Ruta): string => String(ruta[ruta.length - 1]);
  const ponerValor = (ruta: Ruta, valor: unknown): void => {
    padreDe(ruta)[ultimo(ruta)] = valor;
  };
  const quitar = (ruta: Ruta): void => {
    delete padreDe(ruta)[ultimo(ruta)];
  };
  const indiceAlerta = (): number => m.sel % (objeto as DatasetAlertas).alertas.length;

  switch (m.categoria) {
    case 'vacio':
    case 'soloBom':
      return { texto: m.texto, culpable: enArchivo('archivo') };
    case 'grande': {
      const bytes = Buffer.byteLength(canonico, 'utf8');
      return { texto: canonico + m.texto.repeat(TAMANO_MAXIMO_ARCHIVO_BYTES - bytes + m.val), culpable: enArchivo('archivo') };
    }
    case 'jsonRoto':
      return { texto: textoJsonRoto(canonico, m.sel, m.val), culpable: enArchivo('archivo') };
    case 'raizNoObjeto':
      return { texto: elegir(RAICES_NO_OBJETO, m.sel), culpable: enArchivo('archivo') };
    case 'propiedadDesconocida': {
      const nodo = elegir(nodos, m.sel);
      (obtener(clon, nodo.ruta) as Objeto)[m.texto] = 'valor';
      return finalizar('exacto', [...nodo.ruta, m.texto]);
    }
    case 'requeridaAusente': {
      const pares = nodos.flatMap((nodo) => obligatoriasDe(nodo, obtener(clon, nodo.ruta) as Objeto).map((clave) => ({ nodo, clave })));
      const { nodo, clave } = elegir(pares, m.sel);
      delete (obtener(clon, nodo.ruta) as Objeto)[clave];
      return finalizar('exacto', [...nodo.ruta, clave]);
    }
    case 'tipoIncorrecto': {
      const pares = nodos.flatMap((nodo) =>
        Object.keys(VALORES_INVALIDOS[nodo.clase])
          .filter((clave) => clave in (obtener(clon, nodo.ruta) as Objeto))
          .map((clave) => ({ nodo, clave })),
      );
      const { nodo, clave } = elegir(pares, m.sel);
      const ruta = [...nodo.ruta, clave];
      ponerValor(ruta, elegir(VALORES_INVALIDOS[nodo.clase][clave] as readonly unknown[], m.val));
      return finalizar('prefijo', ruta);
    }
    case 'numeroPaginaInvalido':
      raiz['numero'] = elegir(VALORES_INVALIDOS.page['numero'] as readonly unknown[], m.val);
      return finalizar('prefijo', ['numero']);
    case 'metadatosAusentes': {
      const modo = m.val % 4;
      if (modo === 0) {
        delete raiz['metadatos'];
        return finalizar('exacto', ['metadatos']);
      }
      const clave = ['fuente', 'publicadoEn', 'actualizadoEn'][modo - 1] as string;
      delete (raiz['metadatos'] as Objeto)[clave];
      return finalizar('exacto', ['metadatos', clave]);
    }
    case 'metadatosInvalidos': {
      const modo = m.val % 5;
      if (modo === 0) {
        raiz['metadatos'] = elegir(VALORES_INVALIDOS.page['metadatos'] as readonly unknown[], m.extra);
        return finalizar('prefijo', ['metadatos']);
      }
      const clave = (['fuente', 'publicadoEn', 'actualizadoEn', m.extra % 2 === 0 ? 'publicadoEn' : 'actualizadoEn'] as const)[modo - 1] as
        | 'fuente'
        | 'publicadoEn'
        | 'actualizadoEn';
      const valor = modo === 4 ? elegir(FECHAS_INEXISTENTES, m.sel) : elegir(VALORES_INVALIDOS.metadatos[clave] as readonly unknown[], m.sel);
      (raiz['metadatos'] as Objeto)[clave] = valor;
      return finalizar('prefijo', ['metadatos', clave]);
    }
    case 'fechaInexistente': {
      const lugar = elegir(lugaresDeFecha(nodos, clon), m.sel);
      ponerValor(lugar.ruta, lugar.calendario ? elegir(CALENDARIO_INEXISTENTE, m.val) : elegir(FECHAS_INEXISTENTES, m.val));
      return finalizar('prefijo', lugar.ruta);
    }
    case 'departamentoInvalido': {
      const ruta: Ruta = ['alertas', indiceAlerta(), 'departamentos'];
      ponerValor(ruta, elegir(DEPARTAMENTOS_INVALIDOS, m.val));
      return finalizar('prefijo', ruta);
    }
    case 'nivelInvalido': {
      const ruta: Ruta = ['alertas', indiceAlerta(), 'nivel'];
      if (m.val % 2 === 0) {
        quitar(ruta);
        return finalizar('exacto', ruta);
      }
      ponerValor(ruta, elegir(VALORES_INVALIDOS.alerta['nivel'] as readonly unknown[], m.extra));
      return finalizar('prefijo', ruta);
    }
    case 'vigenciaInvalida': {
      const i = indiceAlerta();
      const vigencia: Ruta = ['alertas', i, 'vigencia'];
      switch (m.val % 7) {
        case 0:
          quitar(vigencia);
          return finalizar('exacto', vigencia);
        case 1:
        case 2: {
          const clave = m.val % 7 === 1 ? 'inicio' : 'fin';
          quitar([...vigencia, clave]);
          return finalizar('exacto', [...vigencia, clave]);
        }
        case 3:
          ponerValor(vigencia, {});
          return finalizar('prefijo', vigencia);
        case 4:
          ponerValor(vigencia, null);
          return finalizar('prefijo', vigencia);
        default: {
          const clave = m.val % 7 === 5 ? 'inicio' : 'fin';
          ponerValor([...vigencia, clave], elegir(FECHAS_FORMATO_INVALIDO, m.extra));
          return finalizar('prefijo', [...vigencia, clave]);
        }
      }
    }
    case 'finAnteriorAInicio': {
      const ruta: Ruta = ['alertas', indiceAlerta(), 'vigencia'];
      ponerValor(ruta, { inicio: formatearUtc(m.val, 3), fin: formatearUtc(m.val - m.extra, 3) });
      return finalizar('exacto', [...ruta, 'fin']);
    }
    case 'sinEnlaceNiReferencia': {
      const ruta: Ruta = ['alertas', indiceAlerta(), 'aviso'];
      const aviso = obtener(clon, ruta) as Objeto;
      delete aviso['urlOriginal'];
      delete aviso['referencia'];
      return finalizar('prefijo', ruta);
    }
    case 'paginaRepetida':
    case 'segundoAlertas':
      throw new Error(`La categoría ${m.categoria} agrega un archivo y no se aplica a uno existente.`);
  }
}

// ------------------------------------------------------------------------------------------------
// Escenarios: un conjunto válido con archivos inválidos
// ------------------------------------------------------------------------------------------------

export interface Escenario {
  /** Conjunto válido de partida. Siempre tiene al menos una página y un conjunto de alertas con al menos una alerta. */
  conjunto: ConjuntoValido & { alertas: DatasetAlertas };
  /** Página a la que se aplican las mutaciones de objetivo `pagina`, y que copian `paginaRepetida`. */
  indicePagina: number;
  principal: Mutacion;
  /** Segunda falla sobre el conjunto de alertas. Solo se aplica si la principal es de una página. */
  secundaria: Mutacion | undefined;
}

export interface EscenarioConstruido {
  /** Archivos que recibe `loadAll`: al menos uno es inválido. */
  archivos: FileInput[];
  /** Archivos inválidos y cómo debe aparecer cada uno en los errores. */
  culpables: Culpable[];
  /** Los mismos archivos del conjunto de partida, sin ninguna falla: el "contenido anterior". */
  validos: FileInput[];
  categorias: Categoria[];
}

const NOMBRES_SEGUNDO_ALERTAS = ['otra/alertas.json', 'copia\\alertas.json', './alertas.json', 'x/y/alertas.json'];

/** Escenario con una falla principal y, a veces, una segunda falla en el conjunto de alertas. */
export const arbEscenario: fc.Arbitrary<Escenario> = registro({
    conjunto: arbConjuntoValido({ minPaginas: 1, conAlertas: 'siempre' }),
    indicePagina: nat,
    principal: arbMutacion,
    secundaria: fc.option(arbMutacionSobreAlertas, { nil: undefined, freq: 3 }),
  })
  .map((e) => e as Escenario);

/** Escenario cuya falla principal es de una sola categoría. */
export const arbEscenarioDe = (categoria: Categoria): fc.Arbitrary<Escenario> =>
  registro({
      conjunto: arbConjuntoValido({ minPaginas: 1, conAlertas: 'siempre' }),
      indicePagina: nat,
      principal: arbMutacionDe(categoria),
      secundaria: fc.constant(undefined),
    })
    .map((e) => e as Escenario);

/**
 * Arma los archivos del escenario. El texto de un archivo de más de 1 MiB se crea aquí, no en el descriptor del arbitrario.
 * Si dos archivos repiten el número de página, o hay dos archivos de alertas, el culpable es el que `loadAll` ve después.
 */
export function construirEscenario(e: Escenario): EscenarioConstruido {
  const c = e.conjunto;
  const indice = e.indicePagina % c.paginas.length;
  const pagina = c.paginas[indice] as Page;
  const nombreDePagina = nombrePagina(c, pagina);
  const nombreDeAlertas = nombreAlertas(c);
  const validos = archivosDe(c);
  const textos = new Map(validos.map((archivo) => [archivo.nombre, archivo.texto]));
  const culpables: Culpable[] = [];
  const categorias: Categoria[] = [e.principal.categoria];
  const extras: FileInput[] = [];
  let pareja: [string, string] | undefined;

  const reemplazar = (nombre: string, objeto: Page | DatasetAlertas, tipo: 'pagina' | 'alertas', m: Mutacion): void => {
    const { texto, culpable } = aplicar(m, objeto, tipo, c.estilo);
    textos.set(nombre, texto);
    culpables.push({ archivo: nombre, ...culpable });
  };

  const principal = e.principal;
  if (principal.categoria === 'paginaRepetida') {
    const copia = `${c.prefijo}copia-de-${pagina.numero}.json`;
    extras.push({ nombre: copia, texto: serializar(pagina, 'pagina', c.estilo) });
    pareja = [nombreDePagina, copia];
  } else if (principal.categoria === 'segundoAlertas') {
    const candidato = elegir(NOMBRES_SEGUNDO_ALERTAS, principal.sel);
    const copia = candidato === nombreDeAlertas ? `copia/${candidato}` : candidato;
    extras.push({ nombre: copia, texto: serializar(c.alertas, 'alertas', c.estilo) });
    pareja = [nombreDeAlertas, copia];
  } else if (principal.objetivo === 'pagina') {
    reemplazar(nombreDePagina, pagina, 'pagina', principal);
  } else {
    reemplazar(nombreDeAlertas, c.alertas, 'alertas', principal);
  }

  if (e.secundaria !== undefined && principal.objetivo === 'pagina' && principal.categoria !== 'paginaRepetida') {
    categorias.push(e.secundaria.categoria);
    reemplazar(nombreDeAlertas, c.alertas, 'alertas', e.secundaria);
  }

  const todos: FileInput[] = [...validos.map((archivo) => ({ nombre: archivo.nombre, texto: textos.get(archivo.nombre) as string })), ...extras];
  const archivos = mezclar(todos, crearAzar(c.orden ^ 0x5bd1e995));
  if (pareja !== undefined) {
    const [primero, segundo] = pareja;
    const posicion = (nombre: string) => archivos.findIndex((archivo) => archivo.nombre === nombre);
    const posterior = posicion(primero) > posicion(segundo) ? primero : segundo;
    culpables.push(
      principal.categoria === 'paginaRepetida'
        ? { archivo: posterior, modo: 'exacto', campo: 'numero' }
        : { archivo: posterior, modo: 'archivo', campo: '' },
    );
  }
  return { archivos, culpables, validos, categorias };
}
