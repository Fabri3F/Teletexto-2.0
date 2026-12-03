// UTILIDAD EXCLUSIVA DE PRUEBAS (tarea 7.4, bloque 5). Ningún módulo de la aplicación la importa y no entra en el bundle.
//
// Las pruebas corren en Node, sin DOM, y no se agregan dependencias para simularlo. Los componentes del shell son funciones sin estado y sin hooks: reciben
// props y devuelven un VNode. Esta utilidad los "expande" a un árbol simple de elementos y textos, llamando a los componentes de función con sus props, para
// que las pruebas comprueben estructura, orden, clases, atributos ARIA y manejadores. No renderiza nada ni toca el DOM.
//
// Qué NO comprueba: el árbol de accesibilidad real, el foco, el diseño ni el anillo de foco. Eso es del bloque 7 (Playwright).
import type { Page } from '@teletexto/modelo';
import { Fragment, type ComponentChildren, type VNode } from 'preact';
import { readFileSync } from 'node:fs';

export interface NodoDeTexto {
  readonly tipo: 'texto';
  readonly texto: string;
}

export interface NodoDeElemento {
  readonly tipo: 'elemento';
  readonly etiqueta: string;
  readonly clave: unknown;
  /** Las props del elemento, sin `children`. */
  readonly props: Readonly<Record<string, unknown>>;
  readonly hijos: readonly Nodo[];
}

export type Nodo = NodoDeTexto | NodoDeElemento;

const esVNode = (valor: unknown): valor is VNode => typeof valor === 'object' && valor !== null && 'type' in valor && 'props' in valor;

/**
 * Expande hijos de Preact a nodos. Los componentes de función se llaman con sus props (no hay hooks, así que no hace falta un renderizador). `null`, `undefined`
 * y booleanos no producen nada, como en Preact. Un objeto que no es un VNode tampoco produce nada.
 */
export function aNodos(hijos: ComponentChildren): Nodo[] {
  if (hijos === null || hijos === undefined || typeof hijos === 'boolean') return [];
  if (Array.isArray(hijos)) return hijos.flatMap((hijo: ComponentChildren) => aNodos(hijo));
  if (typeof hijos === 'string' || typeof hijos === 'number' || typeof hijos === 'bigint') return [{ tipo: 'texto', texto: String(hijos) }];
  if (!esVNode(hijos)) return [];
  const { type, props } = hijos;
  if (type === Fragment) return aNodos((props as { children?: ComponentChildren }).children);
  if (typeof type === 'function') return aNodos((type as (props: unknown) => ComponentChildren)(props));
  const { children, ...resto } = props as { children?: ComponentChildren } & Record<string, unknown>;
  return [{ tipo: 'elemento', etiqueta: String(type), clave: hijos.key, props: resto, hijos: aNodos(children) }];
}

/** Todos los elementos del árbol, en orden de documento (el padre antes que sus hijos). */
export function elementos(nodos: readonly Nodo[]): NodoDeElemento[] {
  const salida: NodoDeElemento[] = [];
  for (const nodo of nodos) {
    if (nodo.tipo !== 'elemento') continue;
    salida.push(nodo, ...elementos(nodo.hijos));
  }
  return salida;
}

/** Todos los textos del árbol, en orden de documento. */
export function textos(nodos: readonly Nodo[]): string[] {
  return nodos.flatMap((nodo) => (nodo.tipo === 'texto' ? [nodo.texto] : textos(nodo.hijos)));
}

/** El texto de un nodo o de varios, concatenado en orden de documento. */
export function textoDe(nodos: Nodo | readonly Nodo[]): string {
  return textos(Array.isArray(nodos) ? (nodos as readonly Nodo[]) : [nodos as Nodo]).join('');
}

/** Las clases CSS de un elemento, separadas. Las props `class` y `className` cuentan. */
export function clasesDe(elemento: NodoDeElemento): string[] {
  const valores = [elemento.props['class'], elemento.props['className']].filter((valor): valor is string => typeof valor === 'string');
  return valores.flatMap((valor) => valor.split(/\s+/).filter((clase) => clase !== ''));
}

/** Todas las clases CSS que usa el árbol, sin repetir. */
export function clasesUsadas(nodos: readonly Nodo[]): string[] {
  return [...new Set(elementos(nodos).flatMap(clasesDe))];
}

/** Los elementos que cumplen el predicado, en orden de documento. */
export function buscar(nodos: readonly Nodo[], predicado: (elemento: NodoDeElemento) => boolean): NodoDeElemento[] {
  return elementos(nodos).filter(predicado);
}

/** El único elemento que cumple el predicado. Falla si hay cero o más de uno. */
export function buscarUno(nodos: readonly Nodo[], predicado: (elemento: NodoDeElemento) => boolean): NodoDeElemento {
  const encontrados = buscar(nodos, predicado);
  if (encontrados.length !== 1) throw new Error(`Se esperaba un elemento y hay ${encontrados.length}`);
  return encontrados[0] as NodoDeElemento;
}

export const conClase =
  (clase: string) =>
  (elemento: NodoDeElemento): boolean =>
    clasesDe(elemento).includes(clase);

