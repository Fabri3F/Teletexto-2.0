import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { NO_DISPONIBLE } from './format/dates.ts';
import { filasDeMetadatos, metadatosVisibles } from './metadatos.ts';

// Tarea 7.4, bloque 2. Requisitos 9.1 y 9.3. Pruebas de `metadatos.ts`.
//
// Pruebas de apoyo del bloque 2. La Propiedad 15 completa (el render con los metadatos en el orden número, título y metadatos, y el enlace al original) es de la tarea
// 7.9 y necesita los componentes del bloque 5.
//
// ORÁCULOS INDEPENDIENTES.
//   - Fecha: el esperado se calcula aquí con `Date` (restar 5 h al instante y leer los campos UTC), no con `formatLima` ni con la aritmética propia de format/dates.ts.
//   - Validez: se fija al generar cada caso. El generador de "fecha válida" produce el texto a partir de un instante conocido, y el de "fecha inválida" produce solo
//     textos que no tienen la forma UTC ISO 8601 con Z o que no son un texto.

const NO_DISP = 'No disponible';
const RUTA_DATOS = new URL('../../data/prueba/', import.meta.url);
const FUENTES = ['SENAMHI', 'INDECI', 'MIDAGRI', 'VARIAS'] as const;
const CINCO_HORAS_MS = 5 * 3_600_000;

const dos = (n: number): string => String(n).padStart(2, '0');
/** Fecha de Perú `DD/MM/AAAA HH:mm` de un instante, calculada con `Date` (Perú es UTC-5 todo el año). */
function limaEsperado(ms: number): string {
  const d = new Date(ms - CINCO_HORAS_MS);
  return `${dos(d.getUTCDate())}/${dos(d.getUTCMonth() + 1)}/${String(d.getUTCFullYear()).padStart(4, '0')} ${dos(d.getUTCHours())}:${dos(d.getUTCMinutes())}`;
}
const congelar = <T>(valor: T): T => {
  if (typeof valor === 'object' && valor !== null && !Object.isFrozen(valor)) {
    Object.freeze(valor);
    for (const hijo of Object.values(valor)) congelar(hijo);
  }
  return valor;
};
const sinComentarios = (fuente: string): string => fuente.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '');

// ------------------------------------------------------------------------------------------------
// Generadores
// ------------------------------------------------------------------------------------------------

interface Campo {
  readonly valor: unknown;
  readonly esperado: string;
}

/** Instantes de 1970 a 2100, más bordes (cambio de día en Perú, año bisiesto, fin de año). */
const arbInstante = fc.oneof(
  { weight: 4, arbitrary: fc.integer({ min: 0, max: 4_102_444_800_000 }) },
  { weight: 1, arbitrary: fc.constantFrom(0, Date.UTC(2026, 0, 1, 4, 59, 59), Date.UTC(2026, 0, 1, 5, 0, 0), Date.UTC(2024, 1, 29, 12, 0, 0), Date.UTC(2026, 11, 31, 23, 59, 59), Date.UTC(2100, 11, 31, 23, 59, 59)) },
);
/** Fecha válida: el texto sale de un instante conocido, con o sin milisegundos. */
const arbFechaValida: fc.Arbitrary<Campo> = fc.tuple(arbInstante, fc.boolean()).map(([ms, conMilisegundos]) => ({
  valor: conMilisegundos ? new Date(ms).toISOString() : `${new Date(ms).toISOString().slice(0, 19)}Z`,
  esperado: limaEsperado(ms),
}));
const FECHA_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
/** Fecha inválida: no es un texto con la forma UTC ISO 8601 con Z, o es una fecha que no existe en el calendario. */
const arbFechaInvalida: fc.Arbitrary<Campo> = fc
  .oneof(
    fc.constantFrom<unknown>(
      undefined,
      null,
      '',
      '   ',
      'ayer',
      'N/A',
      '2026-11-15',
      '2026-11-15T14:00:00',
      '2026-11-15T14:00:00-05:00',
      '2026-11-15T14:00:00+00:00',
      '2026-11-15 14:00:00Z',
      '2026-13-01T00:00:00Z',
      '2026-02-30T10:00:00Z',
      '2026-11-15T24:00:00Z',
      '2026-11-15T14:60:00Z',
      ' 2026-11-15T14:00:00Z',
      '2026-11-15T14:00:00Z ',
      '15/11/2026 09:00',
      1_800_000_000_000,
      0,
      Number.NaN,
      true,
      {},
      [],
      ['2026-11-15T14:00:00Z'],
      new Date(0),
    ),
    fc.string({ maxLength: 40 }).filter((s) => !FECHA_ISO.test(s)),
  )
  .map((valor) => ({ valor, esperado: NO_DISP }));
const arbFechaCualquiera = fc.oneof(arbFechaValida, arbFechaInvalida);

const arbFuenteValida: fc.Arbitrary<Campo> = fc.constantFrom(...FUENTES).map((valor) => ({ valor, esperado: valor }));
const arbFuenteInvalida: fc.Arbitrary<Campo> = fc
  .oneof(
    fc.constantFrom<unknown>(undefined, null, '', ' ', 'senamhi', 'Senamhi', ' SENAMHI', 'SENAMHI ', 'SENAMHI\n', 'OTRA', 'MINSA', 'VARIAS ', 'Varias', 5, true, [], ['SENAMHI'], {}, { toString: () => 'SENAMHI' }),
    fc.string({ maxLength: 20 }).filter((s) => !(FUENTES as readonly string[]).includes(s)),
  )
  .map((valor) => ({ valor, esperado: NO_DISP }));
const arbFuenteCualquiera = fc.oneof(arbFuenteValida, arbFuenteInvalida);

// ------------------------------------------------------------------------------------------------
// metadatosVisibles
// ------------------------------------------------------------------------------------------------

describe('metadatosVisibles: fuente y las dos fechas (Requisito 9.1)', () => {
  it('con los tres campos válidos muestra la fuente y las fechas en hora de Perú, formato DD/MM/AAAA HH:mm', () => {
    const r = metadatosVisibles({ fuente: 'SENAMHI', publicadoEn: '2026-11-15T14:00:00Z', actualizadoEn: '2026-11-16T13:00:00Z' });
    expect(r).toEqual({ fuente: 'SENAMHI', publicadoEn: '15/11/2026 09:00', actualizadoEn: '16/11/2026 08:00' });
  });

  it.each([
    ['2026-01-01T05:00:00Z', '01/01/2026 00:00'],
    ['2026-01-01T04:59:59Z', '31/12/2025 23:59'],
    ['2024-02-29T03:30:00Z', '28/02/2024 22:30'],
    ['2026-11-15T14:00:00.5Z', '15/11/2026 09:00'],
    ['2026-11-15T14:00:00.123Z', '15/11/2026 09:00'],
  ])('la fecha %s se muestra como %s', (utc, lima) => {
    expect(metadatosVisibles({ fuente: 'MIDAGRI', publicadoEn: utc, actualizadoEn: utc }).publicadoEn).toBe(lima);
  });

  it.each(FUENTES)('la fuente %s del modelo se muestra tal cual', (fuente) => {
    expect(metadatosVisibles({ fuente, publicadoEn: '2026-11-15T14:00:00Z', actualizadoEn: '2026-11-15T14:00:00Z' }).fuente).toBe(fuente);
  });

  it('propiedad: con valores válidos, la fuente se conserva y cada fecha es la del oráculo en hora de Perú', () => {
    fc.assert(
      fc.property(arbFuenteValida, arbFechaValida, arbFechaValida, (fuente, publicado, actualizado) => {
        const r = metadatosVisibles({ fuente: fuente.valor, publicadoEn: publicado.valor, actualizadoEn: actualizado.valor });
        expect(r).toEqual({ fuente: fuente.esperado, publicadoEn: publicado.esperado, actualizadoEn: actualizado.esperado });
        expect(r.publicadoEn).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
      }),
      { numRuns: 300 },
    );
  });
});

describe('metadatosVisibles: cada campo es independiente (Requisito 9.3)', () => {
  it('propiedad: cada uno de los tres campos es válido o inválido sin afectar a los otros dos', () => {
    fc.assert(
      fc.property(arbFuenteCualquiera, arbFechaCualquiera, arbFechaCualquiera, (fuente, publicado, actualizado) => {
        const r = metadatosVisibles({ fuente: fuente.valor, publicadoEn: publicado.valor, actualizadoEn: actualizado.valor });
        expect(r.fuente, 'fuente').toBe(fuente.esperado);
        expect(r.publicadoEn, 'publicadoEn').toBe(publicado.esperado);
        expect(r.actualizadoEn, 'actualizadoEn').toBe(actualizado.esperado);
      }),
      { numRuns: 500 },
    );
  });

  it('un campo inválido da "No disponible" y los otros dos quedan como son (los tres casos)', () => {
    const bueno = { fuente: 'INDECI', publicadoEn: '2026-11-15T14:00:00Z', actualizadoEn: '2026-11-16T13:00:00Z' };
    expect(metadatosVisibles({ ...bueno, fuente: 'OTRA' })).toEqual({ fuente: NO_DISP, publicadoEn: '15/11/2026 09:00', actualizadoEn: '16/11/2026 08:00' });
    expect(metadatosVisibles({ ...bueno, publicadoEn: 'ayer' })).toEqual({ fuente: 'INDECI', publicadoEn: NO_DISP, actualizadoEn: '16/11/2026 08:00' });
    expect(metadatosVisibles({ ...bueno, actualizadoEn: '' })).toEqual({ fuente: 'INDECI', publicadoEn: '15/11/2026 09:00', actualizadoEn: NO_DISP });
  });

  it('un campo ausente (sin la propiedad) da "No disponible" y no afecta a los otros', () => {
    expect(metadatosVisibles({ publicadoEn: '2026-11-15T14:00:00Z', actualizadoEn: '2026-11-16T13:00:00Z' })).toEqual({ fuente: NO_DISP, publicadoEn: '15/11/2026 09:00', actualizadoEn: '16/11/2026 08:00' });
    expect(metadatosVisibles({ fuente: 'MIDAGRI', actualizadoEn: '2026-11-16T13:00:00Z' })).toEqual({ fuente: 'MIDAGRI', publicadoEn: NO_DISP, actualizadoEn: '16/11/2026 08:00' });
    expect(metadatosVisibles({ fuente: 'MIDAGRI', publicadoEn: '2026-11-15T14:00:00Z' })).toEqual({ fuente: 'MIDAGRI', publicadoEn: '15/11/2026 09:00', actualizadoEn: NO_DISP });
  });

  it('el texto que se muestra en cada campo afectado es exactamente "No disponible"', () => {
    expect(NO_DISPONIBLE).toBe(NO_DISP);
    const r = metadatosVisibles({});
    expect(r).toEqual({ fuente: NO_DISP, publicadoEn: NO_DISP, actualizadoEn: NO_DISP });
  });

  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['un texto', 'metadatos'],
    ['un número', 7],
    ['true', true],
    ['un arreglo', []],
    ['un arreglo con los campos', ['SENAMHI', '2026-11-15T14:00:00Z', '2026-11-16T13:00:00Z']],
    ['una función', () => undefined],
  ])('si los metadatos no son un objeto (%s), los tres campos son "No disponible" y no lanza errores', (_etiqueta, valor) => {
    expect(metadatosVisibles(valor)).toEqual({ fuente: NO_DISP, publicadoEn: NO_DISP, actualizadoEn: NO_DISP });
  });

  it('solo cuentan las propiedades propias: las heredadas se ignoran', () => {
    const heredado = Object.create({ fuente: 'SENAMHI', publicadoEn: '2026-11-15T14:00:00Z', actualizadoEn: '2026-11-16T13:00:00Z' }) as unknown;
    expect(metadatosVisibles(heredado)).toEqual({ fuente: NO_DISP, publicadoEn: NO_DISP, actualizadoEn: NO_DISP });
  });

  it('los campos de más se ignoran y no se copian al resultado', () => {
    const r = metadatosVisibles({ fuente: 'SENAMHI', publicadoEn: '2026-11-15T14:00:00Z', actualizadoEn: '2026-11-16T13:00:00Z', extra: 'x', esDatoDePrueba: true });
    expect(Object.keys(r).sort()).toEqual(['actualizadoEn', 'fuente', 'publicadoEn']);
  });

  it('una fecha no se estima ni se corrige: una fecha imposible no se convierte en otra', () => {
    for (const imposible of ['2026-02-30T10:00:00Z', '2026-13-01T00:00:00Z', '2026-11-15T25:00:00Z']) {
      expect(metadatosVisibles({ publicadoEn: imposible }).publicadoEn, imposible).toBe(NO_DISP);
    }
  });
});

