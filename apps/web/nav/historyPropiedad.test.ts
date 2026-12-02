import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { actual, back, historialVacio, visit, type Historial } from './history.ts';

// Cada propiedad ejecuta cientos de secuencias en un solo it: con toda la suite en paralelo puede acercarse al límite por defecto de 5 s, así que se declara uno propio.
vi.setConfig({ testTimeout: 60_000 });

// Tarea 4.10. Property 9 (historial de sesión; Requisitos 5.7 y 5.8), sobre `visit`, `back` y `actual` de history.ts.
//
// Property 9 (design.md): para toda secuencia de visitas a páginas, "Atrás" muestra la página visitada inmediatamente antes de la actual. Si no existe
// página anterior, la página actual y el historial no cambian.
//
// ALCANCE: lo que `history.ts` hace de verdad. Es una pila: `visit` añade (salvo un número inválido o la página que ya es la actual) y `back` quita la actual.
// No hay navegación hacia adelante, ni un límite de longitud, ni páginas deshabilitadas: ni en los requisitos ni en el código, así que no se prueban.
// Lo que hace el shell con el historial (el botón "Atrás" del navegador y las URL) es de otra tarea.
//
// ORÁCULOS, en dos capas independientes entre sí:
//   1. Un modelo de pila escrito aquí (un arreglo), comparado paso a paso con el historial real en secuencias largas.
//   2. Leyes que no dependen de ningún modelo, por ejemplo `back(visit(h, n))` es `h`, y la prueba de la frase de la propiedad: el historial muestra siempre la
//      página que estaba antes de la última, según un registro de lo mostrado que lleva la propia prueba.

// ------------------------------------------------------------------------------------------------
// Generadores
// ------------------------------------------------------------------------------------------------

const esNumeroDePagina = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 100 && n <= 999;

/** Pocas páginas frecuentes (para que haya repetidos, consecutivos y no) y cualquier número del rango, con sus extremos. */
const arbPagina: fc.Arbitrary<number> = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom(100, 101, 200, 400) },
  { weight: 2, arbitrary: fc.integer({ min: 100, max: 999 }) },
  { weight: 1, arbitrary: fc.constantFrom(100, 999) },
);

/** Lo que no es un Número_de_Página: fuera del rango, decimales, no finitos y lo que no es un número. */
const arbInvalida: fc.Arbitrary<unknown> = fc.oneof(
  fc.integer({ min: -1000, max: 99 }),
  fc.integer({ min: 1000, max: 100_000 }),
  fc.constantFrom<unknown>(100.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '101', null, undefined, {}, [], true),
);

type Operacion = { tipo: 'visitar'; n: number } | { tipo: 'atras' } | { tipo: 'invalida'; n: unknown };

const arbOperacion: fc.Arbitrary<Operacion> = fc.oneof(
  { weight: 6, arbitrary: arbPagina.map((n): Operacion => ({ tipo: 'visitar', n })) },
  { weight: 3, arbitrary: fc.constant<Operacion>({ tipo: 'atras' }) },
  { weight: 1, arbitrary: arbInvalida.map((n): Operacion => ({ tipo: 'invalida', n })) },
);

const arbSecuencia = fc.array(arbOperacion, { maxLength: 60 });

// ------------------------------------------------------------------------------------------------
// Ejecución con el historial real y con el modelo de pila (escrito aquí)
// ------------------------------------------------------------------------------------------------

function aplicar(h: Historial, op: Operacion): Historial {
  if (op.tipo === 'atras') return back(h);
  return visit(h, op.n as number);
}

/** El modelo: una pila de páginas. Visitar añade si es válido y no es la última; "Atrás" quita la última si hay otra debajo. */
function aplicarAlModelo(pila: readonly number[], op: Operacion): readonly number[] {
  if (op.tipo === 'atras') return pila.length >= 2 ? pila.slice(0, -1) : pila;
  if (!esNumeroDePagina(op.n) || pila[pila.length - 1] === op.n) return pila;
  return [...pila, op.n];
}

/** Aplica la secuencia y devuelve el historial real, el del modelo y cada paso, para comparar en cada uno. */
function recorrer(operaciones: readonly Operacion[], inicio: Historial = historialVacio): { final: Historial; pasos: { op: Operacion; antes: Historial; despues: Historial; modelo: readonly number[]; modeloAntes: readonly number[] }[] } {
  let h = inicio;
  let modelo: readonly number[] = [...inicio.paginas];
  const pasos = [];
  for (const op of operaciones) {
    const antes = h;
    const modeloAntes = modelo;
    h = aplicar(h, op);
    modelo = aplicarAlModelo(modelo, op);
    pasos.push({ op, antes, despues: h, modelo, modeloAntes });
  }
  return { final: h, pasos };
}

