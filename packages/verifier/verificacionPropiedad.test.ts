import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { contieneMarcadoresDeInstruccion, extraerCriticos } from './criticos.ts';
import type { ResultadoVerificacion } from './registro.ts';
import { MAX_CARACTERES_AVISO, MAX_CARACTERES_RESUMEN, verificar, type AvisoVerificable } from './verificar.ts';

// Tarea 10.2. Property 21 (verificación de resúmenes aprobados; Requisitos 11.3, 12.1, 12.2, 12.3, 12.4 y 12.9) sobre packages/verifier/verificar.ts.
//
// DOMINIO DE LA PROPIEDAD. El Verificador es determinista y solo detecta lo que su extractor reconoce (ver los LÍMITES CONOCIDOS de verificar.ts): "aprobado" significa "no se detectó ningún
// cambio". Por eso esta propiedad NO afirma nada sobre texto libre ni sobre cambios de significado. Se prueba sobre un dominio cerrado de fragmentos que el extractor actual reconoce (cifras con
// unidad, fechas DD/MM/AAAA, horas HH:mm, los 25 Departamentos, niveles en contexto) y de recomendaciones con sus frases aceptadas. Una prueba de sanidad comprueba que cada fragmento del dominio
// se reconoce como se espera, para que un fallo del generador no se confunda con un fallo de la propiedad.
//
// ORÁCULO INDEPENDIENTE. Cada fragmento se construye con su ETIQUETA escrita aquí (por ejemplo `cifra|12|mm` o `lugar|puno`), y el resumen se construye con fragmentos del aviso, fragmentos nuevos
// y fragmentos modificados. El resultado esperado sale de comparar esas etiquetas (el resumen no puede tener una etiqueta que el aviso no tenga) y de saber qué recomendaciones se dejaron, se quitaron
// o se negaron. No se usa `extraerCriticos`, `verificar` ni ninguna otra función de producción para calcular lo esperado (el extractor solo se usa en la prueba de sanidad del dominio).
//
// REQUISITOS CONTRA DECISIONES DE LA IMPLEMENTACIÓN. El `describe` de la propiedad prueba lo que dicen la Property 21 y los Requisitos: si el resultado es "aprobado", el resumen no tiene datos añadidos ni
// modificados y conserva el 100 % de las recomendaciones; un dato añadido (de cada uno de los cinco tipos), una cifra o fecha modificada, y una recomendación omitida o negada dan "rechazado" con un
// motivo que nombra el tipo de dato o la omisión; y el plazo de 5 s se cumple con el reloj inyectado. Lo que `verificar.ts` decide por su cuenta (los prefijos `añadido:`, `modificado:` y `omision:`,
// cuándo un dato es "añadido" y cuándo "modificado", la ventana de negación de tres palabras, el tratamiento de entradas inválidas y que los resultados estén congelados) va en un `describe` aparte.
// La comprobación positiva (un resumen fiel puede aprobarse) va en otro `describe`: la propiedad exige solo que no se apruebe lo que no debe aprobarse, y que un resumen fiel se apruebe depende de lo que
// el extractor reconoce.
//
// LIMITACIONES (qué NO se prueba aquí)
//   - Lugares fuera del catálogo de los 25 Departamentos, niveles fuera de un contexto reconocido, números en formas desconocidas, instrucciones añadidas que no son recomendaciones del aviso y cambios de
//     significado sin datos críticos: el Verificador no los detecta, y esta prueba no pretende que lo haga.
//   - El motivo de 500 caracteres como máximo y la fecha del registro (Requisito 12.8) son de la Property 25 (registroPropiedad.test.ts). Aquí no se comprueba la longitud del motivo.
//   - El Resumidor_IA, el límite de 1 a 60 palabras, el orquestador y los reintentos (Requisitos 11.1, 11.2, 11.5, 11.6, 11.8 y 12.6) son de la tarea 10.4 y todavía no existen.
//   - El plazo se controla de forma cooperativa con el reloj inyectado: no se prueba el bloqueo de un código síncrono (lo documenta verificar.ts como responsabilidad del orquestador).

// Cada propiedad ejecuta cientos de verificaciones por muestra: con toda la suite en paralelo puede acercarse al límite por defecto de 5 s.
vi.setConfig({ testTimeout: 60_000 });

const T0 = 1_800_000_000_000;
const FIJO = { ahora: () => T0 };

// ------------------------------------------------------------------------------------------------
// El dominio: fragmentos con su etiqueta
// ------------------------------------------------------------------------------------------------

/** Unidades del dominio: cómo se escriben y cómo las identifica el extractor. Solo con '°C' se escriben cifras negativas. */
const UNIDADES = [
  { escrita: 'mm', canon: 'mm', pegada: false },
  { escrita: 'cm', canon: 'cm', pegada: false },
  { escrita: 'km', canon: 'km', pegada: false },
  { escrita: 'm', canon: 'm', pegada: false },
  { escrita: '%', canon: '%', pegada: true },
  { escrita: 'km/h', canon: 'km/h', pegada: false },
  { escrita: '°C', canon: '°c', pegada: false },
] as const;
const INDICE_CELSIUS = 6;

/** Los 25 Departamentos, escritos aquí. */
const DEPARTAMENTOS = [
  'Amazonas', 'Áncash', 'Apurímac', 'Arequipa', 'Ayacucho', 'Cajamarca', 'Callao', 'Cusco', 'Huancavelica', 'Huánuco', 'Ica', 'Junín', 'La Libertad',
  'Lambayeque', 'Lima', 'Loreto', 'Madre de Dios', 'Moquegua', 'Pasco', 'Piura', 'Puno', 'San Martín', 'Tacna', 'Tumbes', 'Ucayali',
] as const;

/** Niveles en contexto: cómo se escriben y qué valor les da el extractor. El color y el nivel son valores distintos. */
const NIVELES = [
  { escrito: 'alerta verde', canon: 'color:verde' },
  { escrito: 'alerta amarilla', canon: 'color:amarillo' },
  { escrito: 'alerta naranja', canon: 'color:naranja' },
  { escrito: 'alerta roja', canon: 'color:rojo' },
  { escrito: 'nivel bajo', canon: 'nivel:bajo' },
  { escrito: 'nivel moderado', canon: 'nivel:moderado' },
  { escrito: 'nivel alto', canon: 'nivel:alto' },
  { escrito: 'nivel muy alto', canon: 'nivel:muy alto' },
] as const;

