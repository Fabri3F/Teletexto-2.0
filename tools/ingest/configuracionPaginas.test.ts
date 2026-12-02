import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbConjuntoValido, archivosDe } from './generadores.ts';
import { loadAll, validatePageConfig, type PageConfig } from './index.ts';

// Tarea 2.4. Prueba de propiedad de `validatePageConfig` (Requisitos 17.2 y 17.3), con fast-check. Complementa, sin sustituir,
// los ejemplos de parser.test.ts.
//
// Alcance: `validatePageConfig`, sus diagnósticos, sus límites, su inmutabilidad y su integración con `loadAll`. Que el cliente resuelva
// cada número agregado sin cambiar el código de navegación (la segunda mitad de la Property 3) es la Property 7 (tarea 4.8), de apps/web.
//
// Límites que NO se prueban ni se corrigen: una lista con huecos (`new Array(3)`) se acepta porque `forEach` salta los huecos, y un
// elemento cuyo `numero` lanza al leerlo propaga la excepción. Ninguno de los dos casos puede venir de un archivo JSON.
//
// Oráculos independientes de la implementación:
//   - Listas construidas con un plan: el resultado y los índices infractores se conocen por construcción, sin ejecutar la función.
//   - El predicado literal de la especificación (17.3): "entero de 100 a 999, sin repetidos". No repite el algoritmo del código.
//   - El principio del palomar: ninguna lista de más de 900 números puede ser válida.

/** Número de página válido según el Requisito 17.3: entero de tres dígitos, de 100 a 999. */
const esNumeroDePaginaValido = (valor: unknown): boolean => typeof valor === 'number' && Number.isInteger(valor) && valor >= 100 && valor <= 999;

const configuraciones = (valores: readonly unknown[]): PageConfig[] => valores.map((numero) => ({ numero: numero as number }));

/** Congela la lista y sus elementos: si la función intenta modificarlos, lanza un error y la prueba falla. */
function congelar<T>(valor: T): T {
  if (typeof valor === 'object' && valor !== null && !Object.isFrozen(valor)) {
    Object.freeze(valor);
    for (const hijo of Object.values(valor)) congelar(hijo);
  }
  return valor;
}

/** Valores que NO son un número de página válido, de todos los tipos. */
const INVALIDOS: readonly unknown[] = [
  99,
  1000,
  0,
  -1,
  -100,
  100.5,
  999.5,
  50,
  5000,
  1e6,
  2 ** 31,
  Number.MAX_SAFE_INTEGER,
  1e21,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -0,
  '101',
  '100',
  '',
  'abc',
  true,
  false,
  null,
  undefined,
  {},
  [],
  [100],
  100n,
  12345678901234567890n,
  new Number(100),
];

// ------------------------------------------------------------------------------------------------
// Listas construidas con un plan
// ------------------------------------------------------------------------------------------------

type Ficha = { tipo: 'nuevo' } | { tipo: 'invalido'; indice: number } | { tipo: 'copia'; de: number };

const arbFicha: fc.Arbitrary<Ficha> = fc.oneof(
  { weight: 4, arbitrary: fc.constant<Ficha>({ tipo: 'nuevo' }) },
  { weight: 2, arbitrary: fc.nat({ max: INVALIDOS.length - 1 }).map((indice): Ficha => ({ tipo: 'invalido', indice })) },
  { weight: 3, arbitrary: fc.nat({ max: 1000 }).map((de): Ficha => ({ tipo: 'copia', de })) },
);

/** `paso` es primo con 900, así que `(n * paso + desfase) % 900` recorre 900 valores distintos: los números "nuevos" nunca se repiten. */
const arbPlan = fc.record(
  {
    fichas: fc.array(arbFicha, { minLength: 0, maxLength: 40 }),
    paso: fc.constantFrom(1, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47),
    desfase: fc.nat({ max: 899 }),
  },
  { noNullPrototype: true },
);

/**
 * Una ficha "nueva" es un número válido y distinto de los demás; una "inválida" es un valor fuera de la especificación; una "copia"
 * repite el valor de una ficha anterior (es un duplicado, o es inválida si copia un valor inválido). Los infractores son exactamente
 * las fichas que no son "nuevas": se conocen sin ejecutar `validatePageConfig`.
 */
function construir(plan: { fichas: Ficha[]; paso: number; desfase: number }): { lista: PageConfig[]; infractores: number[] } {
  const valores: unknown[] = [];
  const infractores: number[] = [];
  let nuevos = 0;
  plan.fichas.forEach((ficha, i) => {
    if (ficha.tipo === 'copia' && i > 0) {
      valores.push(valores[ficha.de % i]);
      infractores.push(i);
    } else if (ficha.tipo === 'invalido') {
      valores.push(INVALIDOS[ficha.indice]);
      infractores.push(i);
    } else {
      valores.push(100 + ((nuevos * plan.paso + plan.desfase) % 900));
      nuevos += 1;
    }
  });
  return { lista: configuraciones(valores), infractores };
}

