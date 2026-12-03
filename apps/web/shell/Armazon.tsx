// Armazón de la aplicación (tarea 7.4, bloque 5). Requisitos 5.1, 5.4, 5.5, 6.5, 9.1, 10.1, 10.4, 18.2 y 18.4.
//
// Componente presentacional: sin estado, sin hooks y sin DOM. Solo ordena las piezas. No decide qué página se muestra, no escucha teclas, no mueve el foco, no
// pide páginas ni coordina reintentos: todo eso es del shell del bloque 6, que le pasa datos y manejadores.
//
// ORDEN DEL DOCUMENTO (es el de lectura y el del Tabulador; no se usa `order` en CSS):
//   1. Etiqueta_de_Prueba, solo si hay página y no es oficial (Requisito 10.1: antes de cualquier otro contenido).
//   2. Cabecera: Número_de_Página, Inicio y Atrás.
//   3. Mensaje de navegación (cargando, no encontrada o error), si lo hay. Va aparte de la página.
//   4. `<main id="contenido" tabindex="-1">`: título, metadatos y contenido de la página. El `tabindex="-1"` es para que el shell le lleve el foco desde código
//      (no es una parada del Tabulador, y `esEnfocable` de `foco.ts` lo excluye de las flechas).
//   5. Teclado numérico.
//
// La página anterior NO se destruye al mostrar un mensaje: `pagina` sigue siendo la última mostrada y su contenido se pinta igual (Requisitos 5.4 y 5.5).
// Los cinco hijos de la pantalla mantienen siempre su posición (un `null` ocupa el lugar de los que faltan): así Preact conserva la cabecera, el teclado y el foco
// que tengan cuando cambia la página, aparece un mensaje o se quita la etiqueta.
import type { Page } from '@teletexto/modelo';
import type { ComponentChildren, VNode } from 'preact';
import type { EstadoEntrada } from '../nav/entryBuffer.ts';
import { Cabecera, type PropsDeControlesDeNavegacion } from './Cabecera.tsx';
import { EtiquetaDePrueba } from './EtiquetaDePrueba.tsx';
import { MensajeDeNavegacion, type AvisoDeNavegacion } from './Mensajes.tsx';
import { PaginaDeTeletexto } from './PaginaDeTeletexto.tsx';
import { TecladoNumerico } from './TecladoNumerico.tsx';

/** Identificador del contenido principal: el destino del foco que lleva el shell después de navegar. */
export const ID_DEL_CONTENIDO = 'contenido';

export interface PropsDeArmazon extends PropsDeControlesDeNavegacion {
  /** La última página mostrada. `undefined` si todavía no hay ninguna. */
  readonly pagina: Page | undefined;
  readonly entrada: EstadoEntrada;
  readonly aviso?: AvisoDeNavegacion;
  readonly onDigito: (digito: string) => void;
  readonly onReintentar: () => void;
  /** Contenido propio de la página mostrada. Sin página no se pinta. */
  readonly children?: ComponentChildren;
}

export function Armazon({ pagina, entrada, aviso, onDigito, onInicio, onAtras, onReintentar, children }: PropsDeArmazon): VNode {
  return (
    <div class="pantalla">
      {pagina !== undefined ? <EtiquetaDePrueba registro={pagina} /> : null}
      <Cabecera numero={pagina?.numero} entrada={entrada} onInicio={onInicio} onAtras={onAtras} />
      {aviso !== undefined ? <MensajeDeNavegacion aviso={aviso} onInicio={onInicio} onReintentar={onReintentar} /> : null}
      <main id={ID_DEL_CONTENIDO} tabIndex={-1}>
        {pagina !== undefined ? <PaginaDeTeletexto pagina={pagina}>{children}</PaginaDeTeletexto> : null}
      </main>
      <TecladoNumerico onDigito={onDigito} />
    </div>
  );
}
