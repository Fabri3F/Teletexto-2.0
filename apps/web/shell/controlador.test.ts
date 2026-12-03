import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadPage, type CargaExitosa, type ErrorCarga, type Result } from '../data/pageLoader.ts';
import { TIEMPO_LIMITE_POR_INTENTO_MS, crearEsperar, crearObtener, programarConTemporizador, type RespuestaDeRed } from '../data/redDePaginas.ts';
import type { ClaseDeElemento } from '../foco.ts';
import { PLAZO_ENTRADA_MS } from '../nav/entryBuffer.ts';
import type { EventoDeTeclaDelNavegador, PuertoDeTeclado } from './adaptadorDeTeclado.ts';
import type { PuertoDelNavegador, UbicacionActual } from './adaptadorDelNavegador.ts';
import { ACCION_DE_ATRAS_EN_PANTALLA } from './Cabecera.tsx';
import { PLAZO_DE_AVISO_MS, crearControlador } from './controlador.ts';
import { avisoDe, type OrigenDeFoco } from './estadoShell.ts';
import { paginaDeEjemplo } from './vnodes.ts';

// Tarea 7.4, bloque 6: el controlador con adaptadores simulados y tiempo simulado (vi.useFakeTimers).
const entradaDelManifiesto = (numero: number) => ({ numero, titulo: `Página ${numero}`, ruta: `/p/${numero}.json`, hash: 'h', bytes: 10, umbralHoras: 6 });
const MANIFIESTO = { version: '1', generadoEn: '2026-01-01T00:00:00Z', paginas: [100, 101, 200, 400].map(entradaDelManifiesto), recursos: [] };

type Carga = Result<CargaExitosa, ErrorCarga>;
const ok = (numero: number): Carga => ({ ok: true, valor: { origen: 'red', page: paginaDeEjemplo({ numero, titulo: `Página ${numero}` }) } });
const error: Carga = { ok: false, error: { tipo: 'sin_conexion_ni_contenido', ultimoFallo: { tipo: 'red' }, cache: 'sin_version' } };
const cancelada: Carga = { ok: false, error: { tipo: 'cancelada' } };

interface LlamadaDeCarga {
  readonly numero: number;
  readonly senal: AbortSignal;
  resolver(resultado: Carga): void;
}

interface Opciones {
  /** Si es falso, la carga simulada NO responde a la cancelación: sirve para comprobar que una respuesta tardía se ignora igual. */
  readonly respetaCancelacion?: boolean;
  readonly pathname?: string;
  readonly paginasGuardadas?: unknown;
  readonly manifiesto?: 'ok' | 'fallo' | 'pendiente';
  readonly cargarPagina?: (numero: number, senal: AbortSignal) => Promise<Carga>;
}

function crearEntorno(opciones: Opciones = {}) {
  const llamadas: LlamadaDeCarga[] = [];
  const cargarPagina =
    opciones.cargarPagina ??
    vi.fn(
      (numero: number, senal: AbortSignal) =>
        new Promise<Carga>((resolver) => {
          llamadas.push({ numero, senal, resolver });
          if (opciones.respetaCancelacion !== false) senal.addEventListener('abort', () => resolver(cancelada), { once: true });
        }),
    );
  const modoDelManifiesto = opciones.manifiesto ?? 'ok';
  const cargarManifiesto = vi.fn((_senal: AbortSignal) =>
    modoDelManifiesto === 'pendiente'
      ? new Promise<Result<unknown, unknown>>(() => undefined)
      : Promise.resolve<Result<unknown, unknown>>(modoDelManifiesto === 'ok' ? { ok: true, valor: MANIFIESTO } : { ok: false, error: { tipo: 'red' } }),
  );

  const bajaDeHistoria = vi.fn();
  const bajaDeTeclado = vi.fn();
  const estadoDelEntorno = {
    ubicacion: { pathname: opciones.pathname ?? '/', paginas: opciones.paginasGuardadas } as UbicacionActual,
    manejadorDeHistoria: undefined as ((ubicacion: UbicacionActual) => void) | undefined,
    manejadorDeTeclado: undefined as ((evento: EventoDeTeclaDelNavegador) => void) | undefined,
    clase: 'otro' as ClaseDeElemento,
    origen: 'otro' as OrigenDeFoco,
  };
  const navegador: PuertoDelNavegador = {
    preparar: vi.fn(),
    leerUbicacion: () => estadoDelEntorno.ubicacion,
    historia: vi.fn(),
    historiaAtras: vi.fn(),
    alCambiarLaHistoria: vi.fn((manejador: (ubicacion: UbicacionActual) => void) => {
      estadoDelEntorno.manejadorDeHistoria = manejador;
      return bajaDeHistoria;
    }),
    titulo: vi.fn(),
    scrollAlInicio: vi.fn(),
    enfocarContenido: vi.fn(),
    ocultarPantallaDeCarga: vi.fn(),
  };
  const teclado: PuertoDeTeclado = {
    claseDelObjetivo: () => estadoDelEntorno.clase,
    origenDeFoco: () => estadoDelEntorno.origen,
    foco: { controles: () => [], idEnfocado: () => undefined, enfocar: vi.fn() },
    instalar: vi.fn((manejador: (evento: EventoDeTeclaDelNavegador) => void) => {
      estadoDelEntorno.manejadorDeTeclado = manejador;
      return bajaDeTeclado;
    }),
  };
  const controlador = crearControlador({
    cargarPagina,
    cargarManifiesto,
    programar: programarConTemporizador,
    ahora: () => Date.now(),
    teclado,
    navegador,
  });
  return { controlador, llamadas, cargarPagina, cargarManifiesto, navegador, teclado, bajaDeHistoria, bajaDeTeclado, entorno: estadoDelEntorno };
}

type Entorno = ReturnType<typeof crearEntorno>;