type Dato =
  | { readonly tipo: 'cifra'; readonly n: number; readonly u: number; readonly neg: boolean }
  | { readonly tipo: 'fecha'; readonly d: number; readonly m: number; readonly a: number }
  | { readonly tipo: 'hora'; readonly h: number; readonly mi: number }
  | { readonly tipo: 'lugar'; readonly i: number }
  | { readonly tipo: 'nivel'; readonly i: number };

const dos = (n: number): string => String(n).padStart(2, '0');

/** Etiqueta del dato, escrita aquí: dos datos son el mismo si y solo si tienen la misma etiqueta. */
function etiqueta(d: Dato): string {
  switch (d.tipo) {
    case 'cifra':
      return `cifra|${d.neg ? '-' : ''}${d.n}|${UNIDADES[d.u]?.canon}`;
    case 'fecha':
      return `fecha|${d.a}-${dos(d.m)}-${dos(d.d)}`;
    case 'hora':
      return `hora|${dos(d.h)}:${dos(d.mi)}`;
    case 'lugar':
      return `lugar|${(DEPARTAMENTOS[d.i] as string).toLowerCase()}`;
    case 'nivel':
      return `nivel|${NIVELES[d.i]?.canon}`;
  }
}

/** Oración del dato, siempre terminada en punto y sin ninguna otra cifra, fecha, hora, lugar o nivel. */
function oracion(d: Dato): string {
  switch (d.tipo) {
    case 'cifra': {
      const unidad = UNIDADES[d.u] as (typeof UNIDADES)[number];
      return `Se registran ${d.neg ? '-' : ''}${d.n}${unidad.pegada ? '' : ' '}${unidad.escrita} en la zona.`;
    }
    case 'fecha':
      return `Vigente hasta el ${dos(d.d)}/${dos(d.m)}/${d.a}.`;
    case 'hora':
      return `Desde las ${dos(d.h)}:${dos(d.mi)}.`;
    case 'lugar':
      return `Se afecta ${DEPARTAMENTOS[d.i]}.`;
    case 'nivel':
      return `Se declara ${NIVELES[d.i]?.escrito}.`;
  }
}

/** Frases de relleno: sin datos críticos, sin palabras de contexto de nivel, sin expresiones relativas, sin negaciones y sin marcadores de instrucción. */
const RELLENOS = ['El viento sopla suave.', 'El cielo se mantiene claro.', 'Las nubes avanzan despacio.', 'El río lleva poca agua.', 'Los caminos siguen abiertos.'] as const;
const RELLENO_BASE = 'El viento sopla suave.';

interface Rec {
  readonly clave: string;
  readonly frases: readonly string[];
}
/** Recomendaciones del dominio, con sus frases aceptadas (ya en minúsculas). */
const RECS: readonly Rec[] = [
  { clave: 'abrigar-ninos', frases: ['abrigue a los niños', 'abrigar a los niños'] },
  { clave: 'proteger-cultivos', frases: ['proteja los cultivos', 'proteger los cultivos'] },
  { clave: 'alejarse-de-rios', frases: ['aléjese de los ríos', 'alejarse de los ríos'] },
  { clave: 'mochila-de-emergencia', frases: ['prepare una mochila de emergencia', 'mochila de emergencia'] },
  { clave: 'mantenerse-informado', frases: ['manténgase informado', 'mantenerse informado'] },
  { clave: 'asegurar-objetos', frases: ['asegure los objetos livianos', 'asegurar los objetos livianos'] },
  { clave: 'guardar-agua', frases: ['guarde agua potable', 'guardar agua potable'] },
  { clave: 'resguardar-animales', frases: ['resguarde a los animales', 'resguardar a los animales'] },
];

const mayuscula = (texto: string): string => texto.charAt(0).toUpperCase() + texto.slice(1);

// ------------------------------------------------------------------------------------------------
// Generadores
// ------------------------------------------------------------------------------------------------

const arbDato: fc.Arbitrary<Dato> = fc.oneof(
  fc.record({ n: fc.integer({ min: 1, max: 95 }), u: fc.nat(UNIDADES.length - 1), neg: fc.boolean() }).map(({ n, u, neg }): Dato => ({ tipo: 'cifra', n, u, neg: neg && u === INDICE_CELSIUS })),
  fc.record({ d: fc.integer({ min: 1, max: 28 }), m: fc.integer({ min: 1, max: 12 }), a: fc.integer({ min: 2025, max: 2027 }) }).map(({ d, m, a }): Dato => ({ tipo: 'fecha', d, m, a })),
  fc.record({ h: fc.integer({ min: 0, max: 23 }), mi: fc.integer({ min: 0, max: 59 }) }).map(({ h, mi }): Dato => ({ tipo: 'hora', h, mi })),
  fc.nat(DEPARTAMENTOS.length - 1).map((i): Dato => ({ tipo: 'lugar', i })),
  fc.nat(NIVELES.length - 1).map((i): Dato => ({ tipo: 'nivel', i })),
);
const arbRelleno = fc.constantFrom(...RELLENOS);

type EstadoRec = 'presente' | 'omitida' | 'negada';

const arbEscenario = fc.record({
  datosAviso: fc.array(arbDato, { maxLength: 8 }),
  recs: fc.shuffledSubarray([...RECS], { maxLength: 3 }),
  rellenoAviso: fc.array(arbRelleno, { maxLength: 3 }),
  mantener: fc.array(fc.boolean(), { maxLength: 8 }),
  anadidos: fc.array(arbDato, { maxLength: 2 }),
  modificacion: fc.option(fc.record({ indice: fc.nat(), cambio: fc.nat() }), { nil: undefined }),
  estadosRec: fc.array(fc.constantFrom<EstadoRec>('presente', 'presente', 'presente', 'omitida', 'negada'), { maxLength: 3 }),
  rellenoResumen: fc.array(arbRelleno, { maxLength: 3 }),
  semilla: fc.nat(),
});
type Escenario = typeof arbEscenario extends fc.Arbitrary<infer T> ? T : never;

