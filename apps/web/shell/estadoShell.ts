// Estado del shell y su reductor puro (tarea 7.4, bloque 6). Requisitos 5.2 a 5.13, 6.7, 6.8, 10.4 y 14.7 a 14.9.
//
// `reducir(estado, evento)` devuelve el estado nuevo y los EFECTOS que debe ejecutar el controlador (`controlador.ts`), como datos. No lee el reloj, la red ni el DOM,
// no programa temporizadores y no guarda nada fuera del estado que recibe: lo que llega del exterior (el instante, el origen del foco, el resultado de una carga) viene en
// el evento. Reutiliza, sin repetir su lógica: `router` (resolver una página), `history` (la pila de la sesión), `entryBuffer` (`tick` y el plazo de 5 s) y el resultado
// de `teclas.aplicarAccion`, que el controlador calcula antes de despachar el evento `accion`.
//
// GARANTÍAS (las comprueban las pruebas de propiedades):
//   - Solo hay una solicitud viva. Cada solicitud nueva cancela la anterior (carga y aviso de demora).
//   - Un resultado, un plazo o una cancelación con un `id` que no es el de la solicitud vigente no cambia nada: una respuesta tardía nunca sobrescribe una navegación reciente.
//   - `mostrada` (la última página) solo cambia cuando llega el contenido de la solicitud vigente. Un mensaje, una demora, un error o "no encontrada" la conservan.
//   - El aviso de demora (3 s, Requisito 5.5) solo cambia la FASE de la solicitud: no cancela ni duplica la carga, y `loadPage` sigue con sus reintentos (Requisito 14.7).
//   - `historia` (popstate) nunca emite un efecto `historia` de tipo push: solo restaura.
import type { Manifiesto, Page, PageNumber } from '@teletexto/modelo';
import type { CargaExitosa, ErrorCarga, Result } from '../data/pageLoader.ts';
import { NO_DISPONIBLE } from '../format/dates.ts';
import { PLAZO_ENTRADA_MS, entradaVacia, tick, type EstadoEntrada } from '../nav/entryBuffer.ts';
import { historialVacio, visit, type Historial } from '../nav/history.ts';
import { NUMERO_PORTADA, isValidPageNumber, pageToUrl, resolverPagina, urlToPage } from '../nav/router.ts';
import type { ResultadoDeTecla } from '../teclas.ts';
import { NOMBRE_DE_LA_APLICACION } from '../textos.ts';
import { tituloVisible } from '../tituloDePagina.ts';
import type { AvisoDeNavegacion } from './Mensajes.tsx';

// ------------------------------------------------------------------------------------------------
// Estado
// ------------------------------------------------------------------------------------------------

/** Dónde estaba el foco cuando el usuario actuó: en la cabecera o el teclado en pantalla, en un mensaje, o en otro lugar (el cuerpo, `main`, el contenido). */
export type OrigenDeFoco = 'persistente' | 'mensaje' | 'otro';

/** Por qué se pide una página: la URL con que se abrió, los dígitos, Inicio, o el historial del navegador (Atrás y Adelante). */
export type MotivoDeSolicitud = 'inicial' | 'digitos' | 'inicio' | 'historial';

/** `cargando`: en curso. `demora`: en curso y ya pasaron 3 s. `fallida`: terminó sin contenido (o no se pudo obtener el manifiesto). */
export type FaseDeSolicitud = 'cargando' | 'demora' | 'fallida';

export interface Solicitud {
  readonly id: number;
  readonly numero: number;
  readonly motivo: MotivoDeSolicitud;
  /** La pila de la sesión que debe quedar al mostrar la página, si viene del navegador (`inicial` e `historial`). */
  readonly historialDestino: Historial | undefined;
  /** Verdadero si el foco estaba en un control que no desaparece (cabecera o teclado): al terminar no se mueve. */
  readonly conservarFoco: boolean;
  /** Verdadero mientras falta el manifiesto para saber si la página existe. */
  readonly esperaManifiesto: boolean;
  readonly fase: FaseDeSolicitud;
}

export interface PaginaMostrada {
  readonly page: Page;
  /** `cache` si la red no respondió y la página sale de la Caché_Local. Se guarda para 8.2; en este bloque no se muestra. */
  readonly origen: 'red' | 'cache';
  readonly syncedAt?: string;
}

export type EstadoDelManifiesto = 'sin_pedir' | 'pidiendo' | 'listo' | 'fallo';