const tecla = (key: string, extra: Partial<Omit<EventoDeTeclaDelNavegador, 'key' | 'preventDefault'>> = {}) => ({
  key,
  preventDefault: vi.fn(),
  ...extra,
});

/** Deja correr las promesas pendientes sin avanzar el reloj. */
const vaciar = () => vi.advanceTimersByTimeAsync(0);

/** Abre la aplicación en la ruta dada y muestra la primera página. */
async function conPortada(opciones: Opciones = {}): Promise<Entorno> {
  const e = crearEntorno(opciones);
  e.controlador.iniciar();
  await vaciar();
  e.llamadas[0]?.resolver(ok(100));
  await vaciar();
  return e;
}

const escribir = (e: Entorno, numero: string): void => {
  for (const digito of numero) e.controlador.onDigito(digito);
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('robustez y suscripciones', () => {
  it('una carga cuya promesa se rechaza (no debería ocurrir: loadPage no lanza) termina como error de carga y no deja temporizadores', async () => {
    const e = crearEntorno({ cargarPagina: () => Promise.reject(new Error('inesperado')) });
    e.controlador.iniciar();
    await vaciar();
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'error_de_carga' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('los oyentes reciben el estado nuevo de cada cambio, y no se les avisa si el evento no cambió nada', async () => {
    const e = crearEntorno();
    const oyente = vi.fn();
    const baja = e.controlador.suscribir(oyente);
    e.controlador.iniciar();
    await vaciar();
    const llamadasAlIniciar = oyente.mock.calls.length;
    expect(llamadasAlIniciar).toBeGreaterThan(0);
    expect(oyente).toHaveBeenLastCalledWith(e.controlador.estado());
    // Un plazo de una solicitud que no existe no cambia nada: nadie se entera.
    e.controlador.despachar({ tipo: 'plazoDeAviso', id: 99 });
    expect(oyente).toHaveBeenCalledTimes(llamadasAlIniciar);
    e.llamadas[0]?.resolver(ok(100));
    await vaciar();
    expect(oyente.mock.calls.length).toBeGreaterThan(llamadasAlIniciar);
    expect(oyente).toHaveBeenLastCalledWith(e.controlador.estado());
    baja();
    const llamadas = oyente.mock.calls.length;
    escribir(e, '101');
    expect(oyente).toHaveBeenCalledTimes(llamadas);
  });

  it('un evento despachado desde un efecto se atiende DESPUÉS del actual: los oyentes ven cada estado en orden', async () => {
    const e = await conPortada();
    const vistos: string[] = [];
    e.controlador.suscribir((estado) => vistos.push(`${estado.mostrada?.page.numero}:${estado.entrada.digitos === '' ? 'sin' : estado.entrada.digitos}`));
    // Al poner el título (un efecto de mostrar la página) llega otro evento: un dígito.
    (e.navegador.titulo as ReturnType<typeof vi.fn>).mockImplementationOnce(() => e.controlador.onDigito('7'));
    escribir(e, '101');
    e.llamadas[1]?.resolver(ok(101));
    await vaciar();
    expect(e.controlador.estado().mostrada?.page.numero).toBe(101);
    expect(e.controlador.estado().entrada.digitos).toBe('7');
    // Primero se ve la página nueva con la entrada vacía y después el dígito: nunca se mezclan.
    const alMostrar = vistos.indexOf('101:sin');
    const conDigito = vistos.indexOf('101:7');
    expect(alMostrar).toBeGreaterThanOrEqual(0);
    expect(conDigito).toBeGreaterThan(alMostrar);
  });
});

describe('arranque', () => {
  it('prepara el navegador, escucha el teclado y el historial, pide el manifiesto y la Portada, y muestra "Cargando"', async () => {
    const e = crearEntorno();
    e.controlador.iniciar();
    await vaciar();
    expect(e.navegador.preparar).toHaveBeenCalledTimes(1);
    expect(e.teclado.instalar).toHaveBeenCalledTimes(1);
    expect(e.navegador.alCambiarLaHistoria).toHaveBeenCalledTimes(1);
    expect(e.cargarManifiesto).toHaveBeenCalledTimes(1);
    expect(e.llamadas.map((l) => l.numero)).toEqual([100]);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'cargando' });
  });

  it('iniciar dos veces no duplica nada', async () => {
    const e = crearEntorno();
    e.controlador.iniciar();
    e.controlador.iniciar();
    await vaciar();
    expect(e.teclado.instalar).toHaveBeenCalledTimes(1);
    expect(e.llamadas).toHaveLength(1);
    expect(e.cargarManifiesto).toHaveBeenCalledTimes(1);
  });

  it('al mostrar la Portada: reemplaza la entrada del historial, pone el título, sube al inicio, lleva el foco a main y oculta la pantalla de carga', async () => {
    const e = await conPortada();
    expect(e.controlador.estado().mostrada?.page.numero).toBe(100);
    expect(e.navegador.historia).toHaveBeenCalledWith('replace', '/100', [100]);
    expect(e.navegador.titulo).toHaveBeenCalledWith('Página 100 - Teletexto 2.0');
    expect(e.navegador.scrollAlInicio).toHaveBeenCalledTimes(1);
    expect(e.navegador.enfocarContenido).toHaveBeenCalledTimes(1);
    expect(e.navegador.ocultarPantallaDeCarga).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('una URL de otra página espera el manifiesto antes de pedirla (y lo pide una sola vez)', async () => {
    const e = crearEntorno({ pathname: '/101', paginasGuardadas: [100, 101] });
    e.controlador.iniciar();
    expect(e.llamadas).toHaveLength(0);
    await vaciar();
    expect(e.cargarManifiesto).toHaveBeenCalledTimes(1);
    expect(e.llamadas.map((l) => l.numero)).toEqual([101]);
    e.llamadas[0]?.resolver(ok(101));
    await vaciar();
    expect(e.controlador.estado().historial.paginas).toEqual([100, 101]);
    expect(e.navegador.historia).toHaveBeenCalledWith('replace', '/101', [100, 101]);
  });

  it('una URL que no es una página muestra "no encontrada" sin pedir ninguna página', async () => {
    const e = crearEntorno({ pathname: '/abc' });
    e.controlador.iniciar();
    await vaciar();
    expect(e.llamadas).toHaveLength(0);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'no_encontrada' });
    expect(e.navegador.ocultarPantallaDeCarga).toHaveBeenCalledTimes(1);
    expect(e.navegador.historia).not.toHaveBeenCalled();
  });
});

describe('aviso de demora a los 3 segundos (Requisito 5.5)', () => {
  it('a los 3 s sin respuesta cambia el aviso, sin cancelar ni duplicar la carga; si la respuesta llega después, se muestra la página y el aviso desaparece', async () => {
    const e = crearEntorno();
    e.controlador.iniciar();
    await vi.advanceTimersByTimeAsync(PLAZO_DE_AVISO_MS - 1);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'cargando' });
    await vi.advanceTimersByTimeAsync(1);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'demora' });
    expect(e.llamadas).toHaveLength(1);
    expect(e.llamadas[0]?.senal.aborted).toBe(false);
    expect(e.controlador.estado().mostrada).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2000);
    expect(e.llamadas).toHaveLength(1);
    e.llamadas[0]?.resolver(ok(100));
    await vaciar();
    expect(e.controlador.estado().mostrada?.page.numero).toBe(100);
    expect(avisoDe(e.controlador.estado())).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('la página anterior sigue mostrada durante la demora', async () => {
    const e = await conPortada();
    escribir(e, '101');
    await vi.advanceTimersByTimeAsync(PLAZO_DE_AVISO_MS);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'demora' });
    expect(e.controlador.estado().mostrada?.page.numero).toBe(100);
    expect(e.controlador.estado().historial.paginas).toEqual([100]);
  });

  it('si la carga termina antes de los 3 s no queda ningún temporizador ni aviso tardío', async () => {
    const e = await conPortada();
    escribir(e, '101');
    await vi.advanceTimersByTimeAsync(2000);
    e.llamadas[1]?.resolver(ok(101));
    await vaciar();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(avisoDe(e.controlador.estado())).toBeUndefined();
    expect(e.controlador.estado().mostrada?.page.numero).toBe(101);
  });

  it('un error definitivo después de la demora deja el error con "Reintentar" y conserva la página anterior', async () => {
    const e = await conPortada();
    escribir(e, '101');
    await vi.advanceTimersByTimeAsync(PLAZO_DE_AVISO_MS);
    e.llamadas[1]?.resolver(error);
    await vaciar();
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'error_de_carga' });
    expect(e.controlador.estado().mostrada?.page.numero).toBe(100);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('reintentar (decisión H7)', () => {
  it('desde la demora cancela la solicitud anterior, empieza una nueva y lleva el foco a main', async () => {
    const e = await conPortada();
    escribir(e, '101');
    await vi.advanceTimersByTimeAsync(PLAZO_DE_AVISO_MS);
    (e.navegador.enfocarContenido as ReturnType<typeof vi.fn>).mockClear();
    e.entorno.origen = 'mensaje';
    e.controlador.onReintentar();
    await vaciar();
    expect(e.navegador.enfocarContenido).toHaveBeenCalledTimes(1);
    expect(e.llamadas[1]?.senal.aborted).toBe(true);
    expect(e.llamadas.map((l) => l.numero)).toEqual([100, 101, 101]);
    expect(e.llamadas[2]?.senal.aborted).toBe(false);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'cargando' });
    expect(vi.getTimerCount()).toBe(1);
  });

  it('la respuesta tardía de la solicitud cancelada no sobrescribe a la nueva, aunque la carga no respete la cancelación', async () => {
    const e = await conPortada({ respetaCancelacion: false });
    escribir(e, '101');
    await vi.advanceTimersByTimeAsync(PLAZO_DE_AVISO_MS);
    e.controlador.onReintentar();
    await vaciar();
    e.llamadas[2]?.resolver(ok(101));
    await vaciar();
    expect(e.controlador.estado().mostrada?.page.numero).toBe(101);
    // La respuesta de la primera llega tarde, con otro contenido: se ignora.
    e.llamadas[1]?.resolver(error);
    await vaciar();
    expect(e.controlador.estado().mostrada?.page.numero).toBe(101);
    expect(avisoDe(e.controlador.estado())).toBeUndefined();
  });

  it('desde un error reintenta con el mismo número', async () => {
    const e = await conPortada();
    escribir(e, '200');
    e.llamadas[1]?.resolver(error);
    await vaciar();
    e.controlador.onReintentar();
    await vaciar();
    expect(e.llamadas.map((l) => l.numero)).toEqual([100, 200, 200]);
    e.llamadas[2]?.resolver(ok(200));
    await vaciar();
    expect(e.controlador.estado().mostrada?.page.numero).toBe(200);
    expect(avisoDe(e.controlador.estado())).toBeUndefined();
  });

  it('con la carga todavía en curso (sin aviso de demora) el botón no existe y reintentar no hace nada', async () => {
    const e = await conPortada();
    escribir(e, '101');
    e.controlador.onReintentar();
    await vaciar();
    expect(e.llamadas).toHaveLength(2);
  });
});

