import { describe, expect, it } from 'vitest';
import type { CargaExitosa, ErrorCarga, Result } from '../data/pageLoader.ts';
import { PLAZO_ENTRADA_MS, entradaVacia, push } from '../nav/entryBuffer.ts';
import { actual } from '../nav/history.ts';
import {
  avisoDe,
  crearEstadoInicial,
  reducir,
  restaurarHistorial,
  tituloDelDocumento,
  type EfectoShell,
  type EstadoShell,
  type EventoShell,
  type OrigenDeFoco,
} from './estadoShell.ts';
import { paginaDeEjemplo } from './vnodes.ts';

// Tarea 7.4, bloque 6: el reductor del shell, con ejemplos concretos (las propiedades están en estadoShellPropiedad.test.ts).
const entradaDelManifiesto = (numero: number) => ({ numero, titulo: `Página ${numero}`, ruta: `/p/${numero}.json`, hash: 'h', bytes: 10, umbralHoras: 6 });
const MANIFIESTO = { version: '1', generadoEn: '2026-01-01T00:00:00Z', paginas: [100, 101, 200, 400].map(entradaDelManifiesto), recursos: [] };

const ok = (numero: number, extra: Partial<CargaExitosa> = {}): Result<CargaExitosa, ErrorCarga> => ({
  ok: true,
  valor: { origen: 'red', page: paginaDeEjemplo({ numero, titulo: `Página ${numero}` }), ...extra } as CargaExitosa,
});
const error: Result<CargaExitosa, ErrorCarga> = { ok: false, error: { tipo: 'sin_conexion_ni_contenido', ultimoFallo: { tipo: 'red' }, cache: 'sin_version' } };
const cancelada: Result<CargaExitosa, ErrorCarga> = { ok: false, error: { tipo: 'cancelada' } };

const navegar = (numero: number, motivo: 'digitos' | 'inicio' = 'digitos', origen: OrigenDeFoco = 'otro'): EventoShell => ({
  tipo: 'accion',
  resultado: { entrada: entradaVacia, efecto: { tipo: 'navegar', numero, motivo } },
  origen,
  ahora: 1000,
});

/** Aplica los eventos en orden y devuelve el estado final y todos los efectos, en orden. */
function correr(eventos: readonly EventoShell[], inicial: EstadoShell = crearEstadoInicial()): { estado: EstadoShell; efectos: EfectoShell[]; pasos: EfectoShell[][] } {
  let estado = inicial;
  const efectos: EfectoShell[] = [];
  const pasos: EfectoShell[][] = [];
  for (const evento of eventos) {
    const t = reducir(estado, evento);
    estado = t.estado;
    efectos.push(...t.efectos);
    pasos.push([...t.efectos]);
  }
  return { estado, efectos, pasos };
}
const tipos = (efectos: readonly EfectoShell[]): string[] => efectos.map((e) => e.tipo);
/** Toda acción del teclado reprograma el plazo de la entrada (`vencimiento`): estas pruebas miran los demás efectos. */
const sinVencimiento = (efectos: readonly EfectoShell[]): EfectoShell[] => efectos.filter((e) => e.tipo !== 'vencimiento');

const ARRANQUE_PORTADA: EventoShell = { tipo: 'arrancar', pathname: '/', paginas: undefined };
const MANIFIESTO_LISTO: EventoShell = { tipo: 'manifiestoListo', manifiesto: MANIFIESTO };
/** La Portada ya mostrada y el manifiesto cargado: el punto de partida de la mayoría de los casos. */
const conPortada = (): EstadoShell => correr([ARRANQUE_PORTADA, MANIFIESTO_LISTO, { tipo: 'cargaCompletada', id: 1, resultado: ok(100) }]).estado;

