// Título, metadatos y contenido de una página (tarea 7.4, bloque 5). Requisitos 9.1, 9.3 y 18.4.
//
// Componente presentacional: sin estado, sin hooks y sin DOM. Orden del documento: título (el único `<h1>`), metadatos y el contenido propio de cada página
// (`children`, que aportan las tareas 7.5, 7.6, etc.). El Número_de_Página va antes, en la cabecera del shell (Requisito 18.4).
//
// El título llega sin validar: si falta, está vacío o no es un texto, se muestra "No disponible" (`tituloVisible`). Los textos externos se pintan como texto de
// Preact, que los escapa; no se usa `escapeText` aquí ni HTML crudo.
import type { Page } from '@teletexto/modelo';
import type { ComponentChildren, VNode } from 'preact';
import { tituloVisible } from '../tituloDePagina.ts';
import { MetadatosDePagina } from './MetadatosDePagina.tsx';

export interface PropsDePaginaDeTeletexto {
  readonly pagina: Page;
  /** Contenido propio de la página, después de los metadatos. */
  readonly children?: ComponentChildren;
}

export function PaginaDeTeletexto({ pagina, children }: PropsDePaginaDeTeletexto): VNode {
  return (
    <>
      <h1 class="titulo">{tituloVisible(pagina.titulo)}</h1>
      <MetadatosDePagina metadatos={pagina.metadatos} />
      {children}
    </>
  );
}
