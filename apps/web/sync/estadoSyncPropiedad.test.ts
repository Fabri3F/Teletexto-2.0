import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { crearEstadoInicial, reducir, type EstadoSync, type EventoSync } from './estadoSync.ts';

// Tarea 5.10. Property 36 (estado de sincronización; Requisitos 1.13 a 1.18) sobre apps/web/sync/estadoSync.ts.
//
// ORÁCULO INDEPENDIENTE. El valor esperado no sale de `reducir` ni de una tabla de transiciones por estado (la que usa estadoSync.test.ts). Se calcula como una función de la
// historia: (a) si hay conexión, que cambia solo con `offline` y `online`, y (b) cuál fue el ÚLTIMO EVENTO SIGNIFICATIVO desde que hay conexión (`abrir`, `syncInicia`, `syncOk`
// válido o `syncFalla`; `online` desde "Sin conexión" empieza de nuevo la cuenta). Sin conexión el valor es "Sin conexión". Con conexión es el que corresponde al último evento
// significativo, o "Cargando" si todavía no hubo ninguno. Los cinco valores permitidos están escritos aquí, no importados.
//
// INVARIANTES. Después de CADA transición de cada secuencia (de 0 a 80 eventos, con estado inicial con y sin fecha de una sesión anterior) se comprueba lo que dice la propiedad:
// el valor es uno de los cinco; sin conexión es "Sin conexión" (y al revés); `ultimaSyncOk` no cambia con ningún evento que no sea un `syncOk` válido, nunca se borra y solo toma
// valores de `syncOk` válidos (o la fecha inicial); "Sincronizado" implica fecha definida; `syncFalla` con conexión da "Error" y conserva la fecha; `abrir` con conexión da
// "Cargando"; un `syncOk` válido con conexión da "Sincronizado" con esa fecha.
//
// REQUISITOS CONTRA DECISIONES DE LA IMPLEMENTACIÓN. Tres `describe`:
//   1. La propiedad (Requisitos 1.14 a 1.18), con eventos y fechas válidos.
//   2. Entradas fuera del contrato de la propiedad: eventos mal formados y `syncOk` con fecha ilegible, y una fecha inicial ilegible.
//   3. Decisiones de `estadoSync.ts` que los requisitos no dicen: `ultimaSyncOk` exacta (un `syncOk` sin conexión guarda la fecha, y el último `syncOk` válido gana aunque sea más
//      antiguo), idempotencia, misma referencia cuando no cambia nada, estados congelados, y que `ultimaSyncOk` solo existe como propiedad si hay fecha.
//
// LIMITACIONES (qué NO se prueba aquí)
//   - El Requisito 1.13 (texto e icono distinto por valor, no solo color) y el formato de la fecha de 1.16 (DD/MM/AAAA HH:mm:ss en hora de Perú) son de la Portada (tarea 7.5),
//     que todavía no existe. Aquí se prueban los cinco valores y sus transiciones.
//   - Que los eventos lleguen de verdad del service worker, que `syncOk` se emita solo cuando terminó la sincronización de las Páginas 100, 101, 200 y 400 y de la geometría
//     (Requisito 1.16), y los 3 reintentos antes de `syncFalla` (Requisito 7.6) son de la conexión con el service worker (tareas 8.1 y 8.2). El reducer recibe eventos ya decididos.
//   - No existe el módulo `sync/conexion`: la conexión se deduce solo de los eventos `offline` y `online`.
//   - Qué hace la Portada con `ultimaSyncOk` frente al `syncedAt` de cada página (que usa `estadoFrescura`) es de la tarea 8.2.

const CINCO = ['Cargando', 'Sincronizando', 'Sincronizado', 'Error', 'Sin conexión'] as const;

const iso = (ms: number): string => new Date(ms).toISOString();
/** Texto de una fecha con `digitos` decimales de segundo como mínimo (0 a 3) y los que hagan falta para no perder milisegundos. */
function texto(ms: number, digitos: number): string {
  const fraccion = ((ms % 1000) + 1000) % 1000;
  const necesarios = fraccion === 0 ? 0 : fraccion % 100 === 0 ? 1 : fraccion % 10 === 0 ? 2 : 3;
  const cuantos = Math.max(digitos, necesarios);
  const base = iso(ms).slice(0, 19);
  return cuantos === 0 ? `${base}Z` : `${base}.${String(fraccion).padStart(3, '0').slice(0, cuantos)}Z`;
}

