import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { cancel, display, entradaVacia, PLAZO_ENTRADA_MS, push, tick, type EstadoEntrada } from './entryBuffer.ts';

// Cada propiedad ejecuta cientos de secuencias en un solo it: con toda la suite en paralelo puede acercarse al límite por defecto de 5 s, así que se declara uno propio.
vi.setConfig({ testTimeout: 60_000 });

// Tarea 4.9. Property 8 (búfer de dígitos; Requisitos 5.9 y 5.10), sobre `push`, `cancel`, `tick` y `display` de entryBuffer.ts.
//
// Property 8 (design.md): para toda secuencia de eventos de dígito, cancelación y paso del tiempo, el búfer nunca supera tres dígitos; con uno
// o dos dígitos la pantalla muestra los ingresados con marcadores en las posiciones que faltan; tras cancelar o tras 5 s sin un dígito nuevo el
// búfer queda vacío; y al llegar el tercer dígito se emite exactamente una solicitud.
//
// ALCANCE Y DECISIONES
//   - El tiempo es siempre un argumento en milisegundos: no hay reloj ni temporizadores (el módulo no los tiene), así que las pruebas son
//     deterministas y no usan temporizadores simulados. El módulo no tiene confirmación manual: la solicitud sale al tercer dígito.
//   - La expiración es PEREZOSA: el búfer solo se vacía cuando alguien llama a `tick` o hace el siguiente `push`. Quien llame a `tick` a los
//     5 s (el componente de la tarea 7.4) todavía no existe. "Se muestra el número de la página actual" es de la vista: aquí el búfer vacío es `display === ''`.
//   - Se usa el formato REAL de `display`: los dígitos y el marcador `_` separados por un espacio ("1 _ _", "1 2 _").
//   - El retroceso del reloj (un instante anterior al del último dígito) NO es un requisito: es una decisión de la implementación, y se prueba
//     aparte, en un `describe` que lo dice.
//
// ORÁCULO: el guion se construye con un PLAN. Se generan intentos de entrada (de 1 a 3 dígitos, con huecos menores a 5000 ms y un final: completar,
// cancelar, dejar pasar el plazo con `tick` o dejarlo hasta el siguiente dígito), y en cada paso lo que debe verse (dígitos, instante, texto y solicitud)
// sale de la construcción, sin ejecutar el búfer y sin un modelo que repita su lógica. Aparte, invariantes sobre secuencias totalmente aleatorias.

// ------------------------------------------------------------------------------------------------
// Texto esperado y datos de entrada
// ------------------------------------------------------------------------------------------------

/** El texto de los dígitos ingresados: `''` sin dígitos, o los tres lugares separados por un espacio, con `_` en los que faltan. */
const textoEsperado = (digitos: string): string => (digitos === '' ? '' : [...digitos, ...'_'.repeat(3 - digitos.length)].join(' '));

const arbDigito = fc.constantFrom('0', '1', '2', '3', '4', '5', '6', '7', '8', '9');

/** Valores que no son un dígito: no cambian nada. */
const DIGITOS_INVALIDOS: readonly unknown[] = ['a', '', '10', ' 1', '１', '-', 'x', '٣', '\n', null, undefined, 5, {}, ['1']];
/** Instantes que no son un número finito: no cambian nada. */
const INSTANTES_INVALIDOS: readonly unknown[] = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '1000', null, undefined];

/** Instante de partida cualquiera: cero, negativo, el de hoy y enormes. */
const arbInstanteInicial = fc.oneof(fc.constantFrom(0, 1, -1, 1_772_000_000_000), fc.integer({ min: -1_000_000, max: 1_000_000_000_000 }));

/** Hueco entre dos dígitos del mismo intento: menor a 5000 ms, con peso en 0, 1 y 4999. */
const arbHuecoCorto = fc.oneof({ weight: 1, arbitrary: fc.constantFrom(0, 1, 4999) }, { weight: 3, arbitrary: fc.integer({ min: 0, max: PLAZO_ENTRADA_MS - 1 }) });
/** Espera que alcanza el plazo: 5000 ms o más, con peso en 5000 y 5001. */
const arbEsperaLarga = fc.oneof({ weight: 1, arbitrary: fc.constantFrom(5000, 5001) }, { weight: 3, arbitrary: fc.integer({ min: 5000, max: 20_000 }) });
/** Espera cualquiera, desde 0. */
const arbEspera = fc.oneof({ weight: 1, arbitrary: fc.constantFrom(0, 1, 4999, 5000) }, { weight: 3, arbitrary: fc.integer({ min: 0, max: 20_000 }) });