describe('arrancar', () => {
  it('con "/" pide el manifiesto y la Portada, y programa el aviso de demora: no hace falta el manifiesto para la Portada', () => {
    const { estado, efectos } = correr([ARRANQUE_PORTADA]);
    expect(efectos).toEqual([
      { tipo: 'pedirManifiesto' },
      { tipo: 'programarAviso', id: 1 },
      { tipo: 'cargar', id: 1, numero: 100 },
    ]);
    expect(estado.solicitud).toMatchObject({ id: 1, numero: 100, motivo: 'inicial', fase: 'cargando', esperaManifiesto: false });
    expect(avisoDe(estado)).toEqual({ tipo: 'cargando' });
    expect(estado.mostrada).toBeUndefined();
    expect(estado.arrancado).toBe(true);
  });

  it.each(['/100', '/100/'])('con %s abre la Portada', (pathname) => {
    expect(correr([{ tipo: 'arrancar', pathname, paginas: undefined }]).estado.solicitud?.numero).toBe(100);
  });

  it('con "/101" espera el manifiesto (una sola petición) y después carga la página', () => {
    const { estado, efectos } = correr([{ tipo: 'arrancar', pathname: '/101', paginas: undefined }]);
    expect(efectos).toEqual([{ tipo: 'pedirManifiesto' }, { tipo: 'programarAviso', id: 1 }]);
    expect(estado.solicitud).toMatchObject({ numero: 101, esperaManifiesto: true, fase: 'cargando' });
    const t = reducir(estado, MANIFIESTO_LISTO);
    expect(t.efectos).toEqual([{ tipo: 'cargar', id: 1, numero: 101 }]);
    expect(t.estado.solicitud).toMatchObject({ esperaManifiesto: false, fase: 'cargando' });
    expect(t.estado.manifiestoEstado).toBe('listo');
  });

  it.each(['/abc', '/099', '/1000', '/101.json', '/p/101.json'])('con una ruta que no es una página (%s): "Página no encontrada" sin pedir ninguna página (Requisito 5.13)', (pathname) => {
    const { estado, efectos } = correr([{ tipo: 'arrancar', pathname, paginas: undefined }]);
    expect(estado.noEncontrada).toBe(true);
    expect(estado.solicitud).toBeUndefined();
    expect(avisoDe(estado)).toEqual({ tipo: 'no_encontrada' });
    expect(tipos(efectos)).toEqual(['pedirManifiesto', 'ocultarPantallaDeCarga']);
  });

  it('no arranca dos veces', () => {
    const una = correr([ARRANQUE_PORTADA]).estado;
    const t = reducir(una, ARRANQUE_PORTADA);
    expect(t.estado).toBe(una);
    expect(t.efectos).toEqual([]);
  });

  it('usa la pila guardada en el historial si coincide con la página (recarga)', () => {
    const { estado } = correr([{ tipo: 'arrancar', pathname: '/101', paginas: [100, 101] }]);
    expect(estado.solicitud?.historialDestino?.paginas).toEqual([100, 101]);
  });
});

describe('mostrar una página', () => {
  it('la Portada inicial: la muestra, reemplaza la entrada del historial, pone el título y oculta la pantalla de carga', () => {
    const { estado, pasos } = correr([ARRANQUE_PORTADA, { tipo: 'cargaCompletada', id: 1, resultado: ok(100) }]);
    expect(estado.mostrada?.page.numero).toBe(100);
    expect(estado.mostrada?.origen).toBe('red');
    expect(estado.solicitud).toBeUndefined();
    expect(estado.historial.paginas).toEqual([100]);
    expect(avisoDe(estado)).toBeUndefined();
    expect(pasos[1]).toEqual([
      { tipo: 'cancelarAviso', id: 1 },
      { tipo: 'historia', modo: 'replace', url: '/100', paginas: [100] },
      { tipo: 'titulo', texto: 'Página 100 - Teletexto 2.0' },
      { tipo: 'scrollAlInicio' },
      { tipo: 'foco' },
      { tipo: 'ocultarPantallaDeCarga' },
    ]);
  });

  it('una navegación por dígitos añade una entrada al historial, solo después de mostrar la página', () => {
    const base = conPortada();
    const pedida = reducir(base, navegar(101));
    expect(tipos(sinVencimiento(pedida.efectos))).toEqual(['programarAviso', 'cargar']);
    expect(pedida.estado.historial).toBe(base.historial);
    expect(pedida.estado.mostrada).toBe(base.mostrada);
    const mostrada = reducir(pedida.estado, { tipo: 'cargaCompletada', id: 2, resultado: ok(101) });
    expect(mostrada.efectos).toContainEqual({ tipo: 'historia', modo: 'push', url: '/101', paginas: [100, 101] });
    expect(mostrada.estado.historial.paginas).toEqual([100, 101]);
    expect(actual(mostrada.estado.historial)).toBe(101);
    expect(mostrada.efectos).not.toContainEqual({ tipo: 'ocultarPantallaDeCarga' });
  });

  it('volver a pedir la página mostrada la recarga y reemplaza la entrada del historial, sin duplicarla (Requisito 7.12)', () => {
    const base = conPortada();
    const pedida = reducir(base, navegar(100, 'inicio'));
    expect(tipos(sinVencimiento(pedida.efectos))).toEqual(['programarAviso', 'cargar']);
    const mostrada = reducir(pedida.estado, { tipo: 'cargaCompletada', id: 2, resultado: ok(100) });
    expect(mostrada.efectos).toContainEqual({ tipo: 'historia', modo: 'replace', url: '/100', paginas: [100] });
    expect(mostrada.estado.historial.paginas).toEqual([100]);
  });

  it('la primera página de la sesión, si no era la Portada, reemplaza la entrada y no añade otra', () => {
    const { pasos, estado } = correr([{ tipo: 'arrancar', pathname: '/200', paginas: undefined }, MANIFIESTO_LISTO, { tipo: 'cargaCompletada', id: 1, resultado: ok(200) }]);
    expect(pasos[2]).toContainEqual({ tipo: 'historia', modo: 'replace', url: '/200', paginas: [200] });
    expect(estado.historial.paginas).toEqual([200]);
  });

  it('guarda el origen de la carga y la fecha de sincronización, sin mostrarlos (los usa 8.2)', () => {
    const base = correr([ARRANQUE_PORTADA]).estado;
    const desdeCache = reducir(base, { tipo: 'cargaCompletada', id: 1, resultado: ok(100, { origen: 'cache', desactualizada: true, syncedAt: '2026-03-01T14:30:00Z' } as Partial<CargaExitosa>) });
    expect(desdeCache.estado.mostrada).toMatchObject({ origen: 'cache', syncedAt: '2026-03-01T14:30:00Z' });
    const sinFecha = reducir(base, { tipo: 'cargaCompletada', id: 1, resultado: ok(100, { origen: 'cache', desactualizada: true } as Partial<CargaExitosa>) });
    expect(sinFecha.estado.mostrada?.origen).toBe('cache');
    expect(sinFecha.estado.mostrada && 'syncedAt' in sinFecha.estado.mostrada).toBe(false);
  });

  it('el título del documento es "<título> - Teletexto 2.0", o solo el nombre si la página no tiene un título válido', () => {
    expect(tituloDelDocumento(paginaDeEjemplo({ titulo: 'Alertas y emergencias' }))).toBe('Alertas y emergencias - Teletexto 2.0');
    for (const titulo of ['', '   ', undefined, null, 5]) expect(tituloDelDocumento(paginaDeEjemplo({ titulo }))).toBe('Teletexto 2.0');
  });
});

