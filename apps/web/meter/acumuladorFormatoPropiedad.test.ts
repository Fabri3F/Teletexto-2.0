import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { acumular, estadoInicialDatos, formatMB, type EstadoDatos, type MuestraBytes } from './datos.ts';

// Tarea 5.12. Property 37 (acumulador y formato del Indicador_de_Datos; Requisitos 8.2, 8.3, 8.8, 8.10, 8.11 y 8.15) sobre apps/web/meter/datos.ts.
//
// ORÁCULOS INDEPENDIENTES. Ninguna respuesta esperada sale de `acumular` ni de `formatMB`.
//   - `formatMB`: (1) CARACTERIZACIÓN POR INTERVALOS. Se lee de la cadena el número entero de centésimas `c` (parte entera por 100 más los dos decimales) y se comprueba, con BigInt,
//     que `c * 10 000 - 5 000 <= bytes < c * 10 000 + 5 000`: `c` es el múltiplo de 0.01 MB más cercano y el punto medio pertenece al intervalo de arriba. No usa el algoritmo de resto de
//     la implementación. (2) FÓRMULA DEL DISEÑO con BigInt: `floor((bytes * 100 + 500 000) / 1 000 000)`.
//   - `acumular`: la suma exacta, en BigInt, de los valores válidos. Cada muestra se CONSTRUYE sabiendo qué campos son bytes medidos (enteros positivos) y cuáles no.
//
// LA MEDICIÓN REAL NO ESTÁ AQUÍ. Este módulo recibe muestras ya leídas. Que el navegador mida de verdad, que una respuesta de caché (`transferSize` 0) no cuente y que una solicitud falle o
// se cancele es del adaptador y del service worker (tarea 8.5): para este módulo, "transferSize 0" es una muestra con `descargados: 0`, y una solicitud fallida o cancelada es una muestra con los
// bytes que alcanzó a medir (o ninguno).
//
// REQUISITOS CONTRA DECISIONES DE LA IMPLEMENTACIÓN. El `describe` de la propiedad prueba lo que dicen la Property 37 y los Requisitos 8.2, 8.3, 8.8, 8.11 y 8.15: solo suman los bytes medidos (sin valor,
// 0, negativos y no finitos no suman), el total nunca disminuye y es la suma de las muestras válidas, los fallos y cancelaciones lo conservan, empieza en 0, y `formatMB` da `X.XX MB`. Lo que
// `datos.ts` decide por su cuenta y los requisitos no dicen (decimales, valores que no son números y valores por encima del máximo entero seguro no suman, el desbordamiento, la misma referencia
// si nada cambia, estados congelados, la propiedad `enviados` solo después de medirse, muestras que no son objetos y la entrada inválida de `formatMB`) va en un `describe` aparte que lo dice.
//
// LIMITACIONES (qué NO se prueba aquí)
//   - Requisito 8.10 (actualizar el valor mostrado en 5 s como máximo y no más de una vez por segundo): es del refresco de la interfaz (tarea 8.6). `datos.ts` no tiene ninguna función de
//     limitación en el tiempo ni lee el reloj. Que el módulo no usa reloj ni temporizadores lo comprueba datos.test.ts.
//   - Requisitos 8.2 y 8.15 sobre solicitudes reales (Resource Timing, `workerStart === 0`, mensajes del service worker, `finally` ante fallos y cancelaciones) son de la tarea 8.5.
//   - Que el contador empiece en 0.00 MB al iniciar una sesión real (8.11) depende de la interfaz. Aquí se prueba el estado inicial del módulo.
//   - La detección de lo que el navegador puede medir y el texto del indicador (Requisitos 8.4 a 8.9) son de la Property 38 (textoIndicadorPropiedad.test.ts).

const MAX = Number.MAX_SAFE_INTEGER;

// ------------------------------------------------------------------------------------------------
// Oráculos de formatMB
// ------------------------------------------------------------------------------------------------

/** Número entero de centésimas de MB que dice una cadena `X.XX MB`. Falla si la cadena no tiene ese formato. */
function centesimasDe(texto: string): bigint {
  const m = /^(\d+)\.(\d{2}) MB$/.exec(texto);
  if (m === null) throw new Error(`formato inesperado: ${JSON.stringify(texto)}`);
  return BigInt(m[1] as string) * 100n + BigInt(m[2] as string);
}

