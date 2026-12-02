// Contrato de los conectores de fuente (tarea 2.6; Requisitos 4.15, 13.6 y 13.7). Cada Fuente_Oficial se lee detrás de la misma
// interfaz, así que sustituir el conector de datos de prueba por uno real no cambia el Cliente_Web ni el resto de la ingesta.
import type { ErrorMapeo } from './mapeoNiveles.ts';
import type { FileInput } from './tipos.ts';

/** Fuentes que puede leer un conector (design.md, Servicio_Contenido). */
export const IDS_CONECTOR = ['senamhi', 'indeci', 'midagri'] as const;
export type IdConector = (typeof IDS_CONECTOR)[number];

/** Tiempo límite de lectura de un conector: 10 segundos (Requisito 13.7). */
export const TIEMPO_LIMITE_CONECTOR_MS = 10_000;

/**
 * Registro tal como lo entrega la fuente, sin interpretar: un archivo de datos con su nombre y su texto. Es el mismo tipo que recibe
 * `loadAll`, así que el Parser sigue siendo el único que valida el contenido.
 */
export type RegistroCrudo = FileInput;

export interface ConectorFuente {
  id: IdConector;
  /** Rechaza si no responde en `timeoutMs` (10 s en la ingesta) o si la fuente falla. */
  leer(opts: { timeoutMs: number }): Promise<RegistroCrudo[]>;
}

/** El conector no respondió dentro del tiempo límite. */
export class ErrorTiempoLimite extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`El conector no respondió en ${timeoutMs} ms`);
    this.name = 'ErrorTiempoLimite';
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Un conector de alertas lee un valor oficial que no concuerda con la tabla de mapeo (Requisito 13.6): no está en la escala de su fuente
 * (`detalle.tipo` `valor_sin_mapeo`) o el nivel declarado no es el de la tabla (`nivel_inconsistente`). Lo lanza el conector, con el
 * detalle que devolvió `normalizarNivel` o `verificarNivelesDeAlertas`, para que quien carga distinga este caso de una falla de la fuente.
 */
export class ErrorValorSinMapeo extends Error {
  readonly detalle: ErrorMapeo;

  constructor(detalle: ErrorMapeo) {
    super(detalle.regla);
    this.name = 'ErrorValorSinMapeo';
    this.detalle = detalle;
  }
}

/** Mayor retraso que admite `setTimeout`; con uno mayor se dispara de inmediato. */
const TIEMPO_MAXIMO_TEMPORIZADOR_MS = 2_147_483_647;

/** Lanza `RangeError` si `timeoutMs` no es un número positivo que `setTimeout` pueda cumplir. Es un error de programación, no de la fuente. */
export function validarTiempoLimite(timeoutMs: number): void {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > TIEMPO_MAXIMO_TEMPORIZADOR_MS) {
    throw new RangeError(`timeoutMs debe ser un número mayor que 0 y de ${TIEMPO_MAXIMO_TEMPORIZADOR_MS} o menos. Se recibió ${String(timeoutMs)}`);
  }
}

/**
 * Ejecuta `iniciar` y rechaza con `ErrorTiempoLimite` si no termina en `timeoutMs`. Siempre cancela su temporizador al terminar,
 * con éxito, con error o por tiempo. Si la operación sigue después del límite, su resultado tardío se descarta: `Promise.race` ya
 * está suscrita a ella, así que no provoca un rechazo sin manejar. `iniciar` no puede cancelarse desde aquí: un conector que quiera
 * detener su trabajo debe hacerlo por su cuenta.
 */
export async function conTiempoLimite<T>(iniciar: () => Promise<T>, timeoutMs: number): Promise<T> {
  validarTiempoLimite(timeoutMs);
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_resolver, rechazar) => {
    temporizador = setTimeout(() => rechazar(new ErrorTiempoLimite(timeoutMs)), timeoutMs);
  });
  const operacion = (async () => iniciar())();
  try {
    return await Promise.race([operacion, limite]);
  } finally {
    clearTimeout(temporizador);
  }
}
