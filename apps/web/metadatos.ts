// Metadatos_de_Página que se muestran (tarea 7.4, bloque 2). Requisitos 9.1 y 9.3.
//
// Prepara, a partir del objeto `metadatos` de una página, los tres textos que debe mostrar toda página: la Fuente_Oficial, la fecha de publicación y la fecha de
// última actualización (Requisito 9.1). No decide dónde ni cómo se ven: eso es de los componentes (bloque 5).
//
// Cada campo es independiente (Requisito 9.3): uno ausente, vacío o inválido muestra `NO_DISPONIBLE` y los demás se muestran sin cambios.
//   - Las fechas llegan en UTC ISO 8601 y se formatean con `formatLima` (hora de Perú, `DD/MM/AAAA HH:mm`). Aquí no hay otra lógica de fechas.
//   - La fuente es válida solo si es uno de los valores de `FUENTES_METADATOS` del modelo (SENAMHI, INDECI, MIDAGRI o VARIAS), escrito exactamente así. Cualquier otro
//     valor (otra fuente, minúsculas, espacios, un número, vacío) se considera inválido: nunca se muestra como fuente oficial algo que el modelo no reconoce.
//   - Si `metadatos` no es un objeto, los tres campos son `NO_DISPONIBLE`.
// Se leen solo las propiedades PROPIAS del objeto: el cliente no valida el contenido con el esquema y no debe confiar en propiedades heredadas.
//
// Funciones puras: no leen el reloj, la red ni el DOM, no guardan estado y no modifican lo que reciben. El resultado es nuevo y está congelado.
import { FUENTES_METADATOS } from '@teletexto/modelo';
import { formatLima, NO_DISPONIBLE } from './format/dates.ts';
import { TEXTOS } from './textos.ts';

/** Los tres textos de los metadatos, listos para mostrar. Cada uno es el valor o `NO_DISPONIBLE`. */
export interface MetadatosVisibles {
  /** Fuente_Oficial: uno de los valores de `FUENTES_METADATOS`, o `NO_DISPONIBLE`. */
  readonly fuente: string;
  /** Fecha de publicación en hora de Perú (`DD/MM/AAAA HH:mm`), o `NO_DISPONIBLE`. */
  readonly publicadoEn: string;
  /** Fecha de última actualización en hora de Perú (`DD/MM/AAAA HH:mm`), o `NO_DISPONIBLE`. */
  readonly actualizadoEn: string;
}

/** Una fila de metadatos para mostrar: su etiqueta (de `textos.ts`) y su valor. */
export interface FilaDeMetadatos {
  readonly clave: keyof MetadatosVisibles;
  readonly etiqueta: string;
  readonly valor: string;
}

/** Valor de una propiedad propia de un objeto, o `undefined` si no es un objeto o no la tiene. */
function propia(objeto: unknown, clave: string): unknown {
  if (typeof objeto !== 'object' || objeto === null || !Object.hasOwn(objeto, clave)) return undefined;
  return (objeto as Record<string, unknown>)[clave];
}

const esFuenteValida = (valor: unknown): valor is (typeof FUENTES_METADATOS)[number] =>
  typeof valor === 'string' && (FUENTES_METADATOS as readonly string[]).includes(valor);

/** Una fecha UTC ISO 8601 formateada para Perú, o `NO_DISPONIBLE` si el valor no es un texto con una fecha válida. */
const fecha = (valor: unknown): string => formatLima(typeof valor === 'string' ? valor : undefined);

/**
 * Los tres metadatos visibles de una página. Acepta cualquier valor: lo que no sea un objeto con campos válidos da `NO_DISPONIBLE` en cada campo afectado, sin
 * afectar a los demás. Nunca lanza errores ni modifica el objeto recibido.
 */
export function metadatosVisibles(metadatos: unknown): MetadatosVisibles {
  const fuente = propia(metadatos, 'fuente');
  return Object.freeze({
    fuente: esFuenteValida(fuente) ? fuente : NO_DISPONIBLE,
    publicadoEn: fecha(propia(metadatos, 'publicadoEn')),
    actualizadoEn: fecha(propia(metadatos, 'actualizadoEn')),
  });
}

/**
 * Los metadatos como tres filas, en el orden del Requisito 9.1: Fuente_Oficial, fecha de publicación y fecha de última actualización. Cada fila lleva su etiqueta
 * de `textos.ts`. Es la misma información de `metadatosVisibles`.
 */
export function filasDeMetadatos(metadatos: unknown): readonly FilaDeMetadatos[] {
  const visibles = metadatosVisibles(metadatos);
  return Object.freeze([
    Object.freeze({ clave: 'fuente', etiqueta: TEXTOS.pagina.fuenteOficial, valor: visibles.fuente }),
    Object.freeze({ clave: 'publicadoEn', etiqueta: TEXTOS.pagina.fechaDePublicacion, valor: visibles.publicadoEn }),
    Object.freeze({ clave: 'actualizadoEn', etiqueta: TEXTOS.pagina.fechaDeActualizacion, valor: visibles.actualizadoEn }),
  ] as const);
}
