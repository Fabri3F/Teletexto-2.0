import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  loadPage,
  type CargaExitosa,
  type DependenciasCarga,
  type ErrorCarga,
  type ErrorHttp,
  type ErrorRed,
  type ErrorTiempoAgotado,
  type LecturaCache,
  type Result,
  type ResultadoRemoto,
} from './pageLoader.ts';
import { backoffSchedule } from './retry.ts';

// Tarea 7.2. Property 10 (política de reintentos de red; Requisitos 14.7, 14.8, 14.9 y 5.5) sobre apps/web/data/retry.ts y apps/web/data/pageLoader.ts.
//
// QUÉ SE PRUEBA. La implementación de la tarea 7.1 es la referencia: aquí no se modifica, se comprueba. La Property 10 vive en un solo `it` (A a D). Lo que 7.1 decidió y los
// requisitos no dicen va en un `describe` aparte (E a G) y no se presenta como exigencia de los requisitos.
//
// ORÁCULO INDEPENDIENTE. Ninguna respuesta esperada sale de `loadPage`, de `esReintentable` ni de `backoffSchedule`. Las esperas base son los literales 1000, 2000 y 4000. Cada paso de
// red que se genera lleva su clase (transitorio o definitivo) y la espera extra que pediría un `Retry-After` válido, calculadas por construcción al generarlo. El oráculo es una fórmula
// cerrada: el índice del primer paso que corta (éxito o fallo definitivo) fija los intentos, las esperas y los eventos. La sección "El oráculo" lo comprueba contra casos escritos a mano.
//
// SIN ESPERAS REALES. `esperar` es una dependencia inyectada que registra los milisegundos y resuelve al instante. La red y la Caché_Local son simuladas. Cada carga corre con un límite
// de 3 s por si una promesa se cuelga (solo el propio archivo de prueba usa temporizadores; el cargador no).
//
// SEMILLA. Por defecto fast-check elige una semilla aleatoria y, si una propiedad falla, la imprime. Con la variable de entorno FC_SEMILLA=<entero> la ejecución es reproducible.
//
// REQUISITO 5.5: VALIDACIÓN PARCIAL. El cargador no tiene ningún límite global de tiempo. El umbral de 3 s, el mensaje de fallo, el botón para reintentar y conservar visible la
// página anterior son de la interfaz (tareas 8.x) y quedan fuera de esta tarea. Desde el cargador solo se comprueba lo observable: devuelve el error tipado `sin_conexion_ni_contenido`
// con el último fallo, una nueva llamada manual empieza desde cero sin estado residual, y el cargador nunca escribe en la caché (no recibe ninguna operación de escritura).
//
// DECISIÓN APROBADA SOBRE RETRY-AFTER. Con HTTP 429 la espera es el MÁXIMO entre la base (1, 2 o 4 s) y un `Retry-After` válido (finito y mayor o igual que 0). Puede superar 4 s y no
// tiene tope. Se prueba como decisión de 7.1 (sección F), no como exigencia literal del Requisito 14.7.
//
// LIMITACIONES (qué NO se prueba aquí)
//   - Cómo el adaptador real convierte la cabecera `Retry-After` (segundos o fecha) a milisegundos, el límite de tiempo de cada solicitud y la caché real son de otras tareas.
//   - Un adaptador que devuelve `{ ok: false }` sin `error` rompe el contrato de tipos y no se genera.
//   - Los estados HTTP no enteros (por ejemplo 500.5) no son estados reales y no se generan.

// ------------------------------------------------------------------------------------------------
// Constantes y configuración
// ------------------------------------------------------------------------------------------------

/** Esperas base antes de cada reintento (Requisito 14.7). Literales: no se calculan con la función probada. */
const BASE_MS: readonly number[] = [1000, 2000, 4000];
const SEMILLA_TEXTO = process.env['FC_SEMILLA'];
const SEMILLA = SEMILLA_TEXTO === undefined ? undefined : Number.parseInt(SEMILLA_TEXTO, 10);
const opciones = (numRuns: number): fc.Parameters<unknown> => ({ numRuns, ...(SEMILLA === undefined || Number.isNaN(SEMILLA) ? {} : { seed: SEMILLA }) });
const LIMITE_PRUEBA_MS = 180_000;

// ------------------------------------------------------------------------------------------------
// Pasos de la red simulada
// ------------------------------------------------------------------------------------------------

type FalloSimulado = ErrorRed | ErrorTiempoAgotado | ErrorHttp;
type Clase = 'transitorio' | 'definitivo';

/**
 * Lo que hace la red en un intento. `clase` y `ra` se fijan al generar el paso:
 *  - `ra` es la espera extra que pide un `Retry-After` VÁLIDO de un 429 (0 si no hay, si es inválido o si el estado no es 429).
 */
type Paso =
  | { readonly k: 'ok'; readonly valor: Record<string, unknown> }
  | { readonly k: 'falla'; readonly error: FalloSimulado; readonly clase: Clase; readonly ra: number }
  | { readonly k: 'invalida'; readonly valor: unknown; readonly motivo: 'no_es_objeto' | 'numero_distinto' }
  | { readonly k: 'lanza' }
  | { readonly k: 'rechaza' }
  | { readonly k: 'devuelve'; readonly valor: unknown };

/** Lo que hace la Caché_Local al leer. */
type CfgCache =
  | { readonly k: 'valida'; readonly page: Record<string, unknown>; readonly syncedAt: unknown }
  | { readonly k: 'ausente' }
  | { readonly k: 'error' }
  | { readonly k: 'invalida'; readonly contenido: unknown }
  | { readonly k: 'lanza' }
  | { readonly k: 'rechaza' }
  | { readonly k: 'basura'; readonly valor: unknown };

const congelar = <T>(valor: T): T => {
  if (typeof valor === 'object' && valor !== null && !Object.isFrozen(valor)) {
    Object.freeze(valor);
    for (const hijo of Object.values(valor)) congelar(hijo);
  }
  return valor;
};

const RED: ErrorRed = congelar({ tipo: 'red' });
const TIEMPO: ErrorTiempoAgotado = congelar({ tipo: 'tiempo_agotado' });
/** Una vez agotado el guion de la prueba, la red simulada sigue fallando. */
const PASO_RED: Paso = congelar({ k: 'falla', error: RED, clase: 'transitorio', ra: 0 });

