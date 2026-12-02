import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatLima, formatLimaConSegundos, NO_DISPONIBLE } from './dates.ts';

// Tareas 4.2 y 4.3. Property 13 (formato de fechas; Requisitos 9.2, 9.3, 7.3 y 4.8) y Property 14 (formato del reloj de la Portada;
// Requisitos 1.7 y 1.8), sobre `formatLima` y `formatLimaConSegundos`.
//
// Alcance: las dos funciones puras. Los Requisitos 7.3, 4.8 y 9.3 hablan de pantallas (la última sincronización, la vigencia de una
// alerta, "los demás campos sin modificación"): esas partes se prueban con las vistas. De la Property 14 queda para la tarea 7.5 el
// programador del tick alineado al segundo (`useReloj`), que todavía no existe: aquí solo se prueba lo que muestra el reloj, es
// decir, el truncado al segundo, que es lo que acota a menos de 1 s la diferencia con el reloj inyectado.
//
// Oráculos independientes de la implementación:
//   - Property 13: aritmética civil sobre los componentes (restar 5 horas con acarreo a día, mes y año) con un calendario escrito en
//     esta prueba, sin `Date`. Como segunda comprobación, el cruce con `Date.parse` y `getUTC*` (comparte con producción solo el último paso).
//   - Property 14: un lector inverso del texto mostrado, que lo convierte otra vez en milisegundos, y la función `Math.floor`.
//
// Dominio (decisiones aprobadas en el análisis):
//   - Los instantes se aceptan desde 0000-01-01T05:00:00Z, el primero cuya hora de Perú cae en el año 0000. Las cinco primeras
//     horas del año 0000 son válidas por esquema pero en Perú serían el año -1: dan "No disponible", y se prueban aparte.
//   - Los desfases horarios (`-05:00`) y cualquier texto que no sea UTC con sufijo Z dan "No disponible": es lo que fija el esquema
//     `fechaHoraUtc`, aunque el Requisito 9.2 mencione "otra zona horaria".
//   - Para el reloj, el instante llega hasta el año 9999 en hora de Perú, es decir, hasta 10000-01-01T04:59:59.999Z en UTC. Esos
//     últimos instantes no tienen una fecha ISO de cuatro dígitos, así que no se comparan con `formatLima`.
//
// La zona horaria del proceso no influye: se comprobó ejecutando esta prueba con TZ=America/Los_Angeles (ver el informe de la tarea).

// ------------------------------------------------------------------------------------------------
// Calendario y componentes (escritos aquí, sin `Date`)
// ------------------------------------------------------------------------------------------------

const MS_POR_HORA = 3_600_000;
const DESFASE_PERU_MS = 5 * MS_POR_HORA;
const TEXTO_NO_DISPONIBLE = 'No disponible';

const esBisiesto = (anio: number): boolean => (anio % 4 === 0 && anio % 100 !== 0) || anio % 400 === 0;
const diasEnMes = (anio: number, mes: number): number => (mes === 2 ? (esBisiesto(anio) ? 29 : 28) : [4, 6, 9, 11].includes(mes) ? 30 : 31);
const dos = (n: number): string => String(n).padStart(2, '0');
const cuatro = (n: number): string => String(n).padStart(4, '0');

interface Componentes {
  anio: number;
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
  segundo: number;
  milisegundos: number;
  /** Cuántos dígitos de milisegundos se escriben: 0 (ninguno), 1, 2 o 3. */
  digitos: number;
}

/** Fecha y hora UTC ISO 8601 con sufijo Z, con 0 a 3 dígitos de fracción de segundo. */
function aIso(c: Componentes): string {
  const fraccion = c.digitos === 0 ? '' : `.${String(c.milisegundos).padStart(3, '0').slice(0, c.digitos)}`;
  return `${cuatro(c.anio)}-${dos(c.mes)}-${dos(c.dia)}T${dos(c.hora)}:${dos(c.minuto)}:${dos(c.segundo)}${fraccion}Z`;
}

