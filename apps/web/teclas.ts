// Teclado físico y control remoto (tarea 7.4, bloque 3). Requisitos 5.1, 5.6, 5.7, 5.8, 5.9, 5.10, 6.2, 6.6, 6.7 y 18.2.
//
// Traduce una tecla en una ACCIÓN de navegación (`interpretarTecla`) y aplica esa acción al estado de la entrada de dígitos y al historial, devolviendo el EFECTO que
// debe ejecutar el shell (`aplicarAccion`). Todo es lógica pura: no usa `document`, `window`, `addEventListener`, `preventDefault()`, `focus()`, temporizadores ni el
// reloj (la hora llega como argumento). Escuchar el teclado, mover el foco, cambiar la URL y cargar la página es del shell (bloque 6). Reutiliza, sin repetir su
// lógica: `entryBuffer` (dígitos, cancelación y plazo de 5 s), `history` (página anterior) y `router` (la Portada). Los temporizadores del plazo de 5 s son del shell: aquí
// solo se aplica `tick` con la hora recibida para que unos dígitos vencidos no cuenten como pendientes.
//
// TECLAS (decisión D3). Se lee `KeyboardEvent.key`, nunca `keyCode`.
//   0 a 9 ........... dígito: alimenta el búfer de entrada. Al tercero se pide la página (D4); no hace falta confirmar.
//   Enter ........... confirmar: solo si el foco NO está en un control interactivo. En un botón o un enlace, Enter es su activación y no se intercepta.
//   Escape .......... cancelar la entrada en curso.
//   Home ............ Inicio: lleva a la Portada (100).
//   Backspace y BrowserBack ... Atrás: vuelve a la página anterior de la sesión. Con dígitos a medias se comportan distinto (regla definitiva, abajo).
//   Flechas ......... mover el foco entre controles (`foco.ts`). Solo se interceptan si hay un destino (D12).
// No hay una tecla para borrar un dígito suelto: `entryBuffer` no tiene esa operación y no se inventa.
//
// QUÉ NO SE INTERCEPTA (Requisitos 18.2 y 6.2: el teclado no debe estorbar).
//   - Con una tecla modificadora (Ctrl, Alt, Meta o Shift): son atajos del navegador y del sistema, como Alt+Flecha izquierda.
//   - Si otro manejador ya atendió el evento (`defaultPrevented`) o hay una composición de texto en curso (`isComposing`).
//   - Si el foco está en un control de entrada de datos (clase `entrada`): ahí el teclado escribe o cambia un valor.
//   - Enter con el foco en un control interactivo (clase `interactivo`).
//   - Si la tecla se mantiene pulsada (`repeat`), salvo las flechas: un Backspace mantenido no debe retroceder varias páginas ni un dígito mantenido formar un número.
//
// INTERPRETACIONES QUE LOS REQUISITOS NO FIJAN (están aisladas y probadas, cada una en una sola línea de `aplicarAccion`):
//   - Atrás, regla definitiva (aprobada) con dígitos a medias:
//       Backspace ..... no navega: ni se borra un dígito ni se retrocede. La tecla se atiende (se impide su efecto) y el búfer queda como está. Así una pulsación
//                       de Backspace pensada para corregir un dígito nunca cambia de página por accidente.
//       BrowserBack ... retrocede igual: descarta primero la entrada pendiente, entera, y navega a la página anterior. Es la tecla Atrás del mando, que no sirve
//                       para corregir un dígito. Si no hay página anterior, descarta la entrada y no navega (Requisito 5.8).
//     Sin dígitos pendientes las dos teclas hacen lo mismo.
//   - Inicio descarta los dígitos a medias: se va a otra página y no deben quedar a la vista.
//   - Confirmar no produce ningún efecto. Con D4 el tercer dígito ya pidió la página, así que no queda nada pendiente de confirmar; con uno o dos dígitos no hay un número.
import type { ClaseDeElemento, Direccion } from './foco.ts';
import { cancel, push, tick, type EstadoEntrada } from './nav/entryBuffer.ts';
import { actual, back, type Historial } from './nav/history.ts';
import { NUMERO_PORTADA } from './nav/router.ts';

// ------------------------------------------------------------------------------------------------
// Interpretar una tecla
// ------------------------------------------------------------------------------------------------