function http(estado: number, retryAfterMs?: unknown): ErrorHttp {
  return congelar(retryAfterMs === undefined ? { tipo: 'http', estado } : ({ tipo: 'http', estado, retryAfterMs } as ErrorHttp));
}

// ------------------------------------------------------------------------------------------------
// Generadores (locales a este archivo)
// ------------------------------------------------------------------------------------------------

const arbNumero = fc.integer({ min: 100, max: 999 });
const arbExtras = fc.dictionary(fc.stringMatching(/^[a-z][a-zA-Z0-9]{0,7}$/), fc.jsonValue(), { maxKeys: 4 });

/** Página con el número pedido, campos adicionales y texto Unicode. Congelada: si el cargador la tocara, lanzaría un error. */
const arbPaginaDe = (numero: number): fc.Arbitrary<Record<string, unknown>> =>
  fc
    .record({
      extras: arbExtras,
      titulo: fc.string({ unit: 'grapheme', maxLength: 30 }),
      tipo: fc.constantFrom('alertas', 'precios', 'portada', 'mapa'),
    })
    .map(({ extras, titulo, tipo }) => congelar({ ...extras, numero, titulo, tipo, esDatoDePrueba: true }));

const paso = (p: Paso): Paso => congelar(p);

const arbOk = (numero: number): fc.Arbitrary<Paso> => arbPaginaDe(numero).map((valor) => paso({ k: 'ok', valor }));

/** Estados 5xx: los bordes 500 y 599 pesan más que el resto. */
const arbEstado5xx = fc.oneof({ weight: 2, arbitrary: fc.constantFrom(500, 501, 502, 503, 504, 599) }, { weight: 1, arbitrary: fc.integer({ min: 500, max: 599 }) });
/** Un `Retry-After` cualquiera, válido o no, y la espera extra que corresponde por construcción. */
interface PedidoRA {
  readonly valor: unknown;
  readonly efectivo: number;
}
const arbRAValido: fc.Arbitrary<PedidoRA> = fc
  .oneof(
    fc.integer({ min: 0, max: 20_000 }),
    fc.double({ min: 0, max: 1e7, noNaN: true }),
    fc.constantFrom(0, 1, 999, 1000, 1001, 2000, 2001, 3999, 4000, 4001, 60_000, 1e9, 1e12, 1e300, Number.MAX_VALUE),
  )
  .map((valor) => ({ valor, efectivo: valor }));
const arbRAInvalido: fc.Arbitrary<PedidoRA> = fc
  .constantFrom<unknown>(Number.NaN, -1, -0.5, -1e12, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '5000', '', 'Infinity', null, {}, [], true)
  .map((valor) => ({ valor, efectivo: 0 }));
const arbRASin: fc.Arbitrary<PedidoRA> = fc.constant({ valor: undefined, efectivo: 0 });
const arbRA: fc.Arbitrary<PedidoRA> = fc.oneof({ weight: 5, arbitrary: arbRAValido }, { weight: 3, arbitrary: arbRAInvalido }, { weight: 2, arbitrary: arbRASin });

const arbRed: fc.Arbitrary<Paso> = fc.constant(paso({ k: 'falla', error: RED, clase: 'transitorio', ra: 0 }));
const arbTiempo: fc.Arbitrary<Paso> = fc.constant(paso({ k: 'falla', error: TIEMPO, clase: 'transitorio', ra: 0 }));
const arb5xxSinRA: fc.Arbitrary<Paso> = arbEstado5xx.map((estado) => paso({ k: 'falla', error: http(estado), clase: 'transitorio', ra: 0 }));
const arb429SinRA: fc.Arbitrary<Paso> = fc.constant(paso({ k: 'falla', error: http(429), clase: 'transitorio', ra: 0 }));
/** Fallo transitorio sin `Retry-After`: red, tiempo agotado, HTTP 5xx o HTTP 429 (sección B y siguientes). */
const arbTransitorioPlano: fc.Arbitrary<Paso> = fc.oneof(arbRed, arbTiempo, arb5xxSinRA, arb429SinRA);

/** 429 con cualquier `Retry-After`: la espera extra solo cuenta si es válido. */
const arb429ConRA: fc.Arbitrary<Paso> = arbRA.map((ra) => paso({ k: 'falla', error: http(429, ra.valor), clase: 'transitorio', ra: ra.efectivo }));
/** 5xx con cualquier `Retry-After`: se ignora siempre, porque el estado no es 429. */
const arb5xxConRA: fc.Arbitrary<Paso> = fc.tuple(arbEstado5xx, arbRA).map(([estado, ra]) => paso({ k: 'falla', error: http(estado, ra.valor), clase: 'transitorio', ra: 0 }));
const arbTransitorioConRA: fc.Arbitrary<Paso> = fc.oneof(
  { weight: 5, arbitrary: arb429ConRA },
  { weight: 2, arbitrary: arb5xxConRA },
  { weight: 1, arbitrary: arbRed },
  { weight: 1, arbitrary: arbTiempo },
);

/** Estados definitivos: los bordes con los reintentables (399/400, 428/430, 499/500 y 599/600) pesan más que el resto. */
const arbEstadoDefinitivo = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(0, 199, 200, 299, 300, 304, 399, 400, 401, 403, 404, 408, 410, 422, 428, 430, 451, 499, 600, 601, 999) },
  { weight: 1, arbitrary: fc.integer({ min: 0, max: 428 }) },
  { weight: 1, arbitrary: fc.integer({ min: 430, max: 499 }) },
  { weight: 1, arbitrary: fc.integer({ min: 600, max: 999 }) },
);
const arbDefinitivo: fc.Arbitrary<Paso> = fc
  .tuple(arbEstadoDefinitivo, arbRA)
  .map(([estado, ra]) => paso({ k: 'falla', error: http(estado, ra.valor), clase: 'definitivo', ra: 0 }));

