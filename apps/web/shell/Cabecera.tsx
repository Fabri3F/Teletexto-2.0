// Cabecera con el Número_de_Página y los controles Inicio y Atrás (tarea 7.4, bloque 5). Requisitos 5.6 a 5.10, 6.5, 6.7 y 18.4.
//
// Componentes presentacionales: sin estado, sin hooks y sin DOM. No leen teclas, no mueven el foco y no cambian de página: avisan con un manejador y el shell
// (bloque 6) decide. Los textos salen de `TEXTOS`. La lógica de los dígitos es la de `entryBuffer` (`display`) y la validez del número, la de `router`.
//
// NÚMERO. Con el búfer vacío se muestra el número de la página actual (Requisito 5.10). Con uno o dos dígitos se muestran los dígitos con marcadores
// (`1 _ _`, Requisito 5.9). Un lector de pantalla recibe un prefijo de texto (`.solo-lectores`) que dice cuál de las dos cosas es, y el párrafo es una región
// `aria-live` cortés y atómica para que anuncie los cambios con ese prefijo. Sin un número de página válido se muestra "No disponible".
//
// ATRÁS. El botón nunca está desactivado: sin página anterior, activarlo no cambia nada (Requisito 5.8) y lo resuelve `aplicarAccion`. Emite la acción de
// BrowserBack: un clic explícito en "Atrás" siempre retrocede y descarta los dígitos pendientes. La variante Backspace, con dígitos a medias, no navega, y eso
// haría que el clic no hiciera nada (decisión G7).
import type { VNode } from 'preact';
import { NO_DISPONIBLE } from '../format/dates.ts';
import { display, type EstadoEntrada } from '../nav/entryBuffer.ts';
import { isValidPageNumber } from '../nav/router.ts';
import type { AccionDeTeclado } from '../teclas.ts';
import { TEXTOS } from '../textos.ts';

/** La acción que produce el botón "Atrás" de la pantalla: la de la tecla BrowserBack (ver la cabecera de este archivo). */
export const ACCION_DE_ATRAS_EN_PANTALLA: Extract<AccionDeTeclado, { tipo: 'atras' }> = Object.freeze({ tipo: 'atras', tecla: 'BrowserBack' });

export interface PropsDeNumeroDePagina {
  /** Número de la página mostrada, o `undefined` si todavía no hay ninguna. */
  readonly numero: number | undefined;
  readonly entrada: EstadoEntrada;
}

export function NumeroDePagina({ numero, entrada }: PropsDeNumeroDePagina): VNode {
  const escrito = display(entrada);
  const enCurso = escrito !== '';
  const prefijo = enCurso ? TEXTOS.navegacion.numeroQueSeIngresa : TEXTOS.pagina.numeroDePagina;
  const valor = enCurso ? escrito : isValidPageNumber(numero) ? String(numero) : NO_DISPONIBLE;
  return (
    <p class="cabecera__numero" aria-live="polite" aria-atomic="true">
      <span class="solo-lectores">{prefijo}</span> {valor}
    </p>
  );
}

export interface PropsDeControlesDeNavegacion {
  readonly onInicio: () => void;
  readonly onAtras: (accion: typeof ACCION_DE_ATRAS_EN_PANTALLA) => void;
}

/** Los botones "Inicio" y "Atrás". Son botones nativos: Enter y Espacio los activan sin código propio. */
export function ControlesDeNavegacion({ onInicio, onAtras }: PropsDeControlesDeNavegacion): VNode {
  return (
    <>
      <button type="button" class="control" onClick={() => onInicio()}>
        {TEXTOS.navegacion.inicio}
      </button>
      <button type="button" class="control" onClick={() => onAtras(ACCION_DE_ATRAS_EN_PANTALLA)}>
        {TEXTOS.navegacion.atras}
      </button>
    </>
  );
}

export interface PropsDeCabecera extends PropsDeNumeroDePagina, PropsDeControlesDeNavegacion {}

export function Cabecera({ numero, entrada, onInicio, onAtras }: PropsDeCabecera): VNode {
  return (
    <header class="cabecera">
      <NumeroDePagina numero={numero} entrada={entrada} />
      <ControlesDeNavegacion onInicio={onInicio} onAtras={onAtras} />
    </header>
  );
}