describe('el foco (decisión H9)', () => {
  const foco = { tipo: 'foco' } as const;
  const alMostrar = (origen: OrigenDeFoco) => {
    const base = conPortada();
    const pedida = reducir(base, navegar(101, 'digitos', origen));
    return { pedida, mostrada: reducir(pedida.estado, { tipo: 'cargaCompletada', id: 2, resultado: ok(101) }) };
  };

  it('con el foco en la cabecera o el teclado en pantalla no se mueve al terminar', () => {
    const { pedida, mostrada } = alMostrar('persistente');
    expect(pedida.efectos).not.toContainEqual(foco);
    expect(mostrada.efectos).not.toContainEqual(foco);
  });

  it.each<OrigenDeFoco>(['otro', 'mensaje'])('con el foco en %s pasa a main#contenido al terminar', (origen) => {
    expect(alMostrar(origen).mostrada.efectos).toContainEqual(foco);
  });

  it('un botón dentro de un mensaje (que va a desaparecer) lleva el foco a main al pulsarlo, no al terminar', () => {
    const { pedida } = alMostrar('mensaje');
    expect(pedida.efectos).toContainEqual(foco);
  });

  it('un error, "no encontrada" o una demora no mueven el foco', () => {
    const base = conPortada();
    const pedida = reducir(base, navegar(101));
    expect(reducir(pedida.estado, { tipo: 'cargaCompletada', id: 2, resultado: error }).efectos).not.toContainEqual(foco);
    expect(reducir(pedida.estado, { tipo: 'plazoDeAviso', id: 2 }).efectos).not.toContainEqual(foco);
    expect(reducir(base, navegar(999)).efectos).not.toContainEqual(foco);
  });
});

describe('página no encontrada', () => {
  it('un número que no está en el manifiesto muestra el mensaje y conserva la página, el historial y la URL (Requisitos 5.4 y 6.8)', () => {
    const base = conPortada();
    const t = reducir(base, navegar(999));
    expect(t.estado.noEncontrada).toBe(true);
    expect(avisoDe(t.estado)).toEqual({ tipo: 'no_encontrada' });
    expect(t.estado.mostrada).toBe(base.mostrada);
    expect(t.estado.historial).toBe(base.historial);
    expect(sinVencimiento(t.efectos)).toEqual([]);
  });

  it('un número menor que 100 (ceros iniciales) no existe, aunque todavía no haya manifiesto', () => {
    const sinManifiesto = correr([ARRANQUE_PORTADA, { tipo: 'cargaCompletada', id: 1, resultado: ok(100) }]).estado;
    const t = reducir(sinManifiesto, navegar(12));
    expect(t.estado.noEncontrada).toBe(true);
    expect(tipos(t.efectos)).not.toContain('pedirManifiesto');
  });

  it('si todavía no hay ninguna página mostrada, también oculta la pantalla de carga: el mensaje ya es contenido', () => {
    const sinPagina = correr([ARRANQUE_PORTADA, MANIFIESTO_LISTO]).estado;
    const t = reducir(sinPagina, navegar(999));
    expect(tipos(sinVencimiento(t.efectos))).toEqual(['cancelarCarga', 'cancelarAviso', 'ocultarPantallaDeCarga']);
    expect(t.estado.noEncontrada).toBe(true);
    // Con una página ya mostrada no hay nada que ocultar.
    expect(tipos(reducir(conPortada(), navegar(999)).efectos)).not.toContain('ocultarPantallaDeCarga');
  });

  it('cancela la carga en curso de otra página', () => {
    const pedida = reducir(conPortada(), navegar(101)).estado;
    const t = reducir(pedida, navegar(999));
    expect(sinVencimiento(t.efectos)).toEqual([
      { tipo: 'cancelarCarga', id: 2 },
      { tipo: 'cancelarAviso', id: 2 },
    ]);
    expect(t.estado.solicitud).toBeUndefined();
  });

  it('el mensaje se quita al empezar la siguiente solicitud y al mostrar una página', () => {
    const noEncontrada = reducir(conPortada(), navegar(999)).estado;
    const pedida = reducir(noEncontrada, navegar(101)).estado;
    expect(pedida.noEncontrada).toBe(false);
    expect(avisoDe(pedida)).toEqual({ tipo: 'cargando' });
  });
});

describe('el aviso de demora de 3 segundos (Requisito 5.5, decisión H3)', () => {
  it('solo cambia la fase: no cancela ni duplica la carga, y la página anterior sigue', () => {
    const base = reducir(conPortada(), navegar(101)).estado;
    const t = reducir(base, { tipo: 'plazoDeAviso', id: 2 });
    expect(t.estado.solicitud).toMatchObject({ id: 2, fase: 'demora' });
    expect(avisoDe(t.estado)).toEqual({ tipo: 'demora' });
    expect(t.efectos).toEqual([]);
    expect(t.estado.mostrada).toBe(base.mostrada);
  });

  it('si la carga termina bien después, el aviso desaparece y se muestra la página', () => {
    const demorada = correr([navegar(101), { tipo: 'plazoDeAviso', id: 2 }], conPortada()).estado;
    const t = reducir(demorada, { tipo: 'cargaCompletada', id: 2, resultado: ok(101) });
    expect(t.estado.mostrada?.page.numero).toBe(101);
    expect(avisoDe(t.estado)).toBeUndefined();
    expect(t.efectos).toContainEqual({ tipo: 'cancelarAviso', id: 2 });
  });

  it('si la carga termina sin contenido, pasa al error definitivo', () => {
    const demorada = correr([navegar(101), { tipo: 'plazoDeAviso', id: 2 }], conPortada()).estado;
    const t = reducir(demorada, { tipo: 'cargaCompletada', id: 2, resultado: error });
    expect(avisoDe(t.estado)).toEqual({ tipo: 'error_de_carga' });
    expect(t.estado.solicitud?.fase).toBe('fallida');
    expect(t.estado.mostrada?.page.numero).toBe(100);
  });

  it('un error sin demora previa también es definitivo, y conserva la página', () => {
    const base = reducir(conPortada(), navegar(101)).estado;
    const t = reducir(base, { tipo: 'cargaCompletada', id: 2, resultado: error });
    expect(avisoDe(t.estado)).toEqual({ tipo: 'error_de_carga' });
    expect(t.estado.mostrada).toBe(base.mostrada);
    expect(t.estado.historial).toBe(base.historial);
  });

  it('un plazo que llega cuando la solicitud ya no está cargando, o de otra solicitud, se ignora', () => {
    const base = reducir(conPortada(), navegar(101)).estado;
    expect(reducir(base, { tipo: 'plazoDeAviso', id: 1 }).estado).toBe(base);
    expect(reducir(base, { tipo: 'plazoDeAviso', id: 99 }).estado).toBe(base);
    const demorada = reducir(base, { tipo: 'plazoDeAviso', id: 2 }).estado;
    expect(reducir(demorada, { tipo: 'plazoDeAviso', id: 2 }).estado).toBe(demorada);
    const fallida = reducir(base, { tipo: 'cargaCompletada', id: 2, resultado: error }).estado;
    expect(reducir(fallida, { tipo: 'plazoDeAviso', id: 2 }).estado).toBe(fallida);
  });
});