// ------------------------------------------------------------------------------------------------
// Modelo (oráculo)
// ------------------------------------------------------------------------------------------------

type Significativo = 'ninguno' | 'abrir' | 'syncInicia' | 'syncOk' | 'syncFalla' | 'online';
interface Modelo {
  readonly conectado: boolean;
  readonly significativo: Significativo;
}
const MODELO_INICIAL: Modelo = { conectado: true, significativo: 'ninguno' };

/** Valor que corresponde a un último evento significativo, con conexión. */
const VALOR_CON_CONEXION: Readonly<Record<Significativo, (typeof CINCO)[number]>> = {
  ninguno: 'Cargando',
  abrir: 'Cargando',
  syncInicia: 'Sincronizando',
  syncOk: 'Sincronizado',
  syncFalla: 'Error',
  online: 'Sincronizando',
};

const valorEsperado = (m: Modelo): string => (m.conectado ? VALOR_CON_CONEXION[m.significativo] : 'Sin conexión');

/** Modelo después de un evento VÁLIDO. */
function avanzar(m: Modelo, e: EventoSync): Modelo {
  if (e.tipo === 'offline') return { ...m, conectado: false };
  if (e.tipo === 'online') return m.conectado ? m : { conectado: true, significativo: 'online' };
  if (!m.conectado || e.tipo === 'contenidoListo') return m;
  return { ...m, significativo: e.tipo };
}

// ------------------------------------------------------------------------------------------------
// Generadores
// ------------------------------------------------------------------------------------------------

const T2020 = Date.parse('2020-01-01T00:00:00Z');
const T2040 = Date.parse('2040-12-31T23:59:59Z');
const T0 = Date.parse('2026-11-16T12:00:00Z');
/** Fechas de sincronización: pocas (para que se repitan, sean anteriores o posteriores unas a otras) y otras cualquiera. */
const arbMs = fc.oneof({ weight: 3, arbitrary: fc.constantFrom(T0, T0 + 1, T0 + 500, T0 + 1000, T0 + 86_400_000, T0 - 86_400_000) }, { weight: 2, arbitrary: fc.integer({ min: T2020, max: T2040 }) });
const arbAt = fc.record({ ms: arbMs, digitos: fc.constantFrom(0, 1, 2, 3) }).map(({ ms, digitos }) => texto(ms, digitos));
/** Fecha de una sesión anterior: ninguna (omitida o nula) o una fecha válida. */
const arbPrevia = fc.oneof({ weight: 2, arbitrary: fc.constantFrom<string | null | undefined>(undefined, null) }, { weight: 3, arbitrary: arbAt });

const arbEvento: fc.Arbitrary<EventoSync> = fc.oneof(
  { weight: 2, arbitrary: fc.constant<EventoSync>({ tipo: 'abrir' }) },
  { weight: 1, arbitrary: fc.constant<EventoSync>({ tipo: 'contenidoListo' }) },
  { weight: 3, arbitrary: fc.constant<EventoSync>({ tipo: 'syncInicia' }) },
  { weight: 4, arbitrary: arbAt.map((at): EventoSync => ({ tipo: 'syncOk', at })) },
  { weight: 2, arbitrary: fc.constant<EventoSync>({ tipo: 'syncFalla' }) },
  { weight: 2, arbitrary: fc.constant<EventoSync>({ tipo: 'offline' }) },
  { weight: 2, arbitrary: fc.constant<EventoSync>({ tipo: 'online' }) },
);
const arbSecuencia = fc.array(arbEvento, { maxLength: 80 });

