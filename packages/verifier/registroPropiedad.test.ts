import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { registrarVerificacion, type RegistroVerificacion, type ResultadoVerificacion } from './registro.ts';
import { verificar, type AvisoVerificable } from './verificar.ts';

// Tarea 10.3. Property 25 (registro de verificación; Requisito 12.8) sobre packages/verifier/registro.ts.
//
// QUÉ ES "EL REGISTRO" HOY. El registro de este paquete es el valor `{ estado, motivo?, verificadoEn }` que devuelve `registrarVerificacion(resultado, ahoraMs)`. El archivo `logs/verificacion.jsonl`, el
// identificador del aviso, los duplicados, el orden de los registros persistidos y la auditoría son del orquestador (tarea 10.4) y TODAVÍA NO EXISTEN: no se prueban ni se simulan aquí.
//
// ORÁCULOS INDEPENDIENTES. Los resultados de verificación se construyen directamente (no salen de `verificar`).
//   - Fecha: aritmética de calendario propia (algoritmo de días desde el calendario gregoriano, sin `Date` ni `toISOString`). El dominio válido son los instantes entre 0000-01-01T00:00:00.000Z y
//     9999-12-31T23:59:59.999Z (años de cuatro cifras, que es lo que admite el modelo); fuera de él, o con un valor que no es un número finito, el registro no existe (contrato actual).
//   - Motivo: el prefijo más largo, en puntos de código, que cabe en 500 unidades UTF-16. Es un cálculo distinto del corte por posición de `acotarMotivo`.
//
// REQUISITOS CONTRA DECISIONES DE LA IMPLEMENTACIÓN. El `describe` de la propiedad prueba lo que dicen el Requisito 12.8 y la Property 25: el registro lleva el estado del resultado, la fecha y hora en UTC con
// precisión de segundos (sin fracción, truncada hacia abajo, nunca posterior al instante real y sin retroceder en el tiempo), y un motivo de 500 unidades UTF-16 o menos, obligatorio (no vacío) si el estado es
// "rechazado", que se conserva si cabe y se recorta conservando su inicio, sin partir un par sustituto. Lo que `registro.ts` decide por su cuenta va en un `describe` aparte: el contrato con un instante inválido
// (no hay registro), "aprobado" sin motivo, el motivo también obligatorio para "no_verificado", el texto de respaldo, que un motivo en blanco cuente como ausente, la parte fraccionaria de un instante no entero,
// la congelación del objeto y que no se modifique el resultado recibido.
//
// INTEGRACIÓN. Un `describe` aparte obtiene resultados REALES de `verificar` y comprueba que el registro es válido para ellos. No es el oráculo de la propiedad: la propiedad principal no usa `verificar`.
//
// LIMITACIONES (qué NO se prueba aquí)
//   - Duplicados, orden de los registros persistidos, asociación con un `avisoId`, escritura en `logs/verificacion.jsonl` y auditoría del orquestador: tarea 10.4, inexistente hoy.
//   - Que "rechazado" y "no_verificado" no se publiquen en el JSON público: es del orquestador y del esquema (tareas 10.4 y 2.x).
//   - Que el Verificador termine en 5 s o dé un resultado correcto: es de la Property 21 (verificacionPropiedad.test.ts).

// ------------------------------------------------------------------------------------------------
// Oráculo de fecha: aritmética de calendario propia
// ------------------------------------------------------------------------------------------------

const MS_POR_DIA = 86_400_000;

/** Días desde 1970-01-01 de una fecha del calendario gregoriano. */
function diasDesdeCivil(anio: number, mes: number, dia: number): number {
  const y = mes <= 2 ? anio - 1 : anio;
  const era = Math.floor(y / 400);
  const anioDeEra = y - era * 400;
  const mesDesdeMarzo = mes > 2 ? mes - 3 : mes + 9;
  const diaDelAnio = Math.floor((153 * mesDesdeMarzo + 2) / 5) + dia - 1;
  const diaDeEra = anioDeEra * 365 + Math.floor(anioDeEra / 4) - Math.floor(anioDeEra / 100) + diaDelAnio;
  return era * 146_097 + diaDeEra - 719_468;
}