export const conEtiqueta =
  (etiqueta: string) =>
  (elemento: NodoDeElemento): boolean =>
    elemento.etiqueta === etiqueta;

/** El manejador de un evento de un elemento. Falla si no existe o no es una función. */
export function manejador(elemento: NodoDeElemento, nombre: string): (...argumentos: unknown[]) => unknown {
  const valor = elemento.props[nombre];
  if (typeof valor !== 'function') throw new Error(`El elemento <${elemento.etiqueta}> no tiene la función ${nombre}`);
  return valor as (...argumentos: unknown[]) => unknown;
}

/**
 * La "forma" del árbol sin los textos: etiqueta, clases, y nombres y valores de los atributos que no dependen de datos externos. Dos renderizados con datos
 * distintos (por ejemplo, un título normal y uno hostil) deben tener la misma forma: lo que llega de fuera solo cambia textos, nunca la estructura.
 */
export function forma(nodos: readonly Nodo[]): unknown[] {
  return nodos.map((nodo) =>
    nodo.tipo === 'texto'
      ? '#texto'
      : {
          etiqueta: nodo.etiqueta,
          clave: nodo.clave ?? null,
          clases: clasesDe(nodo),
          atributos: Object.keys(nodo.props).sort(),
          hijos: forma(nodo.hijos),
        },
  );
}

const ETIQUETAS_PROHIBIDAS: ReadonlySet<string> = new Set(['script', 'style', 'link', 'img', 'iframe', 'object', 'embed', 'base', 'form', 'input', 'svg']);
const ATRIBUTOS_PROHIBIDOS: ReadonlySet<string> = new Set(['style', 'dangerouslySetInnerHTML', 'innerHTML', 'outerHTML', 'srcdoc', 'src', 'srcset', 'formaction']);
const MANEJADORES_DE_TECLADO: ReadonlySet<string> = new Set(['onKeyDown', 'onKeyUp', 'onKeyPress', 'onkeydown', 'onkeyup', 'onkeypress']);

/**
 * Lo que un componente del shell nunca debe producir (CSP de `public/_headers`, Requisito 15.6 y decisiones del bloque 5): estilos en línea, HTML crudo,
 * manejadores como texto, manejadores de teclado propios (Enter, Espacio y las flechas son de los controles nativos y de `teclas.ts`), etiquetas de scripts o
 * recursos, y enlaces que no sean `http:` ni `https:`. Devuelve la lista de problemas encontrados (vacía si no hay ninguno).
 */
export function problemasDelArbol(nodos: readonly Nodo[]): string[] {
  const problemas: string[] = [];
  for (const elemento of elementos(nodos)) {
    const nombre = `<${elemento.etiqueta}>`;
    if (ETIQUETAS_PROHIBIDAS.has(elemento.etiqueta)) problemas.push(`${nombre}: etiqueta prohibida`);
    for (const [atributo, valor] of Object.entries(elemento.props)) {
      if (ATRIBUTOS_PROHIBIDOS.has(atributo)) problemas.push(`${nombre}: atributo prohibido ${atributo}`);
      if (MANEJADORES_DE_TECLADO.has(atributo)) problemas.push(`${nombre}: manejador de teclado ${atributo}`);
      if (/^on/i.test(atributo) && typeof valor !== 'function') problemas.push(`${nombre}: ${atributo} no es una función`);
      if (atributo === 'href' && !(typeof valor === 'string' && /^https?:\/\//i.test(valor))) problemas.push(`${nombre}: href que no es http ni https`);
      if (atributo === 'target' && valor !== '_blank') problemas.push(`${nombre}: target inesperado`);
      if (typeof valor === 'string' && /javascript:/i.test(valor)) problemas.push(`${nombre}: ${atributo} contiene javascript:`);
    }
    if (elemento.props['target'] === '_blank' && elemento.props['rel'] !== 'noopener noreferrer') problemas.push(`${nombre}: target _blank sin rel noopener noreferrer`);
  }
  return problemas;
}

/**
 * Una página como la que llega de `loadPage`, para las pruebas. Los campos de `parcial` reemplazan a los de ejemplo, también con valores que no cumplen el tipo
 * (el cliente no valida las páginas): por eso el resultado se declara como `Page` sin comprobarlo.
 */
export function paginaDeEjemplo(parcial: Readonly<Record<string, unknown>> = {}): Page {
  return {
    numero: 101,
    titulo: 'Alertas y emergencias',
    tipo: 'alertas',
    esDatoDePrueba: true,
    umbralHoras: 6,
    metadatos: { fuente: 'VARIAS', publicadoEn: '2026-11-15T14:00:00Z', actualizadoEn: '2026-11-16T13:00:00Z' },
    datos: 'alertas',
    ...parcial,
  } as unknown as Page;
}

/** Las clases que declara la hoja de estilos del cliente (selectores de clase de `styles.css`, sin comentarios), sin repetir. */
export function clasesDeLaHoja(): string[] {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...new Set([...css.matchAll(/\.([a-z][a-z0-9_-]*)/g)].map((m) => m[1] as string))];
}
