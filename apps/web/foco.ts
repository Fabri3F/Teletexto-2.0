// Foco del teclado y del control remoto (tarea 7.4, bloque 3). Requisitos 6.2, 6.6, 18.2 y 18.3.
//
// Lógica pura, sin DOM: no usa `document`, `window`, `querySelector`, `getBoundingClientRect`, `focus()` ni eventos, y no guarda estado. Decide, a partir de datos que le
// entrega el shell (bloque 6), tres cosas:
//   1. Qué clase de elemento tiene el foco (`claseDeElemento`): un control de entrada de datos, un control interactivo o cualquier otro. De eso depende qué teclas debe
//      respetar la aplicación (ver `teclas.ts`).
//   2. Qué elementos se pueden enfocar con las flechas (`esEnfocable`).
//   3. A qué control pasa el foco con una flecha (`siguienteControl`) y, con un adaptador, si se movió o no (`moverFoco`).
// Leer el DOM (los elementos, sus rectángulos, `document.activeElement`) y llamar a `focus()` es del adaptador del shell, que se escribe en el bloque 6 y se prueba con
// Playwright. Aquí solo se define su contrato (`AdaptadorDeFoco`) y se prueba con adaptadores simulados.
//
// FLECHAS (Requisitos 6.2 y 6.6; decisión D12). `siguienteControl` devuelve el control de destino, o `undefined` si no hay ninguno. Con `undefined` la aplicación NO
// intercepta la flecha: el navegador la procesa como siempre, por ejemplo desplazando la página. Solo cuando hay un destino se mueve el foco y se impide el efecto normal.
//
// CRITERIO ESPACIAL. Los rectángulos están en píxeles de la ventana, con el eje y hacia abajo. Se comparan sus centros.
//   - Son candidatos los controles cuyo centro está ESTRICTAMENTE en la dirección pedida respecto del centro del actual.
//   - Gana el de menor coste `axial² + 4 × lateral²` (axial: distancia en la dirección pedida; lateral: desvío perpendicular), el mismo criterio que usa el mapa
//     (`risk/mapNav.ts`) para sus Departamentos. En un empate gana el primero en el orden en que llegan los controles (el orden del documento).
//   - No hay vuelta al principio: desde el último control en una dirección no hay destino.
//   - Sin un control actual (el foco está en el cuerpo, en un elemento que no es un control o en uno que no está en la lista), cualquier flecha lleva al primer control de
//     la lista. Es la entrada al recorrido: sin ella un mando a distancia no podría empezar a moverse.
//   - Un control con un rectángulo inválido (algo que no es un número finito, o de ancho o alto cero, es decir, no visible) no es candidato ni puede ser el actual.
// Limitación conocida (la misma de `risk/mapNav.ts`): con una disposición arbitraria, las flechas solas no garantizan llegar a todos los controles. Tab siempre los
// recorre todos. Con una cuadrícula completa sí se llega a todos desde cualquiera (lo comprueba una prueba).

/** Dirección de una flecha. */
export type Direccion = 'arriba' | 'abajo' | 'izquierda' | 'derecha';
export const DIRECCIONES: readonly Direccion[] = Object.freeze(['arriba', 'abajo', 'izquierda', 'derecha'] as const);

// ------------------------------------------------------------------------------------------------
// Clase de elemento
// ------------------------------------------------------------------------------------------------

/** Lo que el shell lee de un elemento del DOM para clasificarlo. Todo es opcional salvo la etiqueta. */
export interface DescriptorDeElemento {
  /** Nombre de la etiqueta (`tagName`), en cualquier combinación de mayúsculas y minúsculas. */
  readonly etiqueta: string;
  /** Atributo `role`, si lo tiene. Si lleva varios valores, cuenta el primero. */
  readonly rol?: string | null;
  /** Atributo `type` de un `<input>`, si lo tiene. */
  readonly tipo?: string | null;
  /** Atributo `tabindex` ya convertido a número, si lo tiene. */
  readonly tabindex?: number | null;
  /** Verdadero si el contenido es editable (`contenteditable` o `isContentEditable`). */
  readonly editable?: boolean;
  /** Verdadero si el control está desactivado (`disabled`). */
  readonly desactivado?: boolean;
  /** Verdadero si tiene el atributo `href`. */
  readonly tieneHref?: boolean;
}

