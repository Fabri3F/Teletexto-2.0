// Controlador del shell: el ejecutor de efectos (tarea 7.4, bloque 6). Requisitos 5.5, 5.10, 6.7 y 14.7.
//
// Une el reductor puro (`estadoShell.ts`) con el mundo exterior. Recibe eventos, calcula el estado nuevo con `reducir` y ejecuta los efectos que el reductor pide, usando
// dependencias INYECTADAS: la carga de páginas, el reloj, los temporizadores y los puertos del teclado y del navegador. No usa `document`, `window`, `fetch` ni `setTimeout`
// directamente, así que se prueba en Node con tiempo simulado.
//
// SOLICITUDES (garantías críticas):
//   - Cada solicitud tiene su propio `AbortController`. Cancelarla (`cancelarCarga`) aborta esa señal y solo esa. `loadPage` reconoce la cancelación, no consulta la caché y
//     devuelve `cancelada`; además el reductor ignora cualquier resultado cuyo `id` no sea el de la solicitud vigente.
//   - Cada solicitud tiene su propio temporizador del aviso de demora (3 s, Requisito 5.5). Se cancela al terminar, al reemplazarla y al desmontar. Al dispararse solo cambia la
//     FASE de la solicitud en el reductor: NO cancela la carga ni empieza otra, así que `loadPage` sigue con sus reintentos (Requisito 14.7) y, si termina bien, el aviso desaparece.
//   - Un único temporizador para el plazo de 5 s de la entrada de dígitos; se reemplaza en cada cambio.
//   - Los eventos se atienden de uno en uno (cola): un efecto que despachara otro evento no entra en medio del procesamiento del anterior.
import type { CargaExitosa, ErrorCarga, Result } from '../data/pageLoader.ts';
import type { Programar } from '../data/redDePaginas.ts';
import type { Ahora } from '../format/dates.ts';
import { aplicarAccion, type AccionDeTeclado } from '../teclas.ts';
import { crearManejadorDeTeclado, type PuertoDeTeclado } from './adaptadorDeTeclado.ts';
import type { PuertoDelNavegador } from './adaptadorDelNavegador.ts';
import { crearEstadoInicial, reducir, type EfectoShell, type EstadoShell, type EventoShell } from './estadoShell.ts';

/** Plazo del aviso de demora: 3 segundos (Requisito 5.5). */
export const PLAZO_DE_AVISO_MS = 3000;

export interface DependenciasDelControlador {
  /** Carga una página con la política de `loadPage`. La señal es de esta solicitud. */
  readonly cargarPagina: (numero: number, senal: AbortSignal) => Promise<Result<CargaExitosa, ErrorCarga>>;
  /** Pide `/manifest.json`. Un resultado correcto lleva el contenido sin validar. */
  readonly cargarManifiesto: (senal: AbortSignal) => Promise<Result<unknown, unknown>>;
  readonly programar: Programar;
  readonly ahora: Ahora;
  readonly teclado: PuertoDeTeclado;
  readonly navegador: PuertoDelNavegador;
}

export interface Controlador {
  estado(): EstadoShell;
  /** Avisa de cada cambio de estado. Devuelve la función que deja de avisar. */
  suscribir(oyente: (estado: EstadoShell) => void): () => void;
  /** Empieza a escuchar el teclado y el historial y abre la página de la URL. Una sola vez. */
  iniciar(): void;
  /** Cancela todo lo pendiente y deja de escuchar. Después ya no se atiende ningún evento. */
  detener(): void;
  despachar(evento: EventoShell): void;
  /** Manejadores de los componentes. Son siempre los mismos objetos de función. */
  readonly onDigito: (digito: string) => void;
  readonly onInicio: () => void;
  readonly onAtras: (accion: AccionDeTeclado) => void;
  readonly onReintentar: () => void;
}

/** El error con el que se cierra una solicitud cuya promesa de carga se rechazó (no debería ocurrir: `loadPage` no lanza). */
const FALLO_INESPERADO: Result<CargaExitosa, ErrorCarga> = {
  ok: false,
  error: { tipo: 'sin_conexion_ni_contenido', ultimoFallo: { tipo: 'red' }, cache: 'ilegible' },
};