// ------------------------------------------------------------------------------------------------
// El plan
// ------------------------------------------------------------------------------------------------

type FinalDelIntento = 'cancelar' | 'tickExpira' | 'siguientePush';

interface Intento {
  /** De 1 a 3 dígitos. Con 3, el intento termina al completarse. */
  digitos: string[];
  /** Hueco antes del segundo y del tercer dígito, menor a 5000 ms. */
  huecos: number[];
  /** Tras cada dígito: un `tick` sin efecto a esta fracción del hueco siguiente (o `null`). */
  ticksSinEfecto: (number | null)[];
  /** Tras cada dígito: un dígito o un instante inválidos, que no cambian nada. */
  invalidos: ({ digito: unknown; ahoraInvalida?: unknown } | null)[];
  /** Cómo termina un intento incompleto. */
  final: FinalDelIntento;
  /** Si termina con `tickExpira` o `siguientePush`: espera de 5000 ms o más desde el último dígito. */
  esperaLarga: number;
  /** Espera antes del primer dígito de este intento (se suma a la espera larga si el intento anterior quedó sin cerrar). */
  antes: number;
}

const arbInvalido = fc.oneof(
  fc.record({ digito: fc.constantFrom(...DIGITOS_INVALIDOS) }),
  fc.record({ digito: arbDigito, ahoraInvalida: fc.constantFrom(...INSTANTES_INVALIDOS) }),
);

const arbIntento: fc.Arbitrary<Intento> = fc.record({
  digitos: fc.array(arbDigito, { minLength: 1, maxLength: 3 }),
  huecos: fc.array(arbHuecoCorto, { minLength: 2, maxLength: 2 }),
  ticksSinEfecto: fc.array(fc.option(fc.double({ min: 0, max: 0.999, noNaN: true }), { nil: null }), { minLength: 3, maxLength: 3 }),
  invalidos: fc.array(fc.option(arbInvalido, { nil: null, freq: 4 }), { minLength: 3, maxLength: 3 }),
  final: fc.constantFrom<FinalDelIntento>('cancelar', 'tickExpira', 'siguientePush'),
  esperaLarga: arbEsperaLarga,
  antes: arbEspera,
});

type Operacion =
  | { tipo: 'push'; digito: unknown; ahora: unknown }
  | { tipo: 'cancel' }
  | { tipo: 'tick'; ahora: number };

interface Paso {
  descripcion: string;
  operacion: Operacion;
  /** Lo que se debe ver después del paso. */
  digitos: string;
  ultimoEn: number | null;
  /** Solicitud emitida en este paso. */
  solicitud: number | undefined;
  /** Verdadero si el paso no debe cambiar el estado (el mismo objeto). */
  mismoEstado: boolean;
}

/**
 * Construye el guion y lo que debe verse en cada paso, sin ejecutar el búfer. Cada intento empieza con el búfer vacío o con un resto expirado
 * (por haber pasado 5000 ms o más), de modo que su resultado no depende de los anteriores.
 */