/** Respuesta que llega pero no es una página del número pedido. El motivo se fija al generar: un objeto es `numero_distinto` y cualquier otra cosa es `no_es_objeto`. */
const arbInvalida = (numero: number): fc.Arbitrary<Paso> =>
  fc.oneof(
    fc.constantFrom<unknown>(null, 0, 7, 'texto', '', true, [], [1, 2]).map((valor) => paso({ k: 'invalida', valor, motivo: 'no_es_objeto' })),
    fc.integer({ min: 100, max: 999 }).filter((otro) => otro !== numero).chain((otro) => arbPaginaDe(otro)).map((valor) => paso({ k: 'invalida', valor, motivo: 'numero_distinto' })),
    fc.constantFrom<unknown>({}, { numero: String(numero) }, { numero: null }).map((valor) => paso({ k: 'invalida', valor, motivo: 'numero_distinto' })),
  );

/** Un adaptador que lanza, rechaza o devuelve algo que no es un resultado: se trata como fallo de red. */
const arbAdaptadorRoto: fc.Arbitrary<Paso> = fc.oneof(
  fc.constant(paso({ k: 'lanza' })),
  fc.constant(paso({ k: 'rechaza' })),
  fc.constantFrom<unknown>(undefined, null, 0, 'x', [], true).map((valor) => paso({ k: 'devuelve', valor })),
);

const arbPasoMixto = (numero: number): fc.Arbitrary<Paso> =>
  fc.oneof(
    { weight: 8, arbitrary: arbTransitorioConRA },
    { weight: 3, arbitrary: arbOk(numero) },
    { weight: 3, arbitrary: arbDefinitivo },
    { weight: 1, arbitrary: arbInvalida(numero) },
    { weight: 2, arbitrary: arbAdaptadorRoto },
  );

/** Guiones de 0 a 6 pasos: la mitad mezclados y la otra mitad solo transitorios (para llegar a los 4 intentos y a la caché). */
const arbPasosE = (numero: number): fc.Arbitrary<Paso[]> =>
  fc.oneof(
    { weight: 1, arbitrary: fc.array(arbPasoMixto(numero), { maxLength: 6 }) },
    { weight: 1, arbitrary: fc.array(fc.oneof(arbTransitorioConRA, arbAdaptadorRoto), { maxLength: 6 }) },
  );

const arbSyncedAt: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 4, arbitrary: fc.string({ unit: 'grapheme', maxLength: 30 }) },
  { weight: 2, arbitrary: fc.date({ min: new Date('2020-01-01T00:00:00Z'), max: new Date('2040-12-31T23:59:59Z'), noInvalidDate: true }).map((d) => d.toISOString()) },
  { weight: 3, arbitrary: fc.constantFrom<unknown>(undefined, null, 0, 1_800_000_000_000, {}, [], true, Number.NaN) },
);

const arbCacheValida = (numero: number): fc.Arbitrary<CfgCache> =>
  fc.tuple(arbPaginaDe(numero), arbSyncedAt).map(([page, syncedAt]) => ({ k: 'valida', page, syncedAt }));
const arbCacheSinCopia = (numero: number): fc.Arbitrary<CfgCache> =>
  fc.oneof(
    fc.constant<CfgCache>({ k: 'ausente' }),
    fc.constant<CfgCache>({ k: 'error' }),
    fc.constant<CfgCache>({ k: 'lanza' }),
    fc.constant<CfgCache>({ k: 'rechaza' }),
    fc.constantFrom<unknown>(null, 0, 5, 'texto', '', true, [], [1], { tipo: 'x' }, {}, { numero: String(numero) }, { numero: null }).map<CfgCache>((contenido) => ({ k: 'invalida', contenido })),
    fc.integer({ min: 100, max: 999 }).filter((otro) => otro !== numero).chain((otro) => arbPaginaDe(otro)).map<CfgCache>((contenido) => ({ k: 'invalida', contenido })),
    arbPaginaDe(numero).map<CfgCache>((pagina) => ({ k: 'invalida', contenido: [pagina] })), // un array con la página no es una página
    fc.constantFrom<unknown>(undefined, null, 7, 'x', [], {}, { tipo: 'otra' }, { tipo: 'encontrada' }, { tipo: 'encontrada', contenido: undefined }).map<CfgCache>((valor) => ({ k: 'basura', valor })),
  );
const arbCache = (numero: number): fc.Arbitrary<CfgCache> => fc.oneof({ weight: 4, arbitrary: arbCacheValida(numero) }, { weight: 4, arbitrary: arbCacheSinCopia(numero) });

// ------------------------------------------------------------------------------------------------
// Dependencias simuladas
// ------------------------------------------------------------------------------------------------

interface Registro {
  /** En orden: 'obtener', 'esperar:<ms>' y 'cache'. */
  readonly eventos: string[];
  readonly numeros: number[];
  readonly esperas: number[];
  /** Cuántos pasos del guion se consumieron (intentos de red hechos). */
  intentos: number;
  cacheLeida: number;
  /** Llamadas hechas a cualquier dependencia. */
  llamadas: number;
}

function respuesta(p: Paso): Promise<ResultadoRemoto> {
  switch (p.k) {
    case 'ok':
      return Promise.resolve({ ok: true, valor: p.valor });
    case 'falla':
      return Promise.resolve({ ok: false, error: p.error });
    case 'invalida':
      return Promise.resolve({ ok: true, valor: p.valor });
    case 'lanza':
      throw new Error('el adaptador lanzó una excepción');
    case 'rechaza':
      return Promise.reject(new Error('el adaptador rechazó la promesa'));
    case 'devuelve':
      return Promise.resolve(p.valor as ResultadoRemoto);
  }
}

function lectura(c: CfgCache): Promise<LecturaCache> {
  switch (c.k) {
    case 'valida':
      return Promise.resolve(c.syncedAt === undefined ? { tipo: 'encontrada', contenido: c.page } : { tipo: 'encontrada', contenido: c.page, syncedAt: c.syncedAt as string });
    case 'ausente':
      return Promise.resolve({ tipo: 'ausente' });
    case 'error':
      return Promise.resolve({ tipo: 'error' });
    case 'invalida':
      return Promise.resolve({ tipo: 'encontrada', contenido: c.contenido });
    case 'lanza':
      throw new Error('la caché lanzó una excepción');
    case 'rechaza':
      return Promise.reject(new Error('la caché rechazó la promesa'));
    case 'basura':
      return Promise.resolve(c.valor as LecturaCache);
  }
}