/** Fecha del calendario gregoriano de un número de días desde 1970-01-01. */
function civilDesdeDias(dias: number): { anio: number; mes: number; dia: number } {
  const z = dias + 719_468;
  const era = Math.floor(z / 146_097);
  const diaDeEra = z - era * 146_097;
  const anioDeEra = Math.floor((diaDeEra - Math.floor(diaDeEra / 1460) + Math.floor(diaDeEra / 36_524) - Math.floor(diaDeEra / 146_096)) / 365);
  const diaDelAnio = diaDeEra - (365 * anioDeEra + Math.floor(anioDeEra / 4) - Math.floor(anioDeEra / 100));
  const mesDesdeMarzo = Math.floor((5 * diaDelAnio + 2) / 153);
  const dia = diaDelAnio - Math.floor((153 * mesDesdeMarzo + 2) / 5) + 1;
  const mes = mesDesdeMarzo < 10 ? mesDesdeMarzo + 3 : mesDesdeMarzo - 9;
  const anio = anioDeEra + era * 400 + (mes <= 2 ? 1 : 0);
  return { anio, mes, dia };
}

const esBisiesto = (anio: number): boolean => anio % 4 === 0 && (anio % 100 !== 0 || anio % 400 === 0);
const diasDelMes = (anio: number, mes: number): number => (mes === 2 ? (esBisiesto(anio) ? 29 : 28) : [4, 6, 9, 11].includes(mes) ? 30 : 31);

/** Primer y último instante del dominio válido: el año tiene cuatro cifras (0000 a 9999). */
const MS_MINIMO = diasDesdeCivil(0, 1, 1) * MS_POR_DIA;
const MS_MAXIMO = diasDesdeCivil(9999, 12, 31) * MS_POR_DIA + (MS_POR_DIA - 1);

const dos = (n: number): string => String(n).padStart(2, '0');

/** `AAAA-MM-DDTHH:mm:ssZ` del instante, truncado hacia abajo al segundo, o `undefined` si no es un instante del dominio válido. */
function fechaEsperada(ms: unknown): string | undefined {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return undefined;
  const segundos = Math.floor(ms / 1000);
  const dias = Math.floor(segundos / 86_400);
  const delDia = segundos - dias * 86_400;
  const { anio, mes, dia } = civilDesdeDias(dias);
  if (!(anio >= 0 && anio <= 9999)) return undefined;
  return `${String(anio).padStart(4, '0')}-${dos(mes)}-${dos(dia)}T${dos(Math.floor(delDia / 3600))}:${dos(Math.floor((delDia % 3600) / 60))}:${dos(delDia % 60)}Z`;
}

/** Segundos desde 1970 de una cadena `AAAA-MM-DDTHH:mm:ssZ`, con aritmética propia. */
function segundosDe(texto: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(texto);
  if (m === null) throw new Error(`formato inesperado: ${texto}`);
  const [anio, mes, dia, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  return diasDesdeCivil(anio, mes, dia) * 86_400 + h * 3600 + mi * 60 + s;
}

// ------------------------------------------------------------------------------------------------
// Oráculo de motivo
// ------------------------------------------------------------------------------------------------

const LIMITE = 500;

/** El prefijo más largo, en puntos de código, que cabe en 500 unidades UTF-16. Nunca parte un par sustituto. */
function prefijoMaximo(texto: string): string {
  let unidades = 0;
  let salida = '';
  for (const puntoDeCodigo of texto) {
    if (unidades + puntoDeCodigo.length > LIMITE) break;
    salida += puntoDeCodigo;
    unidades += puntoDeCodigo.length;
  }
  return salida;
}

const SUSTITUTO_SUELTO = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const esEnBlanco = (texto: string): boolean => texto.trim() === '';

// ------------------------------------------------------------------------------------------------
// Generadores
// ------------------------------------------------------------------------------------------------

const ESTADOS = ['aprobado', 'rechazado', 'no_verificado'] as const;

/** Un instante a partir de una fecha del calendario. El día se acota al del mes. */
function instanteDe(anio: number, mes: number, dia: number, segundosDelDia: number, milisegundos: number): number {
  return diasDesdeCivil(anio, mes, Math.min(dia, diasDelMes(anio, mes))) * MS_POR_DIA + segundosDelDia * 1000 + milisegundos;
}

/** Instantes válidos: realistas, de cualquier año de 0000 a 9999, en los bordes del dominio, en los límites de un segundo y en fechas del calendario (bisiestos, fin de mes y de año). */
const arbInstanteValido: fc.Arbitrary<number> = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 1_577_836_800_000, max: 2_240_000_000_000 }) },
  { weight: 3, arbitrary: fc.integer({ min: MS_MINIMO, max: MS_MAXIMO }) },
  {
    weight: 1,
    arbitrary: fc.constantFrom(MS_MINIMO, MS_MINIMO + 1, MS_MINIMO + 999, MS_MINIMO + 1000, MS_MAXIMO, MS_MAXIMO - 1, MS_MAXIMO - 999, MS_MAXIMO - 1000, 0, -1, 1, 999, 1000, 1001, -999, -1000, -1001),
  },
  { weight: 2, arbitrary: fc.tuple(fc.integer({ min: -2_000_000_000, max: 4_000_000_000 }), fc.constantFrom(0, 1, 500, 998, 999)).map(([s, ms]) => s * 1000 + ms) },
  {
    weight: 3,
    arbitrary: fc
      .record({
        anio: fc.oneof(fc.integer({ min: 0, max: 9999 }), fc.constantFrom(0, 1, 99, 100, 399, 400, 1600, 1900, 2000, 2024, 2100, 9999)),
        mes: fc.integer({ min: 1, max: 12 }),
        dia: fc.oneof(fc.integer({ min: 1, max: 31 }), fc.constant(31)),
        segundos: fc.oneof(fc.integer({ min: 0, max: 86_399 }), fc.constantFrom(0, 86_399)),
        ms: fc.constantFrom(0, 1, 500, 999),
      })
      .map(({ anio, mes, dia, segundos, ms }) => instanteDe(anio, mes, dia, segundos, ms)),
  },
);

/** Instantes que no están en el dominio válido o no son números finitos. */
const INVALIDOS: readonly unknown[] = [
  Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, MS_MINIMO - 1, MS_MINIMO - 1000, MS_MAXIMO + 1, MS_MAXIMO + 1000, 1e300, -1e300, 8.64e15, -8.64e15, 9e15,
  '1', null, undefined, {}, true, [],
];
const arbInstanteInvalido = fc.constantFrom(...INVALIDOS);

const FICHAS = ['a', 'b', 'Z', ' ', 'ñ', 'á', 'é', 'ü', 'Ú', '—', '日', '本', '😀', '🌧', '🔥', '𝒜'] as const;

/** Texto de exactamente `unidades` unidades UTF-16: fichas elegidas y relleno con 'a'. */
function conUnidades(unidades: number, fichas: readonly string[]): string {
  let texto = '';
  for (const ficha of fichas) {
    if (texto.length + ficha.length > unidades) break;
    texto += ficha;
  }
  return texto + 'a'.repeat(unidades - texto.length);
}

/** Motivos: vacíos, en blanco, de un carácter, con acentos y emojis, de 499, 500 y 501 unidades, y más largos. */
const arbMotivo: fc.Arbitrary<string> = fc.oneof(
  { weight: 2, arbitrary: fc.constantFrom('', ' ', '   ', '\n\t ', 'x', 'ñ', '😀', 'Motivo breve', 'añadido:cifra "15 mm"') },
  { weight: 3, arbitrary: fc.array(fc.constantFrom(...FICHAS), { maxLength: 700 }).map((f) => f.join('')) },
  {
    weight: 4,
    arbitrary: fc.tuple(fc.constantFrom(1, 2, 3, 10, 100, 498, 499, 500, 501, 502, 503, 700, 1000, 2000), fc.array(fc.constantFrom(...FICHAS), { maxLength: 1000 })).map(([n, f]) => conUnidades(n, f)),
  },
  { weight: 2, arbitrary: fc.constantFrom('😀'.repeat(249), '😀'.repeat(250), '😀'.repeat(251), '😀'.repeat(300), `a${'😀'.repeat(250)}`, `${'a'.repeat(499)}😀`, `${'a'.repeat(498)}😀`, `${'a'.repeat(500)}😀`) },
);

const arbResultado: fc.Arbitrary<ResultadoVerificacion> = fc.oneof(
  fc.constant<ResultadoVerificacion>({ estado: 'aprobado' }),
  arbMotivo.map((motivo): ResultadoVerificacion => ({ estado: 'rechazado', motivo })),
  arbMotivo.map((motivo): ResultadoVerificacion => ({ estado: 'no_verificado', motivo })),
);

// ------------------------------------------------------------------------------------------------
// Lo que dice el Requisito 12.8 de un registro
// ------------------------------------------------------------------------------------------------