/**
 * Clase del elemento que tiene el foco:
 *  - `entrada`: un control donde el teclado escribe o cambia un valor (cuadros de texto, listas, deslizadores…). La aplicación no intercepta ninguna de sus teclas.
 *  - `interactivo`: un control que se activa (botones, enlaces…). La aplicación no intercepta Enter, que es su activación, pero sí las demás teclas.
 *  - `otro`: cualquier otro elemento, o ninguno (el foco está en el cuerpo o en el contenido principal).
 */
export type ClaseDeElemento = 'entrada' | 'interactivo' | 'otro';

/** Tipos de `<input>` que se activan, no reciben texto ni cambian de valor con las flechas. */
const TIPOS_DE_INPUT_INTERACTIVOS: ReadonlySet<string> = new Set(['button', 'submit', 'reset', 'image', 'checkbox']);
/** Roles de controles donde el teclado escribe o cambia un valor. */
const ROLES_DE_ENTRADA: ReadonlySet<string> = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider', 'listbox', 'scrollbar']);
/** Roles de controles que se activan. */
const ROLES_INTERACTIVOS: ReadonlySet<string> = new Set(['button', 'link', 'checkbox', 'switch', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'tab', 'treeitem']);

const primerValor = (texto: string | null | undefined): string => (typeof texto === 'string' ? (texto.trim().toLowerCase().split(/\s+/)[0] ?? '') : '');
const esTabindexDeUsuario = (tabindex: unknown): boolean => typeof tabindex === 'number' && Number.isFinite(tabindex) && tabindex >= 0;

/**
 * Clasifica un elemento por su descriptor. Un valor ausente (`null` o `undefined`) es `otro`. Orden de decisión: el contenido editable y los roles de entrada mandan
 * sobre todo; después las etiquetas y los roles que se activan; y un elemento con `tabindex` de 0 o más que no encaja en nada se trata como interactivo, por prudencia.
 * Un `<input>` sin tipo, o con un tipo que no es de botón ni de casilla, se trata como entrada de datos. Nunca lanza errores.
 */
export function claseDeElemento(descriptor: DescriptorDeElemento | null | undefined): ClaseDeElemento {
  if (typeof descriptor !== 'object' || descriptor === null) return 'otro';
  const etiqueta = typeof descriptor.etiqueta === 'string' ? descriptor.etiqueta.toLowerCase() : '';
  const rol = primerValor(descriptor.rol);
  if (descriptor.editable === true || ROLES_DE_ENTRADA.has(rol)) return 'entrada';
  if (etiqueta === 'textarea' || etiqueta === 'select') return 'entrada';
  if (etiqueta === 'input') {
    const tipo = primerValor(descriptor.tipo);
    if (tipo === 'hidden') return 'otro';
    return TIPOS_DE_INPUT_INTERACTIVOS.has(tipo) ? 'interactivo' : 'entrada';
  }
  if (etiqueta === 'button' || etiqueta === 'summary') return 'interactivo';
  if ((etiqueta === 'a' || etiqueta === 'area') && descriptor.tieneHref === true) return 'interactivo';
  if (ROLES_INTERACTIVOS.has(rol)) return 'interactivo';
  return esTabindexDeUsuario(descriptor.tabindex) ? 'interactivo' : 'otro';
}

/**
 * Verdadero si el elemento puede recibir el foco con las flechas: es un control (de entrada o interactivo), no está desactivado y su `tabindex` no es negativo (un
 * elemento con `tabindex="-1"`, como el contenido principal al que se lleva el foco tras navegar, solo se enfoca desde el código). El shell filtra además los que no
 * se ven (un rectángulo de tamaño cero no es candidato, ver `siguienteControl`).
 */
export function esEnfocable(descriptor: DescriptorDeElemento | null | undefined): boolean {
  if (typeof descriptor !== 'object' || descriptor === null) return false;
  if (descriptor.desactivado === true) return false;
  if (typeof descriptor.tabindex === 'number' && descriptor.tabindex < 0) return false;
  return claseDeElemento(descriptor) !== 'otro';
}

// ------------------------------------------------------------------------------------------------
// Destino de una flecha
// ------------------------------------------------------------------------------------------------

/** Rectángulo de un control, en píxeles de la ventana (`x` e `y` son la esquina superior izquierda; `y` crece hacia abajo). */
export interface Rectangulo {
  readonly x: number;
  readonly y: number;
  readonly ancho: number;
  readonly alto: number;
}

/** Un control al que se puede mover el foco: su identificador (único en la lista) y su rectángulo. */
export interface ControlEnfocable {
  readonly id: string;
  readonly rect: Rectangulo;
}

interface Posicion {
  readonly id: string;
  readonly cx: number;
  readonly cy: number;
}