describe('navegar durante una solicitud', () => {
  it('pedir otra página cancela la carga y el temporizador de la anterior: solo queda una carga y un temporizador', async () => {
    const e = await conPortada();
    escribir(e, '101');
    expect(vi.getTimerCount()).toBe(1);
    escribir(e, '200');
    await vaciar();
    expect(e.llamadas.map((l) => l.numero)).toEqual([100, 101, 200]);
    expect(e.llamadas[1]?.senal.aborted).toBe(true);
    expect(e.llamadas[2]?.senal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    // El aviso de la primera no dispara: a los 3 s desde la SEGUNDA solicitud sí.
    await vi.advanceTimersByTimeAsync(PLAZO_DE_AVISO_MS);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'demora' });
    expect(e.controlador.estado().solicitud?.numero).toBe(200);
  });

  it('la respuesta tardía de la página anterior no sobrescribe a la reciente (la carga cancelada no consulta nada ni cambia el estado)', async () => {
    const e = await conPortada({ respetaCancelacion: false });
    escribir(e, '101');
    escribir(e, '200');
    await vaciar();
    e.llamadas[2]?.resolver(ok(200));
    await vaciar();
    e.llamadas[1]?.resolver(ok(101));
    await vaciar();
    expect(e.controlador.estado().mostrada?.page.numero).toBe(200);
    expect(e.controlador.estado().historial.paginas).toEqual([100, 200]);
  });

  it('pedir la misma página mientras sigue en vuelo no duplica la solicitud (decisión H8)', async () => {
    const e = await conPortada();
    escribir(e, '101');
    escribir(e, '101');
    await vaciar();
    expect(e.llamadas.map((l) => l.numero)).toEqual([100, 101]);
    expect(e.llamadas[1]?.senal.aborted).toBe(false);
  });

  it('un número que no existe cancela la carga en curso, muestra "no encontrada" y conserva la página', async () => {
    const e = await conPortada();
    escribir(e, '101');
    escribir(e, '999');
    await vaciar();
    expect(e.llamadas[1]?.senal.aborted).toBe(true);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'no_encontrada' });
    expect(e.controlador.estado().mostrada?.page.numero).toBe(100);
    expect(vi.getTimerCount()).toBe(0);
    expect(e.navegador.historia).toHaveBeenCalledTimes(1);
  });

  it('cada solicitud tiene su propia señal de cancelación', async () => {
    const e = await conPortada();
    escribir(e, '101');
    escribir(e, '200');
    escribir(e, '400');
    await vaciar();
    const senales = e.llamadas.map((l) => l.senal);
    expect(new Set(senales).size).toBe(senales.length);
    expect(senales.map((s) => s.aborted)).toEqual([false, true, true, false]);
  });
});

