// Etiqueta_de_Prueba (tarea 7.4, bloque 5). Requisitos 10.1, 10.3, 10.4 y 10.6.
//
// Componente presentacional: sin estado, sin hooks y sin DOM. Quién decide si hay etiqueta es `etiquetaDePruebaDe` (etiquetaPrueba.ts); aquí solo se pinta.
// Solo el booleano `false` oculta la etiqueta: un valor ausente o inválido la muestra. No recibe de dónde viene el dato (red o Caché_Local), así que el
// resultado es el mismo en los dos casos (Requisito 10.4).
//
// Cuándo se muestra en una pantalla (solo si hay una página) lo decide `Armazon`. Dónde se coloca (antes de la cabecera) también.
import type { VNode } from 'preact';
import { etiquetaDePruebaDe } from '../etiquetaPrueba.ts';

export interface PropsDeEtiquetaDePrueba {
  /** La página o el registro completos, tal como llegaron (sin validar). */
  readonly registro: unknown;
}

/** La etiqueta "DATOS DE PRUEBA - NO OFICIAL" en una línea, o nada si el registro es oficial (`esDatoDePrueba: false`). */
export function EtiquetaDePrueba({ registro }: PropsDeEtiquetaDePrueba): VNode | null {
  const texto = etiquetaDePruebaDe(registro);
  if (texto === undefined) return null;
  return <p class="etiqueta-prueba">{texto}</p>;
}