/**
 * Crea las dependencias de una o más llamadas a `loadPage`. Si `cancelarEn` es 0, la señal ya está cancelada al empezar. Si es `j` mayor que 0, la señal se cancela dentro de
 * la `j`-ésima llamada a cualquier dependencia (después de registrarla). Sin `cancelarEn` no hay señal.
 * Con `cuelga`, esa `j`-ésima dependencia no respeta la señal: devuelve una promesa que nunca se resuelve, y el cargador debe cancelar igual.
 */
function crear(pasos: readonly Paso[], cache: CfgCache, cancelarEn?: number, cuelga = false): { deps: DependenciasCarga; registro: Registro } {
  const registro: Registro = { eventos: [], numeros: [], esperas: [], intentos: 0, cacheLeida: 0, llamadas: 0 };
  const controlador = cancelarEn === undefined ? undefined : new AbortController();
  if (cancelarEn === 0) controlador?.abort();
  /** Registra la llamada y cancela si es la elegida. Devuelve `true` si esta dependencia debe quedarse colgada. */
  const alLlamar = (): boolean => {
    registro.llamadas++;
    const elegida = registro.llamadas === cancelarEn;
    if (elegida) controlador?.abort();
    return elegida && cuelga;
  };
  const colgada = <T>(): Promise<T> => new Promise<T>(() => undefined);
  const deps: DependenciasCarga = {
    obtener: (numero) => {
      registro.eventos.push('obtener');
      registro.numeros.push(numero);
      const cuelgaAhora = alLlamar();
      const actual = pasos[registro.intentos] ?? PASO_RED;
      registro.intentos++;
      return cuelgaAhora ? colgada<ResultadoRemoto>() : respuesta(actual);
    },
    leerCache: (numero) => {
      registro.eventos.push('cache');
      registro.numeros.push(numero);
      registro.cacheLeida++;
      return alLlamar() ? colgada<LecturaCache>() : lectura(cache);
    },
    esperar: (ms) => {
      registro.eventos.push(`esperar:${ms}`);
      registro.esperas.push(ms);
      return alLlamar() ? colgada<void>() : Promise.resolve();
    },
    ...(controlador === undefined ? {} : { senal: controlador.signal }),
  };
  return { deps, registro };
}

/** Falla si la carga no termina: una promesa colgada no debe dejar la prueba esperando. */
function conLimite<T>(promesa: Promise<T>, ms = 3000): Promise<T> {
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_resolver, rechazar) => {
    temporizador = setTimeout(() => rechazar(new Error(`La carga no terminó en ${ms} ms: promesa colgada`)), ms);
  });
  return Promise.race([promesa, limite]).finally(() => clearTimeout(temporizador));
}

type Resultado = Result<CargaExitosa, ErrorCarga>;
const cargar = (numero: number, deps: DependenciasCarga, limiteMs?: number): Promise<Resultado> => conLimite(loadPage(numero, deps), limiteMs);
/** Deja correr todo lo pendiente, para comprobar que después de una cancelación no hay más llamadas. */
const vaciarPendientes = (): Promise<void> => new Promise((resolver) => setImmediate(resolver));

// ------------------------------------------------------------------------------------------------
// Oráculo (fórmula cerrada, sin usar el cargador)
// ------------------------------------------------------------------------------------------------

type SalidaEsperada =
  | { readonly t: 'red'; readonly page: unknown }
  | { readonly t: 'cache'; readonly page: unknown; readonly syncedAt: unknown }
  | { readonly t: 'error'; readonly ultimoFallo: unknown; readonly cache: 'sin_version' | 'ilegible' };

interface Esperado {
  readonly eventos: readonly string[];
  readonly esperas: readonly number[];
  readonly intentos: number;
  readonly salida: SalidaEsperada;
}

/** Un paso corta el bucle si es un éxito o un fallo definitivo (incluida una respuesta inválida). */
const esCorte = (p: Paso): boolean => p.k === 'ok' || p.k === 'invalida' || (p.k === 'falla' && p.clase === 'definitivo');
const raDe = (p: Paso): number => (p.k === 'falla' ? p.ra : 0);

function falloDe(p: Paso): unknown {
  switch (p.k) {
    case 'falla':
      return p.error;
    case 'invalida':
      return { tipo: 'respuesta_invalida', motivo: p.motivo };
    default:
      return { tipo: 'red' };
  }
}

function salidaDeCache(c: CfgCache, ultimoFallo: unknown): SalidaEsperada {
  if (c.k === 'valida') return { t: 'cache', page: c.page, syncedAt: c.syncedAt };
  return { t: 'error', ultimoFallo, cache: c.k === 'ausente' ? 'sin_version' : 'ilegible' };
}

function oraculo(pasos: readonly Paso[], cache: CfgCache): Esperado {
  // Los 4 primeros pasos del guion (si faltan, la red sigue fallando) y el índice del primero que corta; si ninguno corta, el cuarto es el último intento.
  const efectivos = [0, 1, 2, 3].map((i) => pasos[i] ?? PASO_RED);
  const primero = efectivos.findIndex(esCorte);
  const corte = primero === -1 ? 3 : primero;
  const esperas = efectivos.slice(0, corte).map((p, j) => Math.max(BASE_MS[j] as number, raDe(p)));
  const terminal = efectivos[corte] as Paso;
  const eventos: string[] = [];
  for (let i = 0; i <= corte; i++) {
    eventos.push('obtener');
    if (i < corte) eventos.push(`esperar:${esperas[i]}`);
  }
  if (terminal.k === 'ok') return { eventos, esperas, intentos: corte + 1, salida: { t: 'red', page: terminal.valor } };
  eventos.push('cache');
  return { eventos, esperas, intentos: corte + 1, salida: salidaDeCache(cache, falloDe(terminal)) };
}

