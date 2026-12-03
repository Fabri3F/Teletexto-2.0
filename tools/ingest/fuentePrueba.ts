// Fuente de datos de prueba de la ingesta (tarea 2.8). Adapta `ConectorPrueba` para que sus fallas se registren con la identidad
// honesta `prueba`, y no con la de una fuente oficial (senamhi, indeci o midagri), que sería falsa (Requisito 13.7).
//
// `IDS_CONECTOR` es el conjunto cerrado de fuentes oficiales y varias pruebas de la tarea 2.6 dependen de que sean exactamente
// tres, así que no se amplía. El único punto donde el tipo estático no coincide con el valor en tiempo de ejecución está aquí.
import { ConectorPrueba, type OpcionesConectorPrueba } from './conectorPrueba.ts';
import type { ConectorFuente, IdConector } from './conectores.ts';

/** Identidad de la fuente de datos de prueba en los registros de fallas. */
export const ID_FUENTE_PRUEBA = 'prueba';

/**
 * ÚNICA coerción de tipo de este módulo (y de la ingesta): `ConectorFuente.id` está tipado como `IdConector`, el conjunto de fuentes
 * oficiales, que no incluye `prueba`. El valor en tiempo de ejecución es el honesto, y es el que llega a `FallaConector.fuente`.
 */
const ID_COMO_TIPO_DE_CONECTOR = ID_FUENTE_PRUEBA as unknown as IdConector;

/** Conector de los datos de `data/prueba/` (o de la carpeta indicada) cuya identidad es `prueba`. Delega la lectura en `ConectorPrueba`. */
export function crearConectorDePrueba(opciones: Omit<OpcionesConectorPrueba, 'id'> = {}): ConectorFuente {
  const interno = new ConectorPrueba({ ...opciones, id: ID_COMO_TIPO_DE_CONECTOR });
  return { id: ID_COMO_TIPO_DE_CONECTOR, leer: (opts) => interno.leer(opts) };
}
