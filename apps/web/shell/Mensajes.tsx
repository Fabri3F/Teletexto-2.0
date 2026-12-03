// Mensajes de estado del shell (tarea 7.4, bloque 5). Requisitos 5.4, 5.5, 5.13, 6.8 y 14.9.
//
// Componentes presentacionales: sin estado, sin hooks y sin DOM. Se pintan APARTE de la página, entre la cabecera y el contenido: nunca reemplazan ni
// destruyen la página mostrada antes (Requisitos 5.4 y 5.5). Cuándo aparece cada uno, y los 3 s del Requisito 5.5, es del shell (bloque 6).
//
// Los textos salen de `TEXTOS`. El título es un párrafo, no un encabezado, para no alterar el esquema de encabezados de la página (el único `<h1>` es el título
// de la página). El texto lleva el `role` (`alert` en los errores, `status` en la carga). Los botones quedan FUERA del elemento con rol, dentro del mensaje:
// una región `alert` no debe pedir interacción.
//
// Los errores se distinguen por el borde (`mensaje--error`), nunca por un texto de color.
import type { ComponentChildren, VNode } from 'preact';
import { TEXTOS } from '../textos.ts';

export interface PropsDeMensajeDeEstado {
  readonly variante: 'informacion' | 'error';
  /** `alert` para los errores y `status` para los avisos de progreso. */
  readonly rol: 'alert' | 'status';
  readonly titulo: string;
  readonly detalle?: string;
  /** Botones del mensaje, ya construidos. Van fuera del elemento con rol. */
  readonly acciones?: ComponentChildren;
}

export function MensajeDeEstado({ variante, rol, titulo, detalle, acciones }: PropsDeMensajeDeEstado): VNode {
  return (
    <div class={variante === 'error' ? 'mensaje mensaje--error' : 'mensaje'}>
      <div role={rol}>
        <p class="mensaje__titulo">{titulo}</p>
        {detalle !== undefined ? <p>{detalle}</p> : null}
      </div>
      {acciones !== undefined ? <div class="mensaje__acciones">{acciones}</div> : null}
    </div>
  );
}

export interface PropsDeMensajeDePaginaNoEncontrada {
  /** Lleva a la Portada. Es el mismo manejador que el botón "Inicio". Se llama sin argumentos. */
  readonly onInicio: () => void;
}

/** "Página no encontrada" con la opción de volver a la Portada (Requisitos 5.4, 5.13 y 6.8). */
export function MensajeDePaginaNoEncontrada({ onInicio }: PropsDeMensajeDePaginaNoEncontrada): VNode {
  return (
    <MensajeDeEstado
      variante="error"
      rol="alert"
      titulo={TEXTOS.mensajes.paginaNoEncontrada}
      detalle={TEXTOS.mensajes.paginaNoExiste}
      acciones={
        <button type="button" class="control" onClick={() => onInicio()}>
          {TEXTOS.mensajes.volverAPortada}
        </button>
      }
    />
  );
}

export interface PropsDeMensajeDeErrorDeCarga {
  /** Pide la página otra vez. Se llama sin argumentos. */
  readonly onReintentar: () => void;
}

/** El fallo de carga con la opción de reintentar (Requisitos 5.5 y 14.9). */
export function MensajeDeErrorDeCarga({ onReintentar }: PropsDeMensajeDeErrorDeCarga): VNode {
  return (
    <MensajeDeEstado
      variante="error"
      rol="alert"
      titulo={TEXTOS.mensajes.noSePudoCargar}
      detalle={TEXTOS.mensajes.sinConexionNiContenido}
      acciones={
        <button type="button" class="control" onClick={() => onReintentar()}>
          {TEXTOS.mensajes.reintentar}
        </button>
      }
    />
  );
}

/** "Cargando la página" mientras se pide una página. */
export function MensajeDeCarga(): VNode {
  return <MensajeDeEstado variante="informacion" rol="status" titulo={TEXTOS.mensajes.cargando} />;
}

/**
 * Texto del aviso de demora (decisión H4 del bloque 6). Está aquí y no en `TEXTOS` porque el bloque 6 solo autoriza modificar este archivo y `Armazon.tsx`;
 * moverlo al catálogo (`textos.ts`) queda a tu criterio. Es una oración de 8 palabras (Requisito 18.7); `Mensajes.test.tsx` lo comprueba.
 */
export const TEXTO_DE_CARGA_DEMORADA = 'La carga está tardando más de lo esperado.';

export interface PropsDeMensajeDeDemora {
  /** Pide la página otra vez (cancela la carga en curso y empieza una nueva). Se llama sin argumentos. */
  readonly onReintentar: () => void;
}

/**
 * Aviso de que la carga sigue en curso pero pasó el plazo del Requisito 5.5 (3 s), con la opción de reintentar. Es SOLO presentación: no dice que la carga falló,
 * porque `loadPage` sigue con sus reintentos y su respaldo a la Caché_Local, y si termina bien este aviso desaparece. Es un aviso de progreso (`status`), no un error.
 */
export function MensajeDeDemora({ onReintentar }: PropsDeMensajeDeDemora): VNode {
  return (
    <MensajeDeEstado
      variante="informacion"
      rol="status"
      titulo={TEXTO_DE_CARGA_DEMORADA}
      acciones={
        <button type="button" class="control" onClick={() => onReintentar()}>
          {TEXTOS.mensajes.reintentar}
        </button>
      }
    />
  );
}

/**
 * Lo que la pantalla avisa sobre la navegación en curso. Lo produce el shell (bloque 6).
 *  - `cargando`: se pidió una página y todavía no pasaron 3 s.
 *  - `demora`: pasaron 3 s y la carga SIGUE en curso (aviso de presentación, Requisito 5.5).
 *  - `error_de_carga`: `loadPage` terminó sin contenido (error definitivo, Requisito 14.9).
 *  - `no_encontrada`: el número no corresponde a ninguna página.
 */
export type AvisoDeNavegacion =
  | { readonly tipo: 'cargando' }
  | { readonly tipo: 'demora' }
  | { readonly tipo: 'no_encontrada' }
  | { readonly tipo: 'error_de_carga' };

export interface PropsDeMensajeDeNavegacion extends PropsDeMensajeDePaginaNoEncontrada, PropsDeMensajeDeErrorDeCarga {
  readonly aviso: AvisoDeNavegacion;
}

/** El mensaje que corresponde a un aviso de navegación. */
export function MensajeDeNavegacion({ aviso, onInicio, onReintentar }: PropsDeMensajeDeNavegacion): VNode {
  switch (aviso.tipo) {
    case 'cargando':
      return <MensajeDeCarga />;
    case 'demora':
      return <MensajeDeDemora onReintentar={onReintentar} />;
    case 'no_encontrada':
      return <MensajeDePaginaNoEncontrada onInicio={onInicio} />;
    case 'error_de_carga':
      return <MensajeDeErrorDeCarga onReintentar={onReintentar} />;
  }
}