function armarGuion(t0: number, intentos: readonly Intento[]): Paso[] {
  const pasos: Paso[] = [];
  let t = t0;
  let anteriorSinCerrar = false;
  intentos.forEach((intento, k) => {
    // Primer dígito: si el intento anterior quedó con dígitos sin cerrar, hay que dejar pasar el plazo (5000 ms o más desde su último dígito) para que expire.
    t += intento.antes;
    if (anteriorSinCerrar) t += intento.esperaLarga;
    anteriorSinCerrar = false;
    let acumulados = '';
    intento.digitos.forEach((d, i) => {
      if (i > 0) t += intento.huecos[i - 1] as number;
      acumulados += d;
      const etiqueta = `intento ${k + 1}, dígito ${i + 1} (${d}) en ${t}`;
      if (acumulados.length === 3) {
        pasos.push({ descripcion: etiqueta, operacion: { tipo: 'push', digito: d, ahora: t }, digitos: '', ultimoEn: null, solicitud: Number(acumulados), mismoEstado: false });
        acumulados = '';
        return;
      }
      pasos.push({ descripcion: etiqueta, operacion: { tipo: 'push', digito: d, ahora: t }, digitos: acumulados, ultimoEn: t, solicitud: undefined, mismoEstado: false });
      const siguienteHueco = (intento.huecos[i] as number | undefined) ?? 0;
      // Un tick dentro del plazo no cambia nada.
      const fraccion = intento.ticksSinEfecto[i];
      if (fraccion !== null && fraccion !== undefined) {
        const ahora = t + Math.floor(fraccion * Math.max(siguienteHueco, 1));
        pasos.push({ descripcion: `${etiqueta}: tick en ${ahora}`, operacion: { tipo: 'tick', ahora }, digitos: acumulados, ultimoEn: t, solicitud: undefined, mismoEstado: true });
      }
      // Un dígito o un instante inválidos no cambian nada.
      const invalido = intento.invalidos[i];
      if (invalido !== null && invalido !== undefined) {
        const ahora = 'ahoraInvalida' in invalido ? invalido.ahoraInvalida : t;
        pasos.push({ descripcion: `${etiqueta}: entrada inválida ${JSON.stringify(invalido.digito)}`, operacion: { tipo: 'push', digito: invalido.digito, ahora }, digitos: acumulados, ultimoEn: t, solicitud: undefined, mismoEstado: true });
      }
    });
    if (acumulados === '') return; // el intento se completó con el tercer dígito
    // Intento incompleto: uno o dos dígitos en el búfer.
    if (intento.final === 'cancelar') {
      pasos.push({ descripcion: `intento ${k + 1}: cancelar`, operacion: { tipo: 'cancel' }, digitos: '', ultimoEn: null, solicitud: undefined, mismoEstado: false });
    } else if (intento.final === 'tickExpira') {
      t += intento.esperaLarga;
      pasos.push({ descripcion: `intento ${k + 1}: tick en ${t}, ${intento.esperaLarga} ms después del último dígito`, operacion: { tipo: 'tick', ahora: t }, digitos: '', ultimoEn: null, solicitud: undefined, mismoEstado: false });
    } else {
      // 'siguientePush': el resto queda en el búfer hasta que el siguiente dígito llegue 5000 ms o más después.
      anteriorSinCerrar = true;
    }
  });
  return pasos;
}

/** Ejecuta el guion con el búfer real y compara cada paso con lo construido. Devuelve las solicitudes emitidas. */
function ejecutarYComparar(pasos: readonly Paso[]): number[] {
  let estado: EstadoEntrada = entradaVacia;
  const solicitudes: number[] = [];
  for (const paso of pasos) {
    const previo = estado;
    let solicitud: number | undefined;
    if (paso.operacion.tipo === 'push') {
      const r = push(previo, paso.operacion.digito as string, paso.operacion.ahora as number);
      estado = r.estado;
      solicitud = r.solicitud;
    } else if (paso.operacion.tipo === 'cancel') {
      estado = cancel(previo);
    } else {
      estado = tick(previo, paso.operacion.ahora);
    }
    expect(estado.digitos, `${paso.descripcion}: dígitos`).toBe(paso.digitos);
    expect(estado.ultimoEn, `${paso.descripcion}: instante del último dígito`).toBe(paso.ultimoEn);
    expect(display(estado), `${paso.descripcion}: texto`).toBe(textoEsperado(paso.digitos));
    expect(solicitud, `${paso.descripcion}: solicitud`).toBe(paso.solicitud);
    if (paso.mismoEstado) expect(estado, `${paso.descripcion}: el estado no cambia`).toBe(previo);
    if (solicitud !== undefined) solicitudes.push(solicitud);
  }
  return solicitudes;
}

// ------------------------------------------------------------------------------------------------
// Property 8
// ------------------------------------------------------------------------------------------------