/** Lo que se usa de un `KeyboardEvent`. Un `KeyboardEvent` real lo cumple. */
export interface EventoDeTecla {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly defaultPrevented?: boolean;
}

export type AccionDeTeclado =
  | { readonly tipo: 'digito'; readonly digito: string }
  | { readonly tipo: 'confirmar' }
  | { readonly tipo: 'cancelar' }
  | { readonly tipo: 'inicio' }
  // `tecla` dice cuál de las dos teclas de Atrás la produjo: con dígitos pendientes se comportan distinto (ver `aplicarAccion`).
  | { readonly tipo: 'atras'; readonly tecla: TeclaDeAtras }
  | { readonly tipo: 'mover'; readonly direccion: Direccion };

/** Las dos teclas de Atrás: Backspace del teclado y BrowserBack del control remoto. */
export type TeclaDeAtras = 'Backspace' | 'BrowserBack';

const FLECHAS: Readonly<Record<string, Direccion>> = Object.freeze({
  ArrowUp: 'arriba',
  ArrowDown: 'abajo',
  ArrowLeft: 'izquierda',
  ArrowRight: 'derecha',
});
const esDigito = (tecla: string): boolean => /^[0-9]$/.test(tecla);

/**
 * La acción que corresponde a una tecla, o `undefined` si la aplicación no debe interceptarla (tecla no reconocida, con modificadores, ya atendida, repetida, o
 * con el foco en un control donde el teclado tiene su propio uso). `objetivo` es la clase del elemento que tiene el foco (`claseDeElemento` de `foco.ts`; `otro`
 * si ninguno). Nunca lanza errores y no modifica el evento.
 */
export function interpretarTecla(evento: EventoDeTecla, objetivo: ClaseDeElemento): AccionDeTeclado | undefined {
  if (typeof evento !== 'object' || evento === null || typeof evento.key !== 'string') return undefined;
  if (evento.ctrlKey === true || evento.altKey === true || evento.metaKey === true || evento.shiftKey === true) return undefined;
  if (evento.defaultPrevented === true || evento.isComposing === true) return undefined;
  if (objetivo === 'entrada') return undefined;
  const { key } = evento;
  const flecha = Object.hasOwn(FLECHAS, key) ? FLECHAS[key] : undefined;
  if (flecha !== undefined) return { tipo: 'mover', direccion: flecha };
  // Todo lo demás se atiende una vez por pulsación, no por cada repetición del teclado.
  if (evento.repeat === true) return undefined;
  if (esDigito(key)) return { tipo: 'digito', digito: key };
  switch (key) {
    case 'Enter':
      return objetivo === 'interactivo' ? undefined : { tipo: 'confirmar' };
    case 'Escape':
      return { tipo: 'cancelar' };
    case 'Home':
      return { tipo: 'inicio' };
    case 'Backspace':
      return { tipo: 'atras', tecla: 'Backspace' };
    case 'BrowserBack':
      return { tipo: 'atras', tecla: 'BrowserBack' };
    default:
      return undefined;
  }
}

// ------------------------------------------------------------------------------------------------
// Aplicar una acción
// ------------------------------------------------------------------------------------------------

/** Lo que `aplicarAccion` lee. El historial solo se lee: quien navega lo actualiza al mostrar la página (`visit` o `back`). */
export interface EstadoDeTeclado {
  readonly entrada: EstadoEntrada;
  readonly historial: Historial;
}

/** Por qué se pide una página. */
export type MotivoDeNavegacion = 'digitos' | 'inicio' | 'atras';

/**
 * Lo que debe hacer el shell. `navegar` pide la página `numero` (resolverla contra el manifiesto, cargarla y registrar la visita es del shell; un número que no existe
 * se muestra como "Página no encontrada"). `mover_foco` pide mover el foco con `moverFoco` de `foco.ts`.
 */
export type EfectoDeNavegacion =
  | { readonly tipo: 'ninguno' }
  // `numero` es el que formaron los dígitos (con ceros iniciales puede ser menor que 100: `012` es 12) o una página del historial. Decidir si existe es del router.
  | { readonly tipo: 'navegar'; readonly numero: number; readonly motivo: MotivoDeNavegacion }
  | { readonly tipo: 'mover_foco'; readonly direccion: Direccion };