export interface EstadoShell {
  readonly entrada: EstadoEntrada;
  readonly historial: Historial;
  readonly manifiesto: Manifiesto | undefined;
  readonly manifiestoEstado: EstadoDelManifiesto;
  /** La última página mostrada. Se conserva mientras se carga otra y ante cualquier error. */
  readonly mostrada: PaginaMostrada | undefined;
  /** La única solicitud viva, o la última que falló (para poder reintentarla). */
  readonly solicitud: Solicitud | undefined;
  readonly noEncontrada: boolean;
  readonly proximoId: number;
  readonly arrancado: boolean;
  readonly desmontado: boolean;
}

export function crearEstadoInicial(): EstadoShell {
  return {
    entrada: entradaVacia,
    historial: historialVacio,
    manifiesto: undefined,
    manifiestoEstado: 'sin_pedir',
    mostrada: undefined,
    solicitud: undefined,
    noEncontrada: false,
    proximoId: 1,
    arrancado: false,
    desmontado: false,
  };
}

const AVISO_CARGANDO: AvisoDeNavegacion = Object.freeze({ tipo: 'cargando' });
const AVISO_DEMORA: AvisoDeNavegacion = Object.freeze({ tipo: 'demora' });
const AVISO_NO_ENCONTRADA: AvisoDeNavegacion = Object.freeze({ tipo: 'no_encontrada' });
const AVISO_ERROR: AvisoDeNavegacion = Object.freeze({ tipo: 'error_de_carga' });

/** El aviso que muestra la pantalla para este estado, o `undefined` si no hay ninguno. */
export function avisoDe(estado: EstadoShell): AvisoDeNavegacion | undefined {
  if (estado.noEncontrada) return AVISO_NO_ENCONTRADA;
  switch (estado.solicitud?.fase) {
    case 'cargando':
      return AVISO_CARGANDO;
    case 'demora':
      return AVISO_DEMORA;
    case 'fallida':
      return AVISO_ERROR;
    default:
      return undefined;
  }
}

// ------------------------------------------------------------------------------------------------
// Eventos y efectos
// ------------------------------------------------------------------------------------------------

export type EventoShell =
  /** Una sola vez, al montar. `paginas` es la pila guardada en `history.state` (sin validar). */
  | { readonly tipo: 'arrancar'; readonly pathname: string; readonly paginas: unknown }
  /** Una tecla (física o en pantalla) ya interpretada por `teclas.aplicarAccion`. */
  | { readonly tipo: 'accion'; readonly resultado: Pick<ResultadoDeTecla, 'entrada' | 'efecto'>; readonly origen: OrigenDeFoco; readonly ahora: number }
  /** Venció el plazo de 5 s de la entrada de dígitos. */
  | { readonly tipo: 'vencimiento'; readonly ahora: number }
  /** `popstate`: el usuario volvió o avanzó en el historial del navegador (o lo hizo `history.back()`). */
  | { readonly tipo: 'historia'; readonly pathname: string; readonly paginas: unknown; readonly origen: OrigenDeFoco }
  | { readonly tipo: 'manifiestoListo'; readonly manifiesto: unknown }
  | { readonly tipo: 'manifiestoFallo' }
  | { readonly tipo: 'cargaCompletada'; readonly id: number; readonly resultado: Result<CargaExitosa, ErrorCarga> }
  /** Pasaron 3 s desde que empezó la solicitud `id` (Requisito 5.5). */
  | { readonly tipo: 'plazoDeAviso'; readonly id: number }
  | { readonly tipo: 'reintentar'; readonly origen: OrigenDeFoco }
  | { readonly tipo: 'desmontar' };

export type EfectoShell =
  | { readonly tipo: 'cargar'; readonly id: number; readonly numero: number }
  | { readonly tipo: 'cancelarCarga'; readonly id: number }
  | { readonly tipo: 'programarAviso'; readonly id: number }
  | { readonly tipo: 'cancelarAviso'; readonly id: number }
  | { readonly tipo: 'pedirManifiesto' }
  | { readonly tipo: 'historia'; readonly modo: 'push' | 'replace'; readonly url: string; readonly paginas: readonly PageNumber[] }
  | { readonly tipo: 'historiaAtras' }
  | { readonly tipo: 'titulo'; readonly texto: string }
  | { readonly tipo: 'scrollAlInicio' }
  /** Lleva el foco a `main#contenido`. */
  | { readonly tipo: 'foco' }
  | { readonly tipo: 'ocultarPantallaDeCarga' }
  /** Reemplaza el temporizador del plazo de la entrada. `enMs` indefinido lo cancela. */
  | { readonly tipo: 'vencimiento'; readonly enMs: number | undefined }
  /** Se desmontó: cancelar todo lo pendiente. */
  | { readonly tipo: 'detener' };