const descripcion = (op: Operacion): string => (op.tipo === 'atras' ? 'atrás' : `${op.tipo} ${String(op.n)}`);

// ------------------------------------------------------------------------------------------------
// Property 9
// ------------------------------------------------------------------------------------------------

describe('Property 9: historial de sesión (history)', () => {
  // Feature: teletexto-2-0
  // Property 9: Historial de sesión
  // Validates: Requirements 5.7, 5.8
  it('Feature: teletexto-2-0, Property 9: Historial de sesión. Validates: Requirements 5.7, 5.8', () => {
    // 1. Cualquier secuencia de visitas, retrocesos y números inválidos: en cada paso el historial coincide con el modelo de pila, la página actual es la última,
    //    no hay dos páginas iguales seguidas ni números inválidos, y la longitud cambia como máximo en uno. Si no cambia nada, es el mismo objeto.
    fc.assert(
      fc.property(arbSecuencia, (operaciones) => {
        const { pasos } = recorrer(operaciones);
        for (const [i, paso] of pasos.entries()) {
          const donde = `paso ${i + 1} (${descripcion(paso.op)})`;
          const paginas = paso.despues.paginas;
          expect(paginas, donde).toEqual(paso.modelo);
          expect(actual(paso.despues), donde).toBe(paso.modelo[paso.modelo.length - 1]);
          for (let j = 0; j < paginas.length; j++) {
            expect(esNumeroDePagina(paginas[j]), `${donde}: la entrada ${j} es un número de página`).toBe(true);
            if (j > 0) expect(paginas[j], `${donde}: sin repetidos consecutivos`).not.toBe(paginas[j - 1]);
          }
          expect(Math.abs(paginas.length - paso.antes.paginas.length), donde).toBeLessThanOrEqual(1);
          const cambio = paso.modelo !== paso.modeloAntes;
          if (cambio) expect(paso.despues, donde).not.toBe(paso.antes);
          else expect(paso.despues, `${donde}: sin cambio es el mismo historial`).toBe(paso.antes);
        }
      }),
      { numRuns: 100 },
    );

    // 2. La frase de la propiedad. Se visita una secuencia de páginas y se lleva un registro de lo que se mostró tras cada visita que cambió algo. Al volver
    //    atrás, se muestra siempre la página que estaba antes de la actual, una por una, hasta la primera; ahí "Atrás" ya no cambia nada: la página
    //    actual y el historial siguen igual (Requisito 5.8).
    fc.assert(
      fc.property(fc.array(arbPagina, { minLength: 1, maxLength: 40 }), fc.integer({ min: 1, max: 5 }), (visitas, extraAtras) => {
        let h = historialVacio;
        const mostradas: number[] = []; // lo que mostró cada visita que cambió la página actual
        for (const n of visitas) {
          const nuevo = visit(h, n);
          if (nuevo !== h) mostradas.push(n);
          h = nuevo;
        }
        // La secuencia sin repetidos consecutivos, calculada aparte: es lo que se debe haber mostrado.
        const esperadas = visitas.filter((n, i) => i === 0 || n !== visitas[i - 1]);
        expect(mostradas).toEqual(esperadas);
        expect(h.paginas).toEqual(esperadas);

        for (let k = esperadas.length - 2; k >= 0; k--) {
          const antesDeVolver = h;
          h = back(h);
          expect(actual(h), `"Atrás" desde ${String(actual(antesDeVolver))} muestra ${esperadas[k]}`).toBe(esperadas[k]);
          expect(h.paginas).toEqual(esperadas.slice(0, k + 1));
        }
        // Ya en la primera página: no hay anterior, y "Atrás" no cambia la página actual ni el historial.
        for (let i = 0; i < extraAtras; i++) {
          const primera = h;
          h = back(h);
          expect(h, 'sin página anterior, "Atrás" devuelve el mismo historial').toBe(primera);
          expect(actual(h)).toBe(esperadas[0]);
          expect(h.paginas).toEqual([esperadas[0]]);
        }
      }),
      { numRuns: 100 },
    );

    // 3. Leyes que no dependen del modelo, sobre un historial cualquiera construido con una secuencia aleatoria.
    fc.assert(
      fc.property(arbSecuencia, arbPagina, arbInvalida, (operaciones, n, invalida) => {
        const { final: h } = recorrer(operaciones);
        const longitud = h.paginas.length;

        // "Atrás" sin página anterior no cambia nada (Requisito 5.8): el historial vacío y el de una sola página.
        if (longitud < 2) expect(back(h), 'sin anterior, el mismo historial').toBe(h);
        // Visitar la página actual no la duplica; visitar un número inválido no cambia nada.
        if (longitud > 0) expect(visit(h, actual(h) as number), 'repetir la actual').toBe(h);
        expect(visit(h, invalida as number), 'un número inválido').toBe(h);

        // Visitar otra página la añade al final sin tocar lo anterior, y "Atrás" deshace exactamente esa visita (Requisito 5.7).
        if (n !== actual(h)) {
          const visitado = visit(h, n);
          expect(visitado.paginas).toEqual([...h.paginas, n]);
          expect(actual(visitado)).toBe(n);
          const deshecho = back(visitado);
          if (h.paginas.length > 0) {
            expect(deshecho.paginas, '"Atrás" tras una visita vuelve al historial anterior').toEqual(h.paginas);
            expect(actual(deshecho)).toBe(actual(h));
          } else {
            expect(deshecho, 'con una sola página no hay anterior').toBe(visitado);
          }
        }

        // "Atrás" quita solo la última página y deja el resto como estaba.
        if (longitud >= 2) {
          const atras = back(h);
          expect(atras.paginas).toEqual(h.paginas.slice(0, -1));
          expect(actual(atras)).toBe(h.paginas[h.paginas.length - 2]);
        }
      }),
      { numRuns: 100 },
    );

    // 4. Navegar después de retroceder: la página que se dejó atrás no vuelve sola (no hay "adelante"): el historial es lo que había antes de ella más la página nueva.
    fc.assert(
      fc.property(fc.array(arbPagina, { minLength: 2, maxLength: 20 }), arbPagina, (visitas, nueva) => {
        const { final: h } = recorrer(visitas.map((n): Operacion => ({ tipo: 'visitar', n })));
        fc.pre(h.paginas.length >= 2);
        const dejada = actual(h);
        const retrocedido = back(h);
        const base = h.paginas.slice(0, -1);
        const siguiente = visit(retrocedido, nueva);
        if (nueva === actual(retrocedido)) {
          expect(siguiente, 'visitar la que ya es la actual no cambia nada').toBe(retrocedido);
        } else {
          expect(siguiente.paginas).toEqual([...base, nueva]);
          expect(actual(siguiente)).toBe(nueva);
          // Si la página nueva no es la que se dejó, ésta ya no aparece tras el punto de retroceso.
          if (nueva !== dejada) expect(siguiente.paginas.slice(base.length)).toEqual([nueva]);
        }
        // Y volver a visitar la que se dejó la registra como una visita nueva.
        const devuelta = visit(retrocedido, dejada as number);
        expect(devuelta.paginas).toEqual([...base, dejada]);
      }),
      { numRuns: 100 },
    );

    // 5. Sesiones largas, sin tope: al alternar entre dos páginas durante cientos de visitas, todas quedan registradas y "Atrás" las recorre en orden inverso.
    fc.assert(
      fc.property(
        fc.tuple(arbPagina, arbPagina).filter(([a, b]) => a !== b),
        fc.integer({ min: 250, max: 400 }),
        ([a, b], cantidad) => {
          let h = historialVacio;
          const visitadas: number[] = [];
          for (let i = 0; i < cantidad; i++) {
            const n = i % 2 === 0 ? a : b;
            h = visit(h, n);
            visitadas.push(n);
          }
          expect(h.paginas, 'sin límite de longitud: todas las visitas quedan registradas').toEqual(visitadas);
          for (let i = cantidad - 2; i >= 0; i--) {
            h = back(h);
            expect(actual(h)).toBe(visitadas[i]);
          }
          expect(h.paginas).toEqual([a]);
          expect(back(h)).toBe(h);
        },
      ),
      { numRuns: 100 },
    );

    // 6. Inmutabilidad: nada modifica el historial anterior; los historiales están congelados y no se pueden alterar desde fuera; el historial vacío compartido no se contamina.
    fc.assert(
      fc.property(arbSecuencia, (operaciones) => {
        let h = historialVacio;
        for (const op of operaciones) {
          const instantanea = JSON.stringify(h);
          const siguiente = aplicar(h, op);
          expect(JSON.stringify(h), `${descripcion(op)} no modifica el historial anterior`).toBe(instantanea);
          expect(Object.isFrozen(siguiente)).toBe(true);
          expect(Object.isFrozen(siguiente.paginas)).toBe(true);
          h = siguiente;
        }
        expect(() => (h.paginas as number[]).push(100)).toThrow(TypeError);
        expect(() => ((h as { paginas: readonly number[] }).paginas = [])).toThrow(TypeError);
        expect(historialVacio.paginas, 'el historial vacío compartido sigue vacío').toEqual([]);
        // La misma secuencia da el mismo historial, en un objeto distinto si hubo algún cambio.
        const otro = recorrer(operaciones).final;
        expect(otro.paginas).toEqual(h.paginas);
      }),
      { numRuns: 100 },
    );
  });
});
