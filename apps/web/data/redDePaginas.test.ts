import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadPage } from './pageLoader.ts';
import {
  TIEMPO_LIMITE_POR_INTENTO_MS,
  crearCargarManifiesto,
  crearCargarPagina,
  crearEsperar,
  crearObtener,
  crearPedirJson,
  leerCacheProvisional,
  programarConTemporizador,
  retryAfterAMs,
  type DependenciasDeRed,
  type RespuestaDeRed,
} from './redDePaginas.ts';

// Tarea 7.4, bloque 6: los adaptadores de red de `loadPage`, con `fetch` simulado y tiempo simulado.
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-01T12:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

const respuesta = (estado: number, cuerpo: unknown = {}, encabezados: Record<string, string> = {}): RespuestaDeRed => ({
  ok: estado >= 200 && estado < 300,
  status: estado,
  headers: { get: (nombre) => encabezados[nombre] ?? null },
  json: () => (cuerpo instanceof Error ? Promise.reject(cuerpo) : Promise.resolve(cuerpo)),
});

type Fetch = ReturnType<typeof vi.fn<(url: string, init: { signal: AbortSignal; headers: Readonly<Record<string, string>> }) => Promise<RespuestaDeRed>>>;

const red = (fetch: Fetch, extra: Partial<DependenciasDeRed> = {}): DependenciasDeRed => ({ solicitar: fetch, programar: programarConTemporizador, ahora: () => Date.now(), ...extra });
const fetchCon = (r: () => Promise<RespuestaDeRed>): Fetch => vi.fn(r) as Fetch;

describe('H5: el tiempo límite por intento aprobado es de 5 000 ms', () => {
  it('la constante de producción vale exactamente 5 000 ms', () => {
    expect(TIEMPO_LIMITE_POR_INTENTO_MS).toBe(5000);
  });
});

describe('retryAfterAMs', () => {
  const ahora = Date.parse('2026-03-01T12:00:00Z');
  it.each([
    ['0', 0],
    ['1', 1000],
    ['120', 120_000],
    [' 5 ', 5000],
  ])('segundos enteros: %j -> %d ms', (valor, ms) => {
    expect(retryAfterAMs(valor, ahora)).toBe(ms);
  });

  it('una fecha HTTP es lo que falta hasta ella, y una fecha pasada es 0', () => {
    expect(retryAfterAMs('Sun, 01 Mar 2026 12:00:30 GMT', ahora)).toBe(30_000);
    expect(retryAfterAMs('Sun, 01 Mar 2026 11:00:00 GMT', ahora)).toBe(0);
  });

  it.each([null, '', 'abc', '-5', '1.5', '1e3', '12 segundos', '99999999999999999999'])('un valor que no sirve (%j) no da espera', (valor) => {
    expect(retryAfterAMs(valor, ahora)).toBeUndefined();
  });

  it('nunca da un número negativo ni infinito (propiedad)', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.nat().map(String), fc.date({ noInvalidDate: true }).map((d) => d.toUTCString())), (valor) => {
        const espera = retryAfterAMs(valor, ahora);
        if (espera !== undefined) {
          expect(Number.isFinite(espera)).toBe(true);
          expect(espera).toBeGreaterThanOrEqual(0);
        }
      }),
    );
  });
});

