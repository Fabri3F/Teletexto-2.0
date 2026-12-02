import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { textoIndicador, type CapacidadesMedicion, type EstadoDatos } from './datos.ts';

// Tarea 5.13. Property 38 (texto del indicador según lo medible; Requisitos 8.1, 8.4, 8.5, 8.6, 8.7 y 8.9) sobre apps/web/meter/datos.ts.
//
// ORÁCULOS INDEPENDIENTES.
//   - Los textos esperados están escritos aquí como literales, tomados de los requisitos y del diseño. No se importa ninguna constante de `datos.ts`.
//   - Los MB se calculan con un modelo propio en BigInt (`mb`), sin llamar a `formatMB`.
//   - Los estados del acumulador se CONSTRUYEN directamente (con `descargados` y `enviados` enteros no negativos). No se pasa por `acumular`: esta propiedad no depende de la Property 37.
//   - La comprobación es estructural, línea por línea: qué líneas debe haber según lo que el navegador puede medir, y qué valores no pueden aparecer nunca.
//
// REQUISITOS CONTRA DECISIONES DE LA IMPLEMENTACIÓN. El `describe` de la propiedad prueba lo que dicen la Property 38 y los Requisitos 8.1, 8.4 a 8.7 y 8.9, con comprobaciones de contenido
// (qué líneas existen y qué no puede aparecer), no con la lista exacta de líneas. Lo que `datos.ts` decide por su cuenta y los requisitos no dicen va en un `describe` aparte que lo dice:
// el texto exacto del aviso de "solo lo medible", el aviso del margen de error (viene del diseño, no de los requisitos), el orden de las líneas, qué se muestra cuando solo los envíos son medibles,
// que una capacidad que no es exactamente `true` no es medible, que unos envíos medibles sin bytes acumulados se muestran como 0.00 MB, y que un estado inválido nunca produce un número.
//
// LIMITACIONES (qué NO se prueba aquí)
//   - Cómo se sabe lo que el navegador puede medir (la detección de capacidades) es de la tarea 8.5: este módulo recibe las capacidades ya decididas. El diseño dice que en el MVP los envíos no son
//     medibles. La propiedad cubre de todos modos las cuatro combinaciones.
//   - Mostrar el indicador en el pie de todas las Páginas, el texto expuesto a lectores de pantalla, sin regiones `aria-live`, el contraste y los 2 KB (Requisitos 8.1 en pantalla, 8.13 y 8.14) son de la
//     tarea 8.6 y de la verificación de tamaños en CI.
//   - El Requisito 8.10 (frecuencia de actualización) es de la tarea 8.6 y no se prueba aquí.
//   - Los valores del acumulador y el formato de MB (Requisitos 8.2, 8.3, 8.11 y 8.15) son de la Property 37 (acumuladorFormatoPropiedad.test.ts).

const TITULO = 'Datos usados por esta aplicación en esta sesión';
const ALCANCE = 'No incluye otras aplicaciones ni el consumo total de Internet del dispositivo';
const NO_DISPONIBLE = 'No disponible';
const SOLO_LO_MEDIBLE = 'Solo se muestra lo que el navegador puede medir';
const MARGEN_DE_ERROR = 'Medido a partir de las respuestas de la aplicación; puede diferir del consumo real de red';
const MAX = Number.MAX_SAFE_INTEGER;

/** Modelo propio: MB con dos decimales, 1 MB = 1 000 000 bytes, múltiplo de 0.01 MB más cercano y punto medio hacia arriba. */
function mb(bytes: number): string {
  const centesimas = (BigInt(bytes) + 5_000n) / 10_000n;
  return `${centesimas / 100n}.${String(centesimas % 100n).padStart(2, '0')} MB`;
}

// ------------------------------------------------------------------------------------------------
// Generadores
// ------------------------------------------------------------------------------------------------

const ALREDEDOR_DEL_MEDIO = [-5_001, -5_000, -4_999, -1, 0, 1, 4_999, 5_000, 5_001];
const arbBytes = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 20_000 }) },
  {
    weight: 3,
    arbitrary: fc.tuple(fc.integer({ min: 0, max: 900_719_925_474 }), fc.constantFrom(...ALREDEDOR_DEL_MEDIO)).map(([c, desplazamiento]) => Math.min(MAX, Math.max(0, c * 10_000 + desplazamiento))),
  },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: 5_000_000_000 }) },
  { weight: 1, arbitrary: fc.integer({ min: MAX - 10_000_000, max: MAX }) },
  { weight: 1, arbitrary: fc.constantFrom(0, 1, 4_999, 5_000, 5_001, 999_999, 1_000_000, MAX) },
);
/** Estado con envíos acumulados. */
const arbEstadoConEnvios: fc.Arbitrary<EstadoDatos> = fc.record({ descargados: arbBytes, enviados: arbBytes }).map((e) => Object.freeze(e));
/** Estado sin envíos acumulados (nunca se midieron). */
const arbEstadoSinEnvios: fc.Arbitrary<EstadoDatos> = fc.record({ descargados: arbBytes }).map((e) => Object.freeze(e));

const COMBINACIONES: readonly CapacidadesMedicion[] = [
  { descargas: true, envios: true },
  { descargas: true, envios: false },
  { descargas: false, envios: true },
  { descargas: false, envios: false },
];
const nombreDe = (c: CapacidadesMedicion): string => `descargas ${c.descargas ? 'medibles' : 'no medibles'}, envíos ${c.envios ? 'medibles' : 'no medibles'}`;

const lineasQueEmpiezanPor = (lineas: readonly string[], prefijo: string): string[] => lineas.filter((l) => l.startsWith(prefijo));

// ------------------------------------------------------------------------------------------------
// Comprobación de los requisitos para un estado y unas capacidades
// ------------------------------------------------------------------------------------------------

/** Lo que dice la Property 38. `estado.enviados` solo puede faltar si los envíos no son medibles. */
function comprobarRequisitos(estado: EstadoDatos, capacidades: CapacidadesMedicion, donde: string): void {
  const lineas = textoIndicador(estado, capacidades);
  const texto = lineas.join('\n');
  const { descargas, envios } = capacidades;

  // 8.1 y 8.9: siempre el título y el aviso de alcance.
  expect(lineas, `${donde}: título`).toContain(TITULO);
  expect(lineas, `${donde}: aviso de alcance`).toContain(ALCANCE);
  // 8.9: no afirma medir todo el consumo. Fuera del aviso de alcance, ninguna línea habla del consumo total ni dice que mide todo.
  for (const linea of lineas.filter((l) => l !== ALCANCE)) {
    expect(linea, `${donde}: ninguna línea afirma medir todo`).not.toMatch(/consumo total|todo el consumo|mide todo|todo Internet|todo el Internet/i);
  }

  // 8.4: con descargas medibles, el valor "Descargados" en MB. Sin ellas, ninguna línea "Descargados" con un número.
  if (descargas) expect(lineasQueEmpiezanPor(lineas, 'Descargados:'), `${donde}: línea Descargados`).toEqual([`Descargados: ${mb(estado.descargados)}`]);
  else expect(lineasQueEmpiezanPor(lineas, 'Descargados:').filter((l) => /\d/.test(l)), `${donde}: sin descargas medibles no hay un valor descargado`).toEqual([]);

  // 8.5: con envíos medibles, el valor "Enviados" en MB. 8.6: sin ellos, "Enviados: No disponible" si hay descargas, y nunca un número.
  if (envios) expect(lineasQueEmpiezanPor(lineas, 'Enviados:'), `${donde}: línea Enviados`).toEqual([`Enviados: ${mb(estado.enviados as number)}`]);
  else expect(lineasQueEmpiezanPor(lineas, 'Enviados:').filter((l) => /\d/.test(l)), `${donde}: sin envíos medibles no hay un valor enviado`).toEqual([]);
  if (descargas && !envios) {
    expect(lineas, `${donde}: Enviados: No disponible`).toContain('Enviados: No disponible');
    expect(
      lineas.some((l) => /solo se muestra lo que el navegador puede medir/i.test(l)),
      `${donde}: texto visible de que solo se muestra lo que se puede medir`,
    ).toBe(true);
  }

  // 8.7: sin ninguna medición, "No disponible" y ningún valor numérico.
  if (!descargas && !envios) {
    expect(lineas, `${donde}: No disponible`).toContain(NO_DISPONIBLE);
    expect(texto, `${donde}: ningún dígito`).not.toMatch(/\d/);
    expect(texto, `${donde}: ningún valor en MB`).not.toContain(' MB');
  }

  // 8.8: solo hay valores en MB para lo que se puede medir, y ninguno más: ni el enviado cuando no es medible, ni el descargado cuando no es medible.
  expect((texto.match(/ MB/g) ?? []).length, `${donde}: cantidad de valores en MB`).toBe((descargas ? 1 : 0) + (envios ? 1 : 0));
}

// ------------------------------------------------------------------------------------------------
// Property 38
// ------------------------------------------------------------------------------------------------

describe('Property 38: texto del indicador según lo medible (textoIndicador)', () => {
  // Feature: teletexto-2-0
  // Property 38: Texto del indicador según lo medible
  // Validates: Requirements 8.1, 8.4, 8.5, 8.6, 8.7, 8.9
  it('Feature: teletexto-2-0, Property 38: Texto del indicador según lo medible. Validates: Requirements 8.1, 8.4, 8.5, 8.6, 8.7, 8.9', () => {
    // 1. Para todo estado del acumulador y en las cuatro combinaciones de capacidades (en cada muestra): siempre el título y el aviso de alcance; con descargas y envíos medibles, ambos valores en MB;
    //    con solo descargas medibles, el valor descargado, "Enviados: No disponible" y un texto de que solo se muestra lo medible; sin ninguna medición, "No disponible" y ningún valor numérico; nunca
    //    se presenta como medible lo que no lo es (aunque el estado tenga un valor) y nunca se afirma medir todo el consumo. Los estados con envíos acumulados se prueban en las cuatro combinaciones
    //    (si los envíos no son medibles, ese valor es una trampa que no debe aparecer); los estados sin envíos, en las dos combinaciones sin envíos medibles.
    fc.assert(
      fc.property(arbEstadoConEnvios, arbEstadoSinEnvios, (conEnvios, sinEnvios) => {
        for (const capacidades of COMBINACIONES) {
          comprobarRequisitos(conEnvios, capacidades, `${nombreDe(capacidades)}, con envíos ${JSON.stringify(conEnvios)}`);
          if (!capacidades.envios) comprobarRequisitos(sinEnvios, capacidades, `${nombreDe(capacidades)}, sin envíos ${JSON.stringify(sinEnvios)}`);
        }
      }),
      { numRuns: 100 },
    );

    // 2. El estado inicial (0 bytes) y los valores extremos en las cuatro combinaciones: "0.00 MB" al empezar la sesión y el máximo entero seguro sin error.
    for (const bytes of [0, 1, 4_999, 5_000, 5_001, MAX]) {
      for (const capacidades of COMBINACIONES) comprobarRequisitos({ descargados: bytes, enviados: bytes }, capacidades, `${bytes} bytes, ${nombreDe(capacidades)}`);
    }
    expect(textoIndicador({ descargados: 0 }, { descargas: true, envios: false })).toContain('Descargados: 0.00 MB');
    expect(textoIndicador({ descargados: 0, enviados: 0 }, { descargas: true, envios: true })).toEqual(expect.arrayContaining(['Descargados: 0.00 MB', 'Enviados: 0.00 MB']));
  });
});

describe('Property 38: decisiones de la implementación (NO son los Requisitos 8.1, 8.4 a 8.7 ni 8.9)', () => {
  // Lo que sigue lo decide `datos.ts` y los requisitos no lo dicen. Se prueba para que un cambio sea consciente; si el equipo decide otra cosa, se ajusta aquí.

  /** Las líneas exactas que `textoIndicador` produce hoy, escritas aquí a partir de plantillas y del modelo de MB. `descargados` y `enviados` son el texto del valor ya decidido. */
  function lineasEsperadas(descargas: boolean, envios: boolean, descargados: string, enviados: string): string[] {
    if (!descargas && !envios) return [TITULO, NO_DISPONIBLE, SOLO_LO_MEDIBLE, MARGEN_DE_ERROR, ALCANCE];
    return [
      TITULO,
      `Descargados: ${descargas ? descargados : NO_DISPONIBLE}`,
      `Enviados: ${envios ? enviados : NO_DISPONIBLE}`,
      ...(descargas && envios ? [] : [SOLO_LO_MEDIBLE]),
      MARGEN_DE_ERROR,
      ALCANCE,
    ];
  }

  it('las líneas, en este orden: título, valores, aviso de solo lo medible (si falta alguna medición), aviso de margen de error y aviso de alcance; con solo los envíos medibles, "Descargados: No disponible"', () => {
    fc.assert(
      fc.property(arbEstadoConEnvios, (estado) => {
        for (const { descargas, envios } of COMBINACIONES) {
          expect(textoIndicador(estado, { descargas, envios }), nombreDe({ descargas, envios })).toEqual(lineasEsperadas(descargas, envios, mb(estado.descargados), mb(estado.enviados as number)));
        }
      }),
      { numRuns: 100 },
    );
  });

  it('una capacidad que no es exactamente `true` (1, texto, objeto, arreglo, nulo, indefinido, 0) se trata como no medible', () => {
    const NO_ES_TRUE: readonly unknown[] = [false, 1, 0, 'true', 'sí', {}, [], [true], null, undefined];
    fc.assert(
      fc.property(arbEstadoConEnvios, fc.oneof(fc.constant<unknown>(true), fc.constantFrom(...NO_ES_TRUE)), fc.oneof(fc.constant<unknown>(true), fc.constantFrom(...NO_ES_TRUE)), (estado, d, e) => {
        const descargas = d === true;
        const envios = e === true;
        expect(textoIndicador(estado, { descargas: d as boolean, envios: e as boolean })).toEqual(lineasEsperadas(descargas, envios, mb(estado.descargados), mb(estado.enviados as number)));
      }),
      { numRuns: 100 },
    );
  });

  it('con los envíos medibles y sin bytes enviados acumulados, "Enviados" se muestra como 0.00 MB', () => {
    fc.assert(
      fc.property(arbEstadoSinEnvios, fc.boolean(), (estado, descargas) => {
        expect(textoIndicador(estado, { descargas, envios: true })).toEqual(lineasEsperadas(descargas, true, mb(estado.descargados), '0.00 MB'));
      }),
      { numRuns: 100 },
    );
  });

  it('un estado con valores que no son enteros seguros no negativos (NaN, negativos, decimales, texto, infinitos, por encima del máximo entero seguro) nunca produce un número: se muestra "No disponible"', () => {
    const DESCARGADOS_INVALIDOS: readonly unknown[] = [Number.NaN, -1, 1.5, '5', 2 ** 53, Number.POSITIVE_INFINITY, undefined, null, {}];
    const ENVIADOS_INVALIDOS: readonly unknown[] = [Number.NaN, -1, 1.5, '5', 2 ** 53, Number.POSITIVE_INFINITY, {}, true];
    fc.assert(
      fc.property(arbBytes, arbBytes, fc.constantFrom(...DESCARGADOS_INVALIDOS), fc.constantFrom(...ENVIADOS_INVALIDOS), (d, e, descargadosInvalido, enviadosInvalido) => {
        const todoMal = { descargados: descargadosInvalido, enviados: enviadosInvalido } as unknown as EstadoDatos;
        expect(textoIndicador(todoMal, { descargas: true, envios: true }), 'ambos inválidos').toEqual(lineasEsperadas(true, true, NO_DISPONIBLE, NO_DISPONIBLE));
        const descargadosMal = { descargados: descargadosInvalido, enviados: e } as unknown as EstadoDatos;
        expect(textoIndicador(descargadosMal, { descargas: true, envios: true }), 'descargados inválido').toEqual(lineasEsperadas(true, true, NO_DISPONIBLE, mb(e)));
        const enviadosMal = { descargados: d, enviados: enviadosInvalido } as unknown as EstadoDatos;
        expect(textoIndicador(enviadosMal, { descargas: true, envios: true }), 'enviados inválido').toEqual(lineasEsperadas(true, true, mb(d), NO_DISPONIBLE));
        expect(textoIndicador(todoMal, { descargas: true, envios: true }).join('\n'), 'ningún número').not.toMatch(/\d/);
      }),
      { numRuns: 100 },
    );
  });

  it('no modifica el estado ni las capacidades (congelados), es determinista y cada llamada devuelve una lista nueva', () => {
    fc.assert(
      fc.property(arbEstadoConEnvios, fc.constantFrom(...COMBINACIONES), (estado, capacidades) => {
        const congeladas = Object.freeze({ ...capacidades });
        const copia = JSON.stringify(estado);
        const primera = textoIndicador(estado, congeladas);
        const segunda = textoIndicador(estado, congeladas);
        expect(segunda).toEqual(primera);
        expect(segunda).not.toBe(primera);
        primera.push('x');
        expect(textoIndicador(estado, congeladas), 'cambiar la lista devuelta no afecta a la siguiente').toEqual(segunda);
        expect(JSON.stringify(estado), 'el estado no cambia').toBe(copia);
      }),
      { numRuns: 100 },
    );
  });
});