/** Compara una carga completa con lo esperado: eventos, intentos, esperas, número pedido, forma exacta del resultado y lecturas de caché. */
function comprobar(registro: Registro, resultado: Resultado, e: Esperado, numero: number, etiqueta: string): void {
  expect(registro.eventos, `${etiqueta}: eventos`).toEqual(e.eventos);
  expect(registro.intentos, `${etiqueta}: intentos de red`).toBe(e.intentos);
  expect(registro.esperas, `${etiqueta}: esperas`).toEqual(e.esperas);
  expect(registro.numeros.every((n) => n === numero), `${etiqueta}: siempre se pide el número recibido`).toBe(true);
  const s = e.salida;
  if (s.t === 'error') {
    expect(registro.cacheLeida, `${etiqueta}: lecturas de caché`).toBe(1);
    expect(resultado, `${etiqueta}: resultado`).toEqual({ ok: false, error: { tipo: 'sin_conexion_ni_contenido', ultimoFallo: s.ultimoFallo, cache: s.cache } });
    return;
  }
  expect(resultado.ok, `${etiqueta}: debía ser un éxito`).toBe(true);
  if (!resultado.ok) return;
  const carga = resultado.valor;
  expect(carga.page, `${etiqueta}: misma referencia de la página`).toBe(s.page);
  if (s.t === 'red') {
    expect(registro.cacheLeida, `${etiqueta}: con éxito de red no se lee la caché`).toBe(0);
    expect(Object.keys(carga).sort(), `${etiqueta}: campos`).toEqual(['origen', 'page']);
    expect(carga.origen).toBe('red');
    return;
  }
  expect(registro.cacheLeida, `${etiqueta}: lecturas de caché`).toBe(1);
  expect(carga.origen, `${etiqueta}: origen`).toBe('cache');
  if (carga.origen !== 'cache') return;
  expect(carga.desactualizada, `${etiqueta}: la copia siempre es desactualizada`).toBe(true);
  if (typeof s.syncedAt === 'string') {
    expect(Object.keys(carga).sort(), `${etiqueta}: campos`).toEqual(['desactualizada', 'origen', 'page', 'syncedAt']);
    expect(carga.syncedAt).toBe(s.syncedAt);
  } else {
    expect(Object.keys(carga).sort(), `${etiqueta}: sin fecha inventada`).toEqual(['desactualizada', 'origen', 'page']);
  }
}

// ------------------------------------------------------------------------------------------------
// Property 10
// ------------------------------------------------------------------------------------------------