describe('respuestas antiguas y cancelaciones', () => {
  it('un resultado de una solicitud reemplazada no cambia nada', () => {
    const dos = correr([navegar(101), navegar(200)], conPortada()).estado;
    expect(dos.solicitud?.id).toBe(3);
    for (const resultado of [ok(101), error, cancelada]) expect(reducir(dos, { tipo: 'cargaCompletada', id: 2, resultado }).estado).toBe(dos);
  });

  it('un resultado cuando no hay solicitud no cambia nada', () => {
    const base = conPortada();
    expect(reducir(base, { tipo: 'cargaCompletada', id: 1, resultado: ok(100) }).estado).toBe(base);
  });

  it('el resultado cancelado de la solicitud vigente tampoco cambia nada', () => {
    const base = reducir(conPortada(), navegar(101)).estado;
    const t = reducir(base, { tipo: 'cargaCompletada', id: 2, resultado: cancelada });
    expect(t.estado).toBe(base);
    expect(t.efectos).toEqual([]);
  });

  it('pedir otra página cancela la carga y el aviso de la anterior y empieza una sola solicitud nueva', () => {
    const base = reducir(conPortada(), navegar(101)).estado;
    const t = reducir(base, navegar(200));
    expect(sinVencimiento(t.efectos)).toEqual([
      { tipo: 'cancelarCarga', id: 2 },
      { tipo: 'cancelarAviso', id: 2 },
      { tipo: 'programarAviso', id: 3 },
      { tipo: 'cargar', id: 3, numero: 200 },
    ]);
    expect(t.estado.solicitud).toMatchObject({ id: 3, numero: 200 });
  });

  it('pedir la misma página que ya está en vuelo se ignora: no se duplica la solicitud (decisión H8)', () => {
    const base = reducir(conPortada(), navegar(101)).estado;
    for (const cuando of [base, reducir(base, { tipo: 'plazoDeAviso', id: 2 }).estado]) {
      const t = reducir(cuando, navegar(101));
      expect(t.estado).toBe(cuando);
      expect(sinVencimiento(t.efectos)).toEqual([]);
    }
  });

  it('pedir la misma página después de un error sí empieza una solicitud nueva', () => {
    const fallida = correr([navegar(101), { tipo: 'cargaCompletada', id: 2, resultado: error }], conPortada()).estado;
    const t = reducir(fallida, navegar(101));
    expect(tipos(sinVencimiento(t.efectos))).toEqual(['programarAviso', 'cargar']);
    expect(t.estado.solicitud).toMatchObject({ id: 3, fase: 'cargando' });
  });
});

describe('reintentar (decisión H7)', () => {
  it('desde la demora cancela la carga en curso y empieza otra con el mismo número, y lleva el foco a main', () => {
    const demorada = correr([navegar(101), { tipo: 'plazoDeAviso', id: 2 }], conPortada()).estado;
    const t = reducir(demorada, { tipo: 'reintentar', origen: 'mensaje' });
    expect(t.efectos).toEqual([
      { tipo: 'cancelarCarga', id: 2 },
      { tipo: 'cancelarAviso', id: 2 },
      { tipo: 'programarAviso', id: 3 },
      { tipo: 'cargar', id: 3, numero: 101 },
      { tipo: 'foco' },
    ]);
    expect(t.estado.solicitud).toMatchObject({ id: 3, numero: 101, fase: 'cargando', motivo: 'digitos' });
    expect(t.estado.mostrada).toBe(demorada.mostrada);
  });

  it('desde un error no cancela nada (ya no hay carga) y empieza otra', () => {
    const fallida = correr([navegar(101), { tipo: 'cargaCompletada', id: 2, resultado: error }], conPortada()).estado;
    const t = reducir(fallida, { tipo: 'reintentar', origen: 'mensaje' });
    expect(tipos(t.efectos)).toEqual(['programarAviso', 'cargar', 'foco']);
  });

  it('se ignora si la solicitud todavía está cargando (el botón no está visible) o si no hay solicitud', () => {
    const cargando = reducir(conPortada(), navegar(101)).estado;
    expect(reducir(cargando, { tipo: 'reintentar', origen: 'mensaje' }).estado).toBe(cargando);
    const base = conPortada();
    expect(reducir(base, { tipo: 'reintentar', origen: 'mensaje' }).estado).toBe(base);
  });

  it('conserva el motivo y la pila de la solicitud original (por ejemplo, un fallo al volver en el historial)', () => {
    const historia = reducir(conPortada(), { tipo: 'historia', pathname: '/101', paginas: [100, 101], origen: 'otro' }).estado;
    const fallida = reducir(historia, { tipo: 'cargaCompletada', id: 2, resultado: error }).estado;
    const reintento = reducir(fallida, { tipo: 'reintentar', origen: 'mensaje' }).estado;
    expect(reintento.solicitud).toMatchObject({ motivo: 'historial', numero: 101 });
    expect(reintento.solicitud?.historialDestino?.paginas).toEqual([100, 101]);
    const mostrada = reducir(reintento, { tipo: 'cargaCompletada', id: reintento.solicitud?.id ?? 0, resultado: ok(101) });
    expect(mostrada.estado.historial.paginas).toEqual([100, 101]);
    expect(tipos(mostrada.efectos)).not.toContain('historia');
  });
});