export interface Transicion {
  readonly estado: EstadoShell;
  readonly efectos: readonly EfectoShell[];
}

const sinCambios = (estado: EstadoShell): Transicion => ({ estado, efectos: [] });

// ------------------------------------------------------------------------------------------------
// Piezas auxiliares
// ------------------------------------------------------------------------------------------------

/**
 * La pila de la sesión guardada en `history.state`, o la que corresponde a una página sola si no sirve. El estado del navegador es del mismo origen pero no se confía en
 * él: vale solo un arreglo de Números_de_Página válidos cuya última página es la pedida. Se reconstruye con `visit`, así que la pila es siempre una pila válida.
 */
export function restaurarHistorial(paginas: unknown, numero: number): Historial {
  if (Array.isArray(paginas) && paginas.length > 0 && paginas.every((p) => isValidPageNumber(p)) && paginas[paginas.length - 1] === numero) {
    return (paginas as number[]).reduce<Historial>((pila, n) => visit(pila, n), historialVacio);
  }
  return visit(historialVacio, numero);
}

/** El título del documento para una página: "<título> - Teletexto 2.0", o solo el nombre de la aplicación si la página no tiene un título válido. */
export function tituloDelDocumento(page: Page): string {
  const titulo = tituloVisible(page.titulo);
  return titulo === NO_DISPONIBLE ? NOMBRE_DE_LA_APLICACION : `${titulo} - ${NOMBRE_DE_LA_APLICACION}`;
}

/** El efecto que deja el temporizador del plazo de la entrada: vacío si no hay dígitos, o lo que falta para los 5 s (Requisito 5.10). */
function efectoDeVencimiento(entrada: EstadoEntrada, ahora: number): EfectoShell {
  if (entrada.digitos === '' || entrada.ultimoEn === null) return { tipo: 'vencimiento', enMs: undefined };
  const transcurrido = ahora - entrada.ultimoEn;
  return { tipo: 'vencimiento', enMs: Math.min(PLAZO_ENTRADA_MS, Math.max(0, PLAZO_ENTRADA_MS - transcurrido)) };
}

const estaEnCurso = (solicitud: Solicitud | undefined): solicitud is Solicitud => solicitud !== undefined && solicitud.fase !== 'fallida';

/** Los efectos que cancelan la solicitud anterior, si estaba en curso. Una solicitud fallida ya no tiene carga ni temporizador. */
function cancelarAnterior(solicitud: Solicitud | undefined): EfectoShell[] {
  return estaEnCurso(solicitud) ? [{ tipo: 'cancelarCarga', id: solicitud.id }, { tipo: 'cancelarAviso', id: solicitud.id }] : [];
}

interface PeticionDeSolicitud {
  readonly numero: number;
  readonly motivo: MotivoDeSolicitud;
  readonly origen: OrigenDeFoco;
  readonly historialDestino: Historial | undefined;
  /** Un reintento explícito reemplaza a la solicitud en curso aunque sea de la misma página. */
  readonly forzar: boolean;
}

/** Empieza una solicitud: cancela la anterior, resuelve la página contra el manifiesto y pide la carga. */
function iniciarSolicitud(estado: EstadoShell, peticion: PeticionDeSolicitud): Transicion {
  const previa = estado.solicitud;
  // Pedir otra vez la misma página mientras sigue en vuelo no duplica la solicitud (decisión H8).
  if (!peticion.forzar && estaEnCurso(previa) && previa.numero === peticion.numero) return sinCambios(estado);
  const efectos: EfectoShell[] = cancelarAnterior(previa);
  const enMensaje: EfectoShell[] = peticion.origen === 'mensaje' ? [{ tipo: 'foco' }] : [];
  const necesitaManifiesto = isValidPageNumber(peticion.numero) && peticion.numero !== NUMERO_PORTADA && estado.manifiesto === undefined;
  if (!necesitaManifiesto) {
    const resolucion = resolverPagina(estado.manifiesto, peticion.numero);
    if (resolucion.tipo === 'no_encontrada') {
      return {
        estado: { ...estado, solicitud: undefined, noEncontrada: true },
        efectos: [...efectos, ...(estado.mostrada === undefined ? [{ tipo: 'ocultarPantallaDeCarga' } as const] : [])],
      };
    }
  }
  const id = estado.proximoId;
  const solicitud: Solicitud = {
    id,
    numero: peticion.numero,
    motivo: peticion.motivo,
    historialDestino: peticion.historialDestino,
    conservarFoco: peticion.origen === 'persistente',
    esperaManifiesto: necesitaManifiesto,
    fase: 'cargando',
  };
  efectos.push({ tipo: 'programarAviso', id });
  let manifiestoEstado = estado.manifiestoEstado;
  if (necesitaManifiesto) {
    if (manifiestoEstado !== 'pidiendo') {
      efectos.push({ tipo: 'pedirManifiesto' });
      manifiestoEstado = 'pidiendo';
    }
  } else {
    efectos.push({ tipo: 'cargar', id, numero: peticion.numero });
  }
  return { estado: { ...estado, solicitud, noEncontrada: false, proximoId: id + 1, manifiestoEstado }, efectos: [...efectos, ...enMensaje] };
}