describe('Property 10: política de reintentos de red', () => {
  // Feature: teletexto-2-0
  // Property 10: Política de reintentos de red
  // Validates: Requirements 14.7, 14.8, 14.9, 5.5
  it(
    'Feature: teletexto-2-0, Property 10: Política de reintentos de red. Validates: Requirements 14.7, 14.8, 14.9, 5.5',
    async () => {
      // A. `backoffSchedule` (Requisito 14.7). Para todo entero seguro n >= 0 devuelve min(n, 3) esperas, que son el prefijo de [1000, 2000, 4000]; cada una es el doble de la anterior; la
      //    lista de n es prefijo de la de n + 1; y cada llamada devuelve una lista nueva. Con cualquier otra entrada devuelve [] y no lanza.
      const arbEnteroValido = fc.oneof(
        { weight: 4, arbitrary: fc.nat(12) },
        { weight: 1, arbitrary: fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER - 1 }) },
        { weight: 1, arbitrary: fc.constantFrom(0, 1, 2, 3, 4, 5, Number.MAX_SAFE_INTEGER - 1) },
      );
      fc.assert(
        fc.property(arbEnteroValido, (n) => {
          const esperado = [1000, 2000, 4000].slice(0, Math.min(n, 3));
          const r = backoffSchedule(n);
          expect(r, `A: n = ${n}`).toEqual(esperado);
          expect(r).toHaveLength(Math.min(n, 3));
          for (let i = 1; i < r.length; i++) expect(r[i], `A: crecimiento en ${i}`).toBe(2 * (r[i - 1] as number));
          const siguiente = backoffSchedule(n + 1);
          expect(siguiente.slice(0, r.length), 'A: prefijo').toEqual(r);
          expect(siguiente.length).toBeGreaterThanOrEqual(r.length);
          r.push(99);
          r[0] = 7;
          expect(backoffSchedule(n), 'A: lista nueva en cada llamada').toEqual(esperado);
        }),
        opciones(200),
      );
      const arbEntradaInvalida = fc.oneof(
        fc.integer({ max: -1 }),
        fc.double({ noInteger: true }),
        fc.double({ min: 2 ** 53 }),
        fc.constantFrom<unknown>(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2 ** 53, 2 ** 53 + 2, -(2 ** 53), 0.5, 2.5, 1e300),
        fc.bigInt(),
        fc.string(),
        fc.anything().filter((v) => typeof v !== 'number'),
      );
      fc.assert(
        fc.property(arbEntradaInvalida, (entrada) => {
          expect(() => backoffSchedule(entrada as number), 'A: no debe lanzar').not.toThrow();
          expect(backoffSchedule(entrada as number), `A: entrada inválida ${String(entrada)}`).toEqual([]);
        }),
        opciones(200),
      );

      // B. k fallos transitorios seguidos y después un éxito (Requisito 14.7). Con k <= 3: k + 1 intentos, las esperas son el prefijo de longitud k de [1000, 2000, 4000], devuelve la
      //    misma referencia de la página de la red, no lee la caché y no espera después del último intento. Con k >= 4: exactamente 4 intentos y 3 esperas, después una sola lectura de
      //    caché, y la respuesta correcta del quinto intento nunca se consume.
      const arbCasoB = arbNumero.chain((numero) =>
        fc
          .record({
            k: fc.oneof({ weight: 1, arbitrary: fc.integer({ min: 0, max: 10 }) }, { weight: 3, arbitrary: fc.integer({ min: 2, max: 5 }) }),
            fallos: fc.array(arbTransitorioPlano, { minLength: 10, maxLength: 10 }),
            pagina: arbPaginaDe(numero),
            siguientes: fc.array(arbOk(numero), { minLength: 2, maxLength: 2 }),
            copia: arbPaginaDe(numero),
          })
          .map((r) => ({ numero, ...r })),
      );
      await fc.assert(
        fc.asyncProperty(arbCasoB, async ({ numero, k, fallos, pagina, siguientes, copia }) => {
          const pasos: Paso[] = [...fallos.slice(0, k), paso({ k: 'ok', valor: pagina }), ...siguientes];
          const { deps, registro } = crear(pasos, { k: 'valida', page: copia, syncedAt: undefined });
          const r = await cargar(numero, deps);
          const reintentos = Math.min(k, 3);
          const esperasEsperadas = [1000, 2000, 4000].slice(0, reintentos);
          const eventos: string[] = [];
          for (let i = 0; i <= reintentos; i++) {
            eventos.push('obtener');
            if (i < reintentos) eventos.push(`esperar:${esperasEsperadas[i]}`);
          }
          if (k >= 4) eventos.push('cache');
          const etiqueta = `B: k = ${k}`;
          expect(registro.eventos, `${etiqueta}: eventos`).toEqual(eventos);
          expect(registro.intentos, `${etiqueta}: intentos`).toBe(reintentos + 1);
          expect(registro.intentos, `${etiqueta}: nunca más de 4 intentos`).toBeLessThanOrEqual(4);
          expect(registro.esperas, `${etiqueta}: esperas`).toEqual(esperasEsperadas);
          expect(registro.eventos[registro.eventos.length - 1], `${etiqueta}: nada después del último intento`).not.toMatch(/^esperar/);
          expect(r.ok, etiqueta).toBe(true);
          if (!r.ok) return;
          if (k <= 3) {
            expect(r.valor, `${etiqueta}: éxito de red`).toEqual({ origen: 'red', page: pagina });
            expect(r.valor.page, `${etiqueta}: misma referencia`).toBe(pagina);
            expect(registro.cacheLeida, `${etiqueta}: sin lectura de caché`).toBe(0);
          } else {
            expect(r.valor.origen, `${etiqueta}: copia de la caché`).toBe('cache');
            expect(r.valor.page).toBe(copia);
            expect(registro.cacheLeida, `${etiqueta}: una sola lectura`).toBe(1);
            expect(registro.eventos.lastIndexOf('obtener'), `${etiqueta}: la caché se lee después del último intento`).toBeLessThan(registro.eventos.indexOf('cache'));
          }
        }),
        opciones(300),
      );

      // C. Copia de la Caché_Local (Requisito 14.8). Con 4 fallos transitorios y una copia válida del número pedido devuelve origen 'cache', desactualizada true y la MISMA referencia de la
      //    copia (congelada: si el cargador la modificara, lanzaría un error), con una sola lectura después del cuarto intento, y `syncedAt` solo cuando es un texto. Aunque el quinto
      //    intento habría funcionado.
      const arbCasoC = arbNumero.chain((numero) =>
        fc
          .record({
            fallos: fc.tuple(arbTransitorioPlano, arbTransitorioPlano, arbTransitorioPlano, arbTransitorioPlano),
            quinto: arbOk(numero),
            cache: arbCacheValida(numero),
          })
          .map((r) => ({ numero, ...r })),
      );
      await fc.assert(
        fc.asyncProperty(arbCasoC, async ({ numero, fallos, quinto, cache }) => {
          const pasos: Paso[] = [...fallos, quinto];
          const { deps, registro } = crear(pasos, cache);
          const r = await cargar(numero, deps);
          expect(registro.eventos, 'C: 4 intentos, 3 esperas y una lectura al final').toEqual(['obtener', 'esperar:1000', 'obtener', 'esperar:2000', 'obtener', 'esperar:4000', 'obtener', 'cache']);
          expect(registro.intentos, 'C: el quinto intento no se hace').toBe(4);
          if (cache.k !== 'valida') throw new Error('el generador de C solo produce copias válidas');
          comprobar(registro, r, { eventos: registro.eventos, esperas: [1000, 2000, 4000], intentos: 4, salida: { t: 'cache', page: cache.page, syncedAt: cache.syncedAt } }, numero, 'C');
        }),
        opciones(200),
      );

      // D. Sin copia utilizable (Requisito 14.9 y parte observable del 5.5). Con 4 fallos transitorios y una caché ausente, con error, con contenido que no es una página del número
      //    pedido (nulo, número, texto, array, otra página) o con un adaptador que lanza, devuelve el error tipado `sin_conexion_ni_contenido` con el ÚLTIMO fallo, y `cache` es
      //    'sin_version' solo si la caché dijo "ausente" y 'ilegible' en los demás casos. Una segunda llamada manual con las mismas dependencias empieza de cero: no hay estado residual.
      //    Hace otra vez sus intentos y esperas desde el primero, y si la red se recupera devuelve el éxito.
      const arbCasoD = arbNumero.chain((numero) =>
        fc
          .record({
            primera: fc.tuple(arbTransitorioPlano, arbTransitorioPlano, arbTransitorioPlano, arbTransitorioPlano),
            segunda: fc.oneof(
              fc.tuple(arbTransitorioPlano, arbTransitorioPlano, arbTransitorioPlano, arbTransitorioPlano, arbTransitorioPlano).map((p) => p.slice(0, 4)),
              fc.record({ fallos: fc.array(arbTransitorioPlano, { maxLength: 3 }), ok: arbOk(numero) }).map(({ fallos, ok }) => [...fallos, ok]),
            ),
            cache: arbCacheSinCopia(numero),
          })
          .map((r) => ({ numero, ...r })),
      );
      await fc.assert(
        fc.asyncProperty(arbCasoD, async ({ numero, primera, segunda, cache }) => {
          const pasos: Paso[] = [...primera, ...segunda];
          const { deps, registro } = crear(pasos, cache);
          const r1 = await cargar(numero, deps);
          const e1 = oraculo(primera, cache);
          expect(e1.salida.t, 'D: la primera llamada agota los 4 intentos y no hay copia').toBe('error');
          comprobar(registro, r1, e1, numero, 'D (primera llamada)');
          expect(r1.ok ? undefined : r1.error, 'D: último fallo, no uno anterior').toMatchObject({ tipo: 'sin_conexion_ni_contenido', ultimoFallo: (primera[3] as Extract<Paso, { k: 'falla' }>).error });

          // Segunda llamada manual: los registros de la primera se descartan y se compara solo lo que ocurre ahora.
          const eventosAntes = registro.eventos.length;
          const esperasAntes = registro.esperas.length;
          const intentosAntes = registro.intentos;
          const cacheAntes = registro.cacheLeida;
          const r2 = await cargar(numero, deps);
          const e2 = oraculo(segunda, cache);
          const registro2: Registro = {
            eventos: registro.eventos.slice(eventosAntes),
            numeros: registro.numeros.slice(eventosAntes),
            esperas: registro.esperas.slice(esperasAntes),
            intentos: registro.intentos - intentosAntes,
            cacheLeida: registro.cacheLeida - cacheAntes,
            llamadas: 0,
          };
          comprobar(registro2, r2, e2, numero, 'D (llamada manual)');
          expect(registro2.eventos[0], 'D: la llamada manual empieza por un intento de red').toBe('obtener');
        }),
        opciones(200),
      );
    },
    LIMITE_PRUEBA_MS,
  );
});

// ------------------------------------------------------------------------------------------------
// Decisiones de implementación de 7.1 (no son exigencias literales de la Property 10)
// ------------------------------------------------------------------------------------------------

describe('Decisiones de implementación de 7.1 sobre los reintentos', () => {
  // E. Secuencias mixtas. El primer éxito o fallo definitivo (4xx distinto de 429, estado fuera de 400 a 599 o respuesta inválida) detiene los intentos. Hasta ese punto, cada fallo
  //    transitorio (red, tiempo agotado, 5xx, 429, o un adaptador que lanza, rechaza o devuelve algo que no es un resultado) espera la base de su intento. Después se aplica el respaldo de la caché.
  it('E: el primer éxito o fallo definitivo detiene los intentos; antes, los transitorios esperan su base', async () => {
    const arbCasoE = arbNumero.chain((numero) =>
      fc.record({ pasos: arbPasosE(numero), cache: arbCache(numero) }).map((r) => ({ numero, ...r })),
    );
    await fc.assert(
      fc.asyncProperty(arbCasoE, async ({ numero, pasos, cache }) => {
        const { deps, registro } = crear(pasos, cache);
        const r = await cargar(numero, deps);
        const e = oraculo(pasos, cache);
        comprobar(registro, r, e, numero, 'E');
        // Invariantes que no dependen del oráculo.
        expect(registro.intentos, 'E: como máximo 4 intentos').toBeLessThanOrEqual(4);
        expect(registro.esperas.length, 'E: como máximo 3 esperas').toBeLessThanOrEqual(3);
        expect(registro.esperas.length, 'E: una espera menos que intentos').toBe(registro.intentos - 1);
        registro.esperas.forEach((ms, i) => expect(ms, `E: la espera ${i + 1} no baja de su base`).toBeGreaterThanOrEqual(BASE_MS[i] as number));
        expect(registro.cacheLeida, 'E: la caché se lee a lo sumo una vez').toBeLessThanOrEqual(1);
      }),
      opciones(300),
    );
  }, LIMITE_PRUEBA_MS);

  // E (tabla completa). Cada estado HTTP entero de 0 a 1000 se reintenta solo si es 429 o está entre 500 y 599. Cualquier otro (1xx, 2xx, 3xx, los demás 4xx, incluido el 408, y 600 o más)
  //    es definitivo: un solo intento, ninguna espera y después la caché. Es exhaustivo y no depende de la semilla, para que los bordes 399/400, 428/430, 499/500 y 599/600 siempre se prueben.
  it('E: cada estado HTTP de 0 a 1000 es reintentable solo si es 429 o 5xx', async () => {
    for (let estado = 0; estado <= 1000; estado++) {
      const reintentable = estado === 429 || (estado >= 500 && estado <= 599);
      const pagina = congelar({ numero: 101, titulo: 'p' });
      const pasos: Paso[] = [{ k: 'falla', error: http(estado), clase: reintentable ? 'transitorio' : 'definitivo', ra: 0 }, { k: 'ok', valor: pagina }];
      const { deps, registro } = crear(pasos, { k: 'ausente' });
      const r = await cargar(101, deps);
      expect(registro.intentos, `HTTP ${estado}: intentos`).toBe(reintentable ? 2 : 1);
      expect(registro.esperas, `HTTP ${estado}: esperas`).toEqual(reintentable ? [1000] : []);
      expect(r.ok, `HTTP ${estado}: ${reintentable ? 'se recupera al segundo intento' : 'no se reintenta'}`).toBe(reintentable);
      expect(registro.cacheLeida, `HTTP ${estado}: caché`).toBe(reintentable ? 0 : 1);
    }
  }, LIMITE_PRUEBA_MS);

  // F. HTTP 429 y Retry-After (decisión aprobada). Con 429 la espera de cada reintento es el MÁXIMO entre su base y un `Retry-After` válido (finito y >= 0), sin tope. Un valor negativo,
  //    NaN, infinito, texto, nulo u objeto se ignora. El `Retry-After` de un estado distinto de 429 no se usa. La espera nunca baja de la base.
  it('F: con 429 la espera es el máximo entre la base y el Retry-After válido, sin tope; con otros estados se ignora', async () => {
    const arbCasoF = arbNumero.chain((numero) =>
      fc
        .record({
          pasos: fc.tuple(arbTransitorioConRA, arbTransitorioConRA, arbTransitorioConRA, arbTransitorioConRA),
          cache: arbCache(numero),
        })
        .map((r) => ({ numero, ...r })),
    );
    await fc.assert(
      fc.asyncProperty(arbCasoF, async ({ numero, pasos, cache }) => {
        const { deps, registro } = crear(pasos, cache);
        const r = await cargar(numero, deps);
        const esperasEsperadas = pasos.slice(0, 3).map((p, j) => Math.max([1000, 2000, 4000][j] as number, p.k === 'falla' ? p.ra : 0));
        expect(registro.esperas, 'F: esperas').toEqual(esperasEsperadas);
        expect(registro.intentos, 'F: los 4 intentos').toBe(4);
        pasos.slice(0, 3).forEach((p, j) => {
          if (p.k !== 'falla') return;
          const es429 = p.error.tipo === 'http' && p.error.estado === 429;
          if (!es429) expect(registro.esperas[j], `F: sin 429 solo cuenta la base (intento ${j + 1})`).toBe([1000, 2000, 4000][j]);
          expect(registro.esperas[j], `F: nunca menos que la base (intento ${j + 1})`).toBeGreaterThanOrEqual([1000, 2000, 4000][j] as number);
        });
        comprobar(registro, r, oraculo(pasos, cache), numero, 'F');
      }),
      opciones(300),
    );
  }, LIMITE_PRUEBA_MS);

  // G. Cancelación en cualquier punto. Se cancela la señal dentro de la j-ésima llamada a cualquier dependencia (j = 0: ya cancelada al empezar; j mayor que el total de llamadas: nunca
  //    se cancela). Con 1 <= j <= total el resultado es `cancelada`, las llamadas hechas son exactamente las j primeras de la ejecución sin cancelar, no hay ninguna llamada después
  //    (tampoco al dejar correr lo pendiente) y la caché no se lee si la cancelación fue antes de esa fase. Si j supera el total, el resultado es el mismo que sin cancelar.
  //    En la mitad de los casos la dependencia que recibe la cancelación no respeta la señal (se queda colgada) y el cargador debe cancelar igual.
  it('G: cancelada en cualquier punto, no hay llamadas posteriores ni lectura de caché anterior a su fase', async () => {
    const arbCasoG = arbNumero
      .chain((numero) => fc.record({ pasos: arbPasosE(numero), cache: arbCache(numero) }).map((r) => ({ numero, ...r })))
      .chain((c) =>
        fc.record({ j: fc.integer({ min: 0, max: oraculo(c.pasos, c.cache).eventos.length + 2 }), cuelga: fc.boolean() }).map((x) => ({ ...c, ...x })),
      );
    await fc.assert(
      fc.asyncProperty(arbCasoG, async ({ numero, pasos, cache, j, cuelga }) => {
        const e = oraculo(pasos, cache);
        const total = e.eventos.length;
        const { deps, registro } = crear(pasos, cache, j, cuelga);
        // Aunque la dependencia cancelada se cuelgue, el cargador responde igual y al instante: todo su avance es de microtareas, así que 200 ms sobran.
        const r = await cargar(numero, deps, 200);
        await vaciarPendientes();
        const etiqueta = `G: cancelación en la llamada ${j} de ${total}${cuelga ? ' (la dependencia no respeta la señal)' : ''}`;
        if (j > total) {
          comprobar(registro, r, e, numero, etiqueta);
          return;
        }
        expect(r, `${etiqueta}: resultado`).toEqual({ ok: false, error: { tipo: 'cancelada' } });
        expect(registro.eventos, `${etiqueta}: exactamente las llamadas hasta la cancelación, y ninguna después`).toEqual(e.eventos.slice(0, j));
        if (e.eventos.includes('cache') && j < total) expect(registro.cacheLeida, `${etiqueta}: no se lee la caché antes de su fase`).toBe(0);
      }),
      opciones(300),
    );
  }, LIMITE_PRUEBA_MS);
});