describe('Atrás y Adelante del navegador (decisiones H9 y H11)', () => {
  it('la acción Atrás no carga nada: pide history.back() y el popstate carga la página', () => {
    const base = conPortada();
    const t = reducir(base, { tipo: 'accion', resultado: { entrada: entradaVacia, efecto: { tipo: 'navegar', numero: 100, motivo: 'atras' } }, origen: 'persistente', ahora: 5 });
    expect(tipos(t.efectos)).toEqual(['vencimiento', 'historiaAtras']);
    expect(t.estado.solicitud).toBeUndefined();
    expect(t.estado.mostrada).toBe(base.mostrada);
  });

  it('un popstate restaura la pila guardada y carga la página sin tocar el historial del navegador', () => {
    const base = conPortada();
    const pedida = reducir(base, { tipo: 'historia', pathname: '/101', paginas: [100, 101], origen: 'persistente' });
    expect(tipos(pedida.efectos)).toEqual(['programarAviso', 'cargar']);
    expect(pedida.estado.solicitud).toMatchObject({ motivo: 'historial', numero: 101, conservarFoco: true });
    const mostrada = reducir(pedida.estado, { tipo: 'cargaCompletada', id: 2, resultado: ok(101) });
    expect(tipos(mostrada.efectos)).not.toContain('historia');
    expect(mostrada.estado.historial.paginas).toEqual([100, 101]);
  });

  it('un popstate nunca emite pushState ni replaceState, ni al pedir ni al mostrar, con cualquier estado guardado', () => {
    for (const paginas of [undefined, null, 'x', [], [101], [100, 101], [101, 100], [1, 2, 3], [100, 101, 102], { paginas: [100] }]) {
      const pedida = reducir(conPortada(), { tipo: 'historia', pathname: '/101', paginas, origen: 'otro' });
      const mostrada = reducir(pedida.estado, { tipo: 'cargaCompletada', id: pedida.estado.solicitud?.id ?? 0, resultado: ok(101) });
      expect(tipos([...pedida.efectos, ...mostrada.efectos])).not.toContain('historia');
      expect(actual(mostrada.estado.historial)).toBe(101);
    }
  });

  it('un estado guardado que no sirve se reemplaza por la página sola', () => {
    expect(restaurarHistorial([100, 'x'], 101).paginas).toEqual([101]);
    expect(restaurarHistorial([100, 102], 101).paginas).toEqual([101]);
    expect(restaurarHistorial([], 101).paginas).toEqual([101]);
    expect(restaurarHistorial(undefined, 101).paginas).toEqual([101]);
    expect(restaurarHistorial({ length: 2, 0: 100, 1: 101 }, 101).paginas).toEqual([101]);
    expect(restaurarHistorial([100, 101, 200, 101], 101).paginas).toEqual([100, 101, 200, 101]);
    expect(restaurarHistorial([100, 100, 101], 101).paginas).toEqual([100, 101]);
    // Un estado con un elemento inválido en el medio no se aprovecha a medias: se descarta entero.
    expect(restaurarHistorial([100, 'x', 101], 101).paginas).toEqual([101]);
    expect(restaurarHistorial([100, 5, 101], 101).paginas).toEqual([101]);
    expect(restaurarHistorial([100, null, 101], 101).paginas).toEqual([101]);
  });

  it('un popstate a una ruta que no es una página muestra "no encontrada" y conserva la página', () => {
    const base = conPortada();
    const t = reducir(base, { tipo: 'historia', pathname: '/abc', paginas: undefined, origen: 'otro' });
    expect(t.estado.noEncontrada).toBe(true);
    expect(t.estado.mostrada).toBe(base.mostrada);
    expect(t.estado.historial).toBe(base.historial);
  });

  it('un popstate cancela la carga en curso', () => {
    const cargando = reducir(conPortada(), navegar(200)).estado;
    const t = reducir(cargando, { tipo: 'historia', pathname: '/101', paginas: [100, 101], origen: 'otro' });
    expect(t.efectos.slice(0, 2)).toEqual([
      { tipo: 'cancelarCarga', id: 2 },
      { tipo: 'cancelarAviso', id: 2 },
    ]);
  });
});