/** La carga de la solicitud vigente terminó bien: se muestra la página, se actualiza la pila y se piden los efectos de presentación. */
function mostrarPagina(estado: EstadoShell, solicitud: Solicitud, carga: CargaExitosa): Transicion {
  let destino: Historial;
  let modo: 'push' | 'replace' | 'ninguno';
  switch (solicitud.motivo) {
    case 'inicial':
      destino = solicitud.historialDestino ?? visit(historialVacio, solicitud.numero);
      modo = 'replace';
      break;
    case 'historial':
      destino = solicitud.historialDestino ?? visit(historialVacio, solicitud.numero);
      modo = 'ninguno';
      break;
    default:
      destino = visit(estado.historial, solicitud.numero);
      // Misma página que la actual, o primera página de la sesión: se reemplaza la entrada del navegador en lugar de añadir otra.
      modo = destino === estado.historial || estado.historial.paginas.length === 0 ? 'replace' : 'push';
  }
  const efectos: EfectoShell[] = [{ tipo: 'cancelarAviso', id: solicitud.id }];
  const url = pageToUrl(solicitud.numero);
  if (modo !== 'ninguno' && url !== undefined) efectos.push({ tipo: 'historia', modo, url, paginas: destino.paginas });
  efectos.push({ tipo: 'titulo', texto: tituloDelDocumento(carga.page) }, { tipo: 'scrollAlInicio' });
  if (!solicitud.conservarFoco) efectos.push({ tipo: 'foco' });
  if (estado.mostrada === undefined) efectos.push({ tipo: 'ocultarPantallaDeCarga' });
  const mostrada: PaginaMostrada =
    carga.origen === 'cache' && carga.syncedAt !== undefined
      ? { page: carga.page, origen: 'cache', syncedAt: carga.syncedAt }
      : { page: carga.page, origen: carga.origen };
  return { estado: { ...estado, mostrada, historial: destino, solicitud: undefined, noEncontrada: false }, efectos };
}

// ------------------------------------------------------------------------------------------------
// Reductor
// ------------------------------------------------------------------------------------------------