// ------------------------------------------------------------------------------------------------
// El oráculo
// ------------------------------------------------------------------------------------------------

describe('El oráculo de la prueba (casos escritos a mano)', () => {
  const copia = congelar({ numero: 101, titulo: 'copia' });
  const valida: CfgCache = { k: 'valida', page: copia, syncedAt: '2026-11-16T10:00:00Z' };
  const fallo = (error: FalloSimulado, clase: Clase = 'transitorio', ra = 0): Paso => ({ k: 'falla', error, clase, ra });

  it('cuatro fallos transitorios con un Retry-After de 7000 ms en el tercero', () => {
    const e = oraculo([fallo(RED), fallo(http(503)), fallo(http(429, 7000), 'transitorio', 7000), fallo(TIEMPO)], valida);
    expect(e.eventos).toEqual(['obtener', 'esperar:1000', 'obtener', 'esperar:2000', 'obtener', 'esperar:7000', 'obtener', 'cache']);
    expect(e.intentos).toBe(4);
    expect(e.salida).toEqual({ t: 'cache', page: copia, syncedAt: '2026-11-16T10:00:00Z' });
  });

  it('un fallo definitivo en el primer intento no espera y pasa a la caché', () => {
    const e = oraculo([fallo(http(404), 'definitivo'), { k: 'ok', valor: { numero: 101 } }], { k: 'ausente' });
    expect(e.eventos).toEqual(['obtener', 'cache']);
    expect(e.salida).toEqual({ t: 'error', ultimoFallo: http(404), cache: 'sin_version' });
  });

  it('un éxito en el tercer intento no lee la caché ni espera después', () => {
    const pagina = { numero: 101 };
    const e = oraculo([fallo(RED), fallo(http(500)), { k: 'ok', valor: pagina }, fallo(RED)], valida);
    expect(e.eventos).toEqual(['obtener', 'esperar:1000', 'obtener', 'esperar:2000', 'obtener']);
    expect(e.salida).toEqual({ t: 'red', page: pagina });
  });

  it('sin guion la red sigue fallando: 4 intentos, 3 esperas y el último fallo es de red', () => {
    const e = oraculo([], { k: 'error' });
    expect(e.eventos).toEqual(['obtener', 'esperar:1000', 'obtener', 'esperar:2000', 'obtener', 'esperar:4000', 'obtener', 'cache']);
    expect(e.salida).toEqual({ t: 'error', ultimoFallo: { tipo: 'red' }, cache: 'ilegible' });
  });

  it('una respuesta inválida corta y su motivo viaja en el último fallo', () => {
    const e = oraculo([fallo(RED), { k: 'invalida', valor: null, motivo: 'no_es_objeto' }], { k: 'basura', valor: undefined });
    expect(e.eventos).toEqual(['obtener', 'esperar:1000', 'obtener', 'cache']);
    expect(e.salida).toEqual({ t: 'error', ultimoFallo: { tipo: 'respuesta_invalida', motivo: 'no_es_objeto' }, cache: 'ilegible' });
  });
});
