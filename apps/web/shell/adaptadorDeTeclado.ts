// Adaptador del teclado y del foco del DOM (tarea 7.4, bloque 6). Requisitos 5.1, 6.2, 6.6, 6.7 y 18.2.
//
// Es el borde con el navegador del teclado: lee `document.activeElement`, escucha `keydown` y mueve el foco. Toda la lógica de qué hace cada tecla es de `teclas.ts` y la de
// qué control sigue con una flecha es de `foco.ts`; aquí solo se arman sus entradas (el descriptor del elemento, los rectángulos) y se aplican sus salidas
// (`preventDefault`, `focus()`). No decide navegación ni toca el historial, el título ni el scroll (eso es de `adaptadorDelNavegador.ts`).
//
// El DOM entra por interfaces mínimas (`ElementoDeDocumento`, `DocumentoDeTeclado`) que un `Document` real cumple y que las pruebas simulan, sin agregar dependencias.
//
// NO SE PROCESA DOS VECES UN EVENTO. El manejador recuerda los eventos que ya atendió (`WeakSet`): si el mismo objeto de evento llegara dos veces (por ejemplo, por un
// listener instalado dos veces), la segunda se ignora. Los botones de la pantalla responden solo a `click`, así que una tecla no activa un botón Y produce un dígito: Enter
// en un botón es su activación nativa (`teclas.ts` no la intercepta) y un dígito con el foco en un botón no lo activa.
import {
  claseDeElemento,
  esEnfocable,
  moverFoco,
  type AdaptadorDeFoco,
  type ClaseDeElemento,
  type ControlEnfocable,
  type DescriptorDeElemento,
} from '../foco.ts';
import type { EstadoEntrada } from '../nav/entryBuffer.ts';
import type { Historial } from '../nav/history.ts';
import { procesarTecla, type EventoDeTecla } from '../teclas.ts';
import type { EventoShell, OrigenDeFoco } from './estadoShell.ts';