/** Comprueba, contra el resultado recibido y el instante, lo que exige el Requisito 12.8. `resultado` y `instante` son los valores con que se llamó. */
function comprobarRegistro(resultado: ResultadoVerificacion, instante: number, registro: RegistroVerificacion | undefined, donde: string): void {
  expect(registro, `${donde}: hay registro con un instante válido`).toBeDefined();
  const r = registro as RegistroVerificacion;
  // Estado
  expect(r.estado, `${donde}: estado`).toBe(resultado.estado);
  // Fecha y hora: UTC, precisión de segundos, sin fracción, truncada hacia abajo.
  expect(r.verificadoEn, `${donde}: formato`).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  expect(r.verificadoEn, `${donde}: sin fracción de segundo`).not.toContain('.');
  expect(r.verificadoEn, `${donde}: el instante truncado al segundo, calculado aparte`).toBe(fechaEsperada(instante));
  expect(segundosDe(r.verificadoEn), `${donde}: truncada hacia abajo`).toBe(Math.floor(instante / 1000));
  expect(segundosDe(r.verificadoEn) * 1000, `${donde}: no es posterior al instante real`).toBeLessThanOrEqual(instante);
  expect(instante - segundosDe(r.verificadoEn) * 1000, `${donde}: se pierde menos de un segundo`).toBeLessThan(1000);
  // Motivo
  const motivo = r.motivo;
  const original = 'motivo' in resultado && typeof resultado.motivo === 'string' ? resultado.motivo : undefined;
  if (motivo !== undefined) {
    expect(typeof motivo, `${donde}: el motivo es texto`).toBe('string');
    expect(motivo.length, `${donde}: 500 unidades UTF-16 como máximo`).toBeLessThanOrEqual(LIMITE);
    expect(Array.from(motivo).length, `${donde}: 500 puntos de código como máximo`).toBeLessThanOrEqual(LIMITE);
    expect(SUSTITUTO_SUELTO.test(motivo), `${donde}: sin pares sustitutos partidos`).toBe(false);
  }
  if (resultado.estado === 'rechazado') {
    expect(motivo, `${donde}: un rechazo siempre tiene motivo`).toBeDefined();
    expect((motivo as string).length, `${donde}: el motivo del rechazo no está vacío`).toBeGreaterThan(0);
  }
  if (original !== undefined && !esEnBlanco(original) && motivo !== undefined) {
    if (original.length <= LIMITE) expect(motivo, `${donde}: un motivo de hasta 500 unidades se conserva`).toBe(original);
    else {
      expect(motivo, `${donde}: un motivo más largo se recorta conservando el principio`).toBe(prefijoMaximo(original));
      expect(original.startsWith(motivo), `${donde}: el recorte es un prefijo`).toBe(true);
      expect(motivo.length, `${donde}: no se recorta más de lo necesario`).toBeGreaterThanOrEqual(LIMITE - 1);
    }
  }
}

// ------------------------------------------------------------------------------------------------
// Property 25
// ------------------------------------------------------------------------------------------------