describe('Property 8: búfer de dígitos (entryBuffer)', () => {
  // Feature: teletexto-2-0
  // Property 8: Búfer de dígitos
  // Validates: Requirements 5.9, 5.10
  it('Feature: teletexto-2-0, Property 8: Búfer de dígitos. Validates: Requirements 5.9, 5.10', () => {
    // 1. El guion construido con un plan: en cada paso, los dígitos, el texto con marcadores, el instante y la solicitud son los de la construcción;
    //    las solicitudes emitidas son exactamente las de los intentos que llegaron al tercer dígito, una por intento y en orden.
    fc.assert(
      fc.property(arbInstanteInicial, fc.array(arbIntento, { minLength: 1, maxLength: 8 }), (t0, intentos) => {
        const pasos = armarGuion(t0, intentos);
        const emitidas = ejecutarYComparar(pasos);
        expect(emitidas).toEqual(pasos.flatMap((p) => (p.solicitud === undefined ? [] : [p.solicitud])));
        // Ningún intento de menos de tres dígitos emite una solicitud: hay tantas como intentos de tres dígitos.
        expect(emitidas).toHaveLength(intentos.filter((i) => i.digitos.length === 3).length);
      }),
      { numRuns: 100 },
    );

    // 2. Cada tres dígitos válidos seguidos (con huecos menores a 5000 ms) emiten exactamente una solicitud con ese número, también con ceros iniciales,
    //    y el búfer nunca guarda más de tres dígitos ni queda con dígitos de un intento anterior.
    fc.assert(
      fc.property(arbInstanteInicial, fc.array(fc.tuple(arbDigito, arbDigito, arbDigito), { minLength: 1, maxLength: 12 }), fc.array(arbHuecoCorto, { minLength: 3, maxLength: 3 }), (t0, ternas, huecos) => {
        let estado = entradaVacia;
        let t = t0;
        const solicitudes: number[] = [];
        for (const [i, terna] of ternas.entries()) {
          for (const [j, d] of terna.entries()) {
            t += huecos[(i + j) % 3] as number;
            const r = push(estado, d, t);
            estado = r.estado;
            expect(estado.digitos.length).toBeLessThanOrEqual(3);
            if (r.solicitud !== undefined) solicitudes.push(r.solicitud);
          }
          expect(estado, `tras la terna ${i + 1} el búfer vuelve a vacío`).toBe(entradaVacia);
        }
        expect(solicitudes).toEqual(ternas.map((terna) => Number(terna.join(''))));
      }),
      { numRuns: 100 },
    );

    // 3. Límites del plazo, con cualquier instante y cualquier dígito: a 4999 ms conserva (el mismo estado), a 5000 ms vacía. El plazo se cuenta desde el
    //    ÚLTIMO dígito. Un dígito a 4999 ms se añade; a 5000 ms empieza una entrada nueva, sin llamar antes a `tick`.
    fc.assert(
      fc.property(arbInstanteInicial, arbDigito, arbDigito, arbDigito, arbHuecoCorto, (t, a, b, c, hueco) => {
        const uno = push(entradaVacia, a, t).estado;
        expect(uno.digitos).toBe(a);
        expect(tick(uno, t + 4999), 'a 4999 ms conserva').toBe(uno);
        expect(tick(uno, t + 5000), 'a 5000 ms vacía').toBe(entradaVacia);
        expect(tick(uno, t + 5001)).toBe(entradaVacia);
        expect(display(tick(uno, t + 5000))).toBe('');

        const conserva = push(uno, b, t + 4999);
        expect(conserva.estado.digitos, 'a 4999 ms se añade').toBe(a + b);
        expect(conserva.estado.ultimoEn).toBe(t + 4999);
        const reinicia = push(uno, b, t + 5000);
        expect(reinicia.estado.digitos, 'a 5000 ms empieza una entrada nueva').toBe(b);
        expect(reinicia.estado.ultimoEn).toBe(t + 5000);
        expect(reinicia.solicitud).toBeUndefined();

        // Con dos dígitos el plazo se cuenta desde el segundo, no desde el primero.
        const dos = push(uno, b, t + hueco).estado;
        const t2 = t + hueco;
        expect(tick(dos, t2 + 4999)).toBe(dos);
        expect(tick(dos, t2 + 5000)).toBe(entradaVacia);
        // Un tercer dígito a 4999 ms del segundo completa el número; a 5000 ms no lo completa: empieza otra entrada.
        const completa = push(dos, c, t2 + 4999);
        expect(completa.solicitud).toBe(Number(a + b + c));
        const noCompleta = push(dos, c, t2 + 5000);
        expect(noCompleta.solicitud).toBeUndefined();
        expect(noCompleta.estado.digitos).toBe(c);
      }),
      { numRuns: 100 },
    );

    // 4. Cancelar vacía el búfer desde cualquier estado alcanzable, no depende del tiempo y es idempotente; el siguiente dígito empieza una entrada nueva.
    fc.assert(
      fc.property(arbInstanteInicial, fc.array(arbDigito, { minLength: 0, maxLength: 2 }), arbHuecoCorto, arbDigito, (t, previos, hueco, d) => {
        let estado = entradaVacia;
        previos.forEach((p, i) => (estado = push(estado, p, t + i * hueco).estado));
        const cancelado = cancel(estado);
        expect(cancelado).toBe(entradaVacia);
        expect(cancelado.digitos).toBe('');
        expect(cancelado.ultimoEn).toBeNull();
        expect(display(cancelado)).toBe('');
        expect(cancel(cancelado)).toBe(entradaVacia);
        const siguiente = push(cancelado, d, t + 10);
        expect(siguiente.estado.digitos).toBe(d);
        expect(siguiente.solicitud).toBeUndefined();
      }),
      { numRuns: 100 },
    );

    // 5. Un dígito o un instante inválidos no cambian nada, ni siquiera cuando el plazo ya venció: el búfer sigue igual (el mismo objeto) hasta que
    //    un `tick` o un dígito válido lo vacíen, y no emiten ninguna solicitud.
    fc.assert(
      fc.property(
        arbInstanteInicial,
        arbDigito,
        fc.constantFrom(...DIGITOS_INVALIDOS),
        fc.constantFrom(...INSTANTES_INVALIDOS),
        arbEsperaLarga,
        (t, a, digitoInvalido, instanteInvalido, espera) => {
          const uno = push(entradaVacia, a, t).estado;
          const conDigitoInvalido = push(uno, digitoInvalido as string, t + espera);
          expect(conDigitoInvalido.estado, 'un dígito inválido no cambia nada, ni vencido el plazo').toBe(uno);
          expect(conDigitoInvalido.solicitud).toBeUndefined();
          const conInstanteInvalido = push(uno, a, instanteInvalido as number);
          expect(conInstanteInvalido.estado).toBe(uno);
          expect(conInstanteInvalido.solicitud).toBeUndefined();
          expect(tick(uno, instanteInvalido as number)).toBe(uno);
          // El plazo sigue contando desde el último dígito válido.
          expect(tick(uno, t + espera)).toBe(entradaVacia);
        },
      ),
      { numRuns: 100 },
    );

    // 6. Invariantes sobre secuencias totalmente aleatorias de dígitos (válidos e inválidos), cancelaciones y pasos del tiempo, con el reloj siempre hacia adelante:
    //    nunca hay más de tres dígitos; con uno o dos, el texto muestra los ingresados con marcador en los lugares que faltan; sin dígitos, el texto es vacío;
    //    una solicitud sale solo con un dígito válido que completa tres, y es el número formado por esos tres dígitos; un `tick` o conserva el estado
    //    (el mismo objeto) o lo vacía, y solo lo vacía si pasaron 5000 ms o más desde el último dígito.
    type Evento = { tipo: 'digito'; valor: unknown; dt: number } | { tipo: 'cancelar' } | { tipo: 'tiempo'; dt: number };
    const arbEvento: fc.Arbitrary<Evento> = fc.oneof(
      { weight: 6, arbitrary: fc.record({ tipo: fc.constant('digito' as const), valor: fc.oneof({ weight: 5, arbitrary: arbDigito }, { weight: 1, arbitrary: fc.constantFrom(...DIGITOS_INVALIDOS) }), dt: arbEspera }) },
      { weight: 1, arbitrary: fc.constant<Evento>({ tipo: 'cancelar' }) },
      { weight: 3, arbitrary: fc.record({ tipo: fc.constant('tiempo' as const), dt: arbEspera }) },
    );
    fc.assert(
      fc.property(arbInstanteInicial, fc.array(arbEvento, { maxLength: 60 }), (t0, eventos) => {
        let estado = entradaVacia;
        let t = t0;
        for (const [i, evento] of eventos.entries()) {
          const previo = estado;
          const donde = `evento ${i + 1}: ${JSON.stringify(evento)} en ${t}`;
          if (evento.tipo === 'cancelar') {
            estado = cancel(previo);
            expect(estado, donde).toBe(entradaVacia);
          } else if (evento.tipo === 'tiempo') {
            t += evento.dt;
            estado = tick(previo, t);
            const vencido = previo.digitos !== '' && previo.ultimoEn !== null && t - previo.ultimoEn >= 5000;
            expect(estado, donde).toBe(vencido ? entradaVacia : previo);
          } else {
            t += evento.dt;
            const r = push(previo, evento.valor as string, t);
            estado = r.estado;
            const esDigito = typeof evento.valor === 'string' && /^[0-9]$/.test(evento.valor);
            if (!esDigito) {
              expect(estado, donde).toBe(previo);
              expect(r.solicitud, donde).toBeUndefined();
            } else {
              // Se completa el número si había dos dígitos y el plazo no venció: entonces sale exactamente una solicitud.
              const completa = previo.digitos.length === 2 && previo.ultimoEn !== null && t - previo.ultimoEn < 5000;
              expect(r.solicitud !== undefined, `${donde}: una solicitud sale si y solo si se completan tres dígitos dentro del plazo`).toBe(completa);
              if (completa) {
                expect(r.solicitud, donde).toBe(Number(previo.digitos + (evento.valor as string)));
                expect(estado, donde).toBe(entradaVacia);
              }
            }
          }
          expect(estado.digitos.length, donde).toBeLessThanOrEqual(3);
          expect(estado.digitos, donde).toMatch(/^[0-9]*$/);
          const texto = display(estado);
          if (estado.digitos === '') {
            expect(texto, donde).toBe('');
            expect(estado.ultimoEn, donde).toBeNull();
          } else {
            expect(texto, donde).toMatch(/^[0-9_] [0-9_] [0-9_]$/);
            expect(texto, donde).toBe(textoEsperado(estado.digitos));
            expect(estado.ultimoEn, donde).not.toBeNull();
          }
        }
      }),
      { numRuns: 100 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// Comportamiento de la implementación que NO es un requisito
// ------------------------------------------------------------------------------------------------

describe('Búfer de dígitos: retroceso del reloj (decisión de la implementación, no un requisito funcional)', () => {
  // Los Requisitos 5.9 y 5.10 no dicen qué hacer si el reloj retrocede. `entryBuffer.ts` decide descartar lo ingresado, porque no se puede saber cuánto
  // pasó y dejar el búfer atascado sería peor. Esta prueba fija ese comportamiento para que un cambio sea consciente; si el equipo lo decide distinto, se ajusta aquí.
  it('si un instante es anterior al del último dígito, el búfer expira; en el mismo instante o después no', () => {
    fc.assert(
      fc.property(arbInstanteInicial, arbDigito, arbDigito, fc.integer({ min: 1, max: 100_000 }), (t, a, b, atras) => {
        const uno = push(entradaVacia, a, t).estado;
        expect(tick(uno, t), 'en el mismo instante no expira').toBe(uno);
        expect(tick(uno, t - atras), 'con el reloj atrasado, expira').toBe(entradaVacia);
        const nuevo = push(uno, b, t - atras);
        expect(nuevo.estado.digitos, 'un dígito con el reloj atrasado empieza una entrada nueva').toBe(b);
        expect(nuevo.estado.ultimoEn).toBe(t - atras);
        expect(nuevo.solicitud).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });
});
