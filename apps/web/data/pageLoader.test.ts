import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  esReintentable,
  loadPage,
  type CargaExitosa,
  type DependenciasCarga,
  type ErrorCarga,
  type ErrorHttp,
  type ErrorRed,
  type ErrorTiempoAgotado,
  type FalloRemoto,
  type LecturaCache,
  type ResultadoRemoto,
  type Result,
} from './pageLoader.ts';
import { backoffSchedule } from './retry.ts';

// Tarea 7.1. Requisitos 5.5, 14.7, 14.8 y 14.9. Pruebas unitarias con dependencias simuladas: no hay red, caché ni esperas reales.
// La propiedad sobre secuencias de fallos (Propiedad 10) es de la tarea 7.2. El límite de 3 s del Requisito 5.5 (aviso al usuario) es de la interfaz.

// ------------------------------------------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------------------------------------------

const RED: ErrorRed = { tipo: 'red' };
const TIEMPO: ErrorTiempoAgotado = { tipo: 'tiempo_agotado' };
const http = (estado: number, retryAfterMs?: number): ErrorHttp => (retryAfterMs === undefined ? { tipo: 'http', estado } : { tipo: 'http', estado, retryAfterMs });

function pagina(numero = 101, cambios: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    numero,
    titulo: 'Alertas',
    tipo: 'alertas',
    esDatoDePrueba: true,
    umbralHoras: 6,
    metadatos: { fuente: 'SENAMHI', publicadoEn: '2026-11-16T10:00:00Z', actualizadoEn: '2026-11-16T11:00:00Z' },
    datos: 'alertas',
    ...cambios,
  };
}

function congelar<T>(valor: T): T {
  if (typeof valor === 'object' && valor !== null && !Object.isFrozen(valor)) {
    Object.freeze(valor);
    for (const hijo of Object.values(valor)) congelar(hijo);
  }
  return valor;
}

interface Diferida<T> {
  readonly promesa: Promise<T>;
  readonly resolver: (valor: T) => void;
  readonly rechazar: (causa: unknown) => void;
}
function diferida<T>(): Diferida<T> {
  let resolver!: (valor: T) => void;
  let rechazar!: (causa: unknown) => void;
  const promesa = new Promise<T>((res, rej) => {
    resolver = res;
    rechazar = rej;
  });
  return { promesa, resolver, rechazar };
}