describe('crearObtener: lo que devuelve la red', () => {
  it('pide /p/NNN.json del mismo origen, acepta JSON y pasa una señal propia del intento', async () => {
    const fetch = fetchCon(() => Promise.resolve(respuesta(200, { numero: 101 })));
    const resultado = await crearObtener(red(fetch))(101, undefined);
    expect(resultado).toEqual({ ok: true, valor: { numero: 101 } });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('/p/101.json');
    expect(init?.headers).toEqual({ Accept: 'application/json' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([400, 401, 403, 404, 408, 410, 500, 502, 503, 504])('el estado %d es un error HTTP con ese estado, sin espera', async (estado) => {
    const resultado = await crearObtener(red(fetchCon(() => Promise.resolve(respuesta(estado, {}, { 'Retry-After': '9' })))))(101, undefined);
    expect(resultado).toEqual({ ok: false, error: { tipo: 'http', estado } });
  });

  it('un 429 con Retry-After en segundos lleva la espera en milisegundos', async () => {
    const resultado = await crearObtener(red(fetchCon(() => Promise.resolve(respuesta(429, {}, { 'Retry-After': '7' })))))(101, undefined);
    expect(resultado).toEqual({ ok: false, error: { tipo: 'http', estado: 429, retryAfterMs: 7000 } });
  });

  it('un 429 con Retry-After en forma de fecha lleva lo que falta', async () => {
    const resultado = await crearObtener(red(fetchCon(() => Promise.resolve(respuesta(429, {}, { 'Retry-After': 'Sun, 01 Mar 2026 12:00:10 GMT' })))))(101, undefined);
    expect(resultado).toEqual({ ok: false, error: { tipo: 'http', estado: 429, retryAfterMs: 10_000 } });
  });

  it('un 429 sin Retry-After, o con uno inválido, no lleva espera', async () => {
    const casos: Array<Record<string, string>> = [{}, { 'Retry-After': 'pronto' }];
    for (const encabezados of casos) {
      const resultado = await crearObtener(red(fetchCon(() => Promise.resolve(respuesta(429, {}, encabezados)))))(101, undefined);
      expect(resultado).toEqual({ ok: false, error: { tipo: 'http', estado: 429 } });
    }
  });

  it('un fallo de red es "red"', async () => {
    const resultado = await crearObtener(red(fetchCon(() => Promise.reject(new TypeError('Failed to fetch')))))(101, undefined);
    expect(resultado).toEqual({ ok: false, error: { tipo: 'red' } });
  });

  it('HTML con estado 200 (la aplicación que sirve Pages para una ruta sin archivo): un resultado sin contenido, que loadPage descarta sin reintentar', async () => {
    const fetch = fetchCon(() => Promise.resolve(respuesta(200, new SyntaxError("Unexpected token '<'"))));
    const obtener = crearObtener(red(fetch));
    expect(await obtener(101, undefined)).toEqual({ ok: true, valor: undefined });
    const cargada = await loadPage(101, { obtener, leerCache: leerCacheProvisional, esperar: crearEsperar(programarConTemporizador) });
    expect(cargada).toEqual({ ok: false, error: { tipo: 'sin_conexion_ni_contenido', ultimoFallo: { tipo: 'respuesta_invalida', motivo: 'no_es_objeto' }, cache: 'sin_version' } });
    // Una respuesta inválida no se reintenta: un solo intento más el de arriba.
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('un cuerpo que se corta a medias por un fallo de red es "red" (se reintenta), no una respuesta inválida', async () => {
    const resultado = await crearObtener(red(fetchCon(() => Promise.resolve(respuesta(200, new TypeError('network error'))))))(101, undefined);
    expect(resultado).toEqual({ ok: false, error: { tipo: 'red' } });
  });

  it('un JSON que no es un objeto (un texto, null) llega tal cual y loadPage lo descarta', async () => {
    for (const cuerpo of ['texto', null, 5, [1]]) {
      const obtener = crearObtener(red(fetchCon(() => Promise.resolve(respuesta(200, cuerpo)))));
      const cargada = await loadPage(101, { obtener, leerCache: leerCacheProvisional, esperar: crearEsperar(programarConTemporizador) });
      expect(cargada.ok).toBe(false);
    }
  });

  it('un 429 con espera: loadPage espera lo que pide el servidor si es mayor que el backoff (política 7.1 sin cambios)', async () => {
    const tiempos: number[] = [];
    const t0 = Date.now();
    const fetch = fetchCon(() => {
      tiempos.push(Date.now() - t0);
      return Promise.resolve(tiempos.length === 1 ? respuesta(429, {}, { 'Retry-After': '10' }) : respuesta(200, { numero: 101 }));
    });
    const cargada = loadPage(101, { obtener: crearObtener(red(fetch)), leerCache: leerCacheProvisional, esperar: crearEsperar(programarConTemporizador) });
    await vi.advanceTimersByTimeAsync(9999);
    expect(tiempos).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1);
    expect((await cargada).ok).toBe(true);
    expect(tiempos).toEqual([0, 10_000]);
  });
});

describe('cancelación externa', () => {
  it('una señal ya cancelada no hace ninguna solicitud', async () => {
    const fetch = fetchCon(() => Promise.resolve(respuesta(200)));
    const control = new AbortController();
    control.abort();
    expect(await crearObtener(red(fetch))(101, control.signal)).toEqual({ ok: false, error: { tipo: 'red' } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('cancelar durante la solicitud aborta la señal del fetch y termina sin dejar temporizadores', async () => {
    let senalDelFetch: AbortSignal | undefined;
    const fetch = fetchCon(
      () =>
        new Promise<RespuestaDeRed>((_resolver, rechazar) => {
          senalDelFetch = fetch.mock.calls[0]?.[1].signal;
          senalDelFetch?.addEventListener('abort', () => rechazar(new DOMException('abortado', 'AbortError')), { once: true });
        }),
    );
    const control = new AbortController();
    const pendiente = crearObtener(red(fetch, { tiempoLimitePorIntentoMs: 5000 }))(101, control.signal);
    await vi.advanceTimersByTimeAsync(100);
    expect(senalDelFetch?.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    control.abort();
    expect(await pendiente).toEqual({ ok: false, error: { tipo: 'red' } });
    expect(senalDelFetch?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancelar con loadPage: no se consulta la caché y devuelve cancelada', async () => {
    const leerCache = vi.fn(leerCacheProvisional);
    const fetch = fetchCon(() => new Promise<RespuestaDeRed>(() => undefined));
    const control = new AbortController();
    const pendiente = loadPage(101, { obtener: crearObtener(red(fetch)), leerCache, esperar: crearEsperar(programarConTemporizador), senal: control.signal });
    await vi.advanceTimersByTimeAsync(10);
    control.abort();
    expect(await pendiente).toEqual({ ok: false, error: { tipo: 'cancelada' } });
    expect(leerCache).not.toHaveBeenCalled();
  });

  it('la cancelación se retira del señal externo al terminar (no se acumulan escuchas)', async () => {
    const fetch = fetchCon(() => Promise.resolve(respuesta(200, { numero: 101 })));
    const control = new AbortController();
    const quitar = vi.spyOn(control.signal, 'removeEventListener');
    await crearObtener(red(fetch))(101, control.signal);
    expect(quitar).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});

describe('límite de UN intento (H5: es opcional y está pendiente)', () => {
  /** Un fetch que no termina nunca por sí solo y solo falla si se cancela su señal. */
  function fetchQueNoTermina(): { fetch: Fetch; senales: AbortSignal[] } {
    const senales: AbortSignal[] = [];
    const fetch = vi.fn(
      (_url: string, init: { signal: AbortSignal; headers: Readonly<Record<string, string>> }) =>
        new Promise<RespuestaDeRed>((_resolver, rechazar) => {
          senales.push(init.signal);
          init.signal.addEventListener('abort', () => rechazar(new DOMException('abortado', 'AbortError')), { once: true });
        }),
    ) as Fetch;
    return { fetch, senales };
  }

  it('con un límite, un intento que no responde termina como tiempo_agotado y se cancela su señal', async () => {
    const { fetch, senales } = fetchQueNoTermina();
    const pendiente = crearObtener(red(fetch, { tiempoLimitePorIntentoMs: 1000 }))(101, undefined);
    await vi.advanceTimersByTimeAsync(999);
    expect(senales[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pendiente).toEqual({ ok: false, error: { tipo: 'tiempo_agotado' } });
    expect(senales[0]?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('el límite también corta un cuerpo que nunca termina de llegar', async () => {
    // Como un navegador real: las cabeceras llegan, pero el cuerpo no, y la lectura falla si se cancela la señal de la solicitud.
    const fetch = vi.fn(
      (_url: string, init: { signal: AbortSignal; headers: Readonly<Record<string, string>> }) =>
        Promise.resolve<RespuestaDeRed>({
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: () =>
            new Promise<unknown>((_resolver, rechazar) => {
              init.signal.addEventListener('abort', () => rechazar(new DOMException('abortado', 'AbortError')), { once: true });
            }),
        }),
    ) as Fetch;
    const pendiente = crearObtener(red(fetch, { tiempoLimitePorIntentoMs: 500 }))(101, undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(await pendiente).toEqual({ ok: false, error: { tipo: 'tiempo_agotado' } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('una respuesta a tiempo cancela el temporizador del límite', async () => {
    const fetch = fetchCon(() => Promise.resolve(respuesta(200, { numero: 101 })));
    await crearObtener(red(fetch, { tiempoLimitePorIntentoMs: 5000 }))(101, undefined);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('un fallo de red antes del límite cancela el temporizador del límite', async () => {
    const fetch = fetchCon(() => Promise.reject(new TypeError('red')));
    await crearObtener(red(fetch, { tiempoLimitePorIntentoMs: 5000 }))(101, undefined);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, '5000' as unknown as number])('con un límite que no sirve (%s) no se programa ningún temporizador ni hay tiempo límite', async (limite) => {
    const { fetch, senales } = fetchQueNoTermina();
    const control = new AbortController();
    let terminado = false;
    const pendiente = crearObtener(red(fetch, { tiempoLimitePorIntentoMs: limite }))(101, control.signal).then((r) => {
      terminado = true;
      return r;
    });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(senales[0]?.aborted).toBe(false);
    expect(terminado).toBe(false);
    control.abort();
    expect(await pendiente).toEqual({ ok: false, error: { tipo: 'red' } });
  });

  it('sin límite configurado, un intento nunca vence por tiempo: solo termina con la respuesta, un fallo o la cancelación', async () => {
    const { fetch } = fetchQueNoTermina();
    let terminado = false;
    void crearObtener(red(fetch))(101, undefined).then(() => {
      terminado = true;
    });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(terminado).toBe(false);
  });

  // La propiedad central de H5: el límite de un intento NO corta los cuatro intentos ni las esperas aprobadas.
  it.each([500, 1000, 2500, 10_000])('con un límite de %d ms por intento siguen siendo 4 intentos y esperas de 1, 2 y 4 s entre ellos', async (limite) => {
    const { fetch } = fetchQueNoTermina();
    const t0 = Date.now();
    const inicios: number[] = [];
    const registrando = ((url: string, init: { signal: AbortSignal; headers: Readonly<Record<string, string>> }) => {
      inicios.push(Date.now() - t0);
      return fetch(url, init);
    }) as unknown as Fetch;
    const leerCache = vi.fn(leerCacheProvisional);
    const cargada = loadPage(101, {
      obtener: crearObtener(red(registrando, { tiempoLimitePorIntentoMs: limite })),
      leerCache,
      esperar: crearEsperar(programarConTemporizador),
    });
    await vi.advanceTimersByTimeAsync(24 * limite + 60_000);
    const resultado = await cargada;
    expect(inicios).toEqual([0, limite + 1000, 2 * limite + 3000, 3 * limite + 7000]);
    expect(resultado.ok).toBe(false);
    expect(resultado.ok === false && resultado.error.tipo === 'sin_conexion_ni_contenido' && resultado.error.ultimoFallo).toEqual({ tipo: 'tiempo_agotado' });
    expect(leerCache).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('el límite de un intento no se acumula: la operación completa dura 4 L + 7 s, y no hay otro límite', async () => {
    const { fetch } = fetchQueNoTermina();
    const limite = 1000;
    let terminada = false;
    void loadPage(101, { obtener: crearObtener(red(fetch, { tiempoLimitePorIntentoMs: limite })), leerCache: leerCacheProvisional, esperar: crearEsperar(programarConTemporizador) }).then(() => {
      terminada = true;
    });
    await vi.advanceTimersByTimeAsync(4 * limite + 7000 - 1);
    expect(terminada).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(terminada).toBe(true);
  });

  it('la espera entre intentos no la cortan ni la acortan los límites de los intentos: dura exactamente lo que dice el backoff', async () => {
    const { fetch } = fetchQueNoTermina();
    const t0 = Date.now();
    const inicios: number[] = [];
    const registrando = ((url: string, init: { signal: AbortSignal; headers: Readonly<Record<string, string>> }) => {
      inicios.push(Date.now() - t0);
      return fetch(url, init);
    }) as unknown as Fetch;
    void loadPage(101, { obtener: crearObtener(red(registrando, { tiempoLimitePorIntentoMs: 200 })), leerCache: leerCacheProvisional, esperar: crearEsperar(programarConTemporizador) });
    await vi.advanceTimersByTimeAsync(60_000);
    const esperas = inicios.slice(1).map((inicio, i) => inicio - (inicios[i] as number) - 200);
    expect(esperas).toEqual([1000, 2000, 4000]);
  });
});

describe('crearEsperar', () => {
  it('espera exactamente lo pedido', async () => {
    const espera = crearEsperar(programarConTemporizador);
    let termino = false;
    void espera(1000, undefined).then(() => {
      termino = true;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(termino).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(termino).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('la cancelación la interrumpe de inmediato y no deja el temporizador', async () => {
    const control = new AbortController();
    let termino = false;
    void crearEsperar(programarConTemporizador)(4000, control.signal).then(() => {
      termino = true;
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(termino).toBe(false);
    control.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(termino).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('con la señal ya cancelada termina sin programar nada', async () => {
    const control = new AbortController();
    control.abort();
    await crearEsperar(programarConTemporizador)(4000, control.signal);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('al terminar por tiempo se retira la escucha de la señal', async () => {
    const control = new AbortController();
    const quitar = vi.spyOn(control.signal, 'removeEventListener');
    const pendiente = crearEsperar(programarConTemporizador)(10, control.signal);
    await vi.advanceTimersByTimeAsync(10);
    await pendiente;
    expect(quitar).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});

describe('leerCacheProvisional y crearCargarPagina (decisión H14)', () => {
  it('la caché siempre está ausente hasta la tarea 8.1', async () => {
    expect(await leerCacheProvisional(101)).toEqual({ tipo: 'ausente' });
  });

  it('una página que llega bien se devuelve como carga de red', async () => {
    const pagina = { numero: 101, titulo: 'Alertas' };
    const fetch = fetchCon(() => Promise.resolve(respuesta(200, pagina)));
    const resultado = await crearCargarPagina(red(fetch))(101, new AbortController().signal);
    expect(resultado).toEqual({ ok: true, valor: { origen: 'red', page: pagina } });
  });

  it('la cancelación llega a la operación: aborta el fetch en curso y devuelve cancelada sin consultar la caché', async () => {
    let senalDelFetch: AbortSignal | undefined;
    const fetch = vi.fn(
      (_url: string, init: { signal: AbortSignal; headers: Readonly<Record<string, string>> }) =>
        new Promise<RespuestaDeRed>((_resolver, rechazar) => {
          senalDelFetch = init.signal;
          init.signal.addEventListener('abort', () => rechazar(new DOMException('abortado', 'AbortError')), { once: true });
        }),
    ) as Fetch;
    const control = new AbortController();
    const pendiente = crearCargarPagina(red(fetch))(101, control.signal);
    await vi.advanceTimersByTimeAsync(10);
    control.abort();
    expect(await pendiente).toEqual({ ok: false, error: { tipo: 'cancelada' } });
    expect(senalDelFetch?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('una página con otro número es una respuesta inválida y no se muestra', async () => {
    const fetch = fetchCon(() => Promise.resolve(respuesta(200, { numero: 200 })));
    const resultado = await crearCargarPagina(red(fetch))(101, new AbortController().signal);
    expect(resultado.ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('con la red caída hace 4 intentos a los 0, 1, 3 y 7 s y termina con "sin conexión ni contenido guardado" (Requisitos 14.7 y 14.9)', async () => {
    const t0 = Date.now();
    const tiempos: number[] = [];
    const fetch = fetchCon(() => {
      tiempos.push(Date.now() - t0);
      return Promise.reject(new TypeError('sin red'));
    });
    const cargada = crearCargarPagina(red(fetch))(101, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tiempos).toEqual([0, 1000, 3000, 7000]);
    expect(await cargada).toEqual({ ok: false, error: { tipo: 'sin_conexion_ni_contenido', ultimoFallo: { tipo: 'red' }, cache: 'sin_version' } });
  });

  it('un 404 no se reintenta (es un fallo definitivo)', async () => {
    const fetch = fetchCon(() => Promise.resolve(respuesta(404)));
    await crearCargarPagina(red(fetch))(101, new AbortController().signal);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('un 503 y un 429 se reintentan hasta 4 veces; un 200 al final lo recupera', async () => {
    let n = 0;
    const fetch = fetchCon(() => Promise.resolve(++n === 1 ? respuesta(503) : n === 2 ? respuesta(429) : respuesta(200, { numero: 101 })));
    const cargada = crearCargarPagina(red(fetch))(101, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await cargada).ok).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe('crearCargarManifiesto', () => {
  it('pide /manifest.json con un solo intento y devuelve el contenido sin validar', async () => {
    const manifiesto = { version: '1', paginas: [] };
    const fetch = fetchCon(() => Promise.resolve(respuesta(200, manifiesto)));
    expect(await crearCargarManifiesto(red(fetch))(new AbortController().signal)).toEqual({ ok: true, valor: manifiesto });
    expect(fetch.mock.calls[0]?.[0]).toBe('/manifest.json');
  });

  it('un fallo no se reintenta aquí: lo hace el botón Reintentar del shell', async () => {
    const fetch = fetchCon(() => Promise.reject(new TypeError('red')));
    expect(await crearCargarManifiesto(red(fetch))(new AbortController().signal)).toEqual({ ok: false, error: { tipo: 'red' } });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('HTML con 200 da un resultado sin contenido (el shell lo trata como fallo)', async () => {
    const fetch = fetchCon(() => Promise.resolve(respuesta(200, new SyntaxError('html'))));
    expect(await crearCargarManifiesto(red(fetch))(new AbortController().signal)).toEqual({ ok: true, valor: undefined });
  });
});

describe('crearPedirJson', () => {
  it('pide la ruta que se le da', async () => {
    const fetch = fetchCon(() => Promise.resolve(respuesta(200, { a: 1 })));
    await crearPedirJson(red(fetch))('/d/alertas.json', undefined);
    expect(fetch.mock.calls[0]?.[0]).toBe('/d/alertas.json');
  });
});

describe('con el límite aprobado de 5 000 ms por intento (producción)', () => {
  const L = TIEMPO_LIMITE_POR_INTENTO_MS;

  /** Un fetch cuyo intento número N (1, 2, ...) responde tras `retardos[N-1]` ms (o nunca si es `undefined`), y que termina si le cancelan la señal. */
  function fetchConRetardos(retardos: ReadonlyArray<number | undefined>, ok: () => RespuestaDeRed = () => respuesta(200, { numero: 101 })) {
    const inicios: number[] = [];
    const senales: AbortSignal[] = [];
    const t0 = Date.now();
    const fetch = vi.fn(
      (_url: string, init: { signal: AbortSignal; headers: Readonly<Record<string, string>> }) =>
        new Promise<RespuestaDeRed>((resolver, rechazar) => {
          inicios.push(Date.now() - t0);
          senales.push(init.signal);
          const retardo = retardos[inicios.length - 1];
          let temporizador: ReturnType<typeof setTimeout> | undefined;
          if (retardo !== undefined) temporizador = setTimeout(() => resolver(ok()), retardo);
          init.signal.addEventListener(
            'abort',
            () => {
              if (temporizador !== undefined) clearTimeout(temporizador);
              rechazar(new DOMException('abortado', 'AbortError'));
            },
            { once: true },
          );
        }),
    ) as Fetch;
    return { fetch, inicios, senales };
  }
  const cargar = (fetch: Fetch, senal?: AbortSignal, leerCache = vi.fn(leerCacheProvisional)) => ({
    leerCache,
    operacion: loadPage(101, { obtener: crearObtener(red(fetch, { tiempoLimitePorIntentoMs: L })), leerCache, esperar: crearEsperar(programarConTemporizador), ...(senal ? { senal } : {}) }),
  });

  it('un intento que responde antes de los 5 s se acepta; uno que tarda más se agota', async () => {
    const rapido = fetchConRetardos([L - 1]);
    const a = cargar(rapido.fetch);
    await vi.advanceTimersByTimeAsync(L);
    expect((await a.operacion).ok).toBe(true);
    expect(rapido.inicios).toEqual([0]);
    expect(vi.getTimerCount()).toBe(0);
    const lento = fetchConRetardos([L + 1, 10]);
    const b = cargar(lento.fetch);
    await vi.advanceTimersByTimeAsync(L);
    expect(lento.senales[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1000 + 10);
    expect((await b.operacion).ok).toBe(true);
    expect(lento.inicios).toEqual([0, L + 1000]);
  });

  it('el timeout de un intento es transitorio: continúa con el siguiente, tras la espera de 1 s', async () => {
    const e = fetchConRetardos([undefined, 100]);
    const { operacion } = cargar(e.fetch);
    await vi.advanceTimersByTimeAsync(L + 1000 + 100);
    const resultado = await operacion;
    expect(resultado.ok).toBe(true);
    expect(e.inicios).toEqual([0, L + 1000]);
  });

  it('cuatro intentos agotados: empiezan a los 0, 6, 13 y 22 s y la operación termina a los 27 s, ni antes ni después', async () => {
    const e = fetchConRetardos([undefined, undefined, undefined, undefined]);
    let terminada = false;
    const { operacion, leerCache } = cargar(e.fetch);
    void operacion.then(() => {
      terminada = true;
    });
    await vi.advanceTimersByTimeAsync(27_000 - 1);
    expect(e.inicios).toEqual([0, 6000, 13_000, 22_000]);
    expect(terminada).toBe(false);
    expect(leerCache).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const resultado = await operacion;
    expect(terminada).toBe(true);
    expect(resultado).toEqual({ ok: false, error: { tipo: 'sin_conexion_ni_contenido', ultimoFallo: { tipo: 'tiempo_agotado' }, cache: 'sin_version' } });
    expect(leerCache).toHaveBeenCalledTimes(1);
    expect(e.senales.every((s) => s.aborted)).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(e.inicios).toHaveLength(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('no hay un tiempo límite global: un cuarto intento que responde casi a los 5 s (a los 26.9 s de la operación) todavía se acepta', async () => {
    const e = fetchConRetardos([undefined, undefined, undefined, L - 100]);
    const { operacion } = cargar(e.fetch);
    await vi.advanceTimersByTimeAsync(22_000 + L - 100);
    expect((await operacion).ok).toBe(true);
    expect(e.inicios).toEqual([0, 6000, 13_000, 22_000]);
  });

  it('las esperas entre intentos son de 1, 2 y 4 s exactos, aunque los intentos tarden hasta agotarse', async () => {
    const e = fetchConRetardos([undefined, undefined, undefined, undefined]);
    void cargar(e.fetch).operacion;
    await vi.advanceTimersByTimeAsync(60_000);
    const esperas = e.inicios.slice(1).map((inicio, i) => inicio - (e.inicios[i] as number) - L);
    expect(esperas).toEqual([1000, 2000, 4000]);
  });

  it('un 429 con Retry-After más largo que la espera sigue mandando sobre el backoff, sin que el límite del intento intervenga', async () => {
    const inicios: number[] = [];
    const t0 = Date.now();
    const fetch = fetchCon(() => {
      inicios.push(Date.now() - t0);
      return Promise.resolve(inicios.length === 1 ? respuesta(429, {}, { 'Retry-After': '9' }) : respuesta(200, { numero: 101 }));
    });
    const { operacion } = cargar(fetch);
    await vi.advanceTimersByTimeAsync(9000);
    expect((await operacion).ok).toBe(true);
    expect(inicios).toEqual([0, 9000]);
  });

  it('la cancelación externa interrumpe de inmediato el intento en curso, sin esperar los 5 s ni consultar la caché', async () => {
    const e = fetchConRetardos([undefined]);
    const control = new AbortController();
    const { operacion, leerCache } = cargar(e.fetch, control.signal);
    await vi.advanceTimersByTimeAsync(2000);
    control.abort();
    expect(await operacion).toEqual({ ok: false, error: { tipo: 'cancelada' } });
    expect(e.senales[0]?.aborted).toBe(true);
    expect(leerCache).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(e.inicios).toHaveLength(1);
  });

  it('la cancelación externa interrumpe de inmediato la espera entre intentos: no hay otro intento ni caché', async () => {
    const e = fetchConRetardos([undefined, 100]);
    const control = new AbortController();
    const { operacion, leerCache } = cargar(e.fetch, control.signal);
    await vi.advanceTimersByTimeAsync(L + 500);
    expect(e.inicios).toEqual([0]);
    control.abort();
    expect(await operacion).toEqual({ ok: false, error: { tipo: 'cancelada' } });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(e.inicios).toEqual([0]);
    expect(leerCache).not.toHaveBeenCalled();
  });

  it('la composición de producción (crearCargarPagina) tampoco añade un tiempo global: con cuatro intentos agotados termina a los 27 s con el error definitivo', async () => {
    const e = fetchConRetardos([undefined, undefined, undefined, undefined]);
    let resultado: Awaited<ReturnType<ReturnType<typeof crearCargarPagina>>> | undefined;
    void crearCargarPagina(red(e.fetch, { tiempoLimitePorIntentoMs: L }))(101, new AbortController().signal).then((r) => {
      resultado = r;
    });
    await vi.advanceTimersByTimeAsync(27_000 - 1);
    expect(resultado).toBeUndefined();
    expect(e.inicios).toEqual([0, 6000, 13_000, 22_000]);
    await vi.advanceTimersByTimeAsync(1);
    expect(resultado).toEqual({ ok: false, error: { tipo: 'sin_conexion_ni_contenido', ultimoFallo: { tipo: 'tiempo_agotado' }, cache: 'sin_version' } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('la composición de producción acepta un cuarto intento que responde a los 26.9 s: ningún tiempo global la corta antes', async () => {
    const e = fetchConRetardos([undefined, undefined, undefined, L - 100]);
    let resultado: Awaited<ReturnType<ReturnType<typeof crearCargarPagina>>> | undefined;
    void crearCargarPagina(red(e.fetch, { tiempoLimitePorIntentoMs: L }))(101, new AbortController().signal).then((r) => {
      resultado = r;
    });
    await vi.advanceTimersByTimeAsync(22_000 + L - 100);
    expect(resultado?.ok).toBe(true);
    expect(e.inicios).toEqual([0, 6000, 13_000, 22_000]);
  });
  it('un fallo de red inmediato no espera el límite: el siguiente intento llega tras la espera de 1 s, no a los 5 s', async () => {
    const inicios: number[] = [];
    const t0 = Date.now();
    const fetch = fetchCon(() => {
      inicios.push(Date.now() - t0);
      return inicios.length === 1 ? Promise.reject(new TypeError('red')) : Promise.resolve(respuesta(200, { numero: 101 }));
    });
    const { operacion } = cargar(fetch);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await operacion).ok).toBe(true);
    expect(inicios).toEqual([0, 1000]);
  });
});