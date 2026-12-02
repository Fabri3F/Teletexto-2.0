// Política de reintentos de red del cliente (tarea 7.1). Requisito 14.7 y Propiedad 10.
//
// Lógica pura: no espera, no lee el reloj ni usa temporizadores. Solo calcula cuánto hay que esperar antes de cada reintento. Quien espera de verdad es
// una dependencia inyectada del cargador (`esperar`), así que las pruebas no necesitan esperas reales.

/** Reintentos que se hacen después del intento inicial (Requisito 14.7). Con el intento inicial son 4 intentos en total. */
export const MAX_REINTENTOS = 3;

/** Espera antes del primer reintento, en milisegundos. Cada reintento espera el doble que el anterior: 1, 2 y 4 segundos. */
const ESPERA_INICIAL_MS = 1000;

/**
 * Esperas, en milisegundos, antes de cada uno de los `reintentos` reintentos: `backoffSchedule(3)` es `[1000, 2000, 4000]` (Requisito 14.7).
 *
 * - Nunca devuelve más de `MAX_REINTENTOS` esperas: pedir más reintentos que el máximo del Requisito 14.7 da las mismas tres.
 * - Si `reintentos` no es un entero seguro mayor o igual que 0, devuelve una lista vacía (sin reintentos) y no lanza errores.
 * - Devuelve una lista nueva en cada llamada.
 */
export function backoffSchedule(reintentos: number): number[] {
  if (typeof reintentos !== 'number' || !Number.isSafeInteger(reintentos) || reintentos < 0) return [];
  return Array.from({ length: Math.min(reintentos, MAX_REINTENTOS) }, (_, i) => ESPERA_INICIAL_MS * 2 ** i);
}