describe('metadatosVisibles: datos reales del proyecto y caché', () => {
  it('las cuatro páginas y el conjunto de alertas de prueba: fuente del modelo y fechas en hora de Perú', () => {
    const esperados: Record<string, { fuente: string; publicadoEn: string; actualizadoEn: string }> = {
      '100.json': { fuente: 'VARIAS', publicadoEn: '15/11/2026 09:00', actualizadoEn: '16/11/2026 08:00' },
      '101.json': { fuente: 'VARIAS', publicadoEn: '15/11/2026 09:00', actualizadoEn: '16/11/2026 08:00' },
      '200.json': { fuente: 'MIDAGRI', publicadoEn: '15/11/2026 10:00', actualizadoEn: '16/11/2026 07:00' },
    };
    for (const [nombre, esperado] of Object.entries(esperados)) {
      const pagina = JSON.parse(readFileSync(new URL(nombre, RUTA_DATOS), 'utf8')) as { metadatos: unknown };
      expect(metadatosVisibles(pagina.metadatos), nombre).toEqual(esperado);
    }
    for (const nombre of ['400.json', 'alertas.json']) {
      const contenido = JSON.parse(readFileSync(new URL(nombre, RUTA_DATOS), 'utf8')) as { metadatos: { fuente: string; publicadoEn: string; actualizadoEn: string } };
      const m = contenido.metadatos;
      expect(metadatosVisibles(m), nombre).toEqual({ fuente: m.fuente, publicadoEn: limaEsperado(Date.parse(m.publicadoEn)), actualizadoEn: limaEsperado(Date.parse(m.actualizadoEn)) });
    }
  });

  it('el resultado es el mismo con los datos de la red y con los guardados en la Caché_Local (JSON)', () => {
    fc.assert(
      // Solo valores que JSON puede representar tal cual: lo que llega de la red y de la caché es JSON. Un objeto Date no lo es (JSON lo vuelve un texto ISO).
      fc.property(arbFuenteCualquiera, arbFechaValida, arbFechaCualquiera.filter((c) => !(c.valor instanceof Date)), (fuente, publicado, actualizado) => {
        const deRed = { fuente: fuente.valor, publicadoEn: publicado.valor, actualizadoEn: actualizado.valor };
        const deCache = JSON.parse(JSON.stringify(deRed)) as unknown;
        // JSON descarta undefined: ese campo queda ausente y el resultado debe ser el mismo.
        expect(metadatosVisibles(deCache)).toEqual(metadatosVisibles(deRed));
      }),
      { numRuns: 200 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// filasDeMetadatos
// ------------------------------------------------------------------------------------------------

describe('filasDeMetadatos: orden y etiquetas del Requisito 9.1', () => {
  it('son tres filas, en el orden fuente, publicación y actualización, con sus etiquetas y sus valores', () => {
    const filas = filasDeMetadatos({ fuente: 'SENAMHI', publicadoEn: '2026-11-15T14:00:00Z', actualizadoEn: '2026-11-16T13:00:00Z' });
    expect(filas).toEqual([
      { clave: 'fuente', etiqueta: 'Fuente oficial', valor: 'SENAMHI' },
      { clave: 'publicadoEn', etiqueta: 'Fecha de publicación', valor: '15/11/2026 09:00' },
      { clave: 'actualizadoEn', etiqueta: 'Fecha de última actualización', valor: '16/11/2026 08:00' },
    ]);
  });

  it('propiedad: los valores de las filas son los de metadatosVisibles y cada campo inválido sigue siendo independiente', () => {
    fc.assert(
      fc.property(arbFuenteCualquiera, arbFechaCualquiera, arbFechaCualquiera, (fuente, publicado, actualizado) => {
        const filas = filasDeMetadatos({ fuente: fuente.valor, publicadoEn: publicado.valor, actualizadoEn: actualizado.valor });
        expect(filas.map((f) => f.clave)).toEqual(['fuente', 'publicadoEn', 'actualizadoEn']);
        expect(filas.map((f) => f.valor)).toEqual([fuente.esperado, publicado.esperado, actualizado.esperado]);
      }),
      { numRuns: 300 },
    );
  });

  it('con metadatos que no son un objeto, las tres filas existen y dicen "No disponible"', () => {
    for (const valor of [undefined, null, 5, 'x', []]) {
      const filas = filasDeMetadatos(valor);
      expect(filas).toHaveLength(3);
      expect(filas.map((f) => f.valor)).toEqual([NO_DISP, NO_DISP, NO_DISP]);
      expect(filas.map((f) => f.etiqueta)).toEqual(['Fuente oficial', 'Fecha de publicación', 'Fecha de última actualización']);
    }
  });
});

// ------------------------------------------------------------------------------------------------
// Inmutabilidad, pureza y reutilización
// ------------------------------------------------------------------------------------------------

describe('Inmutabilidad, pureza y sin lógica duplicada', () => {
  it('no modifica lo que recibe (congelado en profundidad), es determinista y devuelve resultados nuevos y congelados', () => {
    fc.assert(
      fc.property(arbFuenteCualquiera, arbFechaCualquiera, arbFechaCualquiera, (fuente, publicado, actualizado) => {
        const entrada = congelar({ fuente: fuente.valor, publicadoEn: publicado.valor, actualizadoEn: actualizado.valor });
        const antes = JSON.stringify(entrada);
        const a = metadatosVisibles(entrada);
        const b = metadatosVisibles(entrada);
        expect(a).toEqual(b);
        expect(a).not.toBe(b);
        expect(Object.isFrozen(a)).toBe(true);
        const filas = filasDeMetadatos(entrada);
        expect(Object.isFrozen(filas)).toBe(true);
        for (const fila of filas) expect(Object.isFrozen(fila)).toBe(true);
        expect(JSON.stringify(entrada)).toBe(antes);
      }),
      { numRuns: 100 },
    );
  });

  const codigo = sinComentarios(readFileSync(new URL('./metadatos.ts', import.meta.url), 'utf8'));

  it('no tiene una segunda lógica de fechas: usa formatLima y no usa Date, Intl ni formatos locales', () => {
    expect(codigo).toContain('formatLima');
    for (const prohibido of ['Date', 'Intl', 'toLocale', 'getUTC', 'getTime', 'parse(', 'toISOString']) expect(codigo, prohibido).not.toContain(prohibido);
  });

  it('no repite constantes: "No disponible" viene de format/dates.ts, las fuentes del modelo y las etiquetas de textos.ts', () => {
    expect(codigo).not.toContain('No disponible');
    for (const fuente of FUENTES) expect(codigo, fuente).not.toContain(fuente);
    for (const etiqueta of ['Fuente oficial', 'Fecha de publicación', 'Fecha de última actualización']) expect(codigo, etiqueta).not.toContain(etiqueta);
    expect([...codigo.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1])).toEqual(['@teletexto/modelo', './format/dates.ts', './textos.ts']);
  });

  it('no usa red, almacenamiento, reloj, azar ni el DOM', () => {
    for (const prohibido of ['window', 'document', 'navigator', 'fetch', 'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'performance', 'setTimeout', 'Math.random', 'console']) {
      expect(codigo, prohibido).not.toContain(prohibido);
    }
  });
});