/** Eventos fuera del contrato, todos ilegibles por construcción: ninguno debe cambiar nada. */
const INVALIDOS: readonly unknown[] = [
  null,
  undefined,
  5,
  'abrir',
  {},
  { tipo: 'desconocido' },
  { tipo: 'ABRIR' },
  { tipo: ['abrir'] },
  { tipo: 'syncOk' },
  { tipo: 'syncOk', at: 'no es fecha' },
  { tipo: 'syncOk', at: '' },
  { tipo: 'syncOk', at: '2026-02-30T00:00:00Z' },
  { tipo: 'syncOk', at: '2026-11-16T12:00:00' },
  { tipo: 'syncOk', at: '2026-11-16T12:00:00-05:00' },
  { tipo: 'syncOk', at: '2026-11-16' },
  { tipo: 'syncOk', at: 5 },
  { tipo: 'syncOk', at: null },
];
const arbInvalido = fc.constantFrom(...INVALIDOS);
const PREVIAS_ILEGIBLES: readonly unknown[] = [null, undefined, '', 'ayer', '2026-02-30T00:00:00Z', '2026-11-16T12:00:00', '2026-11-16T12:00:00-05:00', 5, {}];

interface Paso {
  readonly evento: unknown;
  /** Verdadero si es un evento del contrato de la propiedad (bien formado y, si es `syncOk`, con una fecha legible). */
  readonly valido: boolean;
}
const valido = (evento: EventoSync): Paso => ({ evento, valido: true });

// ------------------------------------------------------------------------------------------------
// Ejecución con comprobación de invariantes en cada transición
// ------------------------------------------------------------------------------------------------

/** Aplica la secuencia y comprueba, después de cada evento, lo que dice la propiedad contra el modelo. */
function ejecutar(previa: string | null | undefined, pasos: readonly Paso[], donde: string): EstadoSync {
  const fechaInicial = typeof previa === 'string' ? previa : undefined;
  let estado = crearEstadoInicial(previa);
  expect(estado.valor, `${donde}: estado inicial`).toBe('Cargando');
  expect(estado.ultimaSyncOk, `${donde}: fecha inicial`).toBe(fechaInicial);
  let modelo = MODELO_INICIAL;
  const conocidas = new Set<string>(fechaInicial === undefined ? [] : [fechaInicial]);
  pasos.forEach((paso, i) => {
    const etiqueta = `${donde}, paso ${i + 1} (${JSON.stringify(paso.evento)})`;
    const antes = estado;
    const modeloAntes = modelo;
    const evento = paso.evento as EventoSync;
    if (paso.valido) {
      modelo = avanzar(modelo, evento);
      if (evento.tipo === 'syncOk') conocidas.add(evento.at);
    }
    estado = reducir(antes, paso.evento as EventoSync);

    expect(CINCO as readonly string[], `${etiqueta}: uno de los cinco valores`).toContain(estado.valor);
    expect(estado.valor, `${etiqueta}: valor`).toBe(valorEsperado(modelo));
    expect(estado.valor === 'Sin conexión', `${etiqueta}: "Sin conexión" si y solo si no hay conexión`).toBe(!modelo.conectado);

    const sincroniza = paso.valido && evento.tipo === 'syncOk';
    if (!sincroniza) expect(estado.ultimaSyncOk, `${etiqueta}: solo un syncOk válido cambia la fecha`).toBe(antes.ultimaSyncOk);
    if (antes.ultimaSyncOk !== undefined) expect(estado.ultimaSyncOk, `${etiqueta}: la fecha nunca se borra`).toBeDefined();
    if (estado.ultimaSyncOk !== undefined) expect(conocidas.has(estado.ultimaSyncOk), `${etiqueta}: la fecha viene de un syncOk válido o de la sesión anterior`).toBe(true);
    if (estado.valor === 'Sincronizado') expect(estado.ultimaSyncOk, `${etiqueta}: "Sincronizado" tiene fecha`).toBeDefined();

    if (paso.valido && modeloAntes.conectado) {
      if (evento.tipo === 'syncFalla') {
        expect(estado.valor, `${etiqueta}: syncFalla con conexión`).toBe('Error');
        expect(estado.ultimaSyncOk, `${etiqueta}: syncFalla conserva la fecha`).toBe(antes.ultimaSyncOk);
      }
      if (evento.tipo === 'abrir') expect(estado.valor, `${etiqueta}: abrir con conexión`).toBe('Cargando');
      if (evento.tipo === 'syncInicia') expect(estado.valor, `${etiqueta}: syncInicia con conexión`).toBe('Sincronizando');
      if (evento.tipo === 'syncOk') {
        expect(estado.valor, `${etiqueta}: syncOk con conexión`).toBe('Sincronizado');
        expect(estado.ultimaSyncOk, `${etiqueta}: la fecha del syncOk`).toBe(evento.at);
      }
    }
    if (paso.valido && evento.tipo === 'offline') expect(estado.valor, `${etiqueta}: offline`).toBe('Sin conexión');
    if (paso.valido && evento.tipo === 'online' && !modeloAntes.conectado) expect(estado.valor, `${etiqueta}: online desde "Sin conexión"`).toBe('Sincronizando');
  });
  return estado;
}