const esFinito = (valor: unknown): valor is number => typeof valor === 'number' && Number.isFinite(valor);

/** Los controles con identificador y rectángulo válidos y visibles, con su centro, en el orden recibido. De un identificador repetido vale el primero. */
function posicionesValidas(controles: readonly ControlEnfocable[]): Posicion[] {
  const posiciones: Posicion[] = [];
  const vistos = new Set<string>();
  if (!Array.isArray(controles)) return posiciones;
  for (const control of controles) {
    if (typeof control !== 'object' || control === null) continue;
    const { id, rect } = control;
    if (typeof id !== 'string' || id === '' || vistos.has(id) || typeof rect !== 'object' || rect === null) continue;
    const { x, y, ancho, alto } = rect;
    if (!esFinito(x) || !esFinito(y) || !esFinito(ancho) || !esFinito(alto) || ancho <= 0 || alto <= 0) continue;
    const cx = x + ancho / 2;
    const cy = y + alto / 2;
    if (!esFinito(cx) || !esFinito(cy)) continue;
    vistos.add(id);
    posiciones.push({ id, cx, cy });
  }
  return posiciones;
}

/**
 * Identificador del control al que pasa el foco al pulsar una flecha, o `undefined` si no hay destino (en ese caso la flecha no se intercepta).
 * `actualId` es el control que tiene el foco ahora (`undefined` si ninguno de la lista lo tiene). Ver el criterio en la cabecera de este archivo. Nunca lanza errores
 * y no modifica la lista. Una dirección que no es una de las cuatro no tiene destino.
 */
export function siguienteControl(actualId: string | undefined, controles: readonly ControlEnfocable[], direccion: Direccion): string | undefined {
  if (!DIRECCIONES.includes(direccion)) return undefined;
  const posiciones = posicionesValidas(controles);
  const primero = posiciones[0];
  if (primero === undefined) return undefined;
  const actual = actualId === undefined ? undefined : posiciones.find((p) => p.id === actualId);
  if (actual === undefined) return primero.id;
  const horizontal = direccion === 'izquierda' || direccion === 'derecha';
  let mejor: Posicion | undefined;
  let mejorCoste = Number.POSITIVE_INFINITY;
  for (const candidato of posiciones) {
    if (candidato === actual) continue;
    const dx = candidato.cx - actual.cx;
    const dy = candidato.cy - actual.cy;
    const axial = direccion === 'derecha' ? dx : direccion === 'izquierda' ? -dx : direccion === 'abajo' ? dy : -dy;
    if (!(axial > 0)) continue;
    const lateral = horizontal ? dy : dx;
    const coste = axial * axial + 4 * lateral * lateral;
    if (mejor === undefined || coste < mejorCoste) {
      mejor = candidato;
      mejorCoste = coste;
    }
  }
  return mejor?.id;
}

// ------------------------------------------------------------------------------------------------
// Mover el foco
// ------------------------------------------------------------------------------------------------

/**
 * Lo que el shell implementa para dejar que `moverFoco` trabaje sin tocar el DOM. Se escribe en el bloque 6.
 *  - `controles`: los controles que se pueden enfocar ahora, en el orden del documento, con su rectángulo actual.
 *  - `idEnfocado`: el control que tiene el foco, o `undefined` si ninguno de los anteriores.
 *  - `enfocar`: pasa el foco a ese control.
 */
export interface AdaptadorDeFoco {
  controles(): readonly ControlEnfocable[];
  idEnfocado(): string | undefined;
  enfocar(id: string): void;
}

export interface ResultadoDeMovimiento {
  /** Verdadero si el foco pasó a otro control. Solo entonces la aplicación debe impedir el efecto normal de la flecha. */
  readonly movido: boolean;
  readonly destino?: string;
}

const SIN_MOVIMIENTO: ResultadoDeMovimiento = Object.freeze({ movido: false });

/**
 * Mueve el foco con una flecha. Si hay un destino, lo enfoca (una sola llamada a `enfocar`) y devuelve `{ movido: true, destino }`. Si no hay destino, no llama a
 * `enfocar` y devuelve `{ movido: false }`: la flecha no debe interceptarse y el navegador la procesa como siempre. Un error del adaptador no se captura.
 */
export function moverFoco(adaptador: AdaptadorDeFoco, direccion: Direccion): ResultadoDeMovimiento {
  const destino = siguienteControl(adaptador.idEnfocado(), adaptador.controles(), direccion);
  if (destino === undefined) return SIN_MOVIMIENTO;
  adaptador.enfocar(destino);
  return Object.freeze({ movido: true, destino });
}