/** Lo que se usa de un elemento del DOM. Un `HTMLElement` real lo cumple. */
export interface ElementoDeDocumento {
  readonly tagName: string;
  getAttribute(nombre: string): string | null;
  hasAttribute(nombre: string): boolean;
  readonly isContentEditable?: boolean;
  readonly disabled?: boolean;
  closest(selector: string): ElementoDeDocumento | null;
  focus(opciones?: { preventScroll?: boolean }): void;
  getBoundingClientRect(): { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

/** Lo que se usa de `document` para el teclado. */
export interface DocumentoDeTeclado {
  readonly activeElement: ElementoDeDocumento | null;
  querySelectorAll(selector: string): ArrayLike<ElementoDeDocumento>;
  addEventListener(tipo: 'keydown', manejador: (evento: EventoDeTeclaDelNavegador) => void): void;
  removeEventListener(tipo: 'keydown', manejador: (evento: EventoDeTeclaDelNavegador) => void): void;
}

/** Un `KeyboardEvent`: lo que lee `teclas.ts` y `preventDefault`. */
export interface EventoDeTeclaDelNavegador extends EventoDeTecla {
  preventDefault(): void;
}

/** Lo que el controlador necesita del teclado y del foco. */
export interface PuertoDeTeclado {
  /** La clase del elemento con el foco (`entrada`, `interactivo` u `otro`). */
  claseDelObjetivo(): ClaseDeElemento;
  /** Dónde está el foco ahora, para decidir si se conserva o se lleva al contenido al terminar una navegación. */
  origenDeFoco(): OrigenDeFoco;
  readonly foco: AdaptadorDeFoco;
  /** Empieza a escuchar `keydown`. Devuelve la función que deja de escuchar. */
  instalar(manejador: (evento: EventoDeTeclaDelNavegador) => void): () => void;
}

/** Los elementos que pueden ser controles. `esEnfocable` decide cuáles lo son de verdad. */
const SELECTOR_DE_CANDIDATOS = 'a[href], area[href], button, input, select, textarea, summary, [tabindex], [contenteditable], [role]';

/** Convierte un elemento del DOM en el descriptor que entiende `foco.ts`. */
export function descriptorDeElemento(elemento: ElementoDeDocumento): DescriptorDeElemento {
  const atributoTabindex = elemento.getAttribute('tabindex');
  const tabindex = atributoTabindex === null || atributoTabindex.trim() === '' || !Number.isFinite(Number(atributoTabindex)) ? null : Number(atributoTabindex);
  return {
    etiqueta: elemento.tagName,
    rol: elemento.getAttribute('role'),
    tipo: elemento.getAttribute('type'),
    tabindex,
    editable: elemento.isContentEditable === true,
    desactivado: elemento.disabled === true || elemento.hasAttribute('disabled'),
    tieneHref: elemento.hasAttribute('href'),
  };
}

/**
 * Dónde está el foco, por las clases aprobadas de la hoja de estilos: `.mensaje` (los botones de un mensaje desaparecen al cambiar el aviso), `.cabecera` y `.teclado`
 * (siguen en pantalla en todas las páginas). Cualquier otro caso, incluido el cuerpo y el contenido de la página, es `otro`.
 */
export function origenDeFocoDe(activo: ElementoDeDocumento | null): OrigenDeFoco {
  if (activo === null || activo.tagName.toUpperCase() === 'BODY') return 'otro';
  if (activo.closest('.mensaje') !== null) return 'mensaje';
  if (activo.closest('.cabecera, .teclado') !== null) return 'persistente';
  return 'otro';
}

/**
 * El adaptador de foco de `foco.ts` sobre el DOM. Los controles son los elementos que `esEnfocable` acepta y que se ven (un rectángulo vacío no es candidato), en el orden
 * del documento. El identificador es la posición en la lista. `idEnfocado` y `controles` toman una foto nueva del documento y `enfocar` usa la última: durante un
 * movimiento las tres llamadas son síncronas, así que hablan de los mismos elementos. `enfocar` llama a `focus()` de forma síncrona (Requisito 6.6: menos de 100 ms).
 */
export function crearAdaptadorDeFoco(documento: DocumentoDeTeclado): AdaptadorDeFoco {
  let foto: ElementoDeDocumento[] = [];
  const tomarFoto = (): ElementoDeDocumento[] => {
    foto = Array.from(documento.querySelectorAll(SELECTOR_DE_CANDIDATOS)).filter((e) => esEnfocable(descriptorDeElemento(e)));
    return foto;
  };
  return {
    controles(): readonly ControlEnfocable[] {
      return tomarFoto().map((elemento, indice) => {
        const r = elemento.getBoundingClientRect();
        return { id: String(indice), rect: { x: r.x, y: r.y, ancho: r.width, alto: r.height } };
      });
    },
    idEnfocado(): string | undefined {
      // `moverFoco` pide el identificador antes que la lista: se toma la foto aquí y `controles()` la repite sin que el DOM cambie entre las dos llamadas síncronas.
      const indice = tomarFoto().findIndex((e) => e === documento.activeElement);
      return indice < 0 ? undefined : String(indice);
    },
    enfocar(id: string): void {
      foto[Number(id)]?.focus();
    },
  };
}

/** El puerto del teclado sobre un documento. */
export function crearPuertoDeTeclado(documento: DocumentoDeTeclado): PuertoDeTeclado {
  return {
    claseDelObjetivo: () => (documento.activeElement === null ? 'otro' : claseDeElemento(descriptorDeElemento(documento.activeElement))),
    origenDeFoco: () => origenDeFocoDe(documento.activeElement),
    foco: crearAdaptadorDeFoco(documento),
    instalar(manejador) {
      documento.addEventListener('keydown', manejador);
      return () => documento.removeEventListener('keydown', manejador);
    },
  };
}

export interface DependenciasDelManejadorDeTeclado {
  readonly puerto: PuertoDeTeclado;
  /** Lo que `teclas.ts` necesita saber del estado: los dígitos pendientes y la pila de la sesión. */
  readonly estado: () => { readonly entrada: EstadoEntrada; readonly historial: Historial };
  readonly ahora: () => number;
  readonly despachar: (evento: EventoShell) => void;
}

/**
 * El manejador de `keydown`. Pasos:
 *  1. Un evento que ya se atendió se ignora.
 *  2. `procesarTecla` decide si la tecla es nuestra (nunca con modificadores, repetida, ya atendida, en un campo editable ni durante una composición IME; Enter en un
 *     botón o enlace es su activación nativa). Si no lo es, no se hace nada: ni `preventDefault` ni cambios de estado.
 *  3. Una flecha mueve el foco con `moverFoco` y solo impide su efecto normal (el desplazamiento) si el foco se movió.
 *  4. Cualquier otra tecla atendida impide su efecto normal según `impedirPorDefecto` (por ejemplo, Backspace no debe retroceder el navegador).
 *  5. El resultado (la entrada nueva y el efecto) se despacha al reductor con el origen del foco leído ANTES de mover el foco.
 */
export function crearManejadorDeTeclado(deps: DependenciasDelManejadorDeTeclado): (evento: EventoDeTeclaDelNavegador) => void {
  const atendidos = new WeakSet<object>();
  return (evento) => {
    if (typeof evento === 'object' && evento !== null) {
      if (atendidos.has(evento)) return;
      atendidos.add(evento);
    }
    const ahora = deps.ahora();
    const procesada = procesarTecla(evento, deps.puerto.claseDelObjetivo(), deps.estado(), ahora);
    if (procesada === undefined) return;
    const origen = deps.puerto.origenDeFoco();
    if (procesada.efecto.tipo === 'mover_foco') {
      if (moverFoco(deps.puerto.foco, procesada.efecto.direccion).movido) evento.preventDefault();
    } else if (procesada.impedirPorDefecto) {
      evento.preventDefault();
    }
    deps.despachar({ tipo: 'accion', resultado: procesada, origen, ahora });
  };
}