describe('el manifiesto (decisión H13)', () => {
  it('si falla mientras se espera, es un error de carga y no "Página no encontrada"', () => {
    const espera = correr([{ tipo: 'arrancar', pathname: '/101', paginas: undefined }]).estado;
    const t = reducir(espera, { tipo: 'manifiestoFallo' });
    expect(avisoDe(t.estado)).toEqual({ tipo: 'error_de_carga' });
    expect(t.estado.noEncontrada).toBe(false);
    expect(t.estado.manifiestoEstado).toBe('fallo');
    expect(t.efectos).toEqual([{ tipo: 'cancelarAviso', id: 1 }]);
  });

  it('un manifiesto que no es un objeto cuenta como un fallo', () => {
    const espera = correr([{ tipo: 'arrancar', pathname: '/101', paginas: undefined }]).estado;
    for (const manifiesto of [null, undefined, 'x', 5]) expect(avisoDe(reducir(espera, { tipo: 'manifiestoListo', manifiesto }).estado)).toEqual({ tipo: 'error_de_carga' });
  });

  it('reintentar vuelve a pedir el manifiesto y, al llegar, carga la página', () => {
    const fallida = correr([{ tipo: 'arrancar', pathname: '/101', paginas: undefined }, { tipo: 'manifiestoFallo' }]).estado;
    const reintento = reducir(fallida, { tipo: 'reintentar', origen: 'mensaje' });
    expect(tipos(reintento.efectos)).toEqual(['programarAviso', 'pedirManifiesto', 'foco']);
    const listo = reducir(reintento.estado, MANIFIESTO_LISTO);
    expect(listo.efectos).toEqual([{ tipo: 'cargar', id: 2, numero: 101 }]);
  });

  it('si llega y la página no está en el manifiesto, es "Página no encontrada"', () => {
    const espera = correr([{ tipo: 'arrancar', pathname: '/300', paginas: undefined }]).estado;
    const t = reducir(espera, MANIFIESTO_LISTO);
    expect(t.estado.noEncontrada).toBe(true);
    expect(t.estado.solicitud).toBeUndefined();
    expect(tipos(t.efectos)).toEqual(['cancelarAviso', 'ocultarPantallaDeCarga']);
  });

  it('con la Portada ya mostrada, un fallo del manifiesto no afecta a lo que se ve; pedir otra página lo vuelve a pedir', () => {
    const base = correr([ARRANQUE_PORTADA, { tipo: 'manifiestoFallo' }, { tipo: 'cargaCompletada', id: 1, resultado: ok(100) }]).estado;
    expect(avisoDe(base)).toBeUndefined();
    const t = reducir(base, navegar(101));
    expect(tipos(sinVencimiento(t.efectos))).toEqual(['programarAviso', 'pedirManifiesto']);
    expect(t.estado.solicitud?.esperaManifiesto).toBe(true);
  });

  it('mientras se espera el manifiesto, el aviso de demora también aplica', () => {
    const espera = correr([{ tipo: 'arrancar', pathname: '/101', paginas: undefined }, { tipo: 'plazoDeAviso', id: 1 }]).estado;
    expect(avisoDe(espera)).toEqual({ tipo: 'demora' });
    const listo = reducir(espera, MANIFIESTO_LISTO);
    expect(listo.estado.solicitud?.fase).toBe('demora');
    expect(listo.efectos).toEqual([{ tipo: 'cargar', id: 1, numero: 101 }]);
  });

  it('un resultado de carga llega antes de que se cargue el manifiesto no puede mostrarse (la carga aún no empezó)', () => {
    const espera = correr([{ tipo: 'arrancar', pathname: '/101', paginas: undefined }]).estado;
    expect(reducir(espera, { tipo: 'cargaCompletada', id: 1, resultado: ok(101) }).estado).toBe(espera);
  });
});