export interface ResultadoDeTecla {
  /** La entrada de dígitos que queda (con el plazo de 5 s ya aplicado). */
  readonly entrada: EstadoEntrada;
  readonly efecto: EfectoDeNavegacion;
  /**
   * Verdadero si el shell debe llamar a `preventDefault()` en el evento: la tecla se atendió y su efecto normal sobraría. Es falso para `mover_foco`: la flecha solo
   * se intercepta si `moverFoco` devuelve `movido: true` (D12); y para los dígitos y Enter, que no tienen un efecto normal que impedir.
   */
  readonly impedirPorDefecto: boolean;
}

const NINGUNO: EfectoDeNavegacion = Object.freeze({ tipo: 'ninguno' });
const resultado = (entrada: EstadoEntrada, efecto: EfectoDeNavegacion, impedirPorDefecto: boolean): ResultadoDeTecla => Object.freeze({ entrada, efecto, impedirPorDefecto });
const navegar = (numero: number, motivo: MotivoDeNavegacion): EfectoDeNavegacion => Object.freeze({ tipo: 'navegar', numero, motivo });

/**
 * Aplica una acción de teclado. `ahora` es la hora en milisegundos (el reloj del shell). Primero se aplica el plazo de 5 s de la entrada (`tick`): unos dígitos
 * vencidos no cuentan como pendientes. No modifica `estado`: devuelve la entrada nueva y el efecto.
 */
export function aplicarAccion(accion: AccionDeTeclado, estado: EstadoDeTeclado, ahora: number): ResultadoDeTecla {
  const entrada = tick(estado.entrada, ahora);
  const hayDigitosPendientes = entrada.digitos !== '';
  switch (accion.tipo) {
    case 'digito': {
      const { estado: nueva, solicitud } = push(entrada, accion.digito, ahora);
      return resultado(nueva, solicitud === undefined ? NINGUNO : navegar(solicitud, 'digitos'), false);
    }
    case 'cancelar':
      // Con dígitos pendientes se descartan y se atiende la tecla; sin ellos, Escape no es nuestro y el navegador lo procesa (por ejemplo, salir de pantalla completa).
      return hayDigitosPendientes ? resultado(cancel(entrada), NINGUNO, true) : resultado(entrada, NINGUNO, false);
    case 'inicio':
      return resultado(hayDigitosPendientes ? cancel(entrada) : entrada, navegar(NUMERO_PORTADA, 'inicio'), true);
    case 'atras': {
      // Backspace con dígitos pendientes: ni retrocede ni borra un dígito; se atiende la tecla para que el navegador tampoco navegue.
      if (hayDigitosPendientes && accion.tecla === 'Backspace') return resultado(entrada, NINGUNO, true);
      // BrowserBack (la tecla Atrás del mando) retrocede aunque haya dígitos pendientes: primero se descarta la entrada, entera, nunca un dígito suelto.
      const sinPendientes = hayDigitosPendientes ? cancel(entrada) : entrada;
      const anterior = back(estado.historial);
      // `back` devuelve el mismo historial si no hay una página anterior (Requisito 5.8): se queda donde está.
      const numero = anterior === estado.historial ? undefined : actual(anterior);
      return resultado(sinPendientes, numero === undefined ? NINGUNO : navegar(numero, 'atras'), true);
    }
    case 'confirmar':
      return resultado(entrada, NINGUNO, false);
    case 'mover':
      return resultado(entrada, Object.freeze({ tipo: 'mover_foco', direccion: accion.direccion }), false);
  }
}

/** Una tecla ya procesada: la acción y su resultado. */
export type TeclaProcesada = ResultadoDeTecla & { readonly accion: AccionDeTeclado };

/** Interpreta una tecla y, si la aplicación la atiende, aplica su acción. `undefined` si no debe interceptarse. */
export function procesarTecla(evento: EventoDeTecla, objetivo: ClaseDeElemento, estado: EstadoDeTeclado, ahora: number): TeclaProcesada | undefined {
  const accion = interpretarTecla(evento, objetivo);
  return accion === undefined ? undefined : Object.freeze({ accion, ...aplicarAccion(accion, estado, ahora) });
}
