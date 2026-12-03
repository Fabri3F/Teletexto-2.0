// Metadatos_de_Página (tarea 7.4, bloque 5). Requisitos 9.1, 9.3 y 18.4.
//
// Componente presentacional: sin estado, sin hooks y sin DOM. Los tres textos (Fuente_Oficial, fecha de publicación y fecha de última actualización) y su
// "No disponible" por campo vienen de `filasDeMetadatos` (metadatos.ts). Aquí solo se pintan, en ese orden.
//
// Estructura: una región con nombre accesible (el último de los tres bloques que anuncia un lector de pantalla, Requisito 18.4) con una lista de definiciones.
// El `aria-label` va en la región y no en la lista, porque la lista de definiciones no tiene un rol con nombre en todos los lectores de pantalla.
import { Fragment, type VNode } from 'preact';
import { filasDeMetadatos } from '../metadatos.ts';
import { TEXTOS } from '../textos.ts';

export interface PropsDeMetadatosDePagina {
  /** El objeto `metadatos` de la página, tal como llegó (sin validar). */
  readonly metadatos: unknown;
}

export function MetadatosDePagina({ metadatos }: PropsDeMetadatosDePagina): VNode {
  return (
    <section aria-label={TEXTOS.pagina.metadatos}>
      <dl class="metadatos">
        {filasDeMetadatos(metadatos).map((fila) => (
          <Fragment key={fila.clave}>
            <dt class="metadatos__etiqueta">{fila.etiqueta}</dt>
            <dd class="metadatos__valor">{fila.valor}</dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}