describe('la entrada de dígitos (Requisitos 5.9 y 5.10)', () => {
  const conDigito = (ahora: number) => push(entradaVacia, '1', ahora).estado;

  it('con dígitos pendientes programa el vencimiento por lo que falta de los 5 s; sin ellos lo cancela', () => {
    const entrada = conDigito(1000);
    expect(reducir(crearEstadoInicial(), { tipo: 'accion', resultado: { entrada, efecto: { tipo: 'ninguno' } }, origen: 'otro', ahora: 1000 }).efectos).toEqual([{ tipo: 'vencimiento', enMs: PLAZO_ENTRADA_MS }]);
    expect(reducir(crearEstadoInicial(), { tipo: 'accion', resultado: { entrada, efecto: { tipo: 'ninguno' } }, origen: 'otro', ahora: 3000 }).efectos).toEqual([{ tipo: 'vencimiento', enMs: 3000 }]);
    expect(reducir(crearEstadoInicial(), { tipo: 'accion', resultado: { entrada: entradaVacia, efecto: { tipo: 'ninguno' } }, origen: 'otro', ahora: 1 }).efectos).toEqual([
      { tipo: 'vencimiento', enMs: undefined },
    ]);
  });

  it('el plazo programado nunca pasa de 5 s (un reloj que retrocede) ni baja de 0 (ya vencido)', () => {
    const entrada = conDigito(10_000);
    const efecto = (ahora: number) => reducir(crearEstadoInicial(), { tipo: 'accion', resultado: { entrada, efecto: { tipo: 'ninguno' } }, origen: 'otro', ahora }).efectos;
    expect(efecto(2000)).toEqual([{ tipo: 'vencimiento', enMs: PLAZO_ENTRADA_MS }]);
    expect(efecto(10_000 + PLAZO_ENTRADA_MS)).toEqual([{ tipo: 'vencimiento', enMs: 0 }]);
    expect(efecto(10_000 + PLAZO_ENTRADA_MS + 1)).toEqual([{ tipo: 'vencimiento', enMs: 0 }]);
    expect(efecto(10_000 + 1)).toEqual([{ tipo: 'vencimiento', enMs: PLAZO_ENTRADA_MS - 1 }]);
  });

  it('al vencer el plazo se descartan los dígitos; antes de vencer no', () => {
    const con = { ...crearEstadoInicial(), entrada: conDigito(1000) };
    expect(reducir(con, { tipo: 'vencimiento', ahora: 5999 }).estado.entrada.digitos).toBe('1');
    const vencido = reducir(con, { tipo: 'vencimiento', ahora: 6000 });
    expect(vencido.estado.entrada).toBe(entradaVacia);
    expect(vencido.efectos).toEqual([{ tipo: 'vencimiento', enMs: undefined }]);
  });

  it('la entrada que deja una acción pasa al estado, también cuando no hay navegación', () => {
    const entrada = conDigito(10);
    expect(reducir(crearEstadoInicial(), { tipo: 'accion', resultado: { entrada, efecto: { tipo: 'ninguno' } }, origen: 'otro', ahora: 10 }).estado.entrada).toBe(entrada);
    expect(reducir(crearEstadoInicial(), { tipo: 'accion', resultado: { entrada, efecto: { tipo: 'mover_foco', direccion: 'abajo' } }, origen: 'otro', ahora: 10 }).estado.entrada).toBe(entrada);
  });
});

describe('desmontar', () => {
  it('cancela la carga, el aviso y los temporizadores, y después ignora todo', () => {
    const cargando = reducir(conPortada(), navegar(101)).estado;
    const t = reducir(cargando, { tipo: 'desmontar' });
    expect(t.efectos).toEqual([
      { tipo: 'cancelarCarga', id: 2 },
      { tipo: 'cancelarAviso', id: 2 },
      { tipo: 'vencimiento', enMs: undefined },
      { tipo: 'detener' },
    ]);
    expect(t.estado.desmontado).toBe(true);
    for (const evento of [navegar(200), { tipo: 'cargaCompletada', id: 2, resultado: ok(101) }, { tipo: 'plazoDeAviso', id: 2 }, MANIFIESTO_LISTO, { tipo: 'reintentar', origen: 'otro' }] as EventoShell[]) {
      const despues = reducir(t.estado, evento);
      expect(despues.estado).toBe(t.estado);
      expect(despues.efectos).toEqual([]);
    }
  });
});