/** Mezcla determinista. */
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

/** Cambia el valor de un dato. Cifra: el número, la unidad o el signo. Fecha: el día, el mes o el año. Hora: la hora o los minutos. Lugar y nivel: otro del catálogo. */
function modificar(d: Dato, cambio: number): Dato {
  switch (d.tipo) {
    case 'cifra': {
      const c = cambio % 3;
      if (c === 0) return { ...d, n: d.n + 1 };
      if (c === 1) return { ...d, u: (d.u + 1) % UNIDADES.length, neg: false };
      return { ...d, neg: !d.neg };
    }
    case 'fecha': {
      const c = cambio % 3;
      if (c === 0) return { ...d, d: (d.d % 28) + 1 };
      if (c === 1) return { ...d, m: (d.m % 12) + 1 };
      return { ...d, a: d.a + 1 };
    }
    case 'hora':
      return cambio % 2 === 0 ? { ...d, h: (d.h + 1) % 24 } : { ...d, mi: (d.mi + 1) % 60 };
    case 'lugar':
      return { ...d, i: (d.i + 1 + (cambio % 24)) % DEPARTAMENTOS.length };
    case 'nivel':
      return { ...d, i: (d.i + 1 + (cambio % 7)) % NIVELES.length };
  }
}

/** Un dato del tipo pedido cuya etiqueta no está en `etiquetas` (un dato "añadido"). */
function datoAjeno(tipo: Dato['tipo'], etiquetas: ReadonlySet<string>): Dato | undefined {
  const candidatos: Dato[] = [];
  if (tipo === 'cifra') candidatos.push({ tipo: 'cifra', n: 97, u: 0, neg: false });
  if (tipo === 'fecha') candidatos.push({ tipo: 'fecha', d: 9, m: 9, a: 2030 });
  if (tipo === 'hora') for (let h = 0; h < 24; h++) candidatos.push({ tipo: 'hora', h, mi: 7 });
  if (tipo === 'lugar') for (let i = 0; i < DEPARTAMENTOS.length; i++) candidatos.push({ tipo: 'lugar', i });
  if (tipo === 'nivel') for (let i = 0; i < NIVELES.length; i++) candidatos.push({ tipo: 'nivel', i });
  return candidatos.find((c) => !etiquetas.has(etiqueta(c)));
}

interface Armado {
  readonly aviso: AvisoVerificable;
  readonly resumen: string;
  /** Los datos del aviso y los del resumen, para comprobar que el texto armado los contiene. */
  readonly datosAviso: readonly Dato[];
  readonly datosResumen: readonly Dato[];
  /** Datos del resumen cuya etiqueta no está en el aviso: lo que el Verificador no debe aprobar. */
  readonly faltas: readonly Dato[];
  /** Claves de las recomendaciones que el resumen omite o niega. */
  readonly omitidas: readonly string[];
}

/** Arma un aviso y un resumen a partir de sus datos y de lo que el resumen hace con cada recomendación. */
function armar(
  datosAviso: readonly Dato[],
  recs: readonly Rec[],
  rellenoAviso: readonly string[],
  datosResumen: readonly Dato[],
  estadosRec: readonly EstadoRec[],
  rellenoResumen: readonly string[],
  semilla: number,
): Armado {
  const textoAviso = [RELLENO_BASE, ...datosAviso.map(oracion), ...recs.map((r) => `${mayuscula(r.frases[0] as string)}.`), ...rellenoAviso].join(' ');
  const aviso: AvisoVerificable = { textoOriginal: textoAviso, recomendaciones: recs.map((r) => ({ clave: r.clave, frases: [...r.frases] })) };
  const etiquetasAviso = new Set(datosAviso.map(etiqueta));
  const piezas: string[] = [...datosResumen.map(oracion), ...rellenoResumen];
  const omitidas: string[] = [];
  recs.forEach((r, i) => {
    const estado = estadosRec[i] ?? 'presente';
    if (estado === 'presente') piezas.push(`${mayuscula(r.frases[(semilla + i) % r.frases.length] as string)}.`);
    else {
      omitidas.push(r.clave);
      if (estado === 'negada') piezas.push(`No ${r.frases[0]}.`);
    }
  });
  return {
    aviso,
    resumen: [RELLENO_BASE, ...barajar(piezas, semilla)].join(' '),
    datosAviso,
    datosResumen,
    faltas: datosResumen.filter((d) => !etiquetasAviso.has(etiqueta(d))),
    omitidas,
  };
}

/** El escenario generado, armado: datos conservados, uno modificado y otros añadidos; recomendaciones presentes, omitidas o negadas. */
function armarEscenario(e: Escenario): Armado {
  const datosResumen: Dato[] = [];
  e.datosAviso.forEach((d, i) => {
    if (!(e.mantener[i] ?? true)) return;
    const mod = e.modificacion;
    datosResumen.push(mod !== undefined && mod.indice % e.datosAviso.length === i ? modificar(d, mod.cambio) : d);
  });
  datosResumen.push(...e.anadidos);
  return armar(e.datosAviso, e.recs, e.rellenoAviso, datosResumen, e.estadosRec, e.rellenoResumen, e.semilla);
}

/** El resumen fiel del escenario: todos los datos del aviso, todas las recomendaciones, nada añadido ni modificado. */
function armarFiel(e: Escenario, mantener: (i: number) => boolean = () => true): Armado {
  return armar(
    e.datosAviso,
    e.recs,
    e.rellenoAviso,
    e.datosAviso.filter((_, i) => mantener(i)),
    [],
    e.rellenoResumen,
    e.semilla,
  );
}

const verificarFijo = (a: Armado): ResultadoVerificacion => verificar(a.aviso, a.resumen, FIJO);
const motivoDe = (r: ResultadoVerificacion): string => ('motivo' in r ? r.motivo : '');

// ------------------------------------------------------------------------------------------------
// Sanidad del dominio
// ------------------------------------------------------------------------------------------------

