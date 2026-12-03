// Adaptadores de red del cliente (tarea 7.4, bloque 6). Requisitos 5.3, 5.5, 14.1, 14.6, 14.7 y 14.9.
//
// Son las dependencias que `loadPage` (pageLoader.ts) recibe inyectadas: `obtener` (la red), `esperar` (la espera entre intentos) y `leerCache`. `loadPage`, `retry.ts` y su
// política (4 intentos, esperas de 1, 2 y 4 s) NO se tocan: aquí solo se implementa lo que esas dependencias deben hacer.
//
// CUATRO COSAS DISTINTAS (no se mezclan):
//   1. Límite de UN intento (`tiempoLimitePorIntentoMs`). Lo aplica `obtener` a cada solicitud HTTP, cabeceras y cuerpo incluidos. Al vencer cancela esa solicitud y devuelve
//      `tiempo_agotado`, un fallo TRANSITORIO: `loadPage` lo reintenta como cualquier otro fallo de red. En producción vale `TIEMPO_LIMITE_POR_INTENTO_MS` (5 000 ms, abajo).
//   2. Tiempo acumulado de toda la operación `loadPage`. NO existe y no se añade: sumaría los intentos y las esperas y podría cortar los reintentos aprobados (Requisito 14.7).
//      El aviso de demora de 3 s del Requisito 5.5 es solo presentación y vive en el controlador; no cancela la carga.
//   3. Espera entre intentos (`esperar`). Un temporizador propio, ajeno al del intento (que solo corre mientras hay una solicitud en vuelo). Se interrumpe solo por cancelación.
//   4. Cancelación externa (`AbortSignal`). Interrumpe el intento en curso o la espera, en cualquier momento. `loadPage` la reconoce y no consulta la caché.
//
// TIEMPO LÍMITE POR INTENTO (decisión H5, APROBADA por el usuario): 5 000 ms.
//   - Es el límite del Requisito 14.1 (una página no sincronizada debe verse en 5 s con red 2G/3G): no corta respuestas lentas pero válidas que 14.1 acepta.
//   - 5.3 y 5.5 piden 3 s. Ese plazo NO es un límite del intento: es el aviso de demora del controlador, que solo cambia el mensaje y deja que la carga siga.
//   - 14.7 no lo fija. Con L = 5 s, cuatro intentos agotados duran 4 L + (1 + 2 + 4) s = 27 s como máximo (la espera de después del último intento no existe).
//   - No hay ningún otro tiempo límite: ni global para `loadPage` ni para las esperas. Un tiempo global podría cortar los reintentos aprobados.
import type { Ahora } from '../format/dates.ts';
import {
  loadPage,
  type CargaExitosa,
  type DependenciasCarga,
  type ErrorCarga,
  type ErrorHttp,
  type ResultadoRemoto,
  type Result,
} from './pageLoader.ts';

/** Tiempo límite de UN intento de red, en milisegundos (decisión H5 aprobada). Ver la explicación al inicio de este archivo. */
export const TIEMPO_LIMITE_POR_INTENTO_MS = 5000;

/** Programa `accion` dentro de `ms` milisegundos y devuelve la función que la cancela. */
export type Programar = (ms: number, accion: () => void) => () => void;

export const programarConTemporizador: Programar = (ms, accion) => {
  const id = setTimeout(accion, ms);
  return () => clearTimeout(id);
};

/** Lo que se usa de una respuesta HTTP. Una `Response` real lo cumple. */
export interface RespuestaDeRed {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: { get(nombre: string): string | null };
  json(): Promise<unknown>;
}

export type FetchDeRed = (url: string, init: { readonly signal: AbortSignal; readonly headers: Readonly<Record<string, string>> }) => Promise<RespuestaDeRed>;

export interface DependenciasDeRed {
  /** La función que hace la solicitud HTTP. En producción es la del navegador, y se conecta solo en main.tsx. */
  readonly solicitar: FetchDeRed;
  readonly programar: Programar;
  readonly ahora: Ahora;
  /** Límite de UN intento, en milisegundos. Sin valor, o con un valor que no es un número finito mayor que 0, no hay límite por intento. */
  readonly tiempoLimitePorIntentoMs?: number | undefined;
}

/**
 * La espera pedida por `Retry-After`, en milisegundos. Acepta segundos enteros ("120") o una fecha HTTP (se resta `ahora`; una fecha pasada es 0). Cualquier otro valor,
 * o un encabezado ausente, no da espera (`undefined`).
 */
export function retryAfterAMs(valor: string | null, ahora: number): number | undefined {
  if (valor === null) return undefined;
  const texto = valor.trim();
  if (/^\d+$/.test(texto)) {
    const segundos = Number(texto);
    return Number.isSafeInteger(segundos) && Number.isFinite(segundos * 1000) ? segundos * 1000 : undefined;
  }
  // Una fecha HTTP lleva siempre nombres de día y de mes en letras. Sin esa exigencia, `Date.parse` aceptaría textos como "-5" o "1.5" como si fueran fechas.
  if (!/[A-Za-z]/.test(texto)) return undefined;
  const fecha = Date.parse(texto);
  return Number.isFinite(fecha) ? Math.max(0, fecha - ahora) : undefined;
}

const fallaDeRed: ResultadoRemoto = { ok: false, error: { tipo: 'red' } };
const tiempoAgotado: ResultadoRemoto = { ok: false, error: { tipo: 'tiempo_agotado' } };

const esLimiteValido = (limite: unknown): limite is number => typeof limite === 'number' && Number.isFinite(limite) && limite > 0;

/**
 * Pide un archivo JSON del mismo origen. Un intento, sin reintentos (los hace `loadPage`).
 *   - Estado distinto de 2xx: `http` con el estado (con `retryAfterMs` solo en 429).
 *   - Fallo de red: `red`. Límite del intento vencido: `tiempo_agotado`. Cancelación externa: `red` (quien canceló ya no mira el resultado).
 *   - Estado 2xx con un cuerpo que no es JSON (por ejemplo, el HTML con 200 que sirve Pages para una ruta sin archivo): se devuelve un resultado correcto sin contenido
 *     (`undefined`), que `loadPage` descarta como respuesta inválida sin reintentar. Un cuerpo que se corta a medias por un fallo de red es `red`, no un cuerpo inválido.
 * Los textos externos no se interpretan: el cuerpo se devuelve tal cual, sin validar.
 */
export function crearPedirJson(deps: DependenciasDeRed): (ruta: string, senal: AbortSignal | undefined) => Promise<ResultadoRemoto> {
  return async (ruta, senal) => {
    if (senal?.aborted === true) return fallaDeRed;
    const intento = new AbortController();
    let agotado = false;
    const alAbortar = (): void => intento.abort();
    senal?.addEventListener('abort', alAbortar, { once: true });
    const limite = deps.tiempoLimitePorIntentoMs;
    const cancelarLimite = esLimiteValido(limite)
      ? deps.programar(limite, () => {
          agotado = true;
          intento.abort();
        })
      : undefined;
    try {
      const respuesta = await deps.solicitar(ruta, { signal: intento.signal, headers: { Accept: 'application/json' } });
      if (!respuesta.ok) {
        const error: ErrorHttp =
          respuesta.status === 429
            ? errorHttpConEspera(respuesta.status, retryAfterAMs(respuesta.headers.get('Retry-After'), deps.ahora()))
            : { tipo: 'http', estado: respuesta.status };
        return { ok: false, error };
      }
      try {
        return { ok: true, valor: await respuesta.json() };
      } catch (causa) {
        if (agotado) return tiempoAgotado;
        if (intento.signal.aborted) return fallaDeRed;
        // Un cuerpo que no es JSON (`SyntaxError`) es una respuesta inválida. Cualquier otro fallo al leerlo es de red.
        return causa instanceof SyntaxError ? { ok: true, valor: undefined } : fallaDeRed;
      }
    } catch {
      return agotado ? tiempoAgotado : fallaDeRed;
    } finally {
      cancelarLimite?.();
      senal?.removeEventListener('abort', alAbortar);
    }
  };
}

function errorHttpConEspera(estado: number, retryAfterMs: number | undefined): ErrorHttp {
  return retryAfterMs === undefined ? { tipo: 'http', estado } : { tipo: 'http', estado, retryAfterMs };
}

/** `obtener` de `loadPage`: `/p/NNN.json` del mismo origen (`structure.md`). */
export function crearObtener(deps: DependenciasDeRed): DependenciasCarga['obtener'] {
  const pedir = crearPedirJson(deps);
  return (numero, senal) => pedir(`/p/${numero}.json`, senal);
}

/**
 * `esperar` de `loadPage`: espera `ms` o hasta que se cancele la señal, lo que ocurra primero. No tiene límite propio ni lo comparte con el de un intento. Si la señal ya
 * estaba cancelada, termina de inmediato. `loadPage` revisa la señal al volver.
 */
export function crearEsperar(programar: Programar): DependenciasCarga['esperar'] {
  return (ms, senal) =>
    new Promise<void>((resolver) => {
      if (senal?.aborted === true) {
        resolver();
        return;
      }
      let cancelar: () => void = () => undefined;
      const alAbortar = (): void => {
        cancelar();
        resolver();
      };
      cancelar = programar(ms, () => {
        senal?.removeEventListener('abort', alAbortar);
        resolver();
      });
      senal?.addEventListener('abort', alAbortar, { once: true });
    });
}

/**
 * PROVISIONAL (decisión H14): la Caché_Local es de la tarea 8.1. Hasta entonces siempre responde que no hay copia, así que `loadPage` termina con
 * `sin_conexion_ni_contenido` si la red falla. No lee ni escribe nada.
 */
export const leerCacheProvisional: DependenciasCarga['leerCache'] = () => Promise.resolve({ tipo: 'ausente' });

/** Carga una página con la política de `loadPage` (sin cambios) y los adaptadores de este archivo. */
export function crearCargarPagina(deps: DependenciasDeRed): (numero: number, senal: AbortSignal) => Promise<Result<CargaExitosa, ErrorCarga>> {
  const obtener = crearObtener(deps);
  const esperar = crearEsperar(deps.programar);
  return (numero, senal) => loadPage(numero, { obtener, leerCache: leerCacheProvisional, esperar, senal });
}

/** Carga `/manifest.json`: un solo intento. Si falla, el shell lo vuelve a pedir cuando hace falta (botón Reintentar). */
export function crearCargarManifiesto(deps: DependenciasDeRed): (senal: AbortSignal) => Promise<ResultadoRemoto> {
  const pedir = crearPedirJson(deps);
  return (senal) => pedir('/manifest.json', senal);
}