/** Oráculo 1: `c` es el múltiplo de 0.01 MB más cercano a `bytes`, con el punto medio hacia arriba. */
const estaEnSuIntervalo = (bytes: number, c: bigint): boolean => c * 10_000n - 5_000n <= BigInt(bytes) && BigInt(bytes) < c * 10_000n + 5_000n;

/** Oráculo 2: la fórmula del diseño. */
const formulaDelDiseno = (bytes: number): bigint => (BigInt(bytes) * 100n + 500_000n) / 1_000_000n;

// ------------------------------------------------------------------------------------------------
// Generadores
// ------------------------------------------------------------------------------------------------

/** Distancias al punto medio de una centésima (10 000 bytes) que importan al redondear. */
const ALREDEDOR_DEL_MEDIO = [-5_001, -5_000, -4_999, -1, 0, 1, 4_999, 5_000, 5_001];
/** Bytes: los primeros miles, alrededor de los puntos medios de cualquier centésima, escala de MB y GB, y los últimos enteros seguros. */
const arbBytes = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 20_000 }) },
  {
    weight: 4,
    arbitrary: fc.tuple(fc.integer({ min: 0, max: 900_719_925_474 }), fc.constantFrom(...ALREDEDOR_DEL_MEDIO)).map(([c, desplazamiento]) => Math.min(MAX, Math.max(0, c * 10_000 + desplazamiento))),
  },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: 5_000_000_000 }) },
  { weight: 2, arbitrary: fc.integer({ min: MAX - 10_000_000, max: MAX }) },
  { weight: 1, arbitrary: fc.constantFrom(0, 1, 4_999, 5_000, 5_001, 9_999, 10_000, 999_999, 1_000_000, MAX, MAX - 1, MAX - 4_999, MAX - 5_000) },
);

/** Un campo de una muestra: bytes medidos, o algo que no suma. `omitir` quita la propiedad (muestra sin valor). */
type Campo = { readonly valido: true; readonly n: number } | { readonly valido: false; readonly valor: unknown; readonly omitir: boolean };
/** Valores que no son bytes medidos según la Property 37: sin valor, 0, negativos y no finitos. */
const NO_SUMAN: readonly unknown[] = [undefined, null, 0, -1, -1_000_000_000, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
const arbCampo: fc.Arbitrary<Campo> = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 1, max: 1_000_000_000 }).map((n): Campo => ({ valido: true, n })) },
  { weight: 1, arbitrary: fc.integer({ min: 1, max: 1_000_000_000_000 }).map((n): Campo => ({ valido: true, n })) },
  { weight: 4, arbitrary: fc.tuple(fc.constantFrom(...NO_SUMAN), fc.boolean()).map(([valor, omitir]): Campo => ({ valido: false, valor, omitir })) },
);
const arbMuestra = fc.record({ d: arbCampo, e: arbCampo });
type Muestra = typeof arbMuestra extends fc.Arbitrary<infer T> ? T : never;

function construirMuestra(m: Muestra): MuestraBytes {
  const resultado: Record<string, unknown> = {};
  if (m.d.valido) resultado['descargados'] = m.d.n;
  else if (!m.d.omitir) resultado['descargados'] = m.d.valor;
  if (m.e.valido) resultado['enviados'] = m.e.n;
  else if (!m.e.omitir) resultado['enviados'] = m.e.valor;
  return resultado as MuestraBytes;
}

const tieneValido = (m: Muestra): boolean => m.d.valido || m.e.valido;

/** Suma exacta, en BigInt, de los campos válidos. */
function sumaEsperada(muestras: readonly Muestra[]): { d: bigint; e: bigint } {
  let d = 0n;
  let e = 0n;
  for (const m of muestras) {
    if (m.d.valido) d += BigInt(m.d.n);
    if (m.e.valido) e += BigInt(m.e.n);
  }
  return { d, e };
}

/** Aplica las muestras en orden y devuelve el estado final. */
const plegar = (muestras: readonly Muestra[], inicial: EstadoDatos = estadoInicialDatos): EstadoDatos => muestras.reduce<EstadoDatos>((estado, m) => acumular(estado, construirMuestra(m)), inicial);
const enviadosDe = (estado: EstadoDatos): number => estado.enviados ?? 0;

