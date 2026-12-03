// Título que se muestra de una página (tarea 7.4, bloque 5). Requisitos 18.4 y 9.3 (criterio de "No disponible").
//
// El cliente no valida las páginas con el esquema: `loadPage` solo comprueba que el contenido sea un objeto con el número pedido. Por eso `titulo` puede llegar
// ausente, vacío, con solo espacios o con un tipo que no es texto. Un `<h1>` vacío no tiene nombre para un lector de pantalla, así que en esos casos se muestra
// `NO_DISPONIBLE`, igual que los metadatos que faltan. Nunca se inventa un título ni se toma de otro lugar.
//
// Un título válido es un texto con al menos un carácter que no sea un espacio. Se devuelve tal como llegó: no se recorta ni se trunca (el largo máximo del
// esquema es de la ingesta; una línea larga se parte con CSS). Función pura: no lee el reloj, la red ni el DOM y nunca lanza errores.
import { NO_DISPONIBLE } from './format/dates.ts';

/** El título tal como llegó si es un texto con contenido, y `NO_DISPONIBLE` en cualquier otro caso. */
export function tituloVisible(titulo: unknown): string {
  return typeof titulo === 'string' && titulo.trim() !== '' ? titulo : NO_DISPONIBLE;
}
