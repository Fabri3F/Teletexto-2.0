// Teclado numérico en pantalla (tarea 7.4, bloque 5). Requisitos 5.1, 6.2, 6.4 y 18.2.
//
// Componente presentacional: sin estado, sin hooks y sin DOM. Diez botones nativos, del 0 al 9, que avisan con `onDigito`. El shell (bloque 6) pasa el dígito a
// `aplicarAccion`, igual que una tecla del teclado físico: aquí no hay lógica de entrada ni de navegación.
//
// ORDEN. 1 a 9 y después 0, como un teléfono. La hoja de estilos coloca el 0 solo, en la columna central (`tecla--cero`), y el orden del documento (que es el
// del Tabulador y el de lectura) coincide con el visual. No hay botón de cancelar ni de confirmar: los requisitos no lo piden (el 5.10 admite los 5 s sin dígito).
// Es un grupo con nombre accesible (`role="group"`) y no un `fieldset`.
import type { VNode } from 'preact';
import { TEXTOS } from '../textos.ts';

/** Los dígitos del teclado, en el orden del documento. */
export const DIGITOS_DEL_TECLADO: readonly string[] = Object.freeze(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']);

export interface PropsDeTecladoNumerico {
  /** Se llama con un único argumento: el dígito (`'0'` a `'9'`) del botón pulsado. */
  readonly onDigito: (digito: string) => void;
}

export function TecladoNumerico({ onDigito }: PropsDeTecladoNumerico): VNode {
  return (
    <div class="teclado" role="group" aria-label={TEXTOS.navegacion.tecladoNumerico}>
      {DIGITOS_DEL_TECLADO.map((digito) => (
        <button key={digito} type="button" class={digito === '0' ? 'tecla tecla--cero' : 'tecla'} onClick={() => onDigito(digito)}>
          {digito}
        </button>
      ))}
    </div>
  );
}