// ------------------------------------------------------------------------------------------------
// Listas libres
// ------------------------------------------------------------------------------------------------

const arbValorLibre: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 6, arbitrary: fc.integer({ min: 100, max: 112 }) }, // pocos valores válidos: provoca repeticiones
  { weight: 2, arbitrary: fc.integer({ min: 100, max: 999 }) },
  { weight: 2, arbitrary: fc.integer({ min: -1000, max: 1500 }) },
  { weight: 1, arbitrary: fc.double() },
  { weight: 2, arbitrary: fc.constantFrom(...INVALIDOS) },
  { weight: 1, arbitrary: fc.jsonValue() },
);

/** Casi siempre una configuración `{ numero }`; a veces un elemento que ni siquiera es un objeto. */
const arbElemento: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 8, arbitrary: arbValorLibre.map((numero) => ({ numero })) },
  { weight: 1, arbitrary: fc.constantFrom<unknown>(null, undefined, 5, 'x', [], {}, true) },
);

const numeroDe = (elemento: unknown): unknown =>
  typeof elemento === 'object' && elemento !== null ? (elemento as Record<string, unknown>)['numero'] : undefined;

// ------------------------------------------------------------------------------------------------
// Property 3
// ------------------------------------------------------------------------------------------------

describe('Property 3: configuración de páginas válida (validatePageConfig)', () => {
  // Feature: teletexto-2-0
  // Property 3: Configuración de páginas válida
  // Validates: Requirements 17.2, 17.3
  it('Feature: teletexto-2-0, Property 3: Configuración de páginas válida. Validates: Requirements 17.2, 17.3', () => {
    // 1. Una lista de números únicos de 100 a 999 se acepta, en cualquier orden y con cualquier cantidad hasta 900.
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 100, max: 999 }), { minLength: 0, maxLength: 900 }), (numeros) => {
        for (const orden of [numeros, [...numeros].reverse(), [...numeros].sort((a, b) => a - b)]) {
          const lista = congelar(configuraciones(orden));
          expect(validatePageConfig(lista)).toStrictEqual({ ok: true, valor: undefined });
        }
      }),
      { numRuns: 100 },
    );

    // 2. Una lista con duplicados y valores inválidos se rechaza. Los índices infractores son exactamente los de la construcción.
    fc.assert(
      fc.property(arbPlan, (plan) => {
        const { lista, infractores } = construir(plan);
        congelar(lista);
        const r = validatePageConfig(lista);
        expect(r.ok, 'la lista es válida solo si no tiene infractores').toBe(infractores.length === 0);
        if (r.ok) return;
        expect(r.error.problemas.map((problema) => problema.indice)).toEqual(infractores);
        expect(r.error.motivo.length, 'el rechazo debe tener un motivo').toBeGreaterThan(0);
        for (const problema of r.error.problemas) {
          expect(Object.is(problema.numero, lista[problema.indice]?.numero), 'el problema debe llevar el número recibido').toBe(true);
          expect(problema.regla.length, 'cada problema debe llevar su regla').toBeGreaterThan(0);
          expect(r.error.motivo, 'el motivo debe incluir la regla de cada problema').toContain(problema.regla);
        }
        // Sin estado oculto: la misma lista da exactamente el mismo resultado.
        expect(validatePageConfig(lista)).toStrictEqual(r);
      }),
      { numRuns: 100 },
    );

    // 3. Principio del palomar: más de 900 números en el rango no pueden ser todos distintos, así que se rechazan.
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 100, max: 999 }), { minLength: 901, maxLength: 1000 }), (numeros) => {
        const lista = congelar(configuraciones(numeros));
        const r = validatePageConfig(lista);
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.error.problemas.length).toBeGreaterThanOrEqual(numeros.length - 900);
        const indices = r.error.problemas.map((problema) => problema.indice);
        expect(indices).toEqual([...indices].sort((a, b) => a - b));
        for (const indice of indices) {
          expect(numeros.slice(0, indice), `el elemento ${indice} debe repetir uno anterior`).toContain(numeros[indice]);
        }
      }),
      { numRuns: 100 },
    );

    // 4. Listas libres, con valores de todos los tipos: el resultado coincide con la especificación literal del Requisito 17.3.
    fc.assert(
      fc.property(fc.array(arbElemento, { minLength: 0, maxLength: 30 }), (elementos) => {
        const lista = congelar([...elementos]) as PageConfig[];
        const valores = elementos.map(numeroDe);
        const esperadoValida = valores.every(esNumeroDePaginaValido) && new Set(valores).size === valores.length;
        const r = validatePageConfig(lista);
        expect(r.ok, 'se acepta si y solo si todos son enteros de 100 a 999 y ninguno se repite').toBe(esperadoValida);
        if (r.ok) return;
        const infractores = valores.flatMap((valor, i) =>
          !esNumeroDePaginaValido(valor) || valores.slice(0, i).includes(valor) ? [i] : [],
        );
        expect(r.error.problemas.map((problema) => problema.indice)).toEqual(infractores);
        expect(r.error.motivo.length).toBeGreaterThan(0);
      }),
      { numRuns: 100 },
    );
  });

  describe('límites y casos concretos', () => {
    it.each([
      [99, false],
      [100, true],
      [101, true],
      [998, true],
      [999, true],
      [1000, false],
      [0, false],
      [-1, false],
      [100.5, false],
      [Number.NaN, false],
      [Number.POSITIVE_INFINITY, false],
      [-0, false],
      ['100', false],
      [null, false],
      [undefined, false],
      [true, false],
      [100n, false],
    ])('un solo número %s es válido: %s', (numero, valido) => {
      expect(validatePageConfig(configuraciones([numero])).ok).toBe(valido);
    });

    it('acepta exactamente 900 números distintos, todos los de 100 a 999, y rechaza el 901', () => {
      const todos = Array.from({ length: 900 }, (_, i) => 100 + i);
      expect(validatePageConfig(configuraciones(todos)).ok).toBe(true);
      const r = validatePageConfig(configuraciones([...todos, 500]));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.problemas.map((problema) => problema.indice)).toEqual([900]);
    });

    it('un número repetido se informa en cada repetición y no en la primera aparición', () => {
      const r = validatePageConfig(configuraciones([100, 200, 100, 100, 200]));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.problemas.map((problema) => problema.indice)).toEqual([2, 3, 4]);
    });

    it('un número inválido repetido se informa como inválido en las dos posiciones, no como duplicado', () => {
      const r = validatePageConfig(configuraciones([99, 99, 1000, 1000]));
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.problemas.map((problema) => problema.indice)).toEqual([0, 1, 2, 3]);
      expect(new Set(r.error.problemas.map((problema) => problema.regla)).size).toBe(1);
    });

    it('100.0 y 1e2 son el número 100: repetirlos es un duplicado', () => {
      const r = validatePageConfig(configuraciones([100, 100.0, 1e2]));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.problemas.map((problema) => problema.indice)).toEqual([1, 2]);
    });

    it('los elementos que no son configuraciones se rechazan sin lanzar excepciones', () => {
      const r = validatePageConfig([null, undefined, 5, 'x', [], {}, true] as unknown as PageConfig[]);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.problemas.map((problema) => problema.indice)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    });

    it('una lista rechazada no se modifica: la función no cambia su entrada', () => {
      const lista = congelar(configuraciones([100, 100, 5000]));
      expect(validatePageConfig(lista).ok).toBe(false);
      expect(lista.map((configuracion) => configuracion.numero)).toEqual([100, 100, 5000]);
    });
  });

  describe('integración con loadAll (Requisitos 17.2 y 17.3)', () => {
    it('para páginas con números únicos, validatePageConfig acepta y loadAll carga exactamente esos números, sin tocar el código de navegación', () => {
      fc.assert(
        fc.property(arbConjuntoValido({ conAlertas: 'opcional' }), (conjunto) => {
          const numeros = conjunto.paginas.map((pagina) => pagina.numero);
          expect(validatePageConfig(configuraciones(numeros)).ok).toBe(true);
          const r = loadAll(archivosDe(conjunto));
          expect(r.ok).toBe(true);
          if (r.ok) expect(r.valor.paginas.map((pagina) => pagina.numero)).toEqual([...numeros].sort((a, b) => a - b));
        }),
        { numRuns: 100 },
      );
    });

    it('un número de página repetido se rechaza en las dos capas, y loadAll rechaza todo sin devolver contenido', () => {
      fc.assert(
        fc.property(arbConjuntoValido({ minPaginas: 1, conAlertas: 'opcional' }), fc.nat({ max: 100 }), (conjunto, seleccion) => {
          const repetida = conjunto.paginas[seleccion % conjunto.paginas.length];
          if (repetida === undefined) return;
          const copia = { nombre: `copia-de-${repetida.numero}.json`, texto: JSON.stringify(repetida) };
          const archivos = [...archivosDe(conjunto), copia];

          const r = loadAll(archivos);
          expect(r.ok).toBe(false);
          if (r.ok) return;
          expect(Object.keys(r)).toEqual(['ok', 'error']);
          expect(r.error).toHaveLength(1);
          expect(r.error[0]).toMatchObject({ archivo: copia.nombre, campo: 'numero' });
          expect(r.error[0]?.regla.length).toBeGreaterThan(0);

          const lista = configuraciones([...conjunto.paginas.map((pagina) => pagina.numero), repetida.numero]);
          const v = validatePageConfig(lista);
          expect(v.ok).toBe(false);
          if (!v.ok) expect(v.error.problemas.map((problema) => problema.indice)).toEqual([lista.length - 1]);
        }),
        { numRuns: 100 },
      );
    });
  });
});
