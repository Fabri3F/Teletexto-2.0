// Decisión pura de la Etiqueta_de_Prueba (tarea 7.4, bloque 2). Requisitos 10.1, 10.3, 10.4 y 10.6.
//
// Responde una sola pregunta: ¿este contenido es un Dato_de_Prueba, o sea, debe llevar la etiqueta "DATOS DE PRUEBA - NO OFICIAL"? El texto de la etiqueta es
// `ETIQUETA_DE_PRUEBA` de `textos.ts`; aquí no se repite. Dónde se coloca la etiqueta y cómo se ve es de los componentes (bloque 5).
//
// Regla (Requisito 10.3 y product.md, regla 3): SOLO el booleano `false` oculta la etiqueta. Cualquier otro valor la muestra: `true`, un valor ausente y
// cualquier valor inválido (`null`, `undefined`, un texto como "false", un número, un objeto, un arreglo, un `Boolean` envuelto). Nunca se supone que un dato es
// oficial: ante la duda es de prueba.
//
// El cliente no valida las páginas con el esquema, y lo que lee de la red o de la Caché_Local llega como JSON sin comprobar. Por eso `esDatoDePruebaDe` mira solo
// la propiedad PROPIA del objeto: una propiedad heredada (por ejemplo, de un prototipo contaminado) no puede ocultar la etiqueta.
//
// La decisión depende solo del valor recibido, nunca de dónde salió: el mismo dato da el mismo resultado venga de la red o de la Caché_Local (Requisito 10.4).
// Son funciones puras: no leen el reloj, la red ni el DOM, no guardan estado y no modifican lo que reciben.
import { ETIQUETA_DE_PRUEBA } from './textos.ts';

/**
 * Verdadero si el contenido es un Dato_de_Prueba y debe llevar la etiqueta: todo valor distinto del booleano `false`. Con `false` devuelve falso.
 * Acepta cualquier valor y nunca lanza errores.
 */
export function esDatoDePrueba(valor: unknown): boolean {
  return valor !== false;
}

/**
 * Igual que `esDatoDePrueba`, pero recibe el registro o la página completos y lee su propiedad `esDatoDePrueba`. Si el valor recibido no es un objeto, o no tiene esa
 * propiedad propia, el contenido es de prueba. Nunca lanza errores ni modifica el objeto.
 */
export function esDatoDePruebaDe(registro: unknown): boolean {
  if (typeof registro !== 'object' || registro === null || !Object.hasOwn(registro, 'esDatoDePrueba')) return true;
  return esDatoDePrueba((registro as { esDatoDePrueba?: unknown }).esDatoDePrueba);
}

/** El texto de la etiqueta si el valor indica un Dato_de_Prueba, y `undefined` si no hay que mostrar ninguna. */
export function etiquetaDePrueba(valor: unknown): string | undefined {
  return esDatoDePrueba(valor) ? ETIQUETA_DE_PRUEBA : undefined;
}

/** Como `etiquetaDePrueba`, pero a partir del registro o la página completos (ver `esDatoDePruebaDe`). */
export function etiquetaDePruebaDe(registro: unknown): string | undefined {
  return esDatoDePruebaDe(registro) ? ETIQUETA_DE_PRUEBA : undefined;
}
