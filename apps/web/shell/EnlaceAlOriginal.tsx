// Enlace al documento oficial original (tarea 7.4, bloque 5). Requisitos 9.4 y 9.5.
//
// Componente presentacional: sin estado, sin hooks y sin DOM. Qué se muestra lo decide `enlaceOriginal` (enlaceOriginal.ts): una URL válida (enlace), una
// referencia textual o "No disponible". Aquí no se valida nada: el `href`, el `target` y el `rel` son exactamente los que devuelve esa función, nunca el texto
// original del aviso. Así un `javascript:`, un `data:` o una URL con credenciales no llegan nunca al atributo.
//
// El texto de la referencia es externo: se pinta como texto de Preact, que lo escapa. No se usa HTML crudo.
import type { VNode } from 'preact';
import { enlaceOriginal } from '../enlaceOriginal.ts';
import { TEXTOS } from '../textos.ts';

export interface PropsDeEnlaceAlOriginal {
  /** El Aviso_Oficial, tal como llegó (sin validar). */
  readonly aviso: unknown;
}

export function EnlaceAlOriginal({ aviso }: PropsDeEnlaceAlOriginal): VNode {
  const original = enlaceOriginal(aviso);
  if (original.tipo === 'enlace') {
    return (
      <a class="enlace-original" href={original.href} target={original.target} rel={original.rel}>
        {TEXTOS.pagina.verDocumentoOriginal} <span class="solo-lectores">{TEXTOS.pagina.seAbreEnPestanaNueva}</span>
      </a>
    );
  }
  return <p>{original.texto}</p>;
}