export function reducir(estado: EstadoShell, evento: EventoShell): Transicion {
  if (estado.desmontado) return sinCambios(estado);
  switch (evento.tipo) {
    case 'arrancar': {
      if (estado.arrancado) return sinCambios(estado);
      const base: EstadoShell = { ...estado, arrancado: true, manifiestoEstado: 'pidiendo' };
      const pedirManifiesto: EfectoShell = { tipo: 'pedirManifiesto' };
      const numero = urlToPage(evento.pathname);
      if (numero === undefined) return { estado: { ...base, solicitud: undefined, noEncontrada: true }, efectos: [pedirManifiesto, ...cancelarAnterior(estado.solicitud), { tipo: 'ocultarPantallaDeCarga' }] };
      const t = iniciarSolicitud(base, { numero, motivo: 'inicial', origen: 'otro', historialDestino: restaurarHistorial(evento.paginas, numero), forzar: false });
      return { estado: t.estado, efectos: [pedirManifiesto, ...t.efectos] };
    }

    case 'accion': {
      const { entrada, efecto } = evento.resultado;
      // Si la entrada no cambió se conserva el mismo objeto: una solicitud repetida no produce un estado nuevo.
      const conEntrada: EstadoShell = entrada === estado.entrada ? estado : { ...estado, entrada };
      const vencimiento = efectoDeVencimiento(entrada, evento.ahora);
      if (efecto.tipo === 'navegar') {
        // Atrás: la pila la mueve el navegador. `history.back()` produce un `popstate`, y ese evento carga la página (decisión H11).
        if (efecto.motivo === 'atras') return { estado: conEntrada, efectos: [vencimiento, { tipo: 'historiaAtras' }] };
        const t = iniciarSolicitud(conEntrada, { numero: efecto.numero, motivo: efecto.motivo, origen: evento.origen, historialDestino: undefined, forzar: false });
        return { estado: t.estado, efectos: [vencimiento, ...t.efectos] };
      }
      // `mover_foco` lo resuelve el adaptador del teclado antes de despachar: aquí solo cuenta la entrada que dejó el plazo de 5 s.
      return { estado: conEntrada, efectos: [vencimiento] };
    }

    case 'vencimiento': {
      const entrada = tick(estado.entrada, evento.ahora);
      return { estado: entrada === estado.entrada ? estado : { ...estado, entrada }, efectos: [efectoDeVencimiento(entrada, evento.ahora)] };
    }

    case 'historia': {
      const numero = urlToPage(evento.pathname);
      if (numero === undefined) {
        // La entrada del historial no es una página: "Página no encontrada", y la página mostrada se conserva.
        return { estado: { ...estado, solicitud: undefined, noEncontrada: true }, efectos: cancelarAnterior(estado.solicitud) };
      }
      return iniciarSolicitud(estado, { numero, motivo: 'historial', origen: evento.origen, historialDestino: restaurarHistorial(evento.paginas, numero), forzar: false });
    }

    case 'manifiestoListo': {
      const valor = evento.manifiesto;
      if (typeof valor !== 'object' || valor === null) return reducir(estado, { tipo: 'manifiestoFallo' });
      const conManifiesto: EstadoShell = { ...estado, manifiesto: valor as Manifiesto, manifiestoEstado: 'listo' };
      const s = estado.solicitud;
      if (s === undefined || !s.esperaManifiesto || s.fase === 'fallida') return { estado: conManifiesto, efectos: [] };
      const resolucion = resolverPagina(conManifiesto.manifiesto, s.numero);
      if (resolucion.tipo === 'no_encontrada') {
        return {
          estado: { ...conManifiesto, solicitud: undefined, noEncontrada: true },
          efectos: [{ tipo: 'cancelarAviso', id: s.id }, ...(estado.mostrada === undefined ? [{ tipo: 'ocultarPantallaDeCarga' } as const] : [])],
        };
      }
      return { estado: { ...conManifiesto, solicitud: { ...s, esperaManifiesto: false } }, efectos: [{ tipo: 'cargar', id: s.id, numero: s.numero }] };
    }

    case 'manifiestoFallo': {
      const conFallo: EstadoShell = { ...estado, manifiestoEstado: 'fallo' };
      const s = estado.solicitud;
      // Sin manifiesto no se sabe si la página existe: es un error de carga, nunca "Página no encontrada" (decisión H13).
      if (s === undefined || !s.esperaManifiesto || s.fase === 'fallida') return { estado: conFallo, efectos: [] };
      return { estado: { ...conFallo, solicitud: { ...s, fase: 'fallida' } }, efectos: [{ tipo: 'cancelarAviso', id: s.id }] };
    }

    case 'cargaCompletada': {
      const s = estado.solicitud;
      // Una respuesta que no es de la solicitud vigente (tardía, cancelada o ya reemplazada) no cambia nada.
      if (s === undefined || s.id !== evento.id || s.fase === 'fallida' || s.esperaManifiesto) return sinCambios(estado);
      const resultado = evento.resultado;
      if (resultado.ok) return mostrarPagina(estado, s, resultado.valor);
      if (resultado.error.tipo === 'cancelada') return sinCambios(estado);
      return { estado: { ...estado, solicitud: { ...s, fase: 'fallida' } }, efectos: [{ tipo: 'cancelarAviso', id: s.id }] };
    }

    case 'plazoDeAviso': {
      const s = estado.solicitud;
      if (s === undefined || s.id !== evento.id || s.fase !== 'cargando') return sinCambios(estado);
      return { estado: { ...estado, solicitud: { ...s, fase: 'demora' } }, efectos: [] };
    }

    case 'reintentar': {
      const s = estado.solicitud;
      // Solo se reintenta lo que muestra el botón: una solicitud con demora o fallida.
      if (s === undefined || s.fase === 'cargando') return sinCambios(estado);
      return iniciarSolicitud(estado, { numero: s.numero, motivo: s.motivo, origen: evento.origen, historialDestino: s.historialDestino, forzar: true });
    }

    case 'desmontar':
      return { estado: { ...estado, desmontado: true, solicitud: undefined }, efectos: [...cancelarAnterior(estado.solicitud), { tipo: 'vencimiento', enMs: undefined }, { tipo: 'detener' }] };
  }
}
