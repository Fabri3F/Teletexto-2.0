import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { estadoFrescura } from './frescura.ts';

// Tarea 5.9. Property 35 (desactualización; Requisitos 7.9, 7.10, 7.11 y 7.13) sobre apps/web/sync/frescura.ts.
//
// ORÁCULO INDEPENDIENTE. La respuesta esperada no sale de `estadoFrescura`. Se calcula con aritmética exacta de `BigInt` sobre los enteros (milisegundos) con que se
// construye cada caso: `ahora - syncedAt > umbral` es "desactualizada" y, en otro caso, "vigente". El texto ISO de `syncedAt` lo escribe esta prueba con `Date.toISOString`
// (y con las formas de uno a tres dígitos de milisegundos, o ninguno, que acepta el formato). Toda fecha es de los años 0000 a 9999.
//
// RANGOS SEGUROS. Ningún valor generado supera 4e15 en módulo, así que toda resta que hace `estadoFrescura` es exacta (el resultado queda por debajo de 2^53, cerca de 9.007e15)
// y el resultado de la implementación coincide con el del oráculo entero. Con diferencias mayores, la resta en coma flotante dejaría de ser exacta: eso no se prueba.
//
// SIN RELOJ. `ahora` es un argumento explícito de una función pura. No se usan temporizadores falsos. La prueba estática de que el módulo no lee el reloj está en frescura.test.ts.
//
// REQUISITOS CONTRA DECISIONES DE LA IMPLEMENTACIÓN. La Property 35 y los Requisitos 7.9 a 7.11 se prueban en el `describe` de la propiedad. Lo que `frescura.ts` decide por su
// cuenta y los requisitos no dicen (un `ahora` o un umbral que no es un número finito, un umbral negativo y un `syncedAt` posterior a `ahora`) va en un `describe` aparte.
//
// LIMITACIONES (qué NO se prueba aquí)
//   - La mitad de la Property 35 que habla del render ("Nunca sincronizada" sin ninguna fecha, el aviso "Información desactualizada" con su icono y la fecha de la última
//     sincronización; Requisitos 7.10, 7.11 y 7.13) es de la interfaz que integra la frescura en las páginas (tarea 8.2), que todavía no existe. Aquí se prueba el resultado
//     "nunca", "vigente" o "desactualizada" que decide qué mostrar.
//   - De qué página viene cada umbral (`umbralHoras` del manifiesto) y la lectura de `syncedAt` de cada página (service worker e IndexedDB, tarea 8.1) no son de este módulo.
//     Aquí se prueban los umbrales de 6 h y de 24 h de los Requisitos como valores que el llamador convierte a milisegundos. Los datos de prueba fijan 6 h para las Páginas
//     101 y 400 y 24 h para la 100 y la 200 (tools/ingest/datos-prueba.test.ts).
//   - El Requisito 7.12 (retirar el aviso al volver a pedir la página, y no mientras se lee) depende de cuándo evalúa la frescura la interfaz (tarea 8.2): este módulo no guarda estado.

const HORA = 3_600_000;
const DIA = 24 * HORA;
const MS_MINIMO = Date.parse('0000-01-01T00:00:00.000Z');
const MS_MAXIMO = Date.parse('9999-12-31T23:59:59.999Z');
const LIMITE_SEGURO = 4e15;
const T2020 = Date.parse('2020-01-01T00:00:00Z');
const T2040 = Date.parse('2040-12-31T23:59:59Z');

type Resultado = 'nunca' | 'vigente' | 'desactualizada';

/** Oráculo: diferencia exacta con enteros grandes. */
const esperado = (sync: number, ahora: number, umbral: number): Resultado => (BigInt(ahora) - BigInt(sync) > BigInt(umbral) ? 'desactualizada' : 'vigente');

const frescura = (syncedAt: unknown, ahora: unknown, umbral: unknown): string => estadoFrescura(syncedAt as string, ahora as number, umbral as number);

const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * Texto de una fecha con `digitos` decimales de segundo como mínimo (0 a 3), pero nunca menos de los que hacen falta para no perder ningún milisegundo:
 * `...:00Z` solo si no hay milisegundos, `...:00.5Z` solo si son múltiplo de 100, y así.
 */
function texto(ms: number, digitos: number): string {
  const fraccion = ((ms % 1000) + 1000) % 1000;
  const necesarios = fraccion === 0 ? 0 : fraccion % 100 === 0 ? 1 : fraccion % 10 === 0 ? 2 : 3;
  const cuantos = Math.max(digitos, necesarios);
  const base = iso(ms).slice(0, 19);
  return cuantos === 0 ? `${base}Z` : `${base}.${String(fraccion).padStart(3, '0').slice(0, cuantos)}Z`;
}

// ------------------------------------------------------------------------------------------------
// Generadores
// ------------------------------------------------------------------------------------------------

/** Instante de la última sincronización: realista, de cualquier año de 0000 a 9999, o un borde del rango. */
const arbSync = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: T2020, max: T2040 }) },
  { weight: 2, arbitrary: fc.integer({ min: MS_MINIMO, max: MS_MAXIMO }) },
  { weight: 1, arbitrary: fc.constantFrom(MS_MINIMO, MS_MAXIMO, 0, -1, 1, 999, 1000) },
);
/** Igual, pero con margen para sumar o restar unos milisegundos sin salir de los años 0000 a 9999. */
const arbSyncInterior = arbSync.map((ms) => Math.min(Math.max(ms, MS_MINIMO + 10), MS_MAXIMO - 10));
const arbDigitos = fc.constantFrom(0, 1, 2, 3);
/** Umbral en ms: 6 h y 24 h pesan más, también 0 y 1 ms, otros cortos y valores muy grandes. */
const arbUmbral = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(6 * HORA, 24 * HORA) },
  { weight: 2, arbitrary: fc.constantFrom(0, 1, 999, 1000, HORA, 7 * DIA) },
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 40 * DIA }) },
  { weight: 1, arbitrary: fc.integer({ min: 0, max: 1e15 }) },
);
/** Cómo se elige `ahora`: pegado al umbral (±2 ms), cerca (hasta tres umbrales a cada lado) o cualquiera dentro del rango seguro. */
const arbGenAhora = fc.record({
  modo: fc.constantFrom('borde', 'cerca', 'absoluto'),
  k: fc.integer({ min: -2, max: 2 }),
  r: fc.double({ min: 0, max: 1, noNaN: true }),
  absoluto: fc.integer({ min: -LIMITE_SEGURO, max: LIMITE_SEGURO }),
});
type GenAhora = typeof arbGenAhora extends fc.Arbitrary<infer T> ? T : never;
function ahoraDe(sync: number, umbral: number, g: GenAhora): number {
  if (g.modo === 'borde') return sync + umbral + g.k;
  if (g.modo === 'cerca') return sync + Math.round((g.r * 2 - 1) * (3 * umbral + 10));
  return g.absoluto;
}
const arbCaso = fc.record({ sync: arbSync, digitos: arbDigitos, umbral: arbUmbral, gen: arbGenAhora }).map((c) => ({ ...c, ahora: ahoraDe(c.sync, c.umbral, c.gen) }));

/** Cada una convierte una fecha válida en un texto que NO es un ISO UTC con `Z`. */
const ROMPER: readonly ((ms: number) => string)[] = [
  (ms) => iso(ms).replace('Z', ''),
  (ms) => iso(ms).replace('Z', '-05:00'),
  (ms) => iso(ms).replace('Z', '+00:00'),
  (ms) => iso(ms).slice(0, 10),
  (ms) => iso(ms).replace('T', ' '),
  (ms) => `${iso(ms)}\n`,
  (ms) => ` ${iso(ms)}`,
  (ms) => iso(ms).replace('Z', '0Z'), // cuatro decimales
  (ms) => iso(ms).replace(/-\d\d-/, '-13-'), // mes 13
  (ms) => iso(ms).replace(/-\d\dT/, '-32T'), // día 32
  (ms) => iso(ms).replace(/T\d\d/, 'T24'), // hora 24
];
const arbNoTexto = fc.constantFrom<unknown>(undefined, null, '', '   ', 'ayer', 'N/A', 0, 1_800_000_000_000, {}, [], true, Number.NaN);
/** Valores de `ahora` y de umbral de toda clase, también inválidos: con un `syncedAt` ilegible no deben importar. */
const arbCualquiera = fc.oneof(
  fc.constantFrom<unknown>(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 0, 1, 1e300, '1', null, undefined),
  fc.integer({ min: -LIMITE_SEGURO, max: LIMITE_SEGURO }),
);

// ------------------------------------------------------------------------------------------------
// Property 35
// ------------------------------------------------------------------------------------------------

describe('Property 35: desactualización (estadoFrescura)', () => {
  // Feature: teletexto-2-0
  // Property 35: Desactualización
  // Validates: Requirements 7.9, 7.10, 7.11, 7.13
  it('Feature: teletexto-2-0, Property 35: Desactualización. Validates: Requirements 7.9, 7.10, 7.11, 7.13', () => {
    expect(MS_MINIMO).toBe(-62_167_219_200_000);
    expect(MS_MAXIMO).toBe(253_402_300_799_999);

    // 1. Con un `syncedAt` legible (cualquier año de 0000 a 9999, con o sin milisegundos), el resultado es "desactualizada" si `ahora - syncedAt` es MAYOR que el umbral y "vigente" en
    //    otro caso, y nunca "nunca". Además, tres bordes literales en cada muestra con ese mismo `syncedAt` y umbral: pasado exactamente el umbral sigue vigente (inclusive), 1 ms
    //    más es desactualizada, 1 ms menos es vigente, y justo al sincronizar (diferencia 0) es vigente.
    fc.assert(
      fc.property(arbCaso, (c) => {
        const t = texto(c.sync, c.digitos);
        const r = frescura(t, c.ahora, c.umbral);
        expect(r, `${t} ahora ${c.ahora} umbral ${c.umbral}`).toBe(esperado(c.sync, c.ahora, c.umbral));
        expect(r, 'una sincronización legible nunca es "nunca"').not.toBe('nunca');
        expect(frescura(t, c.sync + c.umbral - 1, c.umbral), 'umbral - 1 ms').toBe('vigente');
        expect(frescura(t, c.sync + c.umbral, c.umbral), 'exactamente el umbral').toBe('vigente');
        expect(frescura(t, c.sync + c.umbral + 1, c.umbral), 'umbral + 1 ms').toBe('desactualizada');
        expect(frescura(t, c.sync, c.umbral), 'justo al sincronizar').toBe('vigente');
      }),
      { numRuns: 100 },
    );

    // 2. "nunca": sin `syncedAt` (ausente, nulo, vacío, solo espacios o que no es un texto) y con un texto que NO es una fecha UTC ISO con `Z` (sin `Z`, con desfase, solo la fecha, con
    //    espacio en vez de `T`, con espacios o saltos de línea, con cuatro decimales, mes 13, día 32 u hora 24), el resultado es "nunca" para cualquier `ahora` y umbral, también inválidos.
    //    Nunca se estima una fecha.
    fc.assert(
      fc.property(arbSync, fc.nat(ROMPER.length - 1), arbNoTexto, arbCualquiera, arbCualquiera, (sync, rotura, noTexto, ahora, umbral) => {
        const roto = (ROMPER[rotura] as (ms: number) => string)(sync);
        expect(frescura(roto, ahora, umbral), `texto roto ${JSON.stringify(roto)}`).toBe('nunca');
        expect(frescura(noTexto, ahora, umbral), `valor ${String(noTexto)}`).toBe('nunca');
      }),
      { numRuns: 100 },
    );

    // 3a. Monotonía respecto de `ahora`: con `syncedAt` y umbral fijos, en una lista de instantes de menor a mayor el resultado nunca vuelve de "desactualizada" a "vigente". Dicho como
    //     la propiedad: si no está desactualizada en un instante, tampoco lo está en ninguno anterior.
    fc.assert(
      fc.property(arbSync, arbDigitos, arbUmbral, fc.array(arbGenAhora, { minLength: 2, maxLength: 12 }), (sync, digitos, umbral, gens) => {
        const t = texto(sync, digitos);
        const ahoras = gens.map((g) => ahoraDe(sync, umbral, g)).sort((a, b) => a - b);
        const resultados = ahoras.map((ahora) => frescura(t, ahora, umbral));
        resultados.forEach((r, i) => expect(r, `ahora ${ahoras[i]}`).toBe(esperado(sync, ahoras[i] as number, umbral)));
        for (let i = 0; i < ahoras.length; i++) {
          for (let j = i + 1; j < ahoras.length; j++) {
            if (resultados[j] !== 'desactualizada') expect(resultados[i], `no está desactualizada en ${ahoras[j]}, tampoco en ${ahoras[i]}`).not.toBe('desactualizada');
            if (resultados[i] === 'desactualizada') expect(resultados[j], `desactualizada en ${ahoras[i]}, sigue en ${ahoras[j]}`).toBe('desactualizada');
          }
        }
      }),
      { numRuns: 100 },
    );

    // 3b. Monotonía respecto del umbral: con `syncedAt` y `ahora` fijos, un umbral mayor nunca empeora el resultado. Con diferencia `d`, es "desactualizada" exactamente con los umbrales
    //     menores que `d`, y "vigente" con `d` y con los mayores.
    fc.assert(
      fc.property(arbSync, arbDigitos, fc.integer({ min: 0, max: 50 * DIA }), fc.array(arbUmbral, { maxLength: 8 }), (sync, digitos, diferencia, otros) => {
        const t = texto(sync, digitos);
        const ahora = sync + diferencia;
        const umbrales = [diferencia - 2, diferencia - 1, diferencia, diferencia + 1, diferencia + 2, ...otros].filter((u) => u >= 0).sort((a, b) => a - b);
        const resultados = umbrales.map((u) => frescura(t, ahora, u));
        umbrales.forEach((u, i) => {
          expect(resultados[i], `umbral ${u} con diferencia ${diferencia}`).toBe(u < diferencia ? 'desactualizada' : 'vigente');
          if (i > 0 && resultados[i] === 'desactualizada') expect(resultados[i - 1], `umbral ${u}`).toBe('desactualizada');
        });
      }),
      { numRuns: 100 },
    );

    // 3c. Monotonía respecto de `syncedAt`: con `ahora` y umbral fijos, una sincronización más reciente nunca empeora el resultado. Con `ahora = base + umbral`, las sincronizaciones
    //     anteriores a `base` (1, 2 y 3 ms antes) son "desactualizada" y `base` o posteriores son "vigente". Y en una lista de instantes cualquiera, de más antiguo a más reciente, el
    //     resultado nunca vuelve de "vigente" a "desactualizada".
    fc.assert(
      fc.property(arbSyncInterior, arbDigitos, arbUmbral, fc.array(arbSync, { maxLength: 8 }), fc.array(arbGenAhora, { minLength: 1, maxLength: 1 }), (base, digitos, umbral, otros, gens) => {
        const ahoraBorde = base + umbral;
        for (const j of [-3, -2, -1, 0, 1, 2, 3]) {
          expect(frescura(texto(base + j, digitos), ahoraBorde, umbral), `sincronización ${j >= 0 ? '+' : ''}${j} ms respecto de la base`).toBe(j < 0 ? 'desactualizada' : 'vigente');
        }
        const ahora = ahoraDe(base, umbral, gens[0] as GenAhora);
        const syncs = [...otros, base].sort((a, b) => a - b);
        const resultados = syncs.map((s) => frescura(texto(s, digitos), ahora, umbral));
        syncs.forEach((s, i) => {
          expect(resultados[i], `sincronización ${s}`).toBe(esperado(s, ahora, umbral));
          if (i > 0 && resultados[i - 1] === 'vigente') expect(resultados[i], `sincronización ${s}`).toBe('vigente');
        });
      }),
      { numRuns: 100 },
    );

    // 4. Invariancia por desplazamiento temporal: el resultado depende solo de `ahora - syncedAt` y del umbral. Si se mueven los dos instantes la misma cantidad (sin salir de los años 0000 a
    //    9999), el resultado es el mismo.
    fc.assert(
      fc.property(arbCaso, fc.double({ min: 0, max: 1, noNaN: true }), arbDigitos, (c, r, otrosDigitos) => {
        const desplazamiento = Math.round(MS_MINIMO - c.sync + r * (MS_MAXIMO - MS_MINIMO));
        const nuevoSync = c.sync + desplazamiento;
        expect(nuevoSync >= MS_MINIMO && nuevoSync <= MS_MAXIMO, 'el desplazamiento queda dentro del rango').toBe(true);
        const original = frescura(texto(c.sync, c.digitos), c.ahora, c.umbral);
        const movido = frescura(texto(nuevoSync, otrosDigitos), c.ahora + desplazamiento, c.umbral);
        expect(movido, `desplazado ${desplazamiento} ms`).toBe(original);
      }),
      { numRuns: 100 },
    );

    // 5. Los umbrales de los Requisitos: 6 h para las Páginas 101 y 400 y 24 h para la 100 y la 200 (7.9), medidos desde la última sincronización exitosa. Con el tiempo transcurrido `d`
    //    (en bordes y cualquiera), hasta 6 h todas están vigentes (6 h exacta incluida); pasadas 6 h y hasta 24 h, la 101 y la 400 están desactualizadas y la 100 y la 200 siguen
    //    vigentes (24 h exacta incluida); pasadas 24 h, las cuatro están desactualizadas.
    const PAGINAS = [
      { numero: 100, horas: 24 },
      { numero: 101, horas: 6 },
      { numero: 200, horas: 24 },
      { numero: 400, horas: 6 },
    ];
    expect(6 * HORA).toBe(21_600_000);
    expect(24 * HORA).toBe(86_400_000);
    fc.assert(
      fc.property(
        arbSyncInterior,
        arbDigitos,
        fc.oneof(
          fc.constantFrom(0, 1, 6 * HORA - 1, 6 * HORA, 6 * HORA + 1, 24 * HORA - 1, 24 * HORA, 24 * HORA + 1),
          fc.integer({ min: 0, max: 60 * HORA }),
        ),
        (sync, digitos, transcurrido) => {
          const t = texto(sync, digitos);
          for (const { numero, horas } of PAGINAS) {
            const resultado = frescura(t, sync + transcurrido, horas * HORA);
            const desactualizada = transcurrido > 24 * HORA || (transcurrido > 6 * HORA && horas === 6);
            expect(resultado, `Página ${numero} (${horas} h) con ${transcurrido} ms`).toBe(desactualizada ? 'desactualizada' : 'vigente');
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('Property 35: decisiones de la implementación (NO son los Requisitos 7.9 a 7.13)', () => {
  // Lo que sigue lo decide `frescura.ts` y los requisitos no lo dicen. Se prueba para que un cambio sea consciente; si el equipo decide otra cosa, se ajusta aquí.

  it('con un `ahora` o un umbral que no es un número finito, o con un umbral negativo, y una fecha legible, no se puede garantizar que esté al día: es "desactualizada"', () => {
    fc.assert(
      fc.property(
        arbSync,
        arbDigitos,
        arbUmbral,
        fc.constantFrom<unknown>(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '1', null, undefined, {}, true),
        fc.integer({ min: 1, max: 1e15 }),
        (sync, digitos, umbral, invalido, negativo) => {
          const t = texto(sync, digitos);
          expect(frescura(t, invalido, umbral), `ahora ${String(invalido)}`).toBe('desactualizada');
          expect(frescura(t, sync + 1, invalido), `umbral ${String(invalido)}`).toBe('desactualizada');
          expect(frescura(t, sync, -negativo), `umbral -${negativo}`).toBe('desactualizada');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('una sincronización posterior a `ahora` (reloj atrasado) da una diferencia negativa y es "vigente"', () => {
    fc.assert(
      fc.property(arbSyncInterior, arbDigitos, arbUmbral, fc.integer({ min: 1, max: 40 * DIA }), (sync, digitos, umbral, adelanto) => {
        expect(frescura(texto(sync, digitos), sync - adelanto, umbral), `${adelanto} ms en el futuro`).toBe('vigente');
      }),
      { numRuns: 100 },
    );
  });
});