export function crearControlador(deps: DependenciasDelControlador): Controlador {
  let estado = crearEstadoInicial();
  let iniciado = false;
  let detenido = false;
  const oyentes = new Set<(estado: EstadoShell) => void>();
  const cargas = new Map<number, AbortController>();
  const avisos = new Map<number, () => void>();
  let cancelarVencimiento: (() => void) | undefined;
  let manifiesto: AbortController | undefined;
  const bajas: Array<() => void> = [];
  const cola: EventoShell[] = [];
  let procesando = false;

  function ejecutar(efecto: EfectoShell): void {
    switch (efecto.tipo) {
      case 'cargar': {
        const control = new AbortController();
        cargas.set(efecto.id, control);
        const id = efecto.id;
        const terminar = (resultado: Result<CargaExitosa, ErrorCarga>): void => {
          if (cargas.get(id) === control) cargas.delete(id);
          despachar({ tipo: 'cargaCompletada', id, resultado });
        };
        deps.cargarPagina(efecto.numero, control.signal).then(terminar, () => terminar(FALLO_INESPERADO));
        return;
      }
      case 'cancelarCarga': {
        cargas.get(efecto.id)?.abort();
        cargas.delete(efecto.id);
        return;
      }
      case 'programarAviso': {
        avisos.get(efecto.id)?.();
        const id = efecto.id;
        avisos.set(
          id,
          deps.programar(PLAZO_DE_AVISO_MS, () => {
            avisos.delete(id);
            despachar({ tipo: 'plazoDeAviso', id });
          }),
        );
        return;
      }
      case 'cancelarAviso': {
        avisos.get(efecto.id)?.();
        avisos.delete(efecto.id);
        return;
      }
      case 'pedirManifiesto': {
        manifiesto?.abort();
        const control = new AbortController();
        manifiesto = control;
        deps.cargarManifiesto(control.signal).then(
          (resultado) => {
            if (control.signal.aborted) return;
            despachar(resultado.ok ? { tipo: 'manifiestoListo', manifiesto: resultado.valor } : { tipo: 'manifiestoFallo' });
          },
          () => {
            if (!control.signal.aborted) despachar({ tipo: 'manifiestoFallo' });
          },
        );
        return;
      }
      case 'historia':
        deps.navegador.historia(efecto.modo, efecto.url, efecto.paginas);
        return;
      case 'historiaAtras':
        deps.navegador.historiaAtras();
        return;
      case 'titulo':
        deps.navegador.titulo(efecto.texto);
        return;
      case 'scrollAlInicio':
        deps.navegador.scrollAlInicio();
        return;
      case 'foco':
        deps.navegador.enfocarContenido();
        return;
      case 'ocultarPantallaDeCarga':
        deps.navegador.ocultarPantallaDeCarga();
        return;
      case 'vencimiento': {
        cancelarVencimiento?.();
        cancelarVencimiento = undefined;
        if (efecto.enMs !== undefined) {
          const programado = deps.programar(efecto.enMs, () => {
            cancelarVencimiento = undefined;
            despachar({ tipo: 'vencimiento', ahora: deps.ahora() });
          });
          cancelarVencimiento = programado;
        }
        return;
      }
      case 'detener': {
        for (const control of cargas.values()) control.abort();
        cargas.clear();
        for (const cancelar of avisos.values()) cancelar();
        avisos.clear();
        cancelarVencimiento?.();
        cancelarVencimiento = undefined;
        manifiesto?.abort();
        manifiesto = undefined;
        return;
      }
    }
  }

  function despachar(evento: EventoShell): void {
    if (detenido && evento.tipo !== 'desmontar') return;
    cola.push(evento);
    if (procesando) return;
    procesando = true;
    try {
      for (let siguiente = cola.shift(); siguiente !== undefined; siguiente = cola.shift()) {
        const transicion = reducir(estado, siguiente);
        const cambio = transicion.estado !== estado;
        estado = transicion.estado;
        for (const efecto of transicion.efectos) ejecutar(efecto);
        if (cambio) for (const oyente of [...oyentes]) oyente(estado);
      }
    } finally {
      procesando = false;
    }
  }

  /** Aplica una acción de teclado (la del teclado en pantalla y la de los botones) con la misma lógica que una tecla física. */
  function atender(accion: AccionDeTeclado): void {
    const ahora = deps.ahora();
    const resultado = aplicarAccion(accion, { entrada: estado.entrada, historial: estado.historial }, ahora);
    despachar({ tipo: 'accion', resultado, origen: deps.teclado.origenDeFoco(), ahora });
  }

  return {
    estado: () => estado,
    suscribir(oyente) {
      oyentes.add(oyente);
      return () => {
        oyentes.delete(oyente);
      };
    },
    iniciar() {
      if (iniciado || detenido) return;
      iniciado = true;
      deps.navegador.preparar();
      const manejador = crearManejadorDeTeclado({
        puerto: deps.teclado,
        estado: () => ({ entrada: estado.entrada, historial: estado.historial }),
        ahora: deps.ahora,
        despachar,
      });
      bajas.push(deps.teclado.instalar(manejador));
      bajas.push(
        deps.navegador.alCambiarLaHistoria((ubicacion) =>
          despachar({ tipo: 'historia', pathname: ubicacion.pathname, paginas: ubicacion.paginas, origen: deps.teclado.origenDeFoco() }),
        ),
      );
      const ubicacion = deps.navegador.leerUbicacion();
      despachar({ tipo: 'arrancar', pathname: ubicacion.pathname, paginas: ubicacion.paginas });
    },
    detener() {
      if (detenido) return;
      despachar({ tipo: 'desmontar' });
      detenido = true;
      for (const baja of bajas.splice(0)) baja();
      oyentes.clear();
    },
    despachar,
    onDigito: (digito) => atender({ tipo: 'digito', digito }),
    onInicio: () => atender({ tipo: 'inicio' }),
    onAtras: (accion) => atender(accion),
    onReintentar: () => despachar({ tipo: 'reintentar', origen: deps.teclado.origenDeFoco() }),
  };
}