/** Mezcla determinista: la misma semilla da el mismo orden. */
function barajar<T>(lista: readonly T[], semilla: number): T[] {
  const resultado = [...lista];
  let s = semilla >>> 0 || 1;
  for (let i = resultado.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    [resultado[i], resultado[j]] = [resultado[j] as T, resultado[i] as T];
  }
  return resultado;
}

// ------------------------------------------------------------------------------------------------
// Property 37
// ------------------------------------------------------------------------------------------------

describe('Property 37: acumulador y formato del Indicador_de_Datos (acumular, formatMB)', () => {
  // Feature: teletexto-2-0
  // Property 37: Acumulador y formato del Indicador_de_Datos
  // Validates: Requirements 8.2, 8.3, 8.8, 8.10, 8.11, 8.15
  it('Feature: teletexto-2-0, Property 37: Acumulador y formato del Indicador_de_Datos. Validates: Requirements 8.2, 8.3, 8.8, 8.10, 8.11, 8.15', () => {
    // 1. Formato (8.3). Para todo entero de bytes no negativo, `formatMB` da `X.XX MB` (dos decimales exactos), y su valor es el múltiplo de 0.01 MB más cercano a `bytes / 1 000 000`, con el
    //    punto medio hacia arriba: se comprueba por intervalos con BigInt y con la fórmula del diseño. Con 0 bytes da "0.00 MB". Incluye bytes alrededor de cada punto medio y hasta el máximo entero seguro.
    expect(formatMB(0)).toBe('0.00 MB');
    fc.assert(
      fc.property(arbBytes, (bytes) => {
        const texto = formatMB(bytes);
        expect(texto, `${bytes} bytes: formato`).toMatch(/^\d+\.\d{2} MB$/);
        const c = centesimasDe(texto);
        expect(estaEnSuIntervalo(bytes, c), `${bytes} bytes, ${texto}: el múltiplo de 0.01 MB más cercano, punto medio hacia arriba`).toBe(true);
        expect(c, `${bytes} bytes, ${texto}: fórmula del diseño`).toBe(formulaDelDiseno(bytes));
      }),
      { numRuns: 100 },
    );

    // 1b. Límites de redondeo en cada muestra: para una centésima `k`, `k * 10 000 + 4 999` baja y `k * 10 000 + 5 000` sube; `k * 10 000` es exactamente `k` centésimas. Con valores literales
    //     (sin ninguna fórmula): 4 999 bytes dan 0.00 MB, 5 000 dan 0.01 MB, 14 999 dan 0.01 MB, 15 000 dan 0.02 MB, y 1 MB exacto da 1.00 MB.
    expect([4_999, 5_000, 14_999, 15_000, 999_999, 1_000_000].map(formatMB)).toEqual(['0.00 MB', '0.01 MB', '0.01 MB', '0.02 MB', '1.00 MB', '1.00 MB']);
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 900_719_925_000 }), (k) => {
        expect(centesimasDe(formatMB(k * 10_000)), `${k} centésimas exactas`).toBe(BigInt(k));
        expect(centesimasDe(formatMB(k * 10_000 + 4_999)), `${k} centésimas + 4 999 bytes baja`).toBe(BigInt(k));
        expect(centesimasDe(formatMB(k * 10_000 + 5_000)), `${k} centésimas + 5 000 bytes sube`).toBe(BigInt(k) + 1n);
        if (k > 0) expect(centesimasDe(formatMB(k * 10_000 - 5_000)), `${k} centésimas - 5 000 bytes (punto medio de abajo) vuelve a ${k}`).toBe(BigInt(k));
        if (k > 0) expect(centesimasDe(formatMB(k * 10_000 - 5_001)), `${k} centésimas - 5 001 bytes baja`).toBe(BigInt(k) - 1n);
      }),
      { numRuns: 100 },
    );

    // 1c. Monotonía (8.3): con más bytes, el valor mostrado nunca es menor, y entre dos enteros consecutivos sube como máximo una centésima.
    fc.assert(
      fc.property(arbBytes, arbBytes, (a, b) => {
        const [menor, mayor] = a <= b ? [a, b] : [b, a];
        expect(centesimasDe(formatMB(menor)) <= centesimasDe(formatMB(mayor)), `${menor} <= ${mayor}`).toBe(true);
        if (menor < MAX) {
          const paso = centesimasDe(formatMB(menor + 1)) - centesimasDe(formatMB(menor));
          expect(paso === 0n || paso === 1n, `${menor} y ${menor + 1}: diferencia ${paso}`).toBe(true);
        }
      }),
      { numRuns: 100 },
    );

    // 2. Estado inicial (8.11): 0 bytes descargados, nada enviado medido, y se muestra como "0.00 MB".
    expect(estadoInicialDatos.descargados).toBe(0);
    expect(enviadosDe(estadoInicialDatos)).toBe(0);
    expect(formatMB(estadoInicialDatos.descargados)).toBe('0.00 MB');

    // 3. Suma, monotonía e independencia (8.2, 8.8). Para toda secuencia de 0 a 100 muestras con campos válidos y campos sin valor, con 0, negativos o no finitos: después de cada muestra los
    //    bytes descargados y los enviados son la suma exacta (BigInt) de los valores medidos hasta ese momento, ninguno disminuye, y un campo no afecta al otro. Lo que no es un byte medido no suma nada.
    fc.assert(
      fc.property(fc.array(arbMuestra, { maxLength: 100 }), (muestras) => {
        let estado: EstadoDatos = estadoInicialDatos;
        let d = 0n;
        let e = 0n;
        muestras.forEach((m, i) => {
          const antes = estado;
          estado = acumular(estado, construirMuestra(m));
          if (m.d.valido) d += BigInt(m.d.n);
          if (m.e.valido) e += BigInt(m.e.n);
          expect(BigInt(estado.descargados), `muestra ${i + 1}: descargados`).toBe(d);
          expect(BigInt(enviadosDe(estado)), `muestra ${i + 1}: enviados`).toBe(e);
          expect(estado.descargados, `muestra ${i + 1}: descargados no disminuye`).toBeGreaterThanOrEqual(antes.descargados);
          expect(enviadosDe(estado), `muestra ${i + 1}: enviados no disminuye`).toBeGreaterThanOrEqual(enviadosDe(antes));
          if (!m.d.valido) expect(estado.descargados, `muestra ${i + 1}: un descargados que no se midió no suma`).toBe(antes.descargados);
          if (!m.e.valido) expect(enviadosDe(estado), `muestra ${i + 1}: un enviados que no se midió no suma`).toBe(enviadosDe(antes));
        });
        // Solo descargados o solo enviados: el otro total no se mueve.
        const soloDescargados = plegar(muestras.map((m): Muestra => ({ d: m.d, e: { valido: false, valor: undefined, omitir: true } })));
        const soloEnviados = plegar(muestras.map((m): Muestra => ({ d: { valido: false, valor: undefined, omitir: true }, e: m.e })));
        expect(BigInt(soloDescargados.descargados), 'solo descargados: total').toBe(sumaEsperada(muestras).d);
        expect(enviadosDe(soloDescargados), 'solo descargados: enviados sin cambio').toBe(0);
        expect(soloEnviados.descargados, 'solo enviados: descargados sin cambio').toBe(0);
        expect(BigInt(enviadosDe(soloEnviados)), 'solo enviados: total').toBe(sumaEsperada(muestras).e);
      }),
      { numRuns: 100 },
    );

    // 4. El total depende de qué muestras llegaron, no del orden ni de las que no suman: la misma lista en otro orden da los mismos totales, y quitar las muestras sin ningún valor medido
    //    (que no suman nada) tampoco los cambia. Una secuencia solo de muestras que no suman deja el estado inicial.
    fc.assert(
      fc.property(fc.array(arbMuestra, { maxLength: 100 }), fc.nat(), (muestras, semilla) => {
        const base = plegar(muestras);
        const mezcladas = plegar(barajar(muestras, semilla));
        expect([mezcladas.descargados, enviadosDe(mezcladas)], 'otro orden').toEqual([base.descargados, enviadosDe(base)]);
        const soloUtiles = plegar(muestras.filter(tieneValido));
        expect([soloUtiles.descargados, enviadosDe(soloUtiles)], 'sin las muestras que no suman').toEqual([base.descargados, enviadosDe(base)]);
        const inutiles = plegar(muestras.filter((m) => !tieneValido(m)));
        expect([inutiles.descargados, enviadosDe(inutiles)], 'solo muestras que no suman').toEqual([0, 0]);
        expect(formatMB(inutiles.descargados), 'sigue en 0.00 MB').toBe('0.00 MB');
      }),
      { numRuns: 100 },
    );

    // 5. Fallos y cancelaciones (8.15). Una solicitud que falla o se cancela aporta solo los bytes que el navegador alcanzó a medir (o ninguno) y conserva el total acumulado: con un total previo `T`,
    //    una solicitud sin bytes medidos deja `T`, una con `p` bytes parciales da `T + p`, y las solicitudes siguientes siguen sumando sobre ese total. Nunca baja el total.
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000_000 }), fc.integer({ min: 1, max: 1_000_000_000 }), fc.integer({ min: 1, max: 1_000_000_000 }), fc.constantFrom(...NO_SUMAN), (previo, parcial, siguiente, sinMedida) => {
        const antes = acumular(estadoInicialDatos, { descargados: previo });
        const tras0 = acumular(antes, { descargados: sinMedida as number });
        expect(tras0.descargados, 'fallo sin bytes medidos').toBe(previo);
        const tras1 = acumular(tras0, { descargados: parcial });
        expect(tras1.descargados, 'cancelación con bytes parciales').toBe(previo + parcial);
        const tras2 = acumular(tras1, {});
        expect(tras2.descargados, 'fallo con la muestra vacía').toBe(previo + parcial);
        const tras3 = acumular(tras2, { descargados: siguiente });
        expect(tras3.descargados, 'una solicitud posterior suma sobre el total conservado').toBe(previo + parcial + siguiente);
        expect(formatMB(tras3.descargados), 'se sigue mostrando sin error').toMatch(/^\d+\.\d{2} MB$/);
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 37: decisiones de la implementación (NO son los Requisitos 8.2, 8.3, 8.8, 8.11 ni 8.15)', () => {
  // Lo que sigue lo decide `datos.ts` y los requisitos no lo dicen. Se prueba para que un cambio sea consciente; si el equipo decide otra cosa, se ajusta aquí.

  it('un valor que no es un entero seguro positivo (decimal, texto, booleano, objeto, arreglo o por encima del máximo entero seguro) no suma, y deja el estado como estaba', () => {
    const IGNORADOS: readonly unknown[] = [0.5, 1.5, 10.5, 1e-9, '100', '', true, false, {}, [], [5], () => 1, MAX + 1, 2 ** 53, 1e300, Number.MAX_VALUE];
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000_000_000 }), fc.option(fc.integer({ min: 1, max: 1_000_000_000_000 }), { nil: undefined }), fc.constantFrom(...IGNORADOS), (descargados, enviados, ignorado) => {
        const base: EstadoDatos = Object.freeze(enviados === undefined ? { descargados } : { descargados, enviados });
        expect(acumular(base, { descargados: ignorado as number }), 'descargados').toBe(base);
        expect(acumular(base, { enviados: ignorado as number }), 'enviados').toBe(base);
        const mezcla = acumular(base, { descargados: 7, enviados: ignorado as number });
        expect([mezcla.descargados, mezcla.enviados], 'un campo válido y otro ignorado').toEqual([descargados + 7, enviados]);
      }),
      { numRuns: 100 },
    );
  });

  it('una suma que pasaría del máximo entero seguro se ignora (solo esa parte): el total nunca lo supera y nunca disminuye', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000 }), fc.integer({ min: 0, max: 1_000_000 }), fc.array(fc.integer({ min: 1, max: 700_000 }), { minLength: 1, maxLength: 12 }), (huecoD, huecoE, aportes) => {
        // El límite exacto, en cada muestra: una suma que llega justo al máximo entero seguro se acepta y una que lo pasa por 1 se ignora, en los dos campos.
        const hueco = Math.max(huecoD, 1);
        const casiLleno: EstadoDatos = Object.freeze({ descargados: MAX - hueco, enviados: MAX - hueco });
        expect(acumular(casiLleno, { descargados: hueco, enviados: hueco }), 'llega justo al máximo').toEqual({ descargados: MAX, enviados: MAX });
        expect(acumular(casiLleno, { descargados: hueco + 1, enviados: hueco + 1 }), 'pasa por 1 y se ignora').toBe(casiLleno);
        expect(acumular(casiLleno, { descargados: hueco, enviados: hueco + 1 }), 'cada campo por su lado').toEqual({ descargados: MAX, enviados: MAX - hueco });

        let estado: EstadoDatos = Object.freeze({ descargados: MAX - huecoD, enviados: MAX - huecoE });
        let d = BigInt(MAX - huecoD);
        let e = BigInt(MAX - huecoE);
        for (const n of aportes) {
          const antes = estado;
          estado = acumular(estado, { descargados: n, enviados: n });
          if (d + BigInt(n) <= BigInt(MAX)) d += BigInt(n);
          if (e + BigInt(n) <= BigInt(MAX)) e += BigInt(n);
          expect(BigInt(estado.descargados), `descargados con ${n}`).toBe(d);
          expect(BigInt(enviadosDe(estado)), `enviados con ${n}`).toBe(e);
          expect(estado.descargados, 'no supera el máximo').toBeLessThanOrEqual(MAX);
          expect(estado.descargados, 'no disminuye').toBeGreaterThanOrEqual(antes.descargados);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('devuelve el MISMO estado si nada cambia y un estado nuevo y congelado si cambia, sin modificar el recibido', () => {
    fc.assert(
      fc.property(fc.array(arbMuestra, { maxLength: 60 }), (muestras) => {
        let estado: EstadoDatos = estadoInicialDatos;
        muestras.forEach((m, i) => {
          const copia = JSON.stringify(estado);
          const siguiente = acumular(estado, construirMuestra(m));
          const igual = siguiente.descargados === estado.descargados && siguiente.enviados === estado.enviados;
          expect(siguiente === estado, `muestra ${i + 1}: misma referencia si y solo si no hay cambio`).toBe(igual);
          if (siguiente !== estado) expect(Object.isFrozen(siguiente), `muestra ${i + 1}: estado nuevo congelado`).toBe(true);
          expect(JSON.stringify(estado), `muestra ${i + 1}: el estado recibido no cambia`).toBe(copia);
          estado = siguiente;
        });
      }),
      { numRuns: 100 },
    );
  });

  it('la propiedad `enviados` solo existe después de medir bytes enviados por primera vez, y se conserva', () => {
    fc.assert(
      fc.property(fc.array(arbMuestra, { maxLength: 60 }), (muestras) => {
        let estado: EstadoDatos = estadoInicialDatos;
        let medido = false;
        muestras.forEach((m, i) => {
          estado = acumular(estado, construirMuestra(m));
          if (m.e.valido) medido = true;
          expect('enviados' in estado, `muestra ${i + 1}`).toBe(medido);
        });
      }),
      { numRuns: 100 },
    );
  });

  it('una muestra que no es un objeto (nula, número, texto, indefinida) no cambia el estado', () => {
    fc.assert(
      fc.property(fc.array(arbMuestra, { maxLength: 20 }), fc.constantFrom<unknown>(null, undefined, 5, 'x', true), (muestras, rara) => {
        const base = plegar(muestras);
        expect(acumular(base, rara as MuestraBytes)).toBe(base);
      }),
      { numRuns: 100 },
    );
  });

  it('con una entrada que no es un entero seguro no negativo, `formatMB` devuelve "No disponible" y nunca un número', () => {
    const INVALIDOS: readonly unknown[] = [-1, -5_000, 1.5, 0.1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, MAX + 1, 2 ** 53, 1e300, '100', '', null, undefined, true, {}, []];
    fc.assert(
      fc.property(fc.oneof(fc.constantFrom(...INVALIDOS), fc.integer({ min: -1_000_000_000, max: -1 }), fc.double({ min: 0.001, max: 1e9, noNaN: true }).filter((x) => !Number.isInteger(x))), (invalido) => {
        const texto = formatMB(invalido as number);
        expect(texto).toBe('No disponible');
        expect(texto).not.toMatch(/\d/);
      }),
      { numRuns: 100 },
    );
  });
});