/** Deja correr las promesas pendientes (microtareas), sin ninguna espera real. */
async function dejarCorrer(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** Lo que hace la red simulada en cada intento. */
type Paso =
  | { readonly ok: unknown }
  | { readonly falla: ErrorRed | ErrorTiempoAgotado | ErrorHttp }
  | { readonly rechaza: unknown }
  | { readonly lanza: unknown }
  | { readonly devuelve: unknown }
  | { readonly pendiente: Diferida<ResultadoRemoto> };
type ConfigCache = LecturaCache | { readonly rechaza: unknown } | { readonly lanza: unknown } | { readonly devuelve: unknown } | { readonly pendiente: Diferida<LecturaCache> };

interface Config {
  readonly red: readonly Paso[];
  readonly cache?: ConfigCache;
  readonly esperar?: (ms: number, senal: AbortSignal | undefined) => Promise<void>;
  readonly senal?: AbortSignal;
}
interface Registro {
  /** En orden: 'obtener', 'esperar:<ms>' y 'cache'. */
  readonly eventos: string[];
  readonly numerosPedidos: number[];
  intentos: number;
  cacheLeida: number;
  readonly esperas: number[];
}

function crear(config: Config): { deps: DependenciasCarga; registro: Registro } {
  const registro: Registro = { eventos: [], numerosPedidos: [], intentos: 0, cacheLeida: 0, esperas: [] };
  const deps: DependenciasCarga = {
    obtener: (numero) => {
      registro.eventos.push('obtener');
      registro.numerosPedidos.push(numero);
      const paso = config.red[registro.intentos++];
      if (paso === undefined) return Promise.resolve({ ok: false, error: RED });
      if ('ok' in paso) return Promise.resolve({ ok: true, valor: paso.ok });
      if ('falla' in paso) return Promise.resolve({ ok: false, error: paso.falla });
      if ('rechaza' in paso) return Promise.reject(paso.rechaza);
      if ('lanza' in paso) throw paso.lanza;
      if ('devuelve' in paso) return Promise.resolve(paso.devuelve as ResultadoRemoto);
      return paso.pendiente.promesa;
    },
    leerCache: (numero) => {
      registro.eventos.push('cache');
      registro.numerosPedidos.push(numero);
      registro.cacheLeida++;
      const lectura = config.cache ?? { tipo: 'ausente' };
      if ('rechaza' in lectura) return Promise.reject(lectura.rechaza);
      if ('lanza' in lectura) throw lectura.lanza;
      if ('devuelve' in lectura) return Promise.resolve(lectura.devuelve as LecturaCache);
      if ('pendiente' in lectura) return lectura.pendiente.promesa;
      return Promise.resolve(lectura);
    },
    esperar:
      config.esperar !== undefined
        ? (ms, senal) => {
            registro.eventos.push(`esperar:${ms}`);
            registro.esperas.push(ms);
            return (config.esperar as NonNullable<Config['esperar']>)(ms, senal);
          }
        : (ms) => {
            registro.eventos.push(`esperar:${ms}`);
            registro.esperas.push(ms);
            return Promise.resolve();
          },
    ...(config.senal === undefined ? {} : { senal: config.senal }),
  };
  return { deps, registro };
}

function exito(r: Result<CargaExitosa, ErrorCarga>): CargaExitosa {
  if (!r.ok) throw new Error(`se esperaba un éxito y fue ${JSON.stringify(r.error)}`);
  return r.valor;
}
function fallo(r: Result<CargaExitosa, ErrorCarga>): ErrorCarga {
  if (r.ok) throw new Error(`se esperaba un error y fue ${JSON.stringify(r.valor)}`);
  return r.error;
}

// ------------------------------------------------------------------------------------------------
// Carga remota y reintentos (Requisito 14.7)
// ------------------------------------------------------------------------------------------------

describe('loadPage: carga remota y reintentos (Requisito 14.7)', () => {
  it('si funciona al primer intento devuelve la página de la red, sin esperas ni consulta a la caché', async () => {
    const contenido = pagina(101);
    const { deps, registro } = crear({ red: [{ ok: contenido }], cache: { tipo: 'encontrada', contenido: pagina(101, { titulo: 'Vieja' }) } });
    const r = exito(await loadPage(101, deps));
    expect(r).toEqual({ origen: 'red', page: contenido });
    expect(r.page).toBe(contenido);
    expect(registro.intentos).toBe(1);
    expect(registro.esperas).toEqual([]);
    expect(registro.cacheLeida).toBe(0);
  });

  it.each([0, 1, 2, 3])('con %i fallos temporales y después un éxito, hace %i + 1 intentos y espera la política exacta', async (fallos) => {
    const contenido = pagina(200);
    const { deps, registro } = crear({ red: [...Array.from({ length: fallos }, (): Paso => ({ falla: RED })), { ok: contenido }] });
    const r = exito(await loadPage(200, deps));
    expect(r).toEqual({ origen: 'red', page: contenido });
    expect(registro.intentos).toBe(fallos + 1);
    expect(registro.esperas).toEqual([1000, 2000, 4000].slice(0, fallos));
    expect(registro.cacheLeida).toBe(0);
  });

  it('hace como máximo 4 intentos (el inicial y 3 reintentos) y no espera después del último', async () => {
    const { deps, registro } = crear({ red: [{ falla: RED }, { falla: RED }, { falla: RED }, { falla: RED }, { ok: pagina() }] });
    const r = fallo(await loadPage(101, deps));
    expect(r.tipo).toBe('sin_conexion_ni_contenido');
    expect(registro.intentos).toBe(4);
    expect(registro.esperas).toEqual([1000, 2000, 4000]);
    expect(registro.eventos).toEqual(['obtener', 'esperar:1000', 'obtener', 'esperar:2000', 'obtener', 'esperar:4000', 'obtener', 'cache']);
  });

  it('las esperas son exactamente las de backoffSchedule', async () => {
    const { deps, registro } = crear({ red: [{ falla: TIEMPO }, { falla: TIEMPO }, { falla: TIEMPO }, { falla: TIEMPO }] });
    await loadPage(101, deps);
    expect(registro.esperas).toEqual(backoffSchedule(3));
  });

  it('pasa la señal de cancelación a la red y a la espera, y sin señal pasa undefined', async () => {
    for (const control of [new AbortController(), undefined]) {
      const vistas: (AbortSignal | undefined)[] = [];
      let intentos = 0;
      const deps: DependenciasCarga = {
        obtener: (_numero, senal) => {
          vistas.push(senal);
          return Promise.resolve(++intentos === 1 ? { ok: false, error: RED } : { ok: true, valor: pagina() });
        },
        leerCache: () => Promise.resolve({ tipo: 'ausente' }),
        esperar: (_ms, senal) => {
          vistas.push(senal);
          return Promise.resolve();
        },
        ...(control === undefined ? {} : { senal: control.signal }),
      };
      exito(await loadPage(101, deps));
      expect(vistas).toHaveLength(3);
      expect(vistas.every((s) => s === control?.signal)).toBe(true);
    }
  });

  it('pide a la red y a la caché el número recibido', async () => {
    const { deps, registro } = crear({ red: [{ falla: RED }, { falla: RED }, { falla: RED }, { falla: RED }] });
    await loadPage(400, deps);
    expect(registro.numerosPedidos).toEqual([400, 400, 400, 400, 400]);
  });

  it('un metadato ausente no descarta la página (se mostrará "No disponible")', async () => {
    for (const cambios of [{ metadatos: undefined }, { metadatos: null }, { metadatos: {} }, { metadatos: { fuente: 'SENAMHI' } }]) {
      const contenido = pagina(101, cambios);
      const { deps } = crear({ red: [{ ok: contenido }] });
      expect(exito(await loadPage(101, deps)).page).toBe(contenido);
    }
  });
});

// ------------------------------------------------------------------------------------------------
// Clasificación de errores
// ------------------------------------------------------------------------------------------------

describe('loadPage: errores reintentables y definitivos', () => {
  it.each<[string, ErrorRed | ErrorTiempoAgotado | ErrorHttp]>([
    ['error de red', RED],
    ['tiempo agotado', TIEMPO],
    ['HTTP 500', http(500)],
    ['HTTP 502', http(502)],
    ['HTTP 503', http(503)],
    ['HTTP 504', http(504)],
    ['HTTP 599', http(599)],
    ['HTTP 429', http(429)],
  ])('%s se reintenta: 4 intentos, 3 esperas y después la caché', async (_etiqueta, error) => {
    expect(esReintentable(error)).toBe(true);
    const { deps, registro } = crear({ red: [{ falla: error }, { falla: error }, { falla: error }, { falla: error }] });
    const r = fallo(await loadPage(101, deps));
    expect(registro.intentos).toBe(4);
    expect(registro.esperas).toHaveLength(3);
    expect(registro.cacheLeida).toBe(1);
    expect(r).toEqual({ tipo: 'sin_conexion_ni_contenido', ultimoFallo: error, cache: 'sin_version' });
  });

  it.each<[string, ErrorHttp]>([
    ['HTTP 400', http(400)],
    ['HTTP 401', http(401)],
    ['HTTP 403', http(403)],
    ['HTTP 404', http(404)],
    ['HTTP 408', http(408)],
    ['HTTP 410', http(410)],
    ['HTTP 422', http(422)],
    ['HTTP 451', http(451)],
    ['HTTP 499', http(499)],
    ['HTTP 304 (fuera de 400 a 599)', http(304)],
    ['HTTP 600 (fuera de 400 a 599)', http(600)],
    ['HTTP 0', http(0)],
  ])('%s es definitivo: un solo intento, ninguna espera y después la caché', async (_etiqueta, error) => {
    expect(esReintentable(error)).toBe(false);
    const { deps, registro } = crear({ red: [{ falla: error }, { ok: pagina() }] });
    const r = fallo(await loadPage(101, deps));
    expect(registro.intentos).toBe(1);
    expect(registro.esperas).toEqual([]);
    expect(registro.cacheLeida).toBe(1);
    expect(r).toEqual({ tipo: 'sin_conexion_ni_contenido', ultimoFallo: error, cache: 'sin_version' });
  });

  it('con un fallo definitivo también se usa la copia de la caché si existe', async () => {
    const copia = pagina(101, { titulo: 'Copia' });
    const { deps } = crear({ red: [{ falla: http(404) }], cache: { tipo: 'encontrada', contenido: copia } });
    const r = exito(await loadPage(101, deps));
    expect(r).toEqual({ origen: 'cache', desactualizada: true, page: copia });
  });

  it('un fallo temporal seguido de uno definitivo deja de reintentar en el definitivo', async () => {
    const { deps, registro } = crear({ red: [{ falla: RED }, { falla: http(503) }, { falla: http(403) }, { ok: pagina() }] });
    const r = fallo(await loadPage(101, deps));
    expect(registro.intentos).toBe(3);
    expect(registro.esperas).toEqual([1000, 2000]);
    expect(r).toEqual({ tipo: 'sin_conexion_ni_contenido', ultimoFallo: http(403), cache: 'sin_version' });
  });

  it('el último fallo temporal es el que informa el error final', async () => {
    const { deps } = crear({ red: [{ falla: RED }, { falla: TIEMPO }, { falla: http(503) }, { falla: http(504) }] });
    const r = fallo(await loadPage(101, deps));
    expect(r).toEqual({ tipo: 'sin_conexion_ni_contenido', ultimoFallo: http(504), cache: 'sin_version' });
  });

  it('un fallo inesperado de tipo desconocido es definitivo', () => {
    expect(esReintentable({ tipo: 'otro' } as unknown as FalloRemoto)).toBe(false);
    expect(esReintentable({ tipo: 'http', estado: Number.NaN } as FalloRemoto)).toBe(false);
    expect(esReintentable({ tipo: 'http', estado: '503' } as unknown as FalloRemoto)).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------
// HTTP 429 y Retry-After
// ------------------------------------------------------------------------------------------------

describe('loadPage: HTTP 429 y Retry-After', () => {
  it('espera lo que pide el servidor cuando es mayor que la política', async () => {
    const { deps, registro } = crear({ red: [{ falla: http(429, 10_000) }, { ok: pagina() }] });
    exito(await loadPage(101, deps));
    expect(registro.esperas).toEqual([10_000]);
  });

  it('si el servidor pide menos que la política, se mantiene la espera de la política', async () => {
    const { deps, registro } = crear({ red: [{ falla: http(429, 200) }, { ok: pagina() }] });
    exito(await loadPage(101, deps));
    expect(registro.esperas).toEqual([1000]);
  });

  it('con Retry-After igual a 0 usa la política', async () => {
    const { deps, registro } = crear({ red: [{ falla: http(429, 0) }, { ok: pagina() }] });
    exito(await loadPage(101, deps));
    expect(registro.esperas).toEqual([1000]);
  });

  it('sin Retry-After usa la política de 1, 2 y 4 s', async () => {
    const { deps, registro } = crear({ red: [{ falla: http(429) }, { falla: http(429) }, { falla: http(429) }, { ok: pagina() }] });
    exito(await loadPage(101, deps));
    expect(registro.esperas).toEqual([1000, 2000, 4000]);
  });

  it('cada intento usa su propio Retry-After: la espera es el mayor entre la política y lo pedido', async () => {
    const { deps, registro } = crear({ red: [{ falla: http(429, 3000) }, { falla: http(429, 1000) }, { falla: http(429, 9000) }, { ok: pagina() }] });
    exito(await loadPage(101, deps));
    expect(registro.esperas).toEqual([3000, 2000, 9000]);
  });

  it('con 429 se respeta el límite de tres reintentos', async () => {
    const { deps, registro } = crear({ red: Array.from({ length: 6 }, (): Paso => ({ falla: http(429, 5000) })) });
    const r = fallo(await loadPage(101, deps));
    expect(registro.intentos).toBe(4);
    expect(registro.esperas).toEqual([5000, 5000, 5000]);
    expect(r).toEqual({ tipo: 'sin_conexion_ni_contenido', ultimoFallo: http(429, 5000), cache: 'sin_version' });
  });

  it.each([
    ['NaN', Number.NaN],
    ['negativo', -5],
    ['infinito', Number.POSITIVE_INFINITY],
    ['texto', '5'],
    ['null', null],
    ['objeto', {}],
  ])('un Retry-After inválido (%s) se ignora y usa la política', async (_etiqueta, valor) => {
    const { deps, registro } = crear({ red: [{ falla: { tipo: 'http', estado: 429, retryAfterMs: valor as number } }, { ok: pagina() }] });
    exito(await loadPage(101, deps));
    expect(registro.esperas).toEqual([1000]);
  });

  it('Retry-After solo se aplica a 429: con un 503 se usa la política', async () => {
    const { deps, registro } = crear({ red: [{ falla: http(503, 9999) }, { ok: pagina() }] });
    exito(await loadPage(101, deps));
    expect(registro.esperas).toEqual([1000]);
  });
});

// ------------------------------------------------------------------------------------------------
// Respuestas inválidas
// ------------------------------------------------------------------------------------------------

describe('loadPage: respuestas inválidas (no se reintentan, se pasa a la caché)', () => {
  it.each<[string, unknown, 'no_es_objeto' | 'numero_distinto']>([
    ['null', null, 'no_es_objeto'],
    ['undefined', undefined, 'no_es_objeto'],
    ['un número', 5, 'no_es_objeto'],
    ['texto', '{"numero":101}', 'no_es_objeto'],
    ['un booleano', true, 'no_es_objeto'],
    ['un arreglo', [pagina(101)], 'no_es_objeto'],
    ['un objeto vacío', {}, 'numero_distinto'],
    ['otra página', pagina(102), 'numero_distinto'],
    ['número como texto', pagina(101, { numero: '101' }), 'numero_distinto'],
    ['número decimal', pagina(101, { numero: 101.5 }), 'numero_distinto'],
  ])('%s: un solo intento, ninguna espera y error final con el motivo', async (_etiqueta, contenido, motivo) => {
    const { deps, registro } = crear({ red: [{ ok: contenido }, { ok: pagina() }] });
    const r = fallo(await loadPage(101, deps));
    expect(registro.intentos).toBe(1);
    expect(registro.esperas).toEqual([]);
    expect(registro.cacheLeida).toBe(1);
    expect(r).toEqual({ tipo: 'sin_conexion_ni_contenido', ultimoFallo: { tipo: 'respuesta_invalida', motivo }, cache: 'sin_version' });
  });

  it('con una copia válida en la caché, una respuesta inválida devuelve la copia como desactualizada', async () => {
    const copia = pagina(101, { titulo: 'Copia' });
    const { deps, registro } = crear({ red: [{ ok: { cualquier: 'cosa' } }], cache: { tipo: 'encontrada', contenido: copia, syncedAt: '2026-11-15T08:00:00Z' } });
    const r = exito(await loadPage(101, deps));
    expect(r).toEqual({ origen: 'cache', desactualizada: true, page: copia, syncedAt: '2026-11-15T08:00:00Z' });
    expect(registro.intentos).toBe(1);
  });

  it('una respuesta inválida después de fallos temporales corta ahí', async () => {
    const { deps, registro } = crear({ red: [{ falla: RED }, { ok: null }, { ok: pagina() }] });
    const r = fallo(await loadPage(101, deps));
    expect(registro.intentos).toBe(2);
    expect(registro.esperas).toEqual([1000]);
    expect(r).toEqual({ tipo: 'sin_conexion_ni_contenido', ultimoFallo: { tipo: 'respuesta_invalida', motivo: 'no_es_objeto' }, cache: 'sin_version' });
  });

  it('los campos de más no invalidan la página', async () => {
    const contenido = pagina(101, { extra: [1, 2, 3] });
    const { deps } = crear({ red: [{ ok: contenido }] });
    expect(exito(await loadPage(101, deps)).page).toBe(contenido);
  });
});

// ------------------------------------------------------------------------------------------------
// Caché_Local (Requisitos 14.8 y 14.9)
// ------------------------------------------------------------------------------------------------

describe('loadPage: respaldo a la Caché_Local (Requisitos 14.8 y 14.9)', () => {
  it('tras agotar los reintentos devuelve la copia guardada, marcada como desactualizada, con su fecha de sincronización', async () => {
    const copia = pagina(101, { titulo: 'Copia' });
    const { deps } = crear({ red: [{ falla: RED }, { falla: RED }, { falla: RED }, { falla: RED }], cache: { tipo: 'encontrada', contenido: copia, syncedAt: '2026-11-15T08:00:00Z' } });
    const r = exito(await loadPage(101, deps));
    expect(r.origen).toBe('cache');
    expect(r).toEqual({ origen: 'cache', desactualizada: true, page: copia, syncedAt: '2026-11-15T08:00:00Z' });
    expect(r.page).toBe(copia);
  });

  it('sin fecha de sincronización en la caché, el resultado no la inventa', async () => {
    const { deps } = crear({ red: [{ falla: RED }, { falla: RED }, { falla: RED }, { falla: RED }], cache: { tipo: 'encontrada', contenido: pagina(101) } });
    const r = exito(await loadPage(101, deps));
    expect('syncedAt' in r).toBe(false);
  });

  it.each([['número', 5], ['null', null], ['objeto', {}]])('una fecha de sincronización que no es texto (%s) se omite', async (_etiqueta, valor) => {
    const { deps } = crear({ red: [{ falla: http(404) }], cache: { tipo: 'encontrada', contenido: pagina(101), syncedAt: valor as unknown as string } });
    const r = exito(await loadPage(101, deps));
    expect('syncedAt' in r).toBe(false);
  });

  it('la copia de la caché nunca se presenta como actual: siempre origen "cache" y desactualizada true', async () => {
    for (const falla of [RED, TIEMPO, http(500), http(429), http(404)]) {
      const { deps } = crear({ red: Array.from({ length: 4 }, (): Paso => ({ falla })), cache: { tipo: 'encontrada', contenido: pagina(101) } });
      const r = exito(await loadPage(101, deps));
      expect(r.origen).toBe('cache');
      expect((r as { desactualizada?: boolean }).desactualizada).toBe(true);
    }
  });

  it('sin copia en la caché, el error dice que no hay conexión ni contenido guardado', async () => {
    const { deps } = crear({ red: [{ falla: RED }, { falla: RED }, { falla: RED }, { falla: RED }], cache: { tipo: 'ausente' } });
    expect(fallo(await loadPage(101, deps))).toEqual({ tipo: 'sin_conexion_ni_contenido', ultimoFallo: RED, cache: 'sin_version' });
  });

  it.each<[string, ConfigCache]>([
    ['la lectura informa un error', { tipo: 'error' }],
    ['la lectura es rechazada', { rechaza: new Error('IndexedDB') }],
    ['la lectura lanza una excepción', { lanza: new Error('sin Cache Storage') }],
    ['la lectura devuelve algo que no es una lectura', { devuelve: null }],
    ['la lectura devuelve un tipo desconocido', { devuelve: { tipo: 'rara' } }],
    ['la copia no es un objeto', { tipo: 'encontrada', contenido: 'texto' }],
    ['la copia es null', { tipo: 'encontrada', contenido: null }],
    ['la copia es de otra página', { tipo: 'encontrada', contenido: pagina(102) }],
  ])('si %s, la caché es ilegible y el error final lo dice', async (_etiqueta, cache) => {
    const { deps, registro } = crear({ red: [{ falla: RED }, { falla: RED }, { falla: RED }, { falla: RED }], cache });
    expect(fallo(await loadPage(101, deps))).toEqual({ tipo: 'sin_conexion_ni_contenido', ultimoFallo: RED, cache: 'ilegible' });
    expect(registro.cacheLeida).toBe(1);
  });

  it('el fallo simultáneo de la red y de la caché conserva el último fallo de red y el estado de la caché', async () => {
    const { deps } = crear({ red: [{ falla: RED }, { falla: TIEMPO }, { falla: http(503) }, { falla: http(504) }], cache: { tipo: 'error' } });
    expect(fallo(await loadPage(101, deps))).toEqual({ tipo: 'sin_conexion_ni_contenido', ultimoFallo: http(504), cache: 'ilegible' });
  });

  it('la caché se consulta una sola vez y solo después del último intento', async () => {
    const { deps, registro } = crear({ red: [{ falla: RED }, { falla: RED }, { falla: RED }, { falla: RED }], cache: { tipo: 'ausente' } });
    await loadPage(101, deps);
    expect(registro.eventos.filter((e) => e === 'cache')).toHaveLength(1);
    expect(registro.eventos[registro.eventos.length - 1]).toBe('cache');
  });

  it('con un éxito de red nunca se consulta la caché', async () => {
    const { deps, registro } = crear({ red: [{ falla: RED }, { ok: pagina() }], cache: { tipo: 'encontrada', contenido: pagina(101, { titulo: 'Vieja' }) } });
    exito(await loadPage(101, deps));
    expect(registro.cacheLeida).toBe(0);
  });

  it('solo lee la caché: la copia (congelada) queda intacta y se devuelve la misma referencia', async () => {
    const copia = congelar(pagina(101, { titulo: 'Copia' }));
    const antes = JSON.stringify(copia);
    const { deps } = crear({ red: [{ falla: RED }, { falla: RED }, { falla: RED }, { falla: RED }], cache: { tipo: 'encontrada', contenido: copia } });
    const r = exito(await loadPage(101, deps));
    expect(r.page).toBe(copia);
    expect(JSON.stringify(copia)).toBe(antes);
  });

  it('tampoco modifica la respuesta de la red (congelada)', async () => {
    const contenido = congelar(pagina(101));
    const antes = JSON.stringify(contenido);
    const { deps } = crear({ red: [{ ok: contenido }] });
    expect(exito(await loadPage(101, deps)).page).toBe(contenido);
    expect(JSON.stringify(contenido)).toBe(antes);
  });

  it('el resultado tiene exactamente los campos documentados', async () => {
    const red = exito(await loadPage(101, crear({ red: [{ ok: pagina() }] }).deps));
    expect(Object.keys(red).sort()).toEqual(['origen', 'page']);
    const cache = exito(await loadPage(101, crear({ red: [{ falla: http(404) }], cache: { tipo: 'encontrada', contenido: pagina(), syncedAt: '2026-11-15T08:00:00Z' } }).deps));
    expect(Object.keys(cache).sort()).toEqual(['desactualizada', 'origen', 'page', 'syncedAt']);
  });
});

// ------------------------------------------------------------------------------------------------
// Cancelación
// ------------------------------------------------------------------------------------------------

describe('loadPage: cancelación', () => {
  it('con la señal ya cancelada devuelve "cancelada" sin pedir nada ni consultar la caché', async () => {
    const control = new AbortController();
    control.abort();
    const { deps, registro } = crear({ red: [{ ok: pagina() }], cache: { tipo: 'encontrada', contenido: pagina() }, senal: control.signal });
    expect(fallo(await loadPage(101, deps))).toEqual({ tipo: 'cancelada' });
    expect(registro.intentos).toBe(0);
    expect(registro.esperas).toEqual([]);
    expect(registro.cacheLeida).toBe(0);
  });

  it('durante un intento devuelve "cancelada" y la respuesta que llega después se ignora', async () => {
    const control = new AbortController();
    const respuesta = diferida<ResultadoRemoto>();
    const { deps, registro } = crear({ red: [{ pendiente: respuesta }, { ok: pagina() }], cache: { tipo: 'encontrada', contenido: pagina() }, senal: control.signal });
    const carga = loadPage(101, deps);
    await dejarCorrer();
    control.abort();
    expect(fallo(await carga)).toEqual({ tipo: 'cancelada' });
    respuesta.resolver({ ok: true, valor: pagina(101) });
    await dejarCorrer();
    expect(registro.intentos).toBe(1);
    expect(registro.cacheLeida).toBe(0);
  });

  it('una respuesta de red que llega con la señal ya cancelada no se devuelve como éxito', async () => {
    const control = new AbortController();
    const { deps, registro } = crear({
      red: [{ ok: pagina() }],
      senal: control.signal,
    });
    const original = deps.obtener;
    const conAborto: DependenciasCarga = {
      ...deps,
      obtener: (numero, senal) => {
        const promesa = original(numero, senal);
        control.abort();
        return promesa;
      },
    };
    expect(fallo(await loadPage(101, conAborto))).toEqual({ tipo: 'cancelada' });
    expect(registro.cacheLeida).toBe(0);
  });

  it('el adaptador de red que rechaza al cancelar (AbortError) no se toma como un fallo de red', async () => {
    const control = new AbortController();
    const { deps, registro } = crear({
      red: [{ rechaza: new DOMException('abortada', 'AbortError') }, { ok: pagina() }],
      cache: { tipo: 'encontrada', contenido: pagina() },
      senal: control.signal,
    });
    const original = deps.obtener;
    const carga = loadPage(101, {
      ...deps,
      obtener: (numero, senal) => {
        control.abort();
        return original(numero, senal);
      },
    });
    expect(fallo(await carga)).toEqual({ tipo: 'cancelada' });
    expect(registro.intentos).toBe(1);
    expect(registro.esperas).toEqual([]);
    expect(registro.cacheLeida).toBe(0);
  });

  it('durante una espera devuelve "cancelada", no hace otro intento y no consulta la caché', async () => {
    const control = new AbortController();
    const espera = diferida<void>();
    const { deps, registro } = crear({
      red: [{ falla: RED }, { ok: pagina() }],
      cache: { tipo: 'encontrada', contenido: pagina() },
      esperar: () => espera.promesa,
      senal: control.signal,
    });
    const carga = loadPage(101, deps);
    await dejarCorrer();
    expect(registro.esperas).toEqual([1000]);
    control.abort();
    expect(fallo(await carga)).toEqual({ tipo: 'cancelada' });
    espera.resolver();
    await dejarCorrer();
    expect(registro.intentos).toBe(1);
    expect(registro.cacheLeida).toBe(0);
  });

  it('si la cancelación llega justo cuando termina la espera, no hace otro intento', async () => {
    const control = new AbortController();
    const { deps, registro } = crear({
      red: [{ falla: RED }, { ok: pagina() }],
      cache: { tipo: 'encontrada', contenido: pagina() },
      esperar: () => {
        control.abort();
        return Promise.resolve();
      },
      senal: control.signal,
    });
    expect(fallo(await loadPage(101, deps))).toEqual({ tipo: 'cancelada' });
    expect(registro.intentos).toBe(1);
    expect(registro.cacheLeida).toBe(0);
  });

  it('una espera que no respeta la señal se interrumpe igual al cancelar', async () => {
    const control = new AbortController();
    const { deps, registro } = crear({
      red: [{ falla: RED }, { falla: RED }],
      esperar: () => new Promise<void>(() => undefined),
      senal: control.signal,
    });
    const carga = loadPage(101, deps);
    await dejarCorrer();
    control.abort();
    expect(fallo(await carga)).toEqual({ tipo: 'cancelada' });
    expect(registro.intentos).toBe(1);
  });

  it('durante la lectura de la caché devuelve "cancelada" y la copia que llega después se ignora', async () => {
    const control = new AbortController();
    const lectura = diferida<LecturaCache>();
    const { deps, registro } = crear({ red: [{ falla: http(404) }], cache: { pendiente: lectura }, senal: control.signal });
    const carga = loadPage(101, deps);
    await dejarCorrer();
    expect(registro.cacheLeida).toBe(1);
    control.abort();
    expect(fallo(await carga)).toEqual({ tipo: 'cancelada' });
    lectura.resolver({ tipo: 'encontrada', contenido: pagina(101) });
    await dejarCorrer();
  });

  it('cancelar durante el último intento tampoco consulta la caché', async () => {
    const control = new AbortController();
    const ultimo = diferida<ResultadoRemoto>();
    const { deps, registro } = crear({
      red: [{ falla: RED }, { falla: RED }, { falla: RED }, { pendiente: ultimo }],
      cache: { tipo: 'encontrada', contenido: pagina() },
      senal: control.signal,
    });
    const carga = loadPage(101, deps);
    await dejarCorrer();
    expect(registro.intentos).toBe(4);
    control.abort();
    expect(fallo(await carga)).toEqual({ tipo: 'cancelada' });
    expect(registro.cacheLeida).toBe(0);
  });

  it('después de cancelar no hay más llamadas a ninguna dependencia', async () => {
    const control = new AbortController();
    const respuesta = diferida<ResultadoRemoto>();
    const { deps, registro } = crear({ red: [{ pendiente: respuesta }, { ok: pagina() }], senal: control.signal });
    const carga = loadPage(101, deps);
    await dejarCorrer();
    control.abort();
    await carga;
    const eventos = [...registro.eventos];
    respuesta.resolver({ ok: false, error: RED });
    await dejarCorrer();
    expect(registro.eventos).toEqual(eventos);
  });
});

// ------------------------------------------------------------------------------------------------
// Adaptadores que fallan
// ------------------------------------------------------------------------------------------------

describe('loadPage: adaptadores que fallan', () => {
  it.each<[string, Paso]>([
    ['rechaza la promesa', { rechaza: new Error('fallo') }],
    ['lanza una excepción', { lanza: new Error('fallo') }],
    ['devuelve null', { devuelve: null }],
    ['devuelve undefined', { devuelve: undefined }],
    ['devuelve un número', { devuelve: 5 }],
  ])('si el adaptador de red %s, se trata como un fallo de red y se reintenta', async (_etiqueta, paso) => {
    const contenido = pagina();
    const { deps, registro } = crear({ red: [paso, { ok: contenido }] });
    expect(exito(await loadPage(101, deps)).page).toBe(contenido);
    expect(registro.intentos).toBe(2);
    expect(registro.esperas).toEqual([1000]);
  });

  it('un adaptador de red que siempre falla de esta forma agota los 4 intentos con el último fallo como red', async () => {
    const { deps, registro } = crear({ red: Array.from({ length: 4 }, (): Paso => ({ rechaza: new Error('x') })) });
    expect(fallo(await loadPage(101, deps))).toEqual({ tipo: 'sin_conexion_ni_contenido', ultimoFallo: RED, cache: 'sin_version' });
    expect(registro.intentos).toBe(4);
  });

  it('si la espera falla sin cancelación, no bloquea la carga: sigue con el siguiente intento', async () => {
    const contenido = pagina();
    const { deps, registro } = crear({ red: [{ falla: RED }, { ok: contenido }], esperar: () => Promise.reject(new Error('sin temporizador')) });
    expect(exito(await loadPage(101, deps)).page).toBe(contenido);
    expect(registro.intentos).toBe(2);
  });
});

// ------------------------------------------------------------------------------------------------
// Independencia entre llamadas
// ------------------------------------------------------------------------------------------------

describe('loadPage: llamadas simultáneas e independientes', () => {
  it('dos cargas a la vez no comparten estado: cada una hace sus propios intentos y esperas', async () => {
    const a = crear({ red: [{ falla: RED }, { falla: RED }, { ok: pagina(101) }] });
    const b = crear({ red: [{ falla: http(503) }, { falla: http(503) }, { falla: http(503) }, { falla: http(503) }], cache: { tipo: 'encontrada', contenido: pagina(200, { titulo: 'Copia' }) } });
    const [ra, rb] = await Promise.all([loadPage(101, a.deps), loadPage(200, b.deps)]);
    expect(exito(ra).origen).toBe('red');
    expect(exito(rb).origen).toBe('cache');
    expect(a.registro.intentos).toBe(3);
    expect(a.registro.esperas).toEqual([1000, 2000]);
    expect(a.registro.cacheLeida).toBe(0);
    expect(b.registro.intentos).toBe(4);
    expect(b.registro.esperas).toEqual([1000, 2000, 4000]);
    expect(b.registro.cacheLeida).toBe(1);
  });

  it('cancelar una carga no afecta a otra que está en curso', async () => {
    const controlA = new AbortController();
    const respuestaA = diferida<ResultadoRemoto>();
    const a = crear({ red: [{ pendiente: respuestaA }], senal: controlA.signal });
    const contenidoB = pagina(200);
    const respuestaB = diferida<ResultadoRemoto>();
    const b = crear({ red: [{ pendiente: respuestaB }] });
    const cargaA = loadPage(101, a.deps);
    const cargaB = loadPage(200, b.deps);
    await dejarCorrer();
    controlA.abort();
    respuestaB.resolver({ ok: true, valor: contenidoB });
    expect(fallo(await cargaA)).toEqual({ tipo: 'cancelada' });
    expect(exito(await cargaB)).toEqual({ origen: 'red', page: contenidoB });
  });

  it('no guarda estado entre llamadas: un reintento manual vuelve a hacer los 4 intentos desde el principio', async () => {
    const { deps, registro } = crear({ red: Array.from({ length: 8 }, (): Paso => ({ falla: RED })) });
    await loadPage(101, deps);
    await loadPage(101, deps);
    expect(registro.intentos).toBe(8);
    expect(registro.esperas).toEqual([1000, 2000, 4000, 1000, 2000, 4000]);
  });

  it('llamadas repetidas con las mismas dependencias dan el mismo resultado', async () => {
    const contenido = pagina();
    const { deps } = crear({ red: [{ ok: contenido }, { ok: contenido }] });
    const una = await loadPage(101, deps);
    const otra = await loadPage(101, deps);
    expect(una).toEqual(otra);
  });
});

// ------------------------------------------------------------------------------------------------
// Pureza
// ------------------------------------------------------------------------------------------------

describe('Sin red, caché ni reloj propios', () => {
  const fuente = readFileSync(new URL('./pageLoader.ts', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/.*$/gm, '');
  it('no usa fetch, Cache Storage, almacenamiento, reloj ni temporizadores', () => {
    for (const prohibido of ['window', 'document', 'navigator', 'fetch', 'XMLHttpRequest', 'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'Date', 'performance', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'Math.random', 'console']) {
      expect(fuente, prohibido).not.toContain(prohibido);
    }
  });
  it('solo importa del modelo (tipos) y de la política de reintentos', () => {
    const importaciones = [...fuente.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    expect(importaciones).toEqual(['@teletexto/modelo', './retry.ts']);
  });
});