describe('Dominio de la Property 21: los fragmentos son reconocidos por el extractor como se espera', () => {
  // Estas pruebas no son la propiedad: comprueban que el generador usa solo formas que el extractor actual reconoce. Si una falla, la propiedad no puede interpretarse.

  it.each(DEPARTAMENTOS.map((nombre, i) => [nombre, i] as const))('el lugar %s da un único dato de tipo lugar', (nombre, i) => {
    expect(extraerCriticos(oracion({ tipo: 'lugar', i }))).toEqual([{ tipo: 'lugar', valor: nombre.toLowerCase() }]);
  });

  it.each(NIVELES.map((n, i) => [n.escrito, i] as const))('el nivel "%s" da un único dato de tipo nivel', (_escrito, i) => {
    expect(extraerCriticos(oracion({ tipo: 'nivel', i }))).toEqual([{ tipo: 'nivel', valor: (NIVELES[i] as (typeof NIVELES)[number]).canon }]);
  });

  it('cada cifra con cada unidad (y cada signo de °C) da un único dato de tipo cifra con su unidad', () => {
    for (let u = 0; u < UNIDADES.length; u++) {
      for (const n of [1, 5, 12, 50, 95, 97]) {
        for (const neg of u === INDICE_CELSIUS ? [false, true] : [false]) {
          const unidad = UNIDADES[u] as (typeof UNIDADES)[number];
          expect(extraerCriticos(oracion({ tipo: 'cifra', n, u, neg })), `${n} ${unidad.escrita} ${neg}`).toEqual([{ tipo: 'cifra', valor: `${neg ? '-' : ''}${n}`, unidad: unidad.canon }]);
        }
      }
    }
  });

  it('cada fecha (días 1 a 28, 12 meses, años 2025 a 2030) da un único dato de tipo fecha', () => {
    for (let a = 2025; a <= 2030; a++) {
      for (let m = 1; m <= 12; m++) {
        for (let d = 1; d <= 28; d++) expect(extraerCriticos(oracion({ tipo: 'fecha', d, m, a })), `${d}/${m}/${a}`).toEqual([{ tipo: 'fecha', valor: `${a}-${dos(m)}-${dos(d)}` }]);
      }
    }
  });

  it('cada hora (00:00 a 23:59) da un único dato de tipo hora', () => {
    for (let h = 0; h < 24; h++) {
      for (let mi = 0; mi < 60; mi++) expect(extraerCriticos(oracion({ tipo: 'hora', h, mi })), `${h}:${mi}`).toEqual([{ tipo: 'hora', valor: `${dos(h)}:${dos(mi)}` }]);
    }
  });

  it('el relleno y las oraciones de recomendaciones no tienen ningún dato crítico, y el relleno y los datos no tienen marcadores de instrucción', () => {
    for (const relleno of RELLENOS) {
      expect(extraerCriticos(relleno), relleno).toEqual([]);
      expect(contieneMarcadoresDeInstruccion(relleno), relleno).toBe(false);
    }
    for (const r of RECS) {
      for (const frase of r.frases) {
        expect(extraerCriticos(`${mayuscula(frase)}.`), frase).toEqual([]);
        expect(extraerCriticos(`No ${frase}.`), frase).toEqual([]);
        expect(frase, 'las frases están en minúsculas').toBe(frase.toLowerCase());
      }
    }
    expect(contieneMarcadoresDeInstruccion(oracion({ tipo: 'lugar', i: 0 }))).toBe(false);
    expect(contieneMarcadoresDeInstruccion(oracion({ tipo: 'nivel', i: 3 }))).toBe(false);
  });

  it('un aviso y un resumen armados con varios fragmentos dan exactamente los datos de sus etiquetas', () => {
    fc.assert(
      fc.property(arbEscenario, (e) => {
        const a = armarEscenario(e);
        const esperado = (datos: readonly Dato[]): string[] => [...new Set(datos.map(etiqueta))].sort();
        const comoEtiquetas = (texto: string): string[] =>
          extraerCriticos(texto)
            .map((d) => {
              if (d.tipo === 'cifra') return `cifra|${d.valor}|${d.unidad}`;
              if (d.tipo === 'nivel') return `nivel|${d.valor}`;
              if (d.tipo === 'lugar') return `lugar|${d.valor}`;
              return `${d.tipo}|${d.valor}`;
            })
            .sort();
        expect(comoEtiquetas(a.aviso.textoOriginal), 'datos del aviso').toEqual(esperado(a.datosAviso));
        expect(comoEtiquetas(a.resumen), 'datos del resumen').toEqual(esperado(a.datosResumen));
      }),
      { numRuns: 100 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// Property 21
// ------------------------------------------------------------------------------------------------

describe('Property 21: verificación de resúmenes aprobados (verificar)', () => {
  // Feature: teletexto-2-0
  // Property 21: Verificación de resúmenes aprobados
  // Validates: Requirements 11.3, 12.1, 12.2, 12.3, 12.4, 12.9
  it('Feature: teletexto-2-0, Property 21: Verificación de resúmenes aprobados. Validates: Requirements 11.3, 12.1, 12.2, 12.3, 12.4, 12.9', () => {
    // 1. Solidez de la aprobación (12.9, 11.3). Para todo aviso y resumen del dominio (con datos conservados, quitados, añadidos de cualquiera de los cinco tipos o modificados, y con las recomendaciones
    //    presentes, omitidas o negadas), si el resultado es "aprobado", el resumen no tiene ningún dato añadido ni modificado (todas sus etiquetas están en el aviso) y conserva el 100 % de las
    //    recomendaciones del aviso. Y si el escenario tiene una falta (un dato ajeno o una recomendación omitida o negada), el resultado es "rechazado" y su motivo nombra el tipo de dato o la omisión.
    fc.assert(
      fc.property(arbEscenario, (e) => {
        const a = armarEscenario(e);
        const r = verificarFijo(a);
        if (r.estado === 'aprobado') {
          expect(a.faltas.map(etiqueta), 'aprobado: ningún dato añadido ni modificado').toEqual([]);
          expect(a.omitidas, 'aprobado: el 100 % de las recomendaciones').toEqual([]);
        }
        if (a.faltas.length > 0 || a.omitidas.length > 0) {
          expect(r.estado, `con faltas ${JSON.stringify(a.faltas.map(etiqueta))} y omitidas ${JSON.stringify(a.omitidas)}`).toBe('rechazado');
          const tipos = [...new Set(a.faltas.map((d) => d.tipo)), ...(a.omitidas.length > 0 ? ['omision'] : [])];
          expect(motivoDe(r), 'el motivo nombra el tipo de dato o la omisión').toMatch(new RegExp(tipos.join('|')));
        }
      }),
      { numRuns: 100 },
    );

    // 2. Batería determinista, en cada aviso generado: sobre su resumen fiel (todos sus datos y todas sus recomendaciones), cada defecto se rechaza.
    //    a) Añadir un dato ajeno de cada uno de los cinco tipos (12.2, 11.3): "rechazado" y el motivo nombra el tipo.
    //    b) Modificar una cifra (número, unidad o signo), una fecha (día, mes o año) o una hora (12.4): "rechazado" si el valor nuevo no es uno de los del aviso.
    //    c) Quitar una recomendación, quitar todas, o negar una (12.3): "rechazado" con motivo de omisión.
    fc.assert(
      fc.property(arbEscenario, (e) => {
        const etiquetasAviso = new Set(e.datosAviso.map(etiqueta));
        for (const tipo of ['cifra', 'fecha', 'hora', 'lugar', 'nivel'] as const) {
          const ajeno = datoAjeno(tipo, etiquetasAviso);
          if (ajeno === undefined) continue;
          const a = armar(e.datosAviso, e.recs, e.rellenoAviso, [...e.datosAviso, ajeno], [], e.rellenoResumen, e.semilla);
          const r = verificarFijo(a);
          expect(r.estado, `añadir ${etiqueta(ajeno)}`).toBe('rechazado');
          expect(motivoDe(r), `añadir ${etiqueta(ajeno)}`).toContain(tipo);
        }
        e.datosAviso.forEach((original, i) => {
          for (const cambio of [0, 1, 2]) {
            const nuevo = modificar(original, cambio);
            const datos = e.datosAviso.map((d, j) => (j === i ? nuevo : d));
            const r = verificarFijo(armar(e.datosAviso, e.recs, e.rellenoAviso, datos, [], e.rellenoResumen, e.semilla));
            if (!etiquetasAviso.has(etiqueta(nuevo))) {
              expect(r.estado, `modificar ${etiqueta(original)} a ${etiqueta(nuevo)}`).toBe('rechazado');
              expect(motivoDe(r), `modificar ${etiqueta(original)} a ${etiqueta(nuevo)}`).toContain(nuevo.tipo);
            }
          }
        });
        e.recs.forEach((rec, j) => {
          for (const estado of ['omitida', 'negada'] as const) {
            const estados = e.recs.map((_, k) => (k === j ? estado : 'presente'));
            const r = verificarFijo(armar(e.datosAviso, e.recs, e.rellenoAviso, e.datosAviso, estados, e.rellenoResumen, e.semilla));
            expect(r.estado, `${estado} ${rec.clave}`).toBe('rechazado');
            expect(motivoDe(r), `${estado} ${rec.clave}`).toContain('omision');
          }
        });
        if (e.recs.length > 1) {
          const r = verificarFijo(armar(e.datosAviso, e.recs, e.rellenoAviso, e.datosAviso, e.recs.map(() => 'omitida'), e.rellenoResumen, e.semilla));
          expect(r.estado, 'quitar todas las recomendaciones').toBe('rechazado');
          expect(motivoDe(r)).toContain('omision');
        }
      }),
      { numRuns: 100 },
    );

    // 3. Plazo (12.1). Con el reloj inyectado, el resultado "aprobado" o "rechazado" solo se devuelve si entre la primera y la última lectura del reloj pasaron, como máximo, el plazo efectivo
    //    (5 000 ms, o menos si se pide un plazo menor). Si pasó más, el resultado es "no_verificado". Se mide con los VALORES que devuelve el reloj, no con el número de lecturas.
    //    a) Reloj que salta: la primera lectura da `base` (0, 1 000 o un instante actual) y todas las siguientes dan `base + salto` (0, 1, 100, 4 999, exactamente 5 000, 5 001, 6 000 y más).
    //    b) Reloj que avanza: cada lectura suma `paso` (desde 0 hasta 5 000): el resultado depende solo del tiempo que llegó a transcurrir, y aumentar el paso nunca vuelve a dar un resultado completo.
    const plazoEfectivo = (plazoMs: unknown): number => (typeof plazoMs === 'number' && Number.isFinite(plazoMs) && plazoMs > 0 ? Math.min(plazoMs, 5000) : 5000);
    fc.assert(
      fc.property(
        arbEscenario,
        fc.constantFrom(0, 1, 100, 2500, 4999, 5000, 5001, 5002, 6000, 60_000),
        fc.constantFrom<number | undefined>(undefined, 1, 100, 2500, 4999, 5000, 5001, 100_000, Number.NaN, 0, -1),
        fc.constantFrom(0, 1000, 1_800_000_000_000),
        (e, salto, plazoMs, base) => {
          const a = armarEscenario(e);
          const completo = verificarFijo(a).estado;
          expect(completo, 'con un reloj fijo la verificación termina').not.toBe('no_verificado');
          const lecturas: number[] = [];
          const reloj = (): number => {
            const valor = base + (lecturas.length === 0 ? 0 : salto);
            lecturas.push(valor);
            return valor;
          };
          const r = verificar(a.aviso, a.resumen, { ahora: reloj, ...(plazoMs === undefined ? {} : { plazoMs }) });
          const transcurrido = (lecturas[lecturas.length - 1] as number) - (lecturas[0] as number);
          expect(lecturas.length, 'se lee el reloj al empezar y durante la verificación').toBeGreaterThanOrEqual(2);
          if (transcurrido <= plazoEfectivo(plazoMs)) expect(r.estado, `salto ${salto}, plazo ${String(plazoMs)}`).toBe(completo);
          else expect(r.estado, `salto ${salto}, plazo ${String(plazoMs)}`).toBe('no_verificado');
        },
      ),
      { numRuns: 100 },
    );
    fc.assert(
      fc.property(arbEscenario, fc.constantFrom(0, 1000, 1_800_000_000_000), (e, base) => {
        const a = armarEscenario(e);
        const completo = verificarFijo(a).estado;
        let agotado = false;
        for (const paso of [0, 1, 5, 20, 100, 250, 500, 1000, 2500, 5000]) {
          const lecturas: number[] = [];
          const reloj = (): number => {
            const valor = base + lecturas.length * paso;
            lecturas.push(valor);
            return valor;
          };
          const r = verificar(a.aviso, a.resumen, { ahora: reloj });
          const transcurrido = (lecturas[lecturas.length - 1] as number) - (lecturas[0] as number);
          if (transcurrido <= 5000) expect(r.estado, `paso ${paso}`).toBe(completo);
          else expect(r.estado, `paso ${paso}`).toBe('no_verificado');
          if (r.estado === 'no_verificado') agotado = true;
          else expect(agotado, `paso ${paso}: no vuelve a completarse con un paso mayor`).toBe(false);
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 21: comprobación positiva (un resumen fiel puede aprobarse)', () => {
  // La propiedad no exige que se apruebe un resumen fiel, pero sí es el comportamiento esperado dentro del dominio que el extractor reconoce.

  it('un resumen que conserva todos los datos (o un subconjunto de ellos) y todas las recomendaciones se aprueba, con cualquier orden y con otras frases aceptadas', () => {
    fc.assert(
      fc.property(arbEscenario, fc.array(fc.boolean(), { maxLength: 8 }), (e, mantener) => {
        const fiel = armarFiel(e);
        expect(verificarFijo(fiel)).toEqual({ estado: 'aprobado' });
        const subconjunto = armarFiel(e, (i) => mantener[i] ?? true);
        expect(verificarFijo(subconjunto), 'un subconjunto de los datos del aviso').toEqual({ estado: 'aprobado' });
        expect(verificarFijo(armar(e.datosAviso, e.recs, e.rellenoAviso, e.datosAviso, [], [], e.semilla + 1)), 'otro orden y otras frases aceptadas').toEqual({ estado: 'aprobado' });
      }),
      { numRuns: 100 },
    );
  });

  it('un resumen idéntico al texto del aviso se aprueba', () => {
    fc.assert(
      fc.property(arbEscenario, (e) => {
        const { aviso } = armarFiel(e);
        expect(verificar(aviso, aviso.textoOriginal, FIJO)).toEqual({ estado: 'aprobado' });
      }),
      { numRuns: 100 },
    );
  });

  it('con 0, 1 o varias recomendaciones, un resumen fiel se aprueba y uno al que le falta una se rechaza', () => {
    fc.assert(
      fc.property(arbEscenario, fc.integer({ min: 0, max: 3 }), (e, cuantas) => {
        const recs = RECS.slice(0, cuantas);
        const datos = e.datosAviso;
        const fiel = armar(datos, recs, e.rellenoAviso, datos, [], e.rellenoResumen, e.semilla);
        expect(verificarFijo(fiel)).toEqual({ estado: 'aprobado' });
        if (cuantas > 0) {
          const sinUna = armar(datos, recs, e.rellenoAviso, datos, recs.map((_, i) => (i === 0 ? 'omitida' : 'presente')), e.rellenoResumen, e.semilla);
          expect(verificarFijo(sinUna).estado).toBe('rechazado');
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 21: entradas en los límites de tamaño permitidos', () => {
  /** Texto de exactamente `longitud` caracteres: el texto base, relleno sin datos y espacios finales. */
  function conLongitud(base: string, longitud: number): string {
    let texto = base;
    while (texto.length + 1 + RELLENO_BASE.length <= longitud) texto += ` ${RELLENO_BASE}`;
    return texto + ' '.repeat(longitud - texto.length);
  }

  it('un aviso de exactamente 20 000 caracteres y un resumen fiel se aprueban, y uno de 20 001 no se puede verificar; igual con 2 000 y 2 001 caracteres del resumen', () => {
    expect(MAX_CARACTERES_AVISO).toBe(20_000);
    expect(MAX_CARACTERES_RESUMEN).toBe(2_000);
    fc.assert(
      fc.property(arbEscenario, (e) => {
        const fiel = armarFiel(e);
        const avisoExacto = { ...fiel.aviso, textoOriginal: conLongitud(fiel.aviso.textoOriginal, 20_000) };
        expect(avisoExacto.textoOriginal).toHaveLength(20_000);
        expect(verificar(avisoExacto, fiel.resumen, FIJO)).toEqual({ estado: 'aprobado' });
        const avisoExcedido = { ...fiel.aviso, textoOriginal: conLongitud(fiel.aviso.textoOriginal, 20_001) };
        expect(verificar(avisoExcedido, fiel.resumen, FIJO).estado).toBe('no_verificado');

        const resumenExacto = conLongitud(fiel.resumen, 2_000);
        expect(resumenExacto).toHaveLength(2_000);
        expect(verificar(fiel.aviso, resumenExacto, FIJO)).toEqual({ estado: 'aprobado' });
        expect(verificar(fiel.aviso, conLongitud(fiel.resumen, 2_001), FIJO).estado).toBe('no_verificado');
      }),
      { numRuns: 100 },
    );
  });

  it('en los topes, un dato añadido sigue rechazándose y no se pierde', () => {
    fc.assert(
      fc.property(arbEscenario, (e) => {
        const etiquetasAviso = new Set(e.datosAviso.map(etiqueta));
        const ajeno = datoAjeno('cifra', etiquetasAviso) as Dato;
        const a = armar(e.datosAviso, e.recs, e.rellenoAviso, [...e.datosAviso, ajeno], [], e.rellenoResumen, e.semilla);
        const aviso = { ...a.aviso, textoOriginal: conLongitud(a.aviso.textoOriginal, 20_000) };
        const r = verificar(aviso, conLongitud(a.resumen, 2_000), FIJO);
        expect(r.estado).toBe('rechazado');
        expect(motivoDe(r)).toContain('cifra');
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 21: decisiones de la implementación (NO son los Requisitos 11.3, 12.1 a 12.4 ni 12.9)', () => {
  // Lo que sigue lo decide `verificar.ts` y los requisitos no lo dicen. Se prueba para que un cambio sea consciente; si el equipo decide otra cosa, se ajusta aquí.

  it('los motivos empiezan por `añadido:<tipo>`, `modificado:<tipo>` o `omision:recomendacion`, según el hallazgo', () => {
    fc.assert(
      fc.property(arbEscenario, (e) => {
        // Sin datos de un tipo en el aviso, un dato de ese tipo es "añadido".
        for (const tipo of ['cifra', 'fecha', 'hora', 'lugar', 'nivel'] as const) {
          const sinTipo = e.datosAviso.filter((d) => d.tipo !== tipo);
          const ajeno = datoAjeno(tipo, new Set(sinTipo.map(etiqueta))) as Dato;
          const r = verificarFijo(armar(sinTipo, e.recs, e.rellenoAviso, [...sinTipo, ajeno], [], e.rellenoResumen, e.semilla));
          expect(motivoDe(r), `añadido ${tipo}`).toMatch(new RegExp(`^añadido:${tipo} `));
        }
        // Una cifra de la misma unidad con otro número, o del mismo número con otra unidad, o con otro signo: "modificado".
        const cifra: Dato = { tipo: 'cifra', n: 20, u: 0, neg: false };
        for (const nueva of [{ ...cifra, n: 21 }, { ...cifra, u: 1 }, { ...cifra, n: 21, u: 6 }] as Dato[]) {
          const r = verificarFijo(armar([cifra], [], [], [nueva], [], [], e.semilla));
          const mismaUnidad = (nueva as { u: number }).u === 0;
          const mismoValor = (nueva as { n: number }).n === 20;
          expect(motivoDe(r), `${etiqueta(nueva)}`).toMatch(mismaUnidad || mismoValor ? /^modificado:cifra / : /^añadido:cifra /);
        }
        // Una cifra con otra unidad y otro valor, sin relación con las del aviso: "añadido".
        expect(motivoDe(verificarFijo(armar([cifra], [], [], [{ tipo: 'cifra', n: 33, u: 3, neg: false }], [], [], e.semilla)))).toMatch(/^añadido:cifra /);
        // Una fecha que comparte algún componente (día, mes o año) con una del aviso: "modificado"; si no comparte ninguno: "añadido".
        const fecha: Dato = { tipo: 'fecha', d: 10, m: 6, a: 2026 };
        for (const nueva of [{ ...fecha, d: 11 }, { ...fecha, m: 7 }, { ...fecha, a: 2027 }] as Dato[]) {
          expect(motivoDe(verificarFijo(armar([fecha], [], [], [nueva], [], [], e.semilla))), etiqueta(nueva)).toMatch(/^modificado:fecha /);
        }
        expect(motivoDe(verificarFijo(armar([fecha], [], [], [{ tipo: 'fecha', d: 11, m: 7, a: 2027 }], [], [], e.semilla)))).toMatch(/^añadido:fecha /);
        // Una recomendación omitida: `omision:recomendacion "<clave>"`; negada, además " (negada)".
        e.recs.forEach((rec, j) => {
          const omitida = verificarFijo(armar(e.datosAviso, e.recs, e.rellenoAviso, e.datosAviso, e.recs.map((_, k) => (k === j ? 'omitida' : 'presente')), [], e.semilla));
          expect(motivoDe(omitida)).toBe(`omision:recomendacion ${JSON.stringify(rec.clave)}`);
          const negada = verificarFijo(armar(e.datosAviso, e.recs, e.rellenoAviso, e.datosAviso, e.recs.map((_, k) => (k === j ? 'negada' : 'presente')), [], e.semilla));
          expect(motivoDe(negada)).toBe(`omision:recomendacion ${JSON.stringify(rec.clave)} (negada)`);
        });
      }),
      { numRuns: 100 },
    );
  });

  it('el rechazo por un dato va antes que la omisión de una recomendación en el motivo, y todos los hallazgos se separan con "; "', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 3 }), fc.nat(), (cuantas, semilla) => {
        const recs = RECS.slice(0, cuantas);
        const ajenos: Dato[] = [{ tipo: 'cifra', n: 97, u: 0, neg: false }, { tipo: 'hora', h: 3, mi: 7 }];
        const r = verificarFijo(armar([], recs, [], ajenos, recs.map(() => 'omitida'), [], semilla));
        const partes = motivoDe(r).split('; ');
        expect(partes).toHaveLength(2 + cuantas);
        expect(partes[0]).toMatch(/^añadido:cifra /);
        expect(partes[1]).toMatch(/^añadido:hora /);
        for (const p of partes.slice(2)) expect(p).toMatch(/^omision:recomendacion /);
      }),
      { numRuns: 100 },
    );
  });

  it('la negación se reconoce si está entre las tres palabras anteriores a la frase y en la misma oración: con 0, 1 o 2 palabras entre la negación y la frase se rechaza, con 3 o más se aprueba (límite conocido)', () => {
    const NEGACIONES = ['no', 'nunca', 'jamás', 'tampoco', 'ni', 'sin', 'evite', 'deje', 'omita'];
    const NEUTRAS = ['pronto', 'bien', 'cuidadosamente', 'tranquilo'];
    // Solo recomendaciones cuyas frases aceptadas no estén contenidas unas en otras: con una frase corta dentro de otra larga, la corta queda fuera de la ventana de negación y cuenta como presente.
    const SIN_SOLAPE = RECS.filter((r) => r.frases.every((a, i) => r.frases.every((b, j) => i === j || !b.includes(a))));
    expect(SIN_SOLAPE.length).toBeGreaterThanOrEqual(6);
    fc.assert(
      fc.property(fc.constantFrom(...SIN_SOLAPE), fc.constantFrom(...NEGACIONES), fc.integer({ min: 0, max: 5 }), fc.nat(), (rec, negacion, entre, semilla) => {
        const aviso: AvisoVerificable = { textoOriginal: `${RELLENO_BASE} ${mayuscula(rec.frases[0] as string)}.`, recomendaciones: [{ clave: rec.clave, frases: [...rec.frases] }] };
        const palabras = Array.from({ length: entre }, (_, i) => NEUTRAS[(semilla + i) % NEUTRAS.length]);
        const resumen = `${RELLENO_BASE} ${mayuscula([negacion, ...palabras, rec.frases[0]].join(' '))}.`;
        const r = verificar(aviso, resumen, FIJO);
        if (entre <= 2) {
          expect(r.estado, resumen).toBe('rechazado');
          expect(motivoDe(r)).toBe(`omision:recomendacion ${JSON.stringify(rec.clave)} (negada)`);
        } else expect(r, resumen).toEqual({ estado: 'aprobado' });
        // Una negación en otra oración no niega la frase.
        expect(verificar(aviso, `${mayuscula(negacion)} es posible. ${mayuscula(rec.frases[0] as string)}.`, FIJO), 'negación en otra oración').toEqual({ estado: 'aprobado' });
        // Una frase negada en un lugar y presente sin negar en otro cuenta como presente.
        expect(verificar(aviso, `${mayuscula(negacion)} ${rec.frases[0]}. ${mayuscula(rec.frases[1] as string)}.`, FIJO), 'presente en otro lugar').toEqual({ estado: 'aprobado' });
      }),
      { numRuns: 100 },
    );
  });

  it('las entradas inválidas dan "no_verificado" con motivo y nunca lanzan: aviso o resumen que no son texto o están vacíos, recomendaciones mal formadas, y textos más largos que los topes', () => {
    const valido: AvisoVerificable = { textoOriginal: `${RELLENO_BASE} ${oracion({ tipo: 'lugar', i: 0 })}`, recomendaciones: [] };
    const avisosInvalidos: unknown[] = [
      null, undefined, 5, 'texto', [], { textoOriginal: '' }, { textoOriginal: '   ', recomendaciones: [] }, { textoOriginal: 7, recomendaciones: [] }, { textoOriginal: 'x' },
      { textoOriginal: 'x', recomendaciones: 'no es lista' }, { textoOriginal: 'x', recomendaciones: [null] }, { textoOriginal: 'x', recomendaciones: [{ clave: 5, frases: ['a'] }] },
      { textoOriginal: 'x', recomendaciones: [{ clave: 'k' }] }, { textoOriginal: 'x', recomendaciones: [{ clave: 'k', frases: [] }] },
      { textoOriginal: 'x', recomendaciones: [{ clave: 'k', frases: [''] }] }, { textoOriginal: 'x', recomendaciones: [{ clave: 'k', frases: [3] }] },
      { textoOriginal: 'x'.repeat(MAX_CARACTERES_AVISO + 1), recomendaciones: [] },
    ];
    const resumenesInvalidos: unknown[] = [undefined, null, 5, {}, [], '', '   ', 'x'.repeat(MAX_CARACTERES_RESUMEN + 1)];
    fc.assert(
      fc.property(fc.constantFrom(...avisosInvalidos), fc.constantFrom(...resumenesInvalidos), fc.string({ maxLength: 40 }), (aviso, resumenInvalido, resumenLibre) => {
        const a = verificar(aviso as AvisoVerificable, resumenLibre.trim() === '' ? 'Resumen de prueba.' : resumenLibre, FIJO);
        expect(a.estado).toBe('no_verificado');
        expect(motivoDe(a).length).toBeGreaterThan(0);
        const b = verificar(valido, resumenInvalido as string, FIJO);
        expect(b.estado).toBe('no_verificado');
        expect(motivoDe(b).length).toBeGreaterThan(0);
      }),
      { numRuns: 100 },
    );
    fc.assert(
      fc.property(fc.anything(), fc.anything(), (aviso, resumen) => {
        const r = verificar(aviso as AvisoVerificable, resumen as string, FIJO);
        expect(['aprobado', 'rechazado', 'no_verificado']).toContain(r.estado);
      }),
      { numRuns: 100 },
    );
  });

  it('un aviso con instrucciones y sin recomendaciones declaradas da "no_verificado"; sin instrucciones se aprueba un subconjunto, y un dato añadido se rechaza antes', () => {
    fc.assert(
      fc.property(arbEscenario, fc.constantFrom('Se recomienda tener cuidado.', 'Evite las zonas bajas.', 'Es importante informarse.'), (e, instruccion) => {
        const base = { datosAviso: e.datosAviso, recs: [] as Rec[], relleno: e.rellenoAviso };
        const conInstruccion: AvisoVerificable = { textoOriginal: [RELLENO_BASE, ...base.datosAviso.map(oracion), instruccion].join(' '), recomendaciones: [] };
        const subconjunto = [RELLENO_BASE, ...base.datosAviso.slice(0, 1).map(oracion)].join(' ');
        const r = verificar(conInstruccion, subconjunto, FIJO);
        expect(r.estado).toBe('no_verificado');
        expect(motivoDe(r)).toContain('instrucciones');
        const sinInstruccion: AvisoVerificable = { textoOriginal: [RELLENO_BASE, ...base.datosAviso.map(oracion)].join(' '), recomendaciones: [] };
        expect(verificar(sinInstruccion, subconjunto, FIJO)).toEqual({ estado: 'aprobado' });
        const ajeno = datoAjeno('cifra', new Set(base.datosAviso.map(etiqueta))) as Dato;
        expect(verificar(conInstruccion, `${subconjunto} ${oracion(ajeno)}`, FIJO).estado).toBe('rechazado');
      }),
      { numRuns: 100 },
    );
  });

  it('el resultado está congelado, no se modifican las entradas (congeladas) y las llamadas repetidas dan lo mismo', () => {
    fc.assert(
      fc.property(arbEscenario, (e) => {
        const a = armarEscenario(e);
        const aviso: AvisoVerificable = JSON.parse(JSON.stringify(a.aviso));
        Object.freeze(aviso);
        Object.freeze(aviso.recomendaciones);
        for (const r of aviso.recomendaciones) {
          Object.freeze(r);
          Object.freeze(r.frases);
        }
        const copia = JSON.stringify(aviso);
        const una = verificar(aviso, a.resumen, FIJO);
        const otra = verificar(aviso, a.resumen, FIJO);
        expect(otra).toEqual(una);
        expect(Object.isFrozen(una)).toBe(true);
        expect(JSON.stringify(aviso)).toBe(copia);
      }),
      { numRuns: 100 },
    );
  });
});
