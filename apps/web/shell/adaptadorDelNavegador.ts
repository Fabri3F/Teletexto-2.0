// Adaptador del navegador: historial, título, scroll, foco programático y pantalla de carga (tarea 7.4, bloque 6). Requisitos 1.10, 5.7, 5.8, 5.11, 5.12 y 6.7.
//
// Es el borde con `window.history`, `location`, `document.title` y los elementos `#contenido` y `#pantalla-de-carga`. No decide nada: el reductor (`estadoShell.ts`) pide los
// efectos y el controlador los pasa aquí. El navegador entra por interfaces mínimas (`VentanaLike`, `DocumentoDelNavegador`) que `window` y `document` cumplen y que las
// pruebas simulan, sin agregar dependencias.
//
// HISTORIAL (decisión H11). El historial del navegador es la fuente para Atrás y Adelante, y cada entrada guarda en `history.state` la pila de la sesión
// (`{ paginas: [...] }`). Al volver o avanzar (`popstate`) el reductor restaura esa pila. Este adaptador NO llama a `pushState` ni a `replaceState` por su cuenta: solo
// cuando el reductor lo pide después de mostrar una página. Por eso un `popstate` no puede producir un `pushState`: el efecto `historia` del reductor no se emite en esa
// ruta (modo `ninguno`).
import type { PageNumber } from '@teletexto/modelo';
import { ID_DEL_CONTENIDO } from './Armazon.tsx';

/** `window.history`, lo que se usa. */
export interface HistoriaLike {
  readonly state: unknown;
  scrollRestoration?: 'auto' | 'manual';
  pushState(estado: unknown, titulo: string, url: string): void;
  replaceState(estado: unknown, titulo: string, url: string): void;
  back(): void;
}

/** `window`, lo que se usa. */
export interface VentanaLike {
  readonly history: HistoriaLike;
  readonly location: { readonly pathname: string };
  addEventListener(tipo: 'popstate', manejador: () => void): void;
  removeEventListener(tipo: 'popstate', manejador: () => void): void;
  scrollTo(x: number, y: number): void;
}

/** Un elemento del documento que se puede enfocar y marcar con una clase. */
export interface ElementoDeLaPantalla {
  focus(opciones?: { preventScroll?: boolean }): void;
  readonly classList: { add(clase: string): void };
}

/** `document`, lo que se usa. */
export interface DocumentoDelNavegador {
  title: string;
  getElementById(id: string): ElementoDeLaPantalla | null;
}

/** Dónde está la aplicación en el navegador: la ruta y la pila guardada en la entrada actual del historial (sin validar). */
export interface UbicacionActual {
  readonly pathname: string;
  readonly paginas: unknown;
}

/** Lo que el controlador necesita del navegador. */
export interface PuertoDelNavegador {
  /** Se llama una vez antes de arrancar: el historial no restaura el scroll por su cuenta, porque cada página nueva empieza arriba. */
  preparar(): void;
  leerUbicacion(): UbicacionActual;
  /** Añade o reemplaza la entrada actual del historial con la URL canónica y la pila de la sesión. */
  historia(modo: 'push' | 'replace', url: string, paginas: readonly PageNumber[]): void;
  historiaAtras(): void;
  /** Escucha `popstate`. Devuelve la función que deja de escuchar. */
  alCambiarLaHistoria(manejador: (ubicacion: UbicacionActual) => void): () => void;
  titulo(texto: string): void;
  scrollAlInicio(): void;
  enfocarContenido(): void;
  ocultarPantallaDeCarga(): void;
}

/** Identificador de la pantalla de carga de `index.html`. */
export const ID_DE_LA_PANTALLA_DE_CARGA = 'pantalla-de-carga';
/** Clase que oculta de inmediato la pantalla de carga (`splash.css`). */
export const CLASE_DE_PANTALLA_LISTA = 'listo';

/** La pila guardada en `history.state`: un objeto con `paginas`. Cualquier otra cosa es `undefined` (el reductor la valida). */
function paginasGuardadas(estado: unknown): unknown {
  if (typeof estado !== 'object' || estado === null || !Object.hasOwn(estado, 'paginas')) return undefined;
  return (estado as { paginas?: unknown }).paginas;
}

export function crearPuertoDelNavegador(ventana: VentanaLike, documento: DocumentoDelNavegador): PuertoDelNavegador {
  const leerUbicacion = (): UbicacionActual => ({ pathname: ventana.location.pathname, paginas: paginasGuardadas(ventana.history.state) });
  return {
    preparar() {
      ventana.history.scrollRestoration = 'manual';
    },
    leerUbicacion,
    historia(modo, url, paginas) {
      const estado = { paginas: [...paginas] };
      if (modo === 'push') ventana.history.pushState(estado, '', url);
      else ventana.history.replaceState(estado, '', url);
    },
    historiaAtras() {
      ventana.history.back();
    },
    alCambiarLaHistoria(manejador) {
      const alCambiar = (): void => manejador(leerUbicacion());
      ventana.addEventListener('popstate', alCambiar);
      return () => ventana.removeEventListener('popstate', alCambiar);
    },
    titulo(texto) {
      documento.title = texto;
    },
    scrollAlInicio() {
      ventana.scrollTo(0, 0);
    },
    enfocarContenido() {
      // Sin desplazamiento propio: el scroll al inicio es un efecto aparte y va antes.
      documento.getElementById(ID_DEL_CONTENIDO)?.focus({ preventScroll: true });
    },
    ocultarPantallaDeCarga() {
      documento.getElementById(ID_DE_LA_PANTALLA_DE_CARGA)?.classList.add(CLASE_DE_PANTALLA_LISTA);
    },
  };
}