describe('Property 25: registro de verificación (registrarVerificacion)', () => {
  // Feature: teletexto-2-0
  // Property 25: Registro de verificación
  // Validates: Requirements 12.8
  it('Feature: teletexto-2-0, Property 25: Registro de verificación. Validates: Requirements 12.8', () => {
    // El dominio de fechas y el cálculo propio son coherentes: constantes conocidas y ida y vuelta entre calendario y días.
    expect(MS_MINIMO).toBe(-62_167_219_200_000);
    expect(MS_MAXIMO).toBe(253_402_300_799_999);
    expect(fechaEsperada(0)).toBe('1970-01-01T00:00:00Z');
    expect(fechaEsperada(-1)).toBe('1969-12-31T23:59:59Z');
    expect(fechaEsperada(1_000_000_000_000)).toBe('2001-09-09T01:46:40Z');
    expect(fechaEsperada(951_782_400_000)).toBe('2000-02-29T00:00:00Z');
    expect(fechaEsperada(1_709_164_800_000)).toBe('2024-02-29T00:00:00Z');
    expect(fechaEsperada(MS_MINIMO)).toBe('0000-01-01T00:00:00Z');
    expect(fechaEsperada(MS_MAXIMO)).toBe('9999-12-31T23:59:59Z');
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 9999 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 31 }), (anio, mes, dia) => {
        const d = Math.min(dia, diasDelMes(anio, mes));
        expect(civilDesdeDias(diasDesdeCivil(anio, mes, d))).toEqual({ anio, mes, dia: d });
      }),
      { numRuns: 100 },
    );

    // 1. Para todo resultado de verificación (aprobado, rechazado o no verificado, con motivos vacíos, de un carácter, con acentos y emojis, de 499, 500 y 501 unidades y más largos) y todo instante válido
    //    (años 0000 a 9999, límites de segundo, bisiestos y fines de mes y de año): el registro tiene el estado del resultado, la fecha y hora UTC con precisión de segundos (sin fracción, truncada hacia abajo,
    //    nunca posterior al instante real), y un motivo de 500 unidades UTF-16 o menos, no vacío si el estado es "rechazado", conservado si cabe, y recortado conservando su inicio sin partir un par sustituto.
    fc.assert(
      fc.property(arbResultado, arbInstanteValido, (resultado, instante) => {
        comprobarRegistro(resultado, instante, registrarVerificacion(resultado, instante), `${resultado.estado} en ${instante}`);
      }),
      { numRuns: 100 },
    );

    // 2. Los límites del motivo, en cada muestra: 499, 500 y 501 unidades UTF-16, con letras, con emojis y con el corte justo en medio de un par sustituto.
    fc.assert(
      fc.property(fc.constantFrom('rechazado', 'no_verificado'), arbInstanteValido, fc.array(fc.constantFrom(...FICHAS), { maxLength: 400 }), (estado, instante, fichas) => {
        for (const unidades of [1, 498, 499, 500, 501, 502]) {
          const motivo = conUnidades(unidades, fichas);
          expect(motivo).toHaveLength(unidades);
          const resultado = { estado, motivo } as ResultadoVerificacion;
          comprobarRegistro(resultado, instante, registrarVerificacion(resultado, instante), `${unidades} unidades`);
        }
        // Un emoji (dos unidades) que empieza en la unidad 500 queda entero fuera; uno que empieza en la 499 se quita entero.
        for (const relleno of [498, 499, 500]) {
          const motivo = `${'a'.repeat(relleno)}😀😀`;
          const resultado = { estado, motivo } as ResultadoVerificacion;
          comprobarRegistro(resultado, instante, registrarVerificacion(resultado, instante), `${relleno} letras y emojis`);
        }
        const exacto = 'a'.repeat(500);
        expect((registrarVerificacion({ estado, motivo: exacto } as ResultadoVerificacion, instante) as RegistroVerificacion).motivo).toBe(exacto);
        expect((registrarVerificacion({ estado, motivo: `${exacto}b` } as ResultadoVerificacion, instante) as RegistroVerificacion).motivo).toBe(exacto);
      }),
      { numRuns: 100 },
    );

    // 3. Orden temporal de las fechas: con instantes cada vez mayores, la fecha del registro nunca retrocede (se compara como texto y como segundos), y dos instantes del mismo segundo dan la misma fecha.
    fc.assert(
      fc.property(fc.array(arbInstanteValido, { minLength: 2, maxLength: 12 }), arbResultado, (instantes, resultado) => {
        const orden = [...instantes].sort((a, b) => a - b);
        const fechas = orden.map((ms) => (registrarVerificacion(resultado, ms) as RegistroVerificacion).verificadoEn);
        for (let i = 1; i < fechas.length; i++) {
          expect((fechas[i - 1] as string) <= (fechas[i] as string), `${orden[i - 1]} y ${orden[i]}`).toBe(true);
          expect(segundosDe(fechas[i - 1] as string) <= segundosDe(fechas[i] as string)).toBe(true);
          if (Math.floor((orden[i - 1] as number) / 1000) === Math.floor((orden[i] as number) / 1000)) expect(fechas[i - 1]).toBe(fechas[i]);
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 25: decisiones y contrato actual de la implementación (NO son el Requisito 12.8)', () => {
  // Lo que sigue lo decide `registro.ts` y el requisito no lo dice. Se prueba para que un cambio sea consciente; si el equipo decide otra cosa, se ajusta aquí.

  it('un sustituto suelto (sin pareja) en el límite se conserva como cualquier otro carácter: el recorte solo quita un par completo', () => {
    fc.assert(
      fc.property(fc.constantFrom('\uD83D', '\uDE00'), fc.constantFrom('rechazado', 'no_verificado'), arbInstanteValido, (suelto, estado, instante) => {
        const motivo = `${'a'.repeat(499)}${suelto}${'b'.repeat(20)}`;
        const registro = registrarVerificacion({ estado, motivo } as ResultadoVerificacion, instante) as RegistroVerificacion;
        expect(registro.motivo).toBe(prefijoMaximo(motivo));
        expect(registro.motivo).toHaveLength(500);
        expect(registro.motivo).toBe(motivo.slice(0, 500));
      }),
      { numRuns: 100 },
    );
  });
  it('con un instante inválido (no numérico, no finito o fuera de los años 0000 a 9999) no hay registro, para los tres estados', () => {
    fc.assert(
      fc.property(arbResultado, arbInstanteInvalido, (resultado, instante) => {
        expect(fechaEsperada(instante)).toBeUndefined();
        expect(registrarVerificacion(resultado, instante as number)).toBeUndefined();
      }),
      { numRuns: 100 },
    );
    for (const limite of [MS_MINIMO, MS_MAXIMO]) expect(registrarVerificacion({ estado: 'aprobado' }, limite)).toBeDefined();
    expect(registrarVerificacion({ estado: 'aprobado' }, MS_MINIMO - 1)).toBeUndefined();
    expect(registrarVerificacion({ estado: 'aprobado' }, MS_MAXIMO + 1)).toBeUndefined();
  });

  it('un instante que no es un entero se trunca hacia abajo al segundo, también antes de 1970', () => {
    fc.assert(
      fc.property(fc.integer({ min: -2_000_000_000, max: 4_000_000_000 }), fc.double({ min: 0, max: 0.999, noNaN: true }), (segundos, fraccion) => {
        const instante = segundos * 1000 + fraccion * 1000;
        const registro = registrarVerificacion({ estado: 'aprobado' }, instante) as RegistroVerificacion;
        expect(registro.verificadoEn).toBe(fechaEsperada(instante));
        expect(segundosDe(registro.verificadoEn)).toBe(Math.floor(instante / 1000));
      }),
      { numRuns: 100 },
    );
    expect((registrarVerificacion({ estado: 'aprobado' }, -0.5) as RegistroVerificacion).verificadoEn).toBe('1969-12-31T23:59:59Z');
    expect((registrarVerificacion({ estado: 'aprobado' }, 1500.7) as RegistroVerificacion).verificadoEn).toBe('1970-01-01T00:00:01Z');
  });

  it('"aprobado" no lleva motivo, aunque el resultado recibido traiga uno', () => {
    fc.assert(
      fc.property(arbInstanteValido, arbMotivo, (instante, motivo) => {
        const registro = registrarVerificacion({ estado: 'aprobado' }, instante) as RegistroVerificacion;
        expect('motivo' in registro).toBe(false);
        expect(Object.keys(registro).sort()).toEqual(['estado', 'verificadoEn']);
        const conMotivo = registrarVerificacion({ estado: 'aprobado', motivo } as unknown as ResultadoVerificacion, instante) as RegistroVerificacion;
        expect('motivo' in conMotivo).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it('"rechazado" y "no_verificado" siempre llevan motivo: uno en blanco, ausente o que no es texto se reemplaza por "motivo no disponible"', () => {
    const SIN_MOTIVO: readonly unknown[] = [undefined, null, '', ' ', '   ', '\n\t ', 5, {}, [], true];
    fc.assert(
      fc.property(fc.constantFrom('rechazado', 'no_verificado'), fc.constantFrom(...SIN_MOTIVO), arbInstanteValido, (estado, motivo, instante) => {
        const resultado = (motivo === undefined ? { estado } : { estado, motivo }) as unknown as ResultadoVerificacion;
        const registro = registrarVerificacion(resultado, instante) as RegistroVerificacion;
        expect(registro.estado).toBe(estado);
        expect(registro.motivo).toBe('motivo no disponible');
        expect(Object.keys(registro).sort()).toEqual(['estado', 'motivo', 'verificadoEn']);
      }),
      { numRuns: 100 },
    );
    fc.assert(
      fc.property(fc.constantFrom('rechazado', 'no_verificado'), arbMotivo, arbInstanteValido, (estado, motivo, instante) => {
        const registro = registrarVerificacion({ estado, motivo } as ResultadoVerificacion, instante) as RegistroVerificacion;
        expect(registro.motivo).toBeDefined();
        expect((registro.motivo as string).length).toBeGreaterThan(0);
        if (esEnBlanco(motivo)) expect(registro.motivo).toBe('motivo no disponible');
      }),
      { numRuns: 100 },
    );
  });

  it('el registro es un objeto congelado, que se escribe como JSON sin pérdida, y no se modifica el resultado recibido (congelado)', () => {
    fc.assert(
      fc.property(arbResultado, arbInstanteValido, (resultado, instante) => {
        const congelado = Object.freeze({ ...resultado });
        const copia = JSON.stringify(congelado);
        const registro = registrarVerificacion(congelado, instante) as RegistroVerificacion;
        expect(Object.isFrozen(registro)).toBe(true);
        expect(JSON.parse(JSON.stringify(registro))).toEqual(registro);
        expect(JSON.stringify(congelado)).toBe(copia);
        expect(registrarVerificacion(congelado, instante)).toEqual(registro);
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 25: integración con resultados reales de verificar (NO es el oráculo de la propiedad)', () => {
  // Aquí SÍ se usa `verificar`, solo para obtener resultados reales. Lo esperado del registro sigue saliendo del resultado recibido y del instante, no de `verificar`.

  const FIJO = { ahora: () => 1_800_000_000_000 };
  const aviso = (textoOriginal: string): AvisoVerificable => ({ textoOriginal, recomendaciones: [] });

  it('un resultado aprobado, uno rechazado y uno no verificado reales dan un registro válido', () => {
    const casos: [string, ResultadoVerificacion][] = [
      ['aprobado', verificar(aviso('Se afecta Puno y Cusco.'), 'Se afecta Puno.', FIJO)],
      ['rechazado', verificar(aviso('Se afecta Puno.'), 'Se afecta Cusco.', FIJO)],
      ['no_verificado', verificar(aviso('Se afecta Puno.'), '', FIJO)],
    ];
    expect(casos.map(([, r]) => r.estado)).toEqual(['aprobado', 'rechazado', 'no_verificado']);
    for (const [nombre, resultado] of casos) {
      for (const instante of [0, 1_800_000_000_000, MS_MINIMO, MS_MAXIMO]) comprobarRegistro(resultado, instante, registrarVerificacion(resultado, instante), nombre);
    }
  });

  it('un rechazo con muchos hallazgos (motivo largo) da un registro de 500 unidades como máximo que conserva el inicio', () => {
    const muchas = Array.from({ length: 50 }, (_, i) => `Se registran ${i + 10} mm en la zona.`).join(' ');
    const resultado = verificar(aviso('Se afecta Puno.'), muchas, FIJO);
    expect(resultado.estado).toBe('rechazado');
    comprobarRegistro(resultado, 1_800_000_000_000, registrarVerificacion(resultado, 1_800_000_000_000), 'rechazo largo');
  });

  it('para cualquier aviso y resumen, el resultado de verificar siempre da un registro válido', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 300 }), fc.string({ maxLength: 300 }), arbInstanteValido, (textoAviso, resumen, instante) => {
        const resultado = verificar(aviso(textoAviso), resumen, FIJO);
        comprobarRegistro(resultado, instante, registrarVerificacion(resultado, instante), `${resultado.estado}`);
      }),
      { numRuns: 100 },
    );
    fc.assert(
      fc.property(fc.anything(), fc.anything(), arbInstanteValido, (a, r, instante) => {
        const resultado = verificar(a as AvisoVerificable, r as string, FIJO);
        comprobarRegistro(resultado, instante, registrarVerificacion(resultado, instante), `${resultado.estado}`);
      }),
      { numRuns: 100 },
    );
  });

  it('todos los estados posibles de verificar se registran con los tres valores del tipo EstadoVerificacion', () => {
    const vistos = new Set<string>();
    fc.assert(
      fc.property(fc.constantFrom('Se afecta Puno.', 'Se afecta Cusco.', ''), fc.constantFrom('Se afecta Puno.', 'Se afecta Cusco. Hay 5 mm.', '', '  '), (textoAviso, resumen) => {
        const resultado = verificar(aviso(textoAviso), resumen, FIJO);
        const registro = registrarVerificacion(resultado, 1_800_000_000_000) as RegistroVerificacion;
        vistos.add(registro.estado);
        expect(ESTADOS).toContain(registro.estado);
      }),
      { numRuns: 100 },
    );
    expect([...vistos].sort()).toEqual([...ESTADOS].sort());
  });
});