/**
 * Oráculo 1: resta 5 horas a los componentes con acarreo a día, mes y año, y da el texto `DD/MM/AAAA HH:mm`. Si el año de Perú
 * queda por debajo de 0000, es "No disponible". No usa `Date`.
 */
function esperadoLima(c: Componentes): string {
  let { anio, mes, dia, hora } = c;
  hora -= 5;
  if (hora < 0) {
    hora += 24;
    dia -= 1;
    if (dia < 1) {
      mes -= 1;
      if (mes < 1) {
        mes = 12;
        anio -= 1;
      }
      dia = diasEnMes(anio, mes);
    }
  }
  if (anio < 0) return TEXTO_NO_DISPONIBLE;
  return `${dos(dia)}/${dos(mes)}/${cuatro(anio)} ${dos(hora)}:${dos(c.minuto)}`;
}

/** Oráculo 2: el mismo texto a partir de `Date.parse` y los campos UTC del instante restado 5 horas. Solo para años de cuatro dígitos. */
function esperadoConDate(iso: string): string {
  const d = new Date(Date.parse(iso) - DESFASE_PERU_MS);
  return `${dos(d.getUTCDate())}/${dos(d.getUTCMonth() + 1)}/${cuatro(d.getUTCFullYear())} ${dos(d.getUTCHours())}:${dos(d.getUTCMinutes())}`;
}

/** Las cinco primeras horas del año 0000, que en Perú serían del año -1. */
const antesDelDominio = (c: Componentes): boolean => c.anio === 0 && c.mes === 1 && c.dia === 1 && c.hora < 5;

// ------------------------------------------------------------------------------------------------
// Generadores
// ------------------------------------------------------------------------------------------------

/** Años de cuatro dígitos, con peso en los límites de siglo, de los bisiestos y de los extremos 0000 y 9999. */
const ANIOS_LIMITE = [0, 1, 3, 4, 99, 100, 399, 400, 1899, 1900, 1969, 1970, 1999, 2000, 2023, 2024, 2026, 2027, 2028, 2099, 2100, 9998, 9999];
const arbAnio = fc.oneof({ weight: 3, arbitrary: fc.constantFrom(...ANIOS_LIMITE) }, { weight: 4, arbitrary: fc.integer({ min: 0, max: 9999 }) });

/** Un instante UTC como componentes de calendario válidos (el día siempre existe en ese mes y año), con peso en los bordes de cada campo. */
const arbComponentes: fc.Arbitrary<Componentes> = fc.tuple(arbAnio, fc.integer({ min: 1, max: 12 })).chain(([anio, mes]) => {
  const dias = diasEnMes(anio, mes);
  return fc.record({
    anio: fc.constant(anio),
    mes: fc.constant(mes),
    dia: fc.oneof({ weight: 2, arbitrary: fc.constantFrom(1, 28, dias) }, { weight: 3, arbitrary: fc.integer({ min: 1, max: dias }) }),
    hora: fc.oneof({ weight: 2, arbitrary: fc.constantFrom(0, 4, 5, 19, 23) }, { weight: 3, arbitrary: fc.integer({ min: 0, max: 23 }) }),
    minuto: fc.oneof({ weight: 1, arbitrary: fc.constantFrom(0, 59) }, { weight: 3, arbitrary: fc.integer({ min: 0, max: 59 }) }),
    segundo: fc.oneof({ weight: 1, arbitrary: fc.constantFrom(0, 59) }, { weight: 3, arbitrary: fc.integer({ min: 0, max: 59 }) }),
    milisegundos: fc.oneof({ weight: 1, arbitrary: fc.constantFrom(0, 1, 500, 999) }, { weight: 3, arbitrary: fc.integer({ min: 0, max: 999 }) }),
    digitos: fc.integer({ min: 0, max: 3 }),
  });
});

/** 100, 200, 300, 500, ... 9900: los años de siglo que no son divisibles entre 400. */
const SIGLOS_NO_BISIESTOS = Array.from({ length: 99 }, (_, i) => (i + 1) * 100).filter((anio) => anio % 400 !== 0);

/** Fechas que NO son una fecha UTC ISO 8601 válida, por construcción: a partir de una válida se rompe una sola regla. */
const MUTACIONES_INVALIDAS: Record<string, (c: Componentes) => string> = {
  sinZ: (c) => aIso(c).slice(0, -1),
  zMinuscula: (c) => `${aIso(c).slice(0, -1)}z`,
  espacioEnLugarDeT: (c) => aIso(c).replace('T', ' '),
  sinSegundos: (c) => `${cuatro(c.anio)}-${dos(c.mes)}-${dos(c.dia)}T${dos(c.hora)}:${dos(c.minuto)}Z`,
  cuatroDecimales: (c) => `${aIso({ ...c, digitos: 0 }).slice(0, -1)}.1234Z`,
  puntoSinDigitos: (c) => `${aIso({ ...c, digitos: 0 }).slice(0, -1)}.Z`,
  soloFecha: (c) => aIso(c).slice(0, 10),
  desfaseNegativo: (c) => `${aIso({ ...c, digitos: 0 }).slice(0, -1)}-05:00`,
  desfasePositivo: (c) => `${aIso({ ...c, digitos: 0 }).slice(0, -1)}+00:00`,
  mes13: (c) => `${cuatro(c.anio)}-13-${dos(c.dia)}T${dos(c.hora)}:${dos(c.minuto)}:${dos(c.segundo)}Z`,
  mes00: (c) => `${cuatro(c.anio)}-00-${dos(c.dia)}T${dos(c.hora)}:${dos(c.minuto)}:${dos(c.segundo)}Z`,
  dia00: (c) => `${cuatro(c.anio)}-${dos(c.mes)}-00T${dos(c.hora)}:${dos(c.minuto)}:${dos(c.segundo)}Z`,
  dia32: (c) => `${cuatro(c.anio)}-${dos(c.mes)}-32T${dos(c.hora)}:${dos(c.minuto)}:${dos(c.segundo)}Z`,
  // Un año que no es bisiesto: el 29 de febrero no existe.
  febrero29SinBisiesto: (c) => `${cuatro(c.anio % 4 === 0 ? c.anio + 1 : c.anio)}-02-29T${dos(c.hora)}:${dos(c.minuto)}:${dos(c.segundo)}Z`,
  // Un siglo que no es divisible entre 400 (1900, 2100, ...): tampoco es bisiesto, aunque sea divisible entre 4.
  febrero29EnSigloNoBisiesto: (c) => `${cuatro(SIGLOS_NO_BISIESTOS[c.anio % SIGLOS_NO_BISIESTOS.length] as number)}-02-29T${dos(c.hora)}:${dos(c.minuto)}:${dos(c.segundo)}Z`,
  // El día 31 de abril, junio, septiembre o noviembre.
  dia31EnMesDe30: (c) => `${cuatro(c.anio)}-${dos([4, 6, 9, 11][c.mes % 4] as number)}-31T${dos(c.hora)}:${dos(c.minuto)}:${dos(c.segundo)}Z`,
  hora24: (c) => `${cuatro(c.anio)}-${dos(c.mes)}-${dos(c.dia)}T24:${dos(c.minuto)}:${dos(c.segundo)}Z`,
  minuto60: (c) => `${cuatro(c.anio)}-${dos(c.mes)}-${dos(c.dia)}T${dos(c.hora)}:60:${dos(c.segundo)}Z`,
  segundo60: (c) => `${cuatro(c.anio)}-${dos(c.mes)}-${dos(c.dia)}T${dos(c.hora)}:${dos(c.minuto)}:60Z`,
  espacioAlInicio: (c) => ` ${aIso(c)}`,
  espacioAlFinal: (c) => `${aIso(c)} `,
  saltoDeLineaAlFinal: (c) => `${aIso(c)}\n`,
  tabulacionAlInicio: (c) => `\t${aIso(c)}`,
  anioDeCincoDigitos: (c) => `1${aIso(c)}`,
  anioDeTresDigitos: (c) => aIso(c).slice(1),
  digitosDeAnchoCompleto: (c) => `${String.fromCharCode(0xff10 + Number(cuatro(c.anio)[0]))}${aIso(c).slice(1)}`,
  vacia: () => '',
  soloEspacios: () => '   ',
};


/** Cadenas cualesquiera (cualquier carácter), sin las que por casualidad tengan la forma de una fecha UTC ISO. */
const FORMA_DE_FECHA_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const arbTextoLibre: fc.Arbitrary<string> = fc.string({ unit: 'binary', maxLength: 40 }).filter((s) => !FORMA_DE_FECHA_UTC.test(s));

/** Valores que no son texto, como pueden llegar de datos externos mal formados. */
const arbNoTexto: fc.Arbitrary<unknown> = fc.oneof(fc.constant(null), fc.constant(undefined), fc.integer(), fc.double(), fc.boolean(), fc.array(fc.integer(), { maxLength: 3 }));

// ------------------------------------------------------------------------------------------------
// Property 13
// ------------------------------------------------------------------------------------------------

describe('Property 13: formato de fechas (formatLima)', () => {
  // Feature: teletexto-2-0
  // Property 13: Formato de fechas
  // Validates: Requirements 9.2, 9.3, 7.3, 4.8
  it('Feature: teletexto-2-0, Property 13: Formato de fechas. Validates: Requirements 9.2, 9.3, 7.3, 4.8', () => {
    // 1. Todo instante UTC válido del dominio: DD/MM/AAAA HH:mm con la hora de Perú (UTC-5), con el acarreo correcto de día, mes y año.
    fc.assert(
      fc.property(
        arbComponentes.filter((c) => !antesDelDominio(c)),
        (c) => {
          const iso = aIso(c);
          const texto = formatLima(iso);
          expect(texto, iso).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
          expect(texto, `${iso}: resta de 5 horas con acarreo`).toBe(esperadoLima(c));
          expect(texto, `${iso}: cruce con Date`).toBe(esperadoConDate(iso));
          const hora = Number(texto.slice(11, 13));
          expect(hora, iso).toBeGreaterThanOrEqual(0);
          expect(hora, iso).toBeLessThanOrEqual(23); // reloj de 24 horas: nunca "24:00"
          // Los milisegundos no cambian lo que se muestra: es la misma fecha sin fracción.
          expect(texto, iso).toBe(formatLima(aIso({ ...c, digitos: 0 })));
        },
      ),
      { numRuns: 100 },
    );

    // 2. Las cinco primeras horas del año 0000 son válidas por esquema, pero en Perú serían del año -1: "No disponible".
    fc.assert(
      fc.property(
        arbComponentes.map((c) => ({ ...c, anio: 0, mes: 1, dia: 1, hora: c.hora % 5 })),
        (c) => {
          expect(esperadoLima(c)).toBe(TEXTO_NO_DISPONIBLE);
          expect(formatLima(aIso(c)), aIso(c)).toBe(TEXTO_NO_DISPONIBLE);
        },
      ),
      { numRuns: 100 },
    );

    // 3. Toda cadena que no es una fecha UTC ISO válida: "No disponible". Con cada fecha generada se prueban TODAS las formas de
    //    romperla (una regla cada vez), para que ninguna dependa de que el azar la elija.
    fc.assert(
      fc.property(arbComponentes, (c) => {
        for (const [nombre, romper] of Object.entries(MUTACIONES_INVALIDAS)) {
          const invalida = romper(c);
          expect(formatLima(invalida), `${nombre}: ${JSON.stringify(invalida)}`).toBe(TEXTO_NO_DISPONIBLE);
        }
      }),
      { numRuns: 100 },
    );

    // 3b. Texto libre (cualquier carácter) y valores que no son texto: "No disponible".
    fc.assert(
      fc.property(fc.oneof({ weight: 3, arbitrary: arbTextoLibre }, { weight: 1, arbitrary: arbNoTexto }), (entrada) => {
        expect(formatLima(entrada as string), JSON.stringify(entrada)).toBe(TEXTO_NO_DISPONIBLE);
      }),
      { numRuns: 100 },
    );

    // El texto de "No disponible" es el que fija el Requisito 9.3.
    expect(NO_DISPONIBLE).toBe(TEXTO_NO_DISPONIBLE);
  });
});

// ------------------------------------------------------------------------------------------------
// Property 14
// ------------------------------------------------------------------------------------------------

/** 0000-01-01T05:00:00Z: el primer instante cuya hora de Perú es del año 0000. */
const MINIMO_PERU = Date.parse('0000-01-01T05:00:00.000Z');
/** 9999-12-31T23:59:59.999Z: el último instante con una fecha ISO de cuatro dígitos. */
const MAXIMO_ISO = Date.parse('9999-12-31T23:59:59.999Z');
/** 10000-01-01T04:59:59.999Z: el último instante cuya hora de Perú es del año 9999. */
const MAXIMO_PERU = Date.parse('+010000-01-01T04:59:59.999Z');

/** Instantes en milisegundos: todo el dominio, los bordes de segundo, la época (con negativos) y los extremos. */
const arbInstante: fc.Arbitrary<number> = fc.oneof(
  { weight: 4, arbitrary: fc.integer({ min: MINIMO_PERU, max: MAXIMO_PERU }) },
  { weight: 3, arbitrary: arbComponentes.filter((c) => !antesDelDominio(c)).map((c) => Date.parse(aIso({ ...c, digitos: 3 }))) },
  { weight: 2, arbitrary: fc.integer({ min: -100_000, max: 100_000 }) },
  { weight: 1, arbitrary: fc.constantFrom(MINIMO_PERU, MINIMO_PERU + 999, MINIMO_PERU + 1000, MAXIMO_ISO, MAXIMO_ISO - 999, MAXIMO_PERU, MAXIMO_PERU - 999, 0, -1, 999, 1000) },
);

/**
 * Lector inverso: convierte `DD/MM/AAAA HH:mm:ss` otra vez en milisegundos (en UTC), sumando las 5 horas de Perú. También comprueba que
 * cada campo está en su rango, con el calendario escrito en esta prueba.
 */
function leerMostrado(texto: string): number {
  const partes = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(texto);
  if (partes === null) throw new Error(`El reloj mostró "${texto}", que no es DD/MM/AAAA HH:mm:ss.`);
  const [dia, mes, anio, hora, minuto, segundo] = partes.slice(1).map(Number) as [number, number, number, number, number, number];
  if (mes < 1 || mes > 12 || dia < 1 || dia > diasEnMes(anio, mes) || hora > 23 || minuto > 59 || segundo > 59) {
    throw new Error(`El reloj mostró "${texto}", que tiene un campo fuera de rango.`);
  }
  const fecha = new Date(0);
  fecha.setUTCFullYear(anio, mes - 1, dia); // setUTCFullYear no trata los años 0 a 99 como 19xx
  fecha.setUTCHours(hora, minuto, segundo, 0);
  return fecha.getTime() + DESFASE_PERU_MS;
}

describe('Property 14: formato del reloj de la Portada (formatLimaConSegundos)', () => {
  // Feature: teletexto-2-0
  // Property 14: Formato del reloj de la Portada
  // Validates: Requirements 1.7, 1.8
  it('Feature: teletexto-2-0, Property 14: Formato del reloj de la Portada. Validates: Requirements 1.7, 1.8', () => {
    // Los extremos del dominio son los que se anunciaron en el análisis.
    expect(MINIMO_PERU).toBe(-62_167_201_200_000);
    expect(MAXIMO_ISO).toBe(253_402_300_799_999);
    expect(MAXIMO_PERU).toBe(253_402_318_799_999);

    // 1. Formato DD/MM/AAAA HH:mm:ss en reloj de 24 horas con el instante en UTC-5, y la diferencia con el reloj inyectado, menor a 1 s.
    fc.assert(
      fc.property(arbInstante, (t) => {
        const texto = formatLimaConSegundos(t);
        const mostrado = leerMostrado(texto); // lanza si el formato o algún campo no es válido
        expect(Math.abs(mostrado % 1000), `${t}: se muestra un segundo entero`).toBe(0);
        const diferencia = t - mostrado;
        expect(diferencia, `${t} -> ${texto}: el reloj nunca se adelanta al instante`).toBeGreaterThanOrEqual(0);
        expect(diferencia, `${t} -> ${texto}: la diferencia es menor a 1 s`).toBeLessThan(1000);
        expect(mostrado, `${t} -> ${texto}: truncado al segundo`).toBe(Math.floor(t / 1000) * 1000);
      }),
      { numRuns: 100 },
    );

    // 2. Con instantes consecutivos (1 s de diferencia) el valor mostrado avanza exactamente 1 s, también al cambiar de minuto, hora, día, mes y año.
    fc.assert(
      fc.property(
        arbInstante.filter((t) => t + 1000 <= MAXIMO_PERU),
        (t) => {
          expect(leerMostrado(formatLimaConSegundos(t + 1000)) - leerMostrado(formatLimaConSegundos(t)), String(t)).toBe(1000);
        },
      ),
      { numRuns: 100 },
    );

    // 3. El texto cambia exactamente cuando se cruza un segundo: dentro del mismo segundo no cambia, y al pasar al siguiente, sí.
    fc.assert(
      fc.property(
        arbInstante.filter((t) => t + 5000 <= MAXIMO_PERU),
        fc.integer({ min: 0, max: 5000 }),
        (t, delta) => {
          const mismoSegundo = Math.floor(t / 1000) === Math.floor((t + delta) / 1000);
          expect(formatLimaConSegundos(t) === formatLimaConSegundos(t + delta), `${t} + ${delta}`).toBe(mismoSegundo);
        },
      ),
      { numRuns: 100 },
    );

    // 4. Coincide con `formatLima` en los campos comunes (DD/MM/AAAA HH:mm), para los instantes que tienen fecha ISO de cuatro dígitos.
    fc.assert(
      fc.property(
        arbInstante.filter((t) => t <= MAXIMO_ISO),
        (t) => {
          const iso = new Date(t).toISOString();
          expect(iso, String(t)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
          expect(formatLimaConSegundos(t).slice(0, 16), `${t} (${iso})`).toBe(formatLima(iso));
          expect(formatLima(iso), `${t} (${iso})`).not.toBe(TEXTO_NO_DISPONIBLE);
        },
      ),
      { numRuns: 100 },
    );

    // 5. Fuera del dominio, "No disponible": antes de 0000-01-01T05:00:00Z (año -1 en Perú), después del año 9999 en Perú, y lo que no es un instante.
    fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: -8_640_000_000_000_000, max: MINIMO_PERU - 1 }),
          fc.integer({ min: MAXIMO_PERU + 1, max: 8_640_000_000_000_000 }),
          fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_VALUE, -Number.MAX_VALUE),
        ),
        (t) => {
          expect(formatLimaConSegundos(t), String(t)).toBe(TEXTO_NO_DISPONIBLE);
        },
      ),
      { numRuns: 100 },
    );
  });
});