// ------------------------------------------------------------------------------------------------
// Property 36
// ------------------------------------------------------------------------------------------------

describe('Property 36: estado de sincronización (crearEstadoInicial, reducir)', () => {
  // Feature: teletexto-2-0
  // Property 36: Estado de sincronización
  // Validates: Requirements 1.13, 1.14, 1.15, 1.16, 1.17, 1.18
  it('Feature: teletexto-2-0, Property 36: Estado de sincronización. Validates: Requirements 1.13, 1.14, 1.15, 1.16, 1.17, 1.18', () => {
    // 1. Para toda secuencia de 0 a 80 eventos (`abrir`, `contenidoListo`, `syncInicia`, `syncOk(at)`, `syncFalla`, `offline`, `online`), con estado inicial con y sin fecha de una
    //    sesión anterior, se cumplen los invariantes de la propiedad después de cada evento y el valor coincide con el del modelo de conexión y último evento significativo.
    fc.assert(
      fc.property(arbPrevia, arbSecuencia, (previa, eventos) => {
        ejecutar(previa, eventos.map(valido), `previa ${String(previa)}`);
      }),
      { numRuns: 100 },
    );

    // 2. Escenarios con valores literales, en cada muestra, solo con lo que dicen los requisitos (no el modelo):
    //    - 1.14: el estado inicial y `abrir` sin ninguna sincronización son "Cargando", y no hay fecha (o es la de la sesión anterior).
    //    - 1.15: con una sincronización en curso es "Sincronizando".
    //    - 1.16: tras `syncOk` es "Sincronizado" con la fecha de ese evento.
    //    - 1.17: tras `syncFalla` con conexión es "Error" y se conserva la fecha de la última sincronización exitosa.
    //    - 1.18: sin conexión es "Sin conexión" y, mientras no vuelva (`online`), ningún otro evento lo cambia.
    fc.assert(
      fc.property(arbPrevia, arbAt, (previa, at) => {
        const fechaInicial = typeof previa === 'string' ? previa : undefined;
        let estado = crearEstadoInicial(previa);
        expect([estado.valor, estado.ultimaSyncOk], '1.14 estado inicial').toEqual(['Cargando', fechaInicial]);
        for (const evento of [{ tipo: 'abrir' }, { tipo: 'contenidoListo' }, { tipo: 'abrir' }] as EventoSync[]) {
          estado = reducir(estado, evento);
          expect([estado.valor, estado.ultimaSyncOk], `1.14 ${evento.tipo}`).toEqual(['Cargando', fechaInicial]);
        }
        estado = reducir(estado, { tipo: 'syncInicia' });
        expect([estado.valor, estado.ultimaSyncOk], '1.15 sincronización en curso').toEqual(['Sincronizando', fechaInicial]);
        estado = reducir(estado, { tipo: 'syncFalla' });
        expect([estado.valor, estado.ultimaSyncOk], '1.17 fallo con conexión').toEqual(['Error', fechaInicial]);
        estado = reducir(estado, { tipo: 'syncInicia' });
        estado = reducir(estado, { tipo: 'syncOk', at });
        expect([estado.valor, estado.ultimaSyncOk], '1.16 sincronización exitosa').toEqual(['Sincronizado', at]);
        estado = reducir(estado, { tipo: 'syncFalla' });
        expect([estado.valor, estado.ultimaSyncOk], '1.17 fallo después de una sincronización exitosa').toEqual(['Error', at]);
        estado = reducir(estado, { tipo: 'offline' });
        expect([estado.valor, estado.ultimaSyncOk], '1.18 sin conexión').toEqual(['Sin conexión', at]);
        for (const evento of [{ tipo: 'abrir' }, { tipo: 'contenidoListo' }, { tipo: 'syncInicia' }, { tipo: 'syncFalla' }, { tipo: 'offline' }, { tipo: 'abrir' }] as EventoSync[]) {
          estado = reducir(estado, evento);
          expect([estado.valor, estado.ultimaSyncOk], `1.18 ${evento.tipo} sin conexión`).toEqual(['Sin conexión', at]);
        }
      }),
      { numRuns: 100 },
    );

    // 3. "Sincronizado" nunca aparece sin fecha, y sin ningún `syncOk` válido nunca aparece una fecha que no sea la de la sesión anterior: en secuencias SIN `syncOk`, el valor nunca es
    //    "Sincronizado" y la fecha es siempre la inicial (o ninguna). No se inventa ninguna.
    fc.assert(
      fc.property(arbPrevia, fc.array(arbEvento.filter((e) => e.tipo !== 'syncOk'), { maxLength: 80 }), (previa, eventos) => {
        const final = ejecutar(previa, eventos.map(valido), 'sin syncOk');
        expect(final.valor).not.toBe('Sincronizado');
        expect(final.ultimaSyncOk).toBe(typeof previa === 'string' ? previa : undefined);
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 36: eventos y fechas inválidos (fuera del contrato de la propiedad)', () => {
  // La propiedad habla de los siete eventos bien formados. Qué hace `reducir` con lo demás lo decide `estadoSync.ts`: ignorarlo sin lanzar. Se prueba para que un cambio sea consciente.

  it('un evento mal formado o un `syncOk` con una fecha que no es un ISO UTC con `Z` no cambia nada, y los eventos válidos que lo rodean siguen cumpliendo los invariantes', () => {
    fc.assert(
      fc.property(
        arbPrevia,
        fc.array(fc.oneof({ weight: 3, arbitrary: arbEvento.map(valido) }, { weight: 2, arbitrary: arbInvalido.map((evento): Paso => ({ evento, valido: false })) }), { maxLength: 80 }),
        (previa, pasos) => {
          ejecutar(previa, pasos, 'con eventos inválidos');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('un `syncOk` inválido no produce nunca "Sincronizado" ni una fecha, tampoco desde "Sincronizando"', () => {
    fc.assert(
      fc.property(arbPrevia, fc.constantFrom(...INVALIDOS.filter((e) => typeof e === 'object' && e !== null && (e as { tipo?: unknown }).tipo === 'syncOk')), (previa, malo) => {
        const fechaInicial = typeof previa === 'string' ? previa : undefined;
        const sincronizando = reducir(crearEstadoInicial(previa), { tipo: 'syncInicia' });
        const despues = reducir(sincronizando, malo as EventoSync);
        expect([despues.valor, despues.ultimaSyncOk]).toEqual(['Sincronizando', fechaInicial]);
      }),
      { numRuns: 100 },
    );
  });

  it('una fecha inicial que no es un ISO UTC con `Z` (o que no es un texto) se omite: arranca en "Cargando" sin fecha, y no se inventa ninguna con ningún evento que no sea un `syncOk` válido', () => {
    fc.assert(
      fc.property(fc.constantFrom(...PREVIAS_ILEGIBLES), fc.array(arbEvento.filter((e) => e.tipo !== 'syncOk'), { maxLength: 40 }), (previa, eventos) => {
        const inicial = crearEstadoInicial(previa as string);
        expect([inicial.valor, inicial.ultimaSyncOk], 'estado inicial').toEqual(['Cargando', undefined]);
        let estado = inicial;
        for (const evento of eventos) {
          estado = reducir(estado, evento);
          expect(estado.ultimaSyncOk, evento.tipo).toBeUndefined();
          expect(estado.valor, evento.tipo).not.toBe('Sincronizado');
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 36: decisiones de la implementación (NO son los Requisitos 1.13 a 1.18)', () => {
  // Lo que sigue lo decide `estadoSync.ts` y los requisitos no lo dicen. Se prueba para que un cambio sea consciente; si el equipo decide otra cosa, se ajusta aquí.

  it('`ultimaSyncOk` es exactamente la fecha del último `syncOk` válido (o la inicial), aunque llegue sin conexión o sea más antigua que la anterior, y solo existe como propiedad si hay fecha', () => {
    fc.assert(
      fc.property(arbPrevia, arbSecuencia, (previa, eventos) => {
        let estado = crearEstadoInicial(previa);
        let esperada = typeof previa === 'string' ? previa : undefined;
        eventos.forEach((evento, i) => {
          if (evento.tipo === 'syncOk') esperada = evento.at;
          estado = reducir(estado, evento);
          expect(estado.ultimaSyncOk, `paso ${i + 1} (${JSON.stringify(evento)})`).toBe(esperada);
          expect('ultimaSyncOk' in estado, `paso ${i + 1}: la propiedad solo existe si hay fecha`).toBe(esperada !== undefined);
        });
      }),
      { numRuns: 100 },
    );
  });

  it('un `syncOk` sin conexión guarda la fecha pero conserva "Sin conexión", y al volver la conexión pasa a "Sincronizando" con esa fecha', () => {
    fc.assert(
      fc.property(arbPrevia, arbAt, arbAt, (previa, primera, segunda) => {
        let estado = reducir(crearEstadoInicial(previa), { tipo: 'offline' });
        estado = reducir(estado, { tipo: 'syncOk', at: primera });
        expect([estado.valor, estado.ultimaSyncOk], 'syncOk sin conexión').toEqual(['Sin conexión', primera]);
        estado = reducir(estado, { tipo: 'syncOk', at: segunda });
        expect([estado.valor, estado.ultimaSyncOk], 'otro syncOk sin conexión, el último gana').toEqual(['Sin conexión', segunda]);
        estado = reducir(estado, { tipo: 'online' });
        expect([estado.valor, estado.ultimaSyncOk], 'online').toEqual(['Sincronizando', segunda]);
      }),
      { numRuns: 100 },
    );
  });

  it('aplicar el mismo evento dos veces seguidas equivale a aplicarlo una (eventos duplicados), también con eventos inválidos', () => {
    fc.assert(
      fc.property(arbPrevia, fc.array(fc.oneof({ weight: 4, arbitrary: arbEvento }, { weight: 1, arbitrary: arbInvalido as fc.Arbitrary<EventoSync> }), { maxLength: 80 }), (previa, eventos) => {
        let estado = crearEstadoInicial(previa);
        eventos.forEach((evento, i) => {
          const una = reducir(estado, evento);
          const dos = reducir(una, evento);
          expect([dos.valor, dos.ultimaSyncOk], `paso ${i + 1} (${JSON.stringify(evento)})`).toEqual([una.valor, una.ultimaSyncOk]);
          estado = una;
        });
      }),
      { numRuns: 100 },
    );
  });

  it('devuelve el MISMO estado si el evento no cambia nada y un estado nuevo y congelado si cambia; no modifica el estado recibido', () => {
    fc.assert(
      fc.property(arbPrevia, fc.array(fc.oneof({ weight: 4, arbitrary: arbEvento }, { weight: 1, arbitrary: arbInvalido as fc.Arbitrary<EventoSync> }), { maxLength: 80 }), (previa, eventos) => {
        let estado = crearEstadoInicial(previa);
        expect(Object.isFrozen(estado), 'el estado inicial está congelado').toBe(true);
        eventos.forEach((evento, i) => {
          const copia = JSON.stringify(estado);
          const siguiente = reducir(estado, evento);
          const igual = siguiente.valor === estado.valor && siguiente.ultimaSyncOk === estado.ultimaSyncOk;
          expect(siguiente === estado, `paso ${i + 1} (${JSON.stringify(evento)}): misma referencia si y solo si no hay cambio`).toBe(igual);
          if (siguiente !== estado) expect(Object.isFrozen(siguiente), `paso ${i + 1}: estado nuevo congelado`).toBe(true);
          expect(JSON.stringify(estado), `paso ${i + 1}: el estado recibido no cambia`).toBe(copia);
          estado = siguiente;
        });
      }),
      { numRuns: 100 },
    );
  });
});