describe('desmontar', () => {
  it('cancela la carga y los temporizadores, deja de escuchar y no atiende nada más', async () => {
    const e = await conPortada();
    escribir(e, '10');
    escribir(e, '1');
    await vaciar();
    e.controlador.onDigito('2');
    const oyente = vi.fn();
    e.controlador.suscribir(oyente);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    e.controlador.detener();
    oyente.mockClear();
    expect(e.llamadas[1]?.senal.aborted).toBe(true);
    // La carga que ya había terminado no se toca.
    expect(e.llamadas[0]?.senal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(e.bajaDeTeclado).toHaveBeenCalledTimes(1);
    expect(e.bajaDeHistoria).toHaveBeenCalledTimes(1);
    const antes = e.controlador.estado();
    const llamadasAntes = e.llamadas.length;
    // Nada de lo que llegue después tiene efecto.
    e.llamadas[1]?.resolver(ok(101));
    e.entorno.manejadorDeHistoria?.({ pathname: '/200', paginas: [200] });
    e.entorno.manejadorDeTeclado?.(tecla('5'));
    e.controlador.onDigito('7');
    e.controlador.onInicio();
    e.controlador.onReintentar();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(e.controlador.estado()).toBe(antes);
    expect(e.llamadas).toHaveLength(llamadasAntes);
    expect(oyente).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('desmontar con la carga en demora y con el plazo de la entrada pendiente no deja nada vivo', async () => {
    const e = await conPortada();
    escribir(e, '101');
    await vi.advanceTimersByTimeAsync(PLAZO_DE_AVISO_MS);
    e.controlador.onDigito('4');
    e.controlador.detener();
    expect(vi.getTimerCount()).toBe(0);
    expect(e.llamadas[1]?.senal.aborted).toBe(true);
  });

  it('detener dos veces es inofensivo', async () => {
    const e = await conPortada();
    e.controlador.detener();
    e.controlador.detener();
    expect(e.bajaDeTeclado).toHaveBeenCalledTimes(1);
  });

  it('el manifiesto en curso también se cancela', async () => {
    const e = crearEntorno({ manifiesto: 'pendiente', pathname: '/101' });
    e.controlador.iniciar();
    await vaciar();
    const senal = e.cargarManifiesto.mock.calls[0]?.[0];
    expect(senal?.aborted).toBe(false);
    e.controlador.detener();
    expect(senal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('teclado en pantalla y teclado físico (la entrada de dígitos)', () => {
  it('las teclas en pantalla muestran los dígitos y el tercero pide la página', async () => {
    const e = await conPortada();
    e.controlador.onDigito('1');
    expect(e.controlador.estado().entrada.digitos).toBe('1');
    e.controlador.onDigito('0');
    expect(e.controlador.estado().entrada.digitos).toBe('10');
    expect(e.llamadas).toHaveLength(1);
    e.controlador.onDigito('1');
    await vaciar();
    expect(e.controlador.estado().entrada.digitos).toBe('');
    expect(e.llamadas.map((l) => l.numero)).toEqual([100, 101]);
  });

  it('el teclado físico y el de pantalla producen el mismo resultado', async () => {
    const fisico = await conPortada();
    const manejador = fisico.entorno.manejadorDeTeclado;
    for (const digito of '101') manejador?.(tecla(digito));
    await vaciar();
    const pantalla = await conPortada();
    escribir(pantalla, '101');
    await vaciar();
    expect(fisico.llamadas.map((l) => l.numero)).toEqual(pantalla.llamadas.map((l) => l.numero));
    expect(fisico.controlador.estado().entrada).toEqual(pantalla.controlador.estado().entrada);
  });

  it('a los 5 s sin un dígito nuevo se descartan los dígitos y no queda temporizador (Requisito 5.10)', async () => {
    const e = await conPortada();
    e.controlador.onDigito('1');
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(PLAZO_ENTRADA_MS - 1);
    expect(e.controlador.estado().entrada.digitos).toBe('1');
    await vi.advanceTimersByTimeAsync(1);
    expect(e.controlador.estado().entrada.digitos).toBe('');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cada dígito reinicia el plazo de 5 s', async () => {
    const e = await conPortada();
    e.controlador.onDigito('1');
    await vi.advanceTimersByTimeAsync(4000);
    e.controlador.onDigito('0');
    await vi.advanceTimersByTimeAsync(4000);
    expect(e.controlador.estado().entrada.digitos).toBe('10');
    await vi.advanceTimersByTimeAsync(1000);
    expect(e.controlador.estado().entrada.digitos).toBe('');
  });

  it('completar el tercer dígito cancela el temporizador del plazo', async () => {
    const e = await conPortada();
    escribir(e, '101');
    // Solo queda el aviso de demora de la solicitud: el plazo de la entrada ya no corre.
    expect(vi.getTimerCount()).toBe(1);
  });

  it('un dígito cuyo número no existe (por ejemplo 012) muestra "no encontrada" sin pedir nada', async () => {
    const e = await conPortada();
    escribir(e, '012');
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'no_encontrada' });
    expect(e.llamadas).toHaveLength(1);
  });

  it('un dígito que no se interpreta (campo editable, modificador, composición, repetición) no cambia nada', async () => {
    const e = await conPortada();
    const antes = e.controlador.estado();
    e.entorno.clase = 'entrada';
    const enCampo = tecla('1');
    e.entorno.manejadorDeTeclado?.(enCampo);
    e.entorno.clase = 'otro';
    for (const extra of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { isComposing: true }, { repeat: true }, { defaultPrevented: true }]) {
      const evento = tecla('1', extra);
      e.entorno.manejadorDeTeclado?.(evento);
      expect(evento.preventDefault).not.toHaveBeenCalled();
    }
    expect(enCampo.preventDefault).not.toHaveBeenCalled();
    expect(e.controlador.estado()).toBe(antes);
  });

  it('Enter en un botón o enlace no se intercepta; Enter fuera de un control no hace nada', async () => {
    const e = await conPortada();
    const antes = e.controlador.estado();
    e.entorno.clase = 'interactivo';
    const enBoton = tecla('Enter');
    e.entorno.manejadorDeTeclado?.(enBoton);
    expect(enBoton.preventDefault).not.toHaveBeenCalled();
    e.entorno.clase = 'otro';
    const enCuerpo = tecla('Enter');
    e.entorno.manejadorDeTeclado?.(enCuerpo);
    expect(enCuerpo.preventDefault).not.toHaveBeenCalled();
    expect(e.controlador.estado().entrada).toBe(antes.entrada);
    expect(e.llamadas).toHaveLength(1);
  });

  it('el mismo evento no se procesa dos veces', async () => {
    const e = await conPortada();
    const evento = tecla('1');
    e.entorno.manejadorDeTeclado?.(evento);
    e.entorno.manejadorDeTeclado?.(evento);
    expect(e.controlador.estado().entrada.digitos).toBe('1');
  });

  it('Escape con dígitos pendientes los descarta y se atiende; sin dígitos no se intercepta', async () => {
    const e = await conPortada();
    e.controlador.onDigito('1');
    const con = tecla('Escape');
    e.entorno.manejadorDeTeclado?.(con);
    expect(con.preventDefault).toHaveBeenCalledTimes(1);
    expect(e.controlador.estado().entrada.digitos).toBe('');
    expect(vi.getTimerCount()).toBe(0);
    const sin = tecla('Escape');
    e.entorno.manejadorDeTeclado?.(sin);
    expect(sin.preventDefault).not.toHaveBeenCalled();
  });
});

describe('Inicio y Atrás (decisiones H9 y H11)', () => {
  it('Inicio pide la Portada y, desde otra página, añade una entrada al historial', async () => {
    const e = await conPortada();
    escribir(e, '101');
    e.llamadas[1]?.resolver(ok(101));
    await vaciar();
    e.controlador.onInicio();
    await vaciar();
    expect(e.llamadas.map((l) => l.numero)).toEqual([100, 101, 100]);
    e.llamadas[2]?.resolver(ok(100));
    await vaciar();
    expect(e.controlador.estado().historial.paginas).toEqual([100, 101, 100]);
    expect(e.navegador.historia).toHaveBeenLastCalledWith('push', '/100', [100, 101, 100]);
  });

  it('Home descarta los dígitos pendientes y va a la Portada', async () => {
    const e = await conPortada();
    escribir(e, '101');
    e.llamadas[1]?.resolver(ok(101));
    await vaciar();
    e.controlador.onDigito('4');
    e.entorno.manejadorDeTeclado?.(tecla('Home'));
    await vaciar();
    expect(e.controlador.estado().entrada.digitos).toBe('');
    expect(e.llamadas.at(-1)?.numero).toBe(100);
  });

  it('"Atrás" con página anterior pide history.back() y NO carga: el popstate carga la página, sin añadir nada al historial', async () => {
    const e = await conPortada();
    escribir(e, '101');
    e.llamadas[1]?.resolver(ok(101));
    await vaciar();
    const escrituras = (e.navegador.historia as ReturnType<typeof vi.fn>).mock.calls.length;
    e.controlador.onAtras(ACCION_DE_ATRAS_EN_PANTALLA);
    await vaciar();
    expect(e.navegador.historiaAtras).toHaveBeenCalledTimes(1);
    expect(e.llamadas).toHaveLength(2);
    // El navegador responde con popstate y la pila guardada de esa entrada.
    e.entorno.manejadorDeHistoria?.({ pathname: '/100', paginas: [100] });
    await vaciar();
    expect(e.llamadas.map((l) => l.numero)).toEqual([100, 101, 100]);
    e.llamadas[2]?.resolver(ok(100));
    await vaciar();
    expect(e.controlador.estado().mostrada?.page.numero).toBe(100);
    expect(e.controlador.estado().historial.paginas).toEqual([100]);
    expect((e.navegador.historia as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(escrituras);
  });

  it('"Atrás" sin página anterior no hace nada (Requisito 5.8) y nunca saca al usuario de la aplicación', async () => {
    const e = await conPortada();
    e.controlador.onAtras(ACCION_DE_ATRAS_EN_PANTALLA);
    await vaciar();
    expect(e.navegador.historiaAtras).not.toHaveBeenCalled();
    expect(e.llamadas).toHaveLength(1);
  });

  it('Backspace con dígitos pendientes no navega ni borra: se atiende la tecla (Requisito 5.7)', async () => {
    const e = await conPortada();
    escribir(e, '101');
    e.llamadas[1]?.resolver(ok(101));
    await vaciar();
    e.controlador.onDigito('4');
    const evento = tecla('Backspace');
    e.entorno.manejadorDeTeclado?.(evento);
    expect(evento.preventDefault).toHaveBeenCalledTimes(1);
    expect(e.navegador.historiaAtras).not.toHaveBeenCalled();
    expect(e.controlador.estado().entrada.digitos).toBe('4');
  });

  it('BrowserBack con dígitos pendientes los descarta y retrocede', async () => {
    const e = await conPortada();
    escribir(e, '101');
    e.llamadas[1]?.resolver(ok(101));
    await vaciar();
    e.controlador.onDigito('4');
    const evento = tecla('BrowserBack');
    e.entorno.manejadorDeTeclado?.(evento);
    expect(evento.preventDefault).toHaveBeenCalledTimes(1);
    expect(e.navegador.historiaAtras).toHaveBeenCalledTimes(1);
    expect(e.controlador.estado().entrada.digitos).toBe('');
  });

  it('Backspace y BrowserBack sin dígitos pendientes retroceden los dos', async () => {
    for (const key of ['Backspace', 'BrowserBack']) {
      const e = await conPortada();
      escribir(e, '101');
      e.llamadas[1]?.resolver(ok(101));
      await vaciar();
      e.entorno.manejadorDeTeclado?.(tecla(key));
      expect(e.navegador.historiaAtras).toHaveBeenCalledTimes(1);
    }
  });

  it('un popstate (Atrás o Adelante del navegador) nunca produce pushState ni replaceState', async () => {
    const e = await conPortada();
    escribir(e, '101');
    e.llamadas[1]?.resolver(ok(101));
    await vaciar();
    const escrituras = (e.navegador.historia as ReturnType<typeof vi.fn>).mock.calls.length;
    for (const [ruta, pila] of [
      ['/100', [100]],
      ['/101', [100, 101]],
      ['/100', [100]],
    ] as const) {
      e.entorno.manejadorDeHistoria?.({ pathname: ruta, paginas: [...pila] });
      await vaciar();
      e.llamadas.at(-1)?.resolver(ok(Number(ruta.slice(1))));
      await vaciar();
      expect(e.controlador.estado().historial.paginas).toEqual(pila);
    }
    expect((e.navegador.historia as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(escrituras);
  });

  it('el foco de un popstate sigue la misma regla: con el foco en el teclado o la cabecera no se mueve; en otro lugar pasa a main', async () => {
    for (const [origen, veces] of [['persistente', 0], ['otro', 1]] as const) {
      const e = await conPortada();
      escribir(e, '101');
      e.llamadas[1]?.resolver(ok(101));
      await vaciar();
      (e.navegador.enfocarContenido as ReturnType<typeof vi.fn>).mockClear();
      e.entorno.origen = origen;
      e.entorno.manejadorDeHistoria?.({ pathname: '/100', paginas: [100] });
      await vaciar();
      e.llamadas[2]?.resolver(ok(100));
      await vaciar();
      expect(e.navegador.enfocarContenido).toHaveBeenCalledTimes(veces);
    }
  });

  it('un popstate durante una carga la cancela y carga la página del historial', async () => {
    const e = await conPortada();
    escribir(e, '200');
    e.entorno.manejadorDeHistoria?.({ pathname: '/100', paginas: [100] });
    await vaciar();
    expect(e.llamadas[1]?.senal.aborted).toBe(true);
    expect(e.llamadas.at(-1)?.numero).toBe(100);
  });
});

describe('el foco (decisión H9)', () => {
  it('con el foco en el teclado en pantalla o la cabecera, al mostrar la página no se mueve', async () => {
    const e = await conPortada();
    (e.navegador.enfocarContenido as ReturnType<typeof vi.fn>).mockClear();
    e.entorno.origen = 'persistente';
    escribir(e, '101');
    e.llamadas[1]?.resolver(ok(101));
    await vaciar();
    expect(e.navegador.enfocarContenido).not.toHaveBeenCalled();
    expect(e.navegador.scrollAlInicio).toHaveBeenCalledTimes(2);
  });

  it('con el foco en el cuerpo o en el contenido, pasa a main al mostrar la página', async () => {
    const e = await conPortada();
    (e.navegador.enfocarContenido as ReturnType<typeof vi.fn>).mockClear();
    e.entorno.origen = 'otro';
    escribir(e, '101');
    e.llamadas[1]?.resolver(ok(101));
    await vaciar();
    expect(e.navegador.enfocarContenido).toHaveBeenCalledTimes(1);
  });

  it('un error, una demora y "no encontrada" no mueven el foco', async () => {
    const e = await conPortada();
    (e.navegador.enfocarContenido as ReturnType<typeof vi.fn>).mockClear();
    escribir(e, '101');
    await vi.advanceTimersByTimeAsync(PLAZO_DE_AVISO_MS);
    e.llamadas[1]?.resolver(error);
    await vaciar();
    escribir(e, '999');
    expect(e.navegador.enfocarContenido).not.toHaveBeenCalled();
  });

  it('un botón de un mensaje (Reintentar) lleva el foco a main al pulsarlo, antes de que el botón desaparezca', async () => {
    const e = await conPortada();
    escribir(e, '101');
    e.llamadas[1]?.resolver(error);
    await vaciar();
    (e.navegador.enfocarContenido as ReturnType<typeof vi.fn>).mockClear();
    e.entorno.origen = 'mensaje';
    e.controlador.onReintentar();
    expect(e.navegador.enfocarContenido).toHaveBeenCalledTimes(1);
  });
});

describe('el manifiesto (decisión H13)', () => {
  it('si falla, una URL de otra página da un error de carga (no "no encontrada") y Reintentar lo vuelve a pedir', async () => {
    const e = crearEntorno({ pathname: '/101', manifiesto: 'fallo' });
    e.controlador.iniciar();
    await vaciar();
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'error_de_carga' });
    expect(e.llamadas).toHaveLength(0);
    e.controlador.onReintentar();
    await vaciar();
    expect(e.cargarManifiesto).toHaveBeenCalledTimes(2);
  });

  it('si falla, la Portada se muestra igual (no necesita el manifiesto)', async () => {
    const e = crearEntorno({ manifiesto: 'fallo' });
    e.controlador.iniciar();
    await vaciar();
    e.llamadas[0]?.resolver(ok(100));
    await vaciar();
    expect(e.controlador.estado().mostrada?.page.numero).toBe(100);
    expect(avisoDe(e.controlador.estado())).toBeUndefined();
  });
});

describe('política de reintentos de 7.1 intacta, con loadPage real y tiempo simulado', () => {
  interface Intentos {
    readonly tiempos: number[];
    readonly fetch: ReturnType<typeof vi.fn>;
    readonly leerCache: ReturnType<typeof vi.fn>;
  }

  /** Un entorno con `loadPage` de verdad y una red simulada que responde según `respuesta(numeroDeIntento)`. */
  function conLoadPage(respuesta: (intento: number) => Promise<RespuestaDeRed>, opciones: Opciones = {}): { e: Entorno; i: Intentos } {
    const t0 = Date.now();
    const tiempos: number[] = [];
    const fetch = vi.fn((_url: string, _init: unknown) => {
      tiempos.push(Date.now() - t0);
      return respuesta(tiempos.length);
    });
    const leerCache = vi.fn(() => Promise.resolve({ tipo: 'ausente' } as const));
    const dependencias = { solicitar: fetch, programar: programarConTemporizador, ahora: () => Date.now() };
    const obtener = crearObtener(dependencias);
    const esperar = crearEsperar(programarConTemporizador);
    const e = crearEntorno({ ...opciones, cargarPagina: (numero, senal) => loadPage(numero, { obtener, leerCache, esperar, senal }) });
    return { e, i: { tiempos, fetch, leerCache } };
  }

  const falla = (): Promise<RespuestaDeRed> => Promise.reject(new TypeError('sin red'));
  const respuestaOk = (numero: number): RespuestaDeRed => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: () => Promise.resolve(JSON.parse(JSON.stringify(paginaDeEjemplo({ numero })))),
  });

  it('cuatro intentos a los 0, 1, 3 y 7 s; el aviso a los 3 s; el error definitivo recién al final', async () => {
    const { e, i } = conLoadPage(falla);
    e.controlador.iniciar();
    await vi.advanceTimersByTimeAsync(2999);
    expect(i.tiempos).toEqual([0, 1000]);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'cargando' });
    await vi.advanceTimersByTimeAsync(1);
    await vaciar();
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'demora' });
    expect(i.tiempos).toEqual([0, 1000, 3000]);
    await vi.advanceTimersByTimeAsync(3999);
    expect(i.tiempos).toEqual([0, 1000, 3000]);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'demora' });
    await vi.advanceTimersByTimeAsync(1);
    await vaciar();
    expect(i.tiempos).toEqual([0, 1000, 3000, 7000]);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'error_de_carga' });
    expect(i.leerCache).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(i.fetch).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('si la red responde en el tercer intento (después del aviso) se muestra la página y desaparece el aviso, sin pedir de más', async () => {
    const { e, i } = conLoadPage((intento) => (intento < 3 ? falla() : Promise.resolve(respuestaOk(100))));
    e.controlador.iniciar();
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(0);
    expect(i.tiempos).toEqual([0, 1000, 3000]);
    expect(e.controlador.estado().mostrada?.page.numero).toBe(100);
    expect(avisoDe(e.controlador.estado())).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(i.fetch).toHaveBeenCalledTimes(3);
    expect(i.leerCache).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Reintentar desde el aviso cancela la operación anterior (ni más intentos ni caché) y empieza otra completa', async () => {
    const { e, i } = conLoadPage(falla);
    e.controlador.iniciar();
    await vi.advanceTimersByTimeAsync(3000);
    expect(i.tiempos).toEqual([0, 1000, 3000]);
    e.entorno.origen = 'mensaje';
    e.controlador.onReintentar();
    await vi.advanceTimersByTimeAsync(0);
    // La operación anterior estaba esperando 4 s antes del cuarto intento: ya no lo hace.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(i.tiempos).toEqual([0, 1000, 3000, 3000, 4000, 6000, 10_000]);
    expect(i.leerCache).toHaveBeenCalledTimes(1);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'error_de_carga' });
  });

  it('navegar a otra página cancela la operación en curso: no hay más intentos de la anterior ni se consulta su caché', async () => {
    const { e, i } = conLoadPage((intento) => (intento <= 2 ? falla() : Promise.resolve(respuestaOk(200))));
    e.controlador.iniciar();
    await vi.advanceTimersByTimeAsync(1000);
    expect(i.tiempos).toEqual([0, 1000]);
    // El usuario pide la 200 mientras la Portada espera para su tercer intento.
    escribir(e, '200');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(i.fetch.mock.calls.map((c) => c[0])).toEqual(['/p/100.json', '/p/100.json', '/p/200.json']);
    expect(i.leerCache).not.toHaveBeenCalled();
    expect(e.controlador.estado().mostrada?.page.numero).toBe(200);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('desmontar durante las esperas cancela la operación: ningún intento más, ninguna caché, ningún temporizador', async () => {
    const { e, i } = conLoadPage(falla);
    e.controlador.iniciar();
    await vi.advanceTimersByTimeAsync(1500);
    e.controlador.detener();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(i.tiempos).toEqual([0, 1000]);
    expect(i.leerCache).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('con el límite aprobado de 5 000 ms por intento y el aviso de demora de 3 s', () => {
  /** Un `fetch` que no responde nunca por sí solo y termina si le cancelan la señal. Guarda el instante de cada intento y su señal. */
  function redColgada() {
    const t0 = Date.now();
    const inicios: number[] = [];
    const senales: AbortSignal[] = [];
    const fetch = vi.fn(
      (_url: string, init: { signal: AbortSignal; headers: Readonly<Record<string, string>> }) =>
        new Promise<RespuestaDeRed>((_resolver, rechazar) => {
          inicios.push(Date.now() - t0);
          senales.push(init.signal);
          init.signal.addEventListener('abort', () => rechazar(new DOMException('abortado', 'AbortError')), { once: true });
        }),
    );
    const leerCache = vi.fn(() => Promise.resolve({ tipo: 'ausente' } as const));
    const dependencias = { solicitar: fetch, programar: programarConTemporizador, ahora: () => Date.now(), tiempoLimitePorIntentoMs: TIEMPO_LIMITE_POR_INTENTO_MS };
    const obtener = crearObtener(dependencias);
    const esperar = crearEsperar(programarConTemporizador);
    const e = crearEntorno({ cargarPagina: (numero, senal) => loadPage(numero, { obtener, leerCache, esperar, senal }) });
    return { e, inicios, senales, leerCache };
  }

  it('a los 3 s aparece el aviso de demora SIN cancelar el intento, que sigue hasta agotarse a los 5 s; después se reintenta (el aviso no cancela nada)', async () => {
    const { e, inicios, senales } = redColgada();
    e.controlador.iniciar();
    await vi.advanceTimersByTimeAsync(2999);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'cargando' });
    await vi.advanceTimersByTimeAsync(1);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'demora' });
    expect(senales[0]?.aborted).toBe(false);
    expect(inicios).toEqual([0]);
    await vi.advanceTimersByTimeAsync(2000);
    // A los 5 s el intento se agota (fallo transitorio), pero el error definitivo no llega todavía: sigue el aviso de demora y la espera de 1 s.
    expect(senales[0]?.aborted).toBe(true);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'demora' });
    expect(inicios).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(inicios).toEqual([0, 6000]);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'demora' });
  });

  it('el error definitivo llega a los 27 s: cuatro intentos, esperas de 1, 2 y 4 s y la consulta de la caché una sola vez', async () => {
    const { e, inicios, leerCache } = redColgada();
    e.controlador.iniciar();
    await vi.advanceTimersByTimeAsync(27_000 - 1);
    expect(inicios).toEqual([0, 6000, 13_000, 22_000]);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'demora' });
    expect(leerCache).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await vaciar();
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'error_de_carga' });
    expect(leerCache).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(inicios).toHaveLength(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Reintentar desde el aviso interrumpe de inmediato el intento en curso (sin esperar sus 5 s) y empieza una operación completa nueva', async () => {
    const { e, inicios, senales, leerCache } = redColgada();
    e.controlador.iniciar();
    await vi.advanceTimersByTimeAsync(4000);
    e.entorno.origen = 'mensaje';
    e.controlador.onReintentar();
    await vaciar();
    expect(senales[0]?.aborted).toBe(true);
    expect(inicios).toEqual([0, 4000]);
    await vi.advanceTimersByTimeAsync(27_000);
    await vaciar();
    expect(inicios).toEqual([0, 4000, 10_000, 17_000, 26_000]);
    expect(leerCache).toHaveBeenCalledTimes(1);
    expect(avisoDe(e.controlador.estado())).toEqual({ tipo: 'error_de_carga' });
  });

  it('navegar a otra página durante la espera entre intentos la interrumpe de inmediato: no hay más intentos de la anterior ni caché', async () => {
    const { e, inicios, senales, leerCache } = redColgada();
    e.controlador.iniciar();
    await vi.advanceTimersByTimeAsync(5500);
    expect(inicios).toEqual([0]);
    e.controlador.onDigito('2');
    e.controlador.onDigito('0');
    e.controlador.onDigito('0');
    await vaciar();
    expect(senales[0]?.aborted).toBe(true);
    expect(inicios).toEqual([0, 5500]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(senales[1]?.aborted).toBe(true);
    expect(leerCache).not.toHaveBeenCalled();
  });

  it('desmontar interrumpe de inmediato el intento y deja los temporizadores en cero', async () => {
    const { e, senales, leerCache } = redColgada();
    e.controlador.iniciar();
    await vi.advanceTimersByTimeAsync(2000);
    e.controlador.detener();
    // La señal se cancela en el acto; el temporizador del límite se retira cuando el fetch cancelado termina de rechazarse (un instante después).
    expect(senales[0]?.aborted).toBe(true);
    await vaciar();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(leerCache).not.toHaveBeenCalled();
  });
});