// Carga de una página con reintentos y respaldo a la Caché_Local (tarea 7.1). Requisitos 5.5, 14.7, 14.8 y 14.9, Propiedad 10.
//
// El cargador no sabe nada de `fetch`, de Cache Storage ni del reloj: recibe esas operaciones como dependencias (`DependenciasCarga`). Así se prueba sin red,
// sin caché y sin esperas reales. Los adaptadores reales y la interfaz (mensajes, botón de reintentar, el aviso de los 3 s del Requisito 5.5) son de otras tareas.
// El cargador no tiene ningún límite global de tiempo: el límite de cada solicitud lo pone el adaptador de red, y el de la interfaz, la interfaz.
//
// Flujo:
// 1. Hasta 4 intentos (el inicial y 3 reintentos, Requisito 14.7), con las esperas de `backoffSchedule` entre ellos y ninguna después del último.
// 2. Se reintenta solo ante un fallo temporal (ver `esReintentable`). Ante un fallo definitivo o una respuesta inválida se deja de intentar.
// 3. Si no hubo éxito, se consulta la Caché_Local, una sola vez y solo para leer (Requisitos 14.8 y 14.9). Una copia guardada se devuelve marcada como
//    desactualizada. Sin copia legible, el error final indica que no hay conexión ni contenido guardado.
// 4. Una cancelación (`AbortSignal`) detiene todo, nunca consulta la caché y devuelve `cancelada`. Una respuesta que llega después se ignora.
//
// No guarda nada: no hay estado entre llamadas, y por eso dos cargas simultáneas son independientes y un reintento manual es otra llamada a `loadPage`.

import type { Page } from '@teletexto/modelo';
import { backoffSchedule, MAX_REINTENTOS } from './retry.ts';

/** Resultado tipado de las operaciones que pueden fallar de forma esperada (tech.md): los errores esperados se devuelven, no se lanzan. */
export type Result<T, E> = { readonly ok: true; readonly valor: T } | { readonly ok: false; readonly error: E };

const ok = <T>(valor: T): Result<T, never> => ({ ok: true, valor });
const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

// ------------------------------------------------------------------------------------------------
// Errores tipados
// ------------------------------------------------------------------------------------------------

/** Fallo de red: la conexión no se pudo establecer o se interrumpió. Es reintentable. */
export interface ErrorRed {
  readonly tipo: 'red';
}
/** La solicitud superó el tiempo máximo del adaptador de red. Es reintentable. */
export interface ErrorTiempoAgotado {
  readonly tipo: 'tiempo_agotado';
}
/**
 * El servidor respondió con un estado de error. Es reintentable con 5xx y con 429; el resto (4xx y estados fuera de 4xx y 5xx) es definitivo.
 * `retryAfterMs` es la espera que pidió el servidor con `Retry-After`, ya convertida a milisegundos por el adaptador. Solo se usa con 429.
 */
export interface ErrorHttp {
  readonly tipo: 'http';
  readonly estado: number;
  readonly retryAfterMs?: number;
}
/** La respuesta llegó, pero no es una página legible con el número pedido. No se reintenta. */
export interface ErrorRespuestaInvalida {
  readonly tipo: 'respuesta_invalida';
  readonly motivo: 'no_es_objeto' | 'numero_distinto';
}
/** Un fallo de la fuente remota en un intento. */
export type FalloRemoto = ErrorRed | ErrorTiempoAgotado | ErrorHttp | ErrorRespuestaInvalida;

/** El llamador canceló la carga con su `AbortSignal`. No se consulta la caché. */
export interface ErrorCancelada {
  readonly tipo: 'cancelada';
}
/**
 * No hay conexión ni contenido guardado (Requisito 14.9): falló la fuente remota y no hay una copia legible en la Caché_Local.
 * `ultimoFallo` es el del último intento. `cache` distingue que no hay ninguna copia (`sin_version`) de que no se pudo leer o no es una página válida (`ilegible`).
 */
export interface ErrorSinConexionNiContenido {
  readonly tipo: 'sin_conexion_ni_contenido';
  readonly ultimoFallo: FalloRemoto;
  readonly cache: 'sin_version' | 'ilegible';
}
/** Errores con los que termina `loadPage`. Los fallos de cada intento (`FalloRemoto`) viajan dentro de `ErrorSinConexionNiContenido`. */
export type ErrorCarga = ErrorCancelada | ErrorSinConexionNiContenido;

// ------------------------------------------------------------------------------------------------
// Resultados correctos
// ------------------------------------------------------------------------------------------------

/** La página se obtuvo de la red en este momento. */
export interface CargaDeRed {
  readonly origen: 'red';
  readonly page: Page;
}
/**
 * La página viene de la Caché_Local porque la red no respondió (Requisito 14.8). Siempre lleva `desactualizada: true`: la interfaz debe indicar que el contenido
 * puede estar desactualizado. `syncedAt` es la fecha de la última sincronización exitosa de esa copia, si la caché la entrega.
 */
export interface CargaDeCache {
  readonly origen: 'cache';
  readonly desactualizada: true;
  readonly page: Page;
  readonly syncedAt?: string;
}
export type CargaExitosa = CargaDeRed | CargaDeCache;

// ------------------------------------------------------------------------------------------------
// Dependencias inyectadas
// ------------------------------------------------------------------------------------------------

/** Lo que devuelve el adaptador de red: el contenido tal como llegó (sin validar) o el fallo. */
export type ResultadoRemoto = Result<unknown, ErrorRed | ErrorTiempoAgotado | ErrorHttp>;

/** Lo que devuelve el adaptador de la Caché_Local al leer una página. */
export type LecturaCache =
  | { readonly tipo: 'encontrada'; readonly contenido: unknown; readonly syncedAt?: string }
  | { readonly tipo: 'ausente' }
  | { readonly tipo: 'error' };

export interface DependenciasCarga {
  /** Pide la página a la fuente remota. El adaptador pone el tiempo máximo de la solicitud, convierte `Retry-After` a milisegundos y respeta `senal`. */
  readonly obtener: (numero: number, senal: AbortSignal | undefined) => Promise<ResultadoRemoto>;
  /** Lee la copia de la Caché_Local. Solo lectura: el cargador nunca escribe. */
  readonly leerCache: (numero: number) => Promise<LecturaCache>;
  /** Espera `ms` milisegundos. En las pruebas no espera de verdad. */
  readonly esperar: (ms: number, senal: AbortSignal | undefined) => Promise<void>;
  /** Cancelación de la carga. */
  readonly senal?: AbortSignal;
}

// ------------------------------------------------------------------------------------------------
// Clasificación y validación
// ------------------------------------------------------------------------------------------------

/**
 * Un fallo es temporal, y se reintenta, si es de red, un tiempo agotado, un HTTP 5xx o un HTTP 429. Todo lo demás es definitivo: los 4xx restantes
 * (por ejemplo 404 o 408), los estados fuera de 400 a 599 y las respuestas inválidas.
 */
export function esReintentable(fallo: FalloRemoto): boolean {
  switch (fallo.tipo) {
    case 'red':
    case 'tiempo_agotado':
      return true;
    case 'http':
      return typeof fallo.estado === 'number' && (fallo.estado === 429 || (fallo.estado >= 500 && fallo.estado <= 599));
    case 'respuesta_invalida':
      return false;
    default:
      return false;
  }
}

const esObjeto = (valor: unknown): valor is Record<string, unknown> => typeof valor === 'object' && valor !== null && !Array.isArray(valor);

/**
 * La página es un objeto con el número pedido. No se exige nada más: un metadato ausente no descarta la página, porque el Requisito 9.3 pide mostrarlo como
 * "No disponible". La validación completa con el esquema se hace al generar el contenido, y el cliente no incluye los esquemas.
 */
function comoPagina(contenido: unknown, numero: number): { readonly page: Page } | { readonly motivo: ErrorRespuestaInvalida['motivo'] } {
  if (!esObjeto(contenido)) return { motivo: 'no_es_objeto' };
  if (contenido['numero'] !== numero) return { motivo: 'numero_distinto' };
  return { page: contenido as unknown as Page };
}

/** Espera pedida por el servidor con 429: solo cuenta un número finito mayor o igual que 0. */
function retryAfterDe(fallo: FalloRemoto): number | undefined {
  if (fallo.tipo !== 'http' || fallo.estado !== 429) return undefined;
  const espera: unknown = fallo.retryAfterMs;
  return typeof espera === 'number' && Number.isFinite(espera) && espera >= 0 ? espera : undefined;
}

// ------------------------------------------------------------------------------------------------
// Operaciones cancelables
// ------------------------------------------------------------------------------------------------

type Salida<T> = { readonly tipo: 'cancelado' } | { readonly tipo: 'listo'; readonly valor: T } | { readonly tipo: 'rechazado'; readonly causa: unknown };

/**
 * Ejecuta una operación asíncrona y devuelve su resultado, o `cancelado` en cuanto se cancela la señal, aunque la operación no la respete. Lo que la operación
 * produzca después se ignora (una respuesta tardía no cambia nada). Una operación que lanza o es rechazada se devuelve como `rechazado`, no se propaga.
 */
function conCancelacion<T>(operacion: () => Promise<T>, senal: AbortSignal | undefined): Promise<Salida<T>> {
  if (senal?.aborted === true) return Promise.resolve({ tipo: 'cancelado' });
  return new Promise<Salida<T>>((resolver) => {
    let terminado = false;
    const finalizar = (salida: Salida<T>): void => {
      if (terminado) return;
      terminado = true;
      senal?.removeEventListener('abort', alCancelar);
      resolver(salida);
    };
    const alCancelar = (): void => finalizar({ tipo: 'cancelado' });
    senal?.addEventListener('abort', alCancelar, { once: true });
    let promesa: Promise<T>;
    try {
      promesa = Promise.resolve(operacion());
    } catch (causa) {
      finalizar(senal?.aborted === true ? { tipo: 'cancelado' } : { tipo: 'rechazado', causa });
      return;
    }
    promesa.then(
      (valor) => finalizar(senal?.aborted === true ? { tipo: 'cancelado' } : { tipo: 'listo', valor }),
      (causa) => finalizar(senal?.aborted === true ? { tipo: 'cancelado' } : { tipo: 'rechazado', causa }),
    );
  });
}

const CANCELADA = err<ErrorCancelada>({ tipo: 'cancelada' });

// ------------------------------------------------------------------------------------------------
// loadPage
// ------------------------------------------------------------------------------------------------

/**
 * Carga la página `numero`. Devuelve la de la red, o la de la Caché_Local marcada como desactualizada si la red no respondió, o un error tipado.
 * Un adaptador que lanza una excepción en `obtener` se trata como un fallo de red; uno que la lanza en `leerCache`, como una caché ilegible; y una `esperar`
 * que falla sin cancelación se da por cumplida (no bloquea la carga).
 */
export async function loadPage(numero: number, deps: DependenciasCarga): Promise<Result<CargaExitosa, ErrorCarga>> {
  const senal = deps.senal;
  const esperas = backoffSchedule(MAX_REINTENTOS);
  let ultimoFallo: FalloRemoto = { tipo: 'red' };

  for (let intento = 0; intento <= esperas.length; intento++) {
    if (senal?.aborted === true) return CANCELADA;
    const salida = await conCancelacion(() => deps.obtener(numero, senal), senal);
    if (salida.tipo === 'cancelado') return CANCELADA;

    const respuesta: unknown = salida.tipo === 'listo' ? salida.valor : undefined;
    if (!esObjeto(respuesta)) {
      // El adaptador lanzó una excepción o devolvió algo que no es un resultado: se trata como un fallo de red.
      ultimoFallo = { tipo: 'red' };
    } else if (respuesta['ok'] === true) {
      const pagina = comoPagina(respuesta['valor'], numero);
      if ('page' in pagina) return ok<CargaExitosa>({ origen: 'red', page: pagina.page });
      ultimoFallo = { tipo: 'respuesta_invalida', motivo: pagina.motivo };
    } else {
      ultimoFallo = (respuesta as { error: ErrorRed | ErrorTiempoAgotado | ErrorHttp }).error;
    }

    // Un fallo definitivo o una respuesta inválida no se reintentan: se pasa directamente a la caché. Tampoco hay espera después del último intento.
    if (!esReintentable(ultimoFallo) || intento === esperas.length) break;
    const espera = Math.max(esperas[intento] as number, retryAfterDe(ultimoFallo) ?? 0);
    const esperado = await conCancelacion(() => deps.esperar(espera, senal), senal);
    if (esperado.tipo === 'cancelado') return CANCELADA;
  }

  if (senal?.aborted === true) return CANCELADA;
  const lectura = await conCancelacion(() => deps.leerCache(numero), senal);
  if (lectura.tipo === 'cancelado') return CANCELADA;

  let cache: ErrorSinConexionNiContenido['cache'] = 'ilegible';
  const copia: unknown = lectura.tipo === 'listo' ? lectura.valor : undefined;
  if (esObjeto(copia)) {
    if (copia['tipo'] === 'ausente') cache = 'sin_version';
    else if (copia['tipo'] === 'encontrada') {
      const pagina = comoPagina(copia['contenido'], numero);
      if ('page' in pagina) {
        const syncedAt: unknown = copia['syncedAt'];
        return ok<CargaExitosa>(
          typeof syncedAt === 'string'
            ? { origen: 'cache', desactualizada: true, page: pagina.page, syncedAt }
            : { origen: 'cache', desactualizada: true, page: pagina.page },
        );
      }
    }
  }
  return err<ErrorSinConexionNiContenido>({ tipo: 'sin_conexion_ni_contenido', ultimoFallo, cache });
}
