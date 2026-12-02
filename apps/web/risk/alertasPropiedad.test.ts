import { CODIGOS_DEPARTAMENTO, type AlertaRiesgo, type CodigoDepartamento, type DatasetAlertas, type FuenteAlerta } from '@teletexto/modelo';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { alertasVigentes, detalleDepartamento, mergeSources, riesgoPorDepartamento, sortAlerts } from './alertas.ts';

// Tareas 5.2, 5.5 y 5.6. Property 18 (orden de alertas y fusión de fuentes; Requisitos 2.2 y 2.7), Property 29 (alerta de varios Departamentos;
// Requisito 4.16) y Property 30 (consistencia entre las Páginas 101 y 400; Requisitos 2.8 y 4.13), sobre apps/web/risk/alertas.ts.
//
// TRES PROPIEDADES INDEPENDIENTES. Cada una tiene su `it` y su oráculo. Solo se comparten los generadores y las utilidades de construcción de alertas.
//
// ORÁCULOS INDEPENDIENTES. Ninguna respuesta esperada se calcula con las funciones de producción (`esVigente`, `riesgoPorDepartamento`, etc.). Las alertas se
// CONSTRUYEN a partir de un instante `ahora` y de un estado de vigencia (vigente, vencida, futura o inválida), así que se sabe, antes de ejecutar nada,
// cuáles son vigentes, qué Departamentos cubren, su rango y sus fechas en milisegundos. El rango de cada nivel sale de un arreglo escrito aquí, y las fechas,
// de enteros que genera la prueba (el texto ISO se escribe con `Date.toISOString`). Todo se compara por identidad de objeto.
//
// LÍMITES DE VIGENCIA. Los márgenes de las alertas vigentes incluyen 0 (inicio igual a `ahora`, fin igual a `ahora`), y las vencidas y futuras están a 1 ms
// de distancia. Además cada propiedad recorre en cada muestra un bloque determinista con los cinco bordes (inicio, fin, fin + 1 ms, inicio - 1 ms y fin = inicio).
//
// REQUISITOS CONTRA DECISIONES DE LA IMPLEMENTACIÓN. Lo que dice la especificación se prueba en el `describe` de cada propiedad. Lo que `alertas.ts` decide por
// su cuenta y los requisitos no dicen (desempatar por `id`, mandar al final un nivel o una fecha ilegibles, descartar la alerta que viene en la lista de otra fuente,
// quitar `id` repetidos, ignorar códigos de Departamento que no son de los 25 y contar una sola vez un código repetido) va en un `describe` aparte que lo dice.
//
// LIMITACIONES DE LA PROPERTY 30 (qué NO se prueba aquí)
//   - Su última cláusula, "los Metadatos de las páginas 101 y 400 generados en build coinciden con los del dataset", es del generador de la ingesta (tarea 2.8,
//     todavía sin hacer). No hay ninguna función del cliente que la cumpla. Para los datos de prueba existe una comprobación estática en
//     tools/ingest/datos-prueba.test.ts ("los metadatos de las páginas 101 y 400 coinciden con los del conjunto de alertas").
//   - El límite de 50 alertas de la Página 101 (Requisito 2.1) no está en ninguna función de alertas.ts: lo aplicará la página. Con más de 50 vigentes, la 101 mostraría
//     50 y la unión de la 400 tendría todas, y la igualdad que dice la propiedad no se cumpliría. Por eso los datasets generados tienen 50 alertas como máximo.
//   - La Página 101 tampoco existe todavía. Su lista se representa con `sortAlerts(alertasVigentes(dataset, ahora))`, que es como la define el diseño, y el orden de
//     aplicar `mergeSources` en esa composición no está definido, así que no se prueba.
//   - Cómo se obtienen las listas por fuente de `mergeSources` a partir del único `/d/alertas.json` no está definido: la disponibilidad por fuente se prueba solo en la función.

// Cada propiedad ejecuta cientos de datasets de hasta 50 alertas en un solo `it`: con toda la suite en paralelo puede acercarse al límite por defecto de 5 s.
vi.setConfig({ testTimeout: 60_000 });

// ------------------------------------------------------------------------------------------------
// Utilidades y datos de referencia (escritos aquí)
// ------------------------------------------------------------------------------------------------

const NIVELES = ['Bajo', 'Moderado', 'Alto', 'Muy alto'] as const;
type Nivel = (typeof NIVELES)[number];
/** Rango de cada nivel, de menor a mayor, según el glosario de los requisitos. */
const RANGO: Readonly<Record<Nivel, number>> = { Bajo: 0, Moderado: 1, Alto: 2, 'Muy alto': 3 };
/** Los 25 códigos, escritos aparte del modelo. */
const CODIGOS = Array.from({ length: 25 }, (_, i) => String(i + 1).padStart(2, '0'));

const iso = (ms: number): string => new Date(ms).toISOString();
const ids = (alertas: readonly AlertaRiesgo[]): string[] => alertas.map((a) => a.id);

/** Congela un valor y todo lo que contiene: cualquier escritura lanzaría un error. */
function congelar<T>(valor: T): T {
  if (typeof valor === 'object' && valor !== null && !Object.isFrozen(valor)) {
    Object.freeze(valor);
    for (const hijo of Object.values(valor)) congelar(hijo);
  }
  return valor;
}

/** Misma lista de objetos, sin importar el orden: se compara por identidad. */
const mismosObjetos = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x) => b.includes(x)) && b.every((x) => a.includes(x));

// ------------------------------------------------------------------------------------------------
// Construcción de alertas con su verdad conocida
// ------------------------------------------------------------------------------------------------

type EstadoDeVigencia = 'vigente' | 'vencida' | 'futura' | 'invalida';
type Ruido = 'ninguno' | 'repetido' | 'invalidos';

interface Semilla {
  nivel: Nivel;
  fuente: FuenteAlerta;
  /** Códigos válidos y distintos que debe cubrir. */
  departamentos: readonly string[];
  ruido: Ruido;
  estado: EstadoDeVigencia;
  variante: number;
  margenInicio: number;
  margenFin: number;
  publicadoMs: number;
  actualizadoMs: number;
}

/** Una alerta construida y todo lo que se sabe de ella sin ejecutar `alertas.ts`. */
interface Construida {
  alerta: AlertaRiesgo;
  /** Verdadero si es vigente en el `ahora` con que se construyó. */
  vigente: boolean;
  /** Si la alerta es válida (nivel, fechas y Departamentos legibles): solo entonces puede ser vigente en algún instante. */
  valida: boolean;
  /** Departamentos válidos y distintos que cubre. Vacío si no es válida. */
  departamentos: string[];
  /** Rango del nivel: 0 a 3, o -1 si el nivel no es uno de los cuatro. */
  rango: number;
  publicadoMs: number;
  inicioMs: number;
  finMs: number;
}

/** Cada una rompe UNA regla de alerta legible: la alerta deja de ser vigente aunque las fechas incluyan `ahora`. */
const INVALIDAS: readonly ((a: Record<string, unknown>) => Record<string, unknown>)[] = [
  (a) => ({ ...a, nivel: 'Extremo' }),
  (a) => ({ ...a, nivel: 'bajo' }),
  (a) => ({ ...a, vigencia: { ...(a['vigencia'] as object), inicio: 'ayer' } }),
  (a) => ({ ...a, vigencia: { ...(a['vigencia'] as object), fin: '' } }),
  (a) => ({ ...a, vigencia: { ...(a['vigencia'] as object), fin: '2026-02-30T00:00:00Z' } }),
  (a) => ({ ...a, vigencia: undefined }),
  (a) => ({ ...a, departamentos: [] }),
  (a) => ({ ...a, departamentos: ['99', '00', 'abc'] }),
  (a) => ({ ...a, departamentos: 'ninguno' }),
];

function aplicarRuido(lista: readonly string[], ruido: Ruido): readonly string[] {
  if (ruido === 'repetido') return [...lista, ...lista.slice(0, 2), lista[0] as string];
  if (ruido === 'invalidos') return ['99', ...lista, '00', 'abc', '1'];
  return lista;
}

/** Construye la alerta de una semilla con respecto a `ahora`, y la verdad de qué es y qué cubre. */
function construir(s: Semilla, ahora: number, id: string): Construida {
  let inicioMs: number;
  let finMs: number;
  if (s.estado === 'vencida') {
    finMs = ahora - 1 - s.margenFin;
    inicioMs = finMs - s.margenInicio;
  } else if (s.estado === 'futura') {
    inicioMs = ahora + 1 + s.margenInicio;
    finMs = inicioMs + s.margenFin;
  } else {
    inicioMs = ahora - s.margenInicio;
    finMs = ahora + s.margenFin;
  }
  let base: Record<string, unknown> = {
    id,
    esDatoDePrueba: true,
    titulo: `Alerta ${id}`,
    tipoRiesgo: 'Helada',
    nivel: s.nivel,
    nivelOficial: { texto: s.nivel, esMaximo: s.nivel === 'Muy alto' },
    departamentos: aplicarRuido(s.departamentos, s.ruido),
    vigencia: { inicio: iso(inicioMs), fin: iso(finMs) },
    publicadoEn: iso(s.publicadoMs),
    actualizadoEn: iso(s.actualizadoMs),
    fuente: s.fuente,
    aviso: { id: `aviso-${id}`, textoOriginal: 'Texto del aviso.', referencia: 'Aviso oficial', recomendaciones: [] },
  };
  const invalida = s.estado === 'invalida';
  if (invalida) base = (INVALIDAS[s.variante % INVALIDAS.length] as (a: Record<string, unknown>) => Record<string, unknown>)(base);
  return {
    alerta: base as unknown as AlertaRiesgo,
    vigente: s.estado === 'vigente',
    valida: !invalida,
    departamentos: invalida ? [] : [...new Set(s.departamentos)],
    rango: invalida && (s.variante % INVALIDAS.length <= 1) ? -1 : RANGO[s.nivel],
    publicadoMs: s.publicadoMs,
    inicioMs,
    finMs,
  };
}

/** Verdad de vigencia con los milisegundos de la construcción, sin `esVigente`: `inicio <= t <= fin`, ambos extremos incluidos. */
const vigenteEn = (c: Construida, t: number): boolean => c.valida && c.inicioMs <= t && t <= c.finMs;

function construirTodas(semillas: readonly Semilla[], ahora: number, identificador = (i: number): string => `a${i}`): Construida[] {
  return semillas.map((s, i) => construir(s, ahora, identificador(i)));
}

// ------------------------------------------------------------------------------------------------
// Generadores
// ------------------------------------------------------------------------------------------------

const INSTANTE_MINIMO = Date.parse('2020-01-01T00:00:00Z');
const INSTANTE_MAXIMO = Date.parse('2040-12-31T23:59:59Z');
const arbAhora = fc.integer({ min: INSTANTE_MINIMO, max: INSTANTE_MAXIMO });

const T0 = Date.parse('2026-11-15T14:00:00Z');
/** Fechas de publicación y actualización: pocos valores repetidos (para que haya empates exactos) y otros cualquiera. */
const arbFecha = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(T0, T0 + 1, T0 + 500, T0 + 1000, T0 + 60_000) },
  { weight: 2, arbitrary: fc.integer({ min: T0 - 30 * 86_400_000, max: T0 + 30 * 86_400_000 }) },
);
/** Márgenes de vigencia en ms: incluye 0 (el límite exacto), 1 ms y valores grandes. */
const arbMargen = fc.oneof({ weight: 3, arbitrary: fc.constantFrom(0, 1, 999, 1000) }, { weight: 2, arbitrary: fc.integer({ min: 0, max: 40 * 86_400_000 }) });

/** Conjunto de Departamentos: uno, pocos, muchos, o los 25. Siempre códigos válidos y distintos. */
const arbDepartamentos: fc.Arbitrary<readonly string[]> = fc.oneof(
  { weight: 3, arbitrary: fc.subarray(CODIGOS, { minLength: 1, maxLength: 5 }) },
  { weight: 2, arbitrary: fc.subarray(CODIGOS, { minLength: 1 }) },
  { weight: 1, arbitrary: fc.constantFrom(...CODIGOS).map((c) => [c]) },
  { weight: 1, arbitrary: fc.constant([...CODIGOS]) },
);

const arbSemilla = (estados: readonly EstadoDeVigencia[], conRuido = false, fuente?: FuenteAlerta): fc.Arbitrary<Semilla> =>
  fc.record({
    nivel: fc.constantFrom(...NIVELES),
    fuente: fuente === undefined ? fc.constantFrom<FuenteAlerta>('SENAMHI', 'INDECI') : fc.constant(fuente),
    departamentos: arbDepartamentos,
    ruido: conRuido ? fc.constantFrom<Ruido>('ninguno', 'repetido', 'invalidos') : fc.constant<Ruido>('ninguno'),
    estado: fc.constantFrom(...estados),
    variante: fc.nat({ max: 1000 }),
    margenInicio: arbMargen,
    margenFin: arbMargen,
    publicadoMs: arbFecha,
    actualizadoMs: arbFecha,
  });

const ESTADOS_LEGIBLES: readonly EstadoDeVigencia[] = ['vigente', 'vigente', 'vigente', 'vencida', 'futura'];
const ESTADOS_CON_INVALIDAS: readonly EstadoDeVigencia[] = ['vigente', 'vigente', 'vigente', 'vencida', 'futura', 'invalida'];

// ------------------------------------------------------------------------------------------------
// Property 18
// ------------------------------------------------------------------------------------------------

/**
 * Comprueba el orden de la Página 101 sobre el resultado: cada par adyacente va de mayor a menor nivel y, a igual nivel, de la fecha de publicación más
 * reciente a la más antigua. `rango` y `fecha` salen de la construcción de cada alerta.
 */
function comprobarOrden(resultado: readonly AlertaRiesgo[], rango: (a: AlertaRiesgo) => number, fecha: (a: AlertaRiesgo) => number, donde: string): void {
  for (let i = 1; i < resultado.length; i++) {
    const anterior = resultado[i - 1] as AlertaRiesgo;
    const actual = resultado[i] as AlertaRiesgo;
    expect(rango(anterior), `${donde}: posición ${i}, de mayor a menor nivel`).toBeGreaterThanOrEqual(rango(actual));
    if (rango(anterior) === rango(actual)) expect(fecha(anterior), `${donde}: posición ${i}, a igual nivel de la publicación más reciente a la más antigua`).toBeGreaterThanOrEqual(fecha(actual));
  }
}

describe('Property 18: orden de alertas y fusión de fuentes (sortAlerts, mergeSources)', () => {
  // Feature: teletexto-2-0
  // Property 18: Orden de alertas y fusión de fuentes
  // Validates: Requirements 2.2, 2.7
  it('Feature: teletexto-2-0, Property 18: Orden de alertas y fusión de fuentes. Validates: Requirements 2.2, 2.7', () => {
    // 1. `sortAlerts`: toda lista de alertas bien formadas (vigentes, vencidas y futuras, con empates exactos de nivel y fecha) sale como una PERMUTACIÓN de la
    //    lista (los mismos objetos, ni uno más ni uno menos, vencidas incluidas) ordenada por nivel de mayor a menor y, a igual nivel, por fecha de PUBLICACIÓN
    //    de la más reciente a la más antigua. No modifica la lista recibida.
    fc.assert(
      fc.property(arbAhora, fc.array(arbSemilla(ESTADOS_LEGIBLES), { maxLength: 40 }), (ahora, semillas) => {
        const construidas = construirTodas(semillas, ahora);
        const datos = new Map(construidas.map((c) => [c.alerta, c]));
        const entrada = congelar(construidas.map((c) => c.alerta));
        const resultado = sortAlerts(entrada);

        expect(resultado, 'devuelve una lista nueva').not.toBe(entrada);
        expect(resultado, 'permutación: los mismos objetos, sin quitar ni repetir').toHaveLength(entrada.length);
        expect(mismosObjetos(resultado, entrada)).toBe(true);
        expect(new Set(resultado).size).toBe(entrada.length);
        comprobarOrden(
          resultado,
          (a) => (datos.get(a) as Construida).rango,
          (a) => (datos.get(a) as Construida).publicadoMs,
          'sortAlerts',
        );
      }),
      { numRuns: 100 },
    );

    // 2. `mergeSources`: para cada combinación de disponibilidad de SENAMHI e INDECI (no disponible, disponible sin alertas, disponible con alertas; las 9, en cada muestra)
    //    se muestran las alertas de las fuentes disponibles, SENAMHI primero y INDECI después, y se nombra a cada fuente no disponible, en ese mismo orden.
    //    Una lista vacía es "disponible sin alertas": la fuente no se nombra. Las alertas de una fuente no disponible no aparecen.
    fc.assert(
      fc.property(
        arbAhora,
        fc.array(arbSemilla(ESTADOS_LEGIBLES, false, 'SENAMHI'), { maxLength: 6 }),
        fc.array(arbSemilla(ESTADOS_LEGIBLES, false, 'INDECI'), { maxLength: 6 }),
        fc.boolean(),
        (ahora, semillasS, semillasI, usarUndefined) => {
          const listaS = construirTodas(semillasS, ahora, (i) => `s${i}`).map((c) => c.alerta);
          const listaI = construirTodas(semillasI, ahora, (i) => `i${i}`).map((c) => c.alerta);
          const ausente = usarUndefined ? undefined : null;
          type Estado = 'ausente' | 'vacia' | 'conAlertas';
          const estados: Estado[] = ['ausente', 'vacia', 'conAlertas'];
          for (const estadoS of estados) {
            for (const estadoI of estados) {
              const entradaS = estadoS === 'ausente' ? ausente : estadoS === 'vacia' ? [] : listaS;
              const entradaI = estadoI === 'ausente' ? ausente : estadoI === 'vacia' ? [] : listaI;
              const r = mergeSources(entradaS, entradaI);
              const esperadas = [...(estadoS === 'conAlertas' ? listaS : []), ...(estadoI === 'conAlertas' ? listaI : [])];
              const noDisponibles: FuenteAlerta[] = [...(estadoS === 'ausente' ? (['SENAMHI'] as const) : []), ...(estadoI === 'ausente' ? (['INDECI'] as const) : [])];
              const donde = `SENAMHI ${estadoS}, INDECI ${estadoI}`;
              expect(r.alertas.length, donde).toBe(esperadas.length);
              r.alertas.forEach((a, i) => expect(a, `${donde}: alerta ${i}`).toBe(esperadas[i]));
              expect(r.fuentesNoDisponibles, donde).toEqual(noDisponibles);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('Property 18: decisiones de la implementación (NO son requisitos 2.2 ni 2.7)', () => {
  // Lo que sigue lo decide `alertas.ts` y los requisitos no lo dicen. Se prueba para que un cambio sea consciente; si el equipo decide otra cosa, se ajusta aquí.

  it('sortAlerts desempata por id ascendente, y el resultado no depende del orden en que llegan las alertas (con id únicos)', () => {
    fc.assert(
      fc.property(
        arbAhora,
        fc.array(arbSemilla(ESTADOS_LEGIBLES), { minLength: 2, maxLength: 30 }),
        fc.nat(),
        (ahora, semillas, giro) => {
          const construidas = construirTodas(semillas, ahora);
          const datos = new Map(construidas.map((c) => [c.alerta, c]));
          const alertas = construidas.map((c) => c.alerta);
          const resultado = sortAlerts(alertas);
          for (let i = 1; i < resultado.length; i++) {
            const a = datos.get(resultado[i - 1] as AlertaRiesgo) as Construida;
            const b = datos.get(resultado[i] as AlertaRiesgo) as Construida;
            if (a.rango === b.rango && a.publicadoMs === b.publicadoMs) {
              expect(String(a.alerta.id) < String(b.alerta.id), `empate exacto en la posición ${i}: ${a.alerta.id} antes que ${b.alerta.id}`).toBe(true);
            }
          }
          // Otro orden de llegada (rotación e inversión) da exactamente el mismo resultado.
          const k = giro % alertas.length;
          const rotada = [...alertas.slice(k), ...alertas.slice(0, k)];
          expect(sortAlerts(rotada)).toEqual(resultado);
          expect(sortAlerts([...alertas].reverse())).toEqual(resultado);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('sortAlerts manda al final un nivel que no es uno de los cuatro y, dentro de su nivel, una fecha de publicación ilegible', () => {
    fc.assert(
      fc.property(
        arbAhora,
        fc.array(fc.tuple(arbSemilla(ESTADOS_LEGIBLES), fc.constantFrom('normal', 'nivelRaro', 'fechaRara')), { maxLength: 30 }),
        (ahora, pares) => {
          const rangos = new Map<AlertaRiesgo, number>();
          const fechas = new Map<AlertaRiesgo, number>();
          const lista = pares.map(([semilla, tipo], i) => {
            const c = construir(semilla, ahora, `a${i}`);
            const alerta = (tipo === 'nivelRaro' ? { ...c.alerta, nivel: 'Extremo' } : tipo === 'fechaRara' ? { ...c.alerta, publicadoEn: 'ayer' } : c.alerta) as AlertaRiesgo;
            rangos.set(alerta, tipo === 'nivelRaro' ? -1 : c.rango);
            fechas.set(alerta, tipo === 'fechaRara' ? Number.NEGATIVE_INFINITY : c.publicadoMs);
            return alerta;
          });
          const resultado = sortAlerts(lista);
          expect(mismosObjetos(resultado, lista)).toBe(true);
          comprobarOrden(resultado, (a) => rangos.get(a) as number, (a) => fechas.get(a) as number, 'sortAlerts con datos ilegibles');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('mergeSources descarta la alerta cuya fuente no es la de su lista, quita los id repetidos (vale la primera), conserva los id que no son texto y no filtra ni ordena', () => {
    fc.assert(
      fc.property(
        arbAhora,
        fc.array(arbSemilla(ESTADOS_LEGIBLES, false, 'SENAMHI'), { minLength: 1, maxLength: 6 }),
        fc.array(arbSemilla(ESTADOS_LEGIBLES, false, 'INDECI'), { minLength: 1, maxLength: 6 }),
        (ahora, semillasS, semillasI) => {
          const s = construirTodas(semillasS, ahora, (i) => `s${i}`).map((c) => c.alerta);
          const i = construirTodas(semillasI, ahora, (k) => `i${k}`).map((c) => c.alerta);

          // La alerta que viene en la lista de la otra fuente se descarta. El resto conserva su orden, vencidas incluidas.
          const intrusaEnSenamhi = { ...(i[0] as AlertaRiesgo), id: 'intrusa-1' };
          const intrusaEnIndeci = { ...(s[0] as AlertaRiesgo), id: 'intrusa-2' };
          const r1 = mergeSources([intrusaEnSenamhi, ...s], [...i, intrusaEnIndeci]);
          expect(r1.alertas.length).toBe(s.length + i.length);
          [...s, ...i].forEach((a, k) => expect(r1.alertas[k]).toBe(a));
          expect(r1.fuentesNoDisponibles).toEqual([]);

          // Un id repetido: vale la primera aparición, dentro de la misma lista y entre fuentes.
          const repetidaEnIndeci = { ...(i[0] as AlertaRiesgo), id: (s[0] as AlertaRiesgo).id };
          const repetidaEnSenamhi = { ...(s[s.length - 1] as AlertaRiesgo), id: (s[0] as AlertaRiesgo).id };
          const r2 = mergeSources([...s, repetidaEnSenamhi], [repetidaEnIndeci, ...i]);
          expect(r2.alertas.filter((a) => a.id === (s[0] as AlertaRiesgo).id)).toEqual([s[0]]);
          expect(r2.alertas.filter((a) => a.id === (s[0] as AlertaRiesgo).id)[0]).toBe(s[0]);
          expect(r2.alertas.length).toBe(s.length + i.length);

          // Los id que no son un texto no se pueden comparar: se conservan todas.
          const sinTexto1 = { ...(s[0] as AlertaRiesgo), id: 5 } as unknown as AlertaRiesgo;
          const sinTexto2 = { ...(s[0] as AlertaRiesgo), id: 5 } as unknown as AlertaRiesgo;
          expect(mergeSources([sinTexto1, sinTexto2], []).alertas).toHaveLength(2);

          // Un valor que no es una lista es "no disponible", y lo que no es una alerta se salta.
          for (const noLista of ['x', {}, 5, true]) {
            const r3 = mergeSources(noLista as unknown as AlertaRiesgo[], i);
            expect(r3.fuentesNoDisponibles).toEqual(['SENAMHI']);
            expect(r3.alertas.length).toBe(i.length);
          }
          const r4 = mergeSources([null, 5, 'x', ...s] as unknown as AlertaRiesgo[], i);
          expect(r4.alertas.length).toBe(s.length + i.length);
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// Property 29
// ------------------------------------------------------------------------------------------------

describe('Property 29: alerta de varios Departamentos (detalleDepartamento, riesgoPorDepartamento)', () => {
  // Feature: teletexto-2-0
  // Property 29: Alerta de varios Departamentos
  // Validates: Requirements 4.16
  it('Feature: teletexto-2-0, Property 29: Alerta de varios Departamentos. Validates: Requirements 4.16', () => {
    expect([...CODIGOS_DEPARTAMENTO]).toEqual(CODIGOS); // las dos listas de los 25 códigos coinciden: el oráculo no depende de una sola

    // 1. Toda alerta vigente que cubre un conjunto de Departamentos aparece en el detalle de cada uno de ellos y en NINGÚN otro, y su nivel cuenta para el máximo de cada uno.
    //    La verdad (qué alertas son vigentes, qué Departamentos cubren, de qué rango) sale de la construcción. Las vencidas y las futuras no aparecen ni cuentan.
    fc.assert(
      fc.property(arbAhora, fc.array(arbSemilla(ESTADOS_LEGIBLES), { maxLength: 50 }), (ahora, semillas) => {
        const construidas = construirTodas(semillas, ahora);
        const alertas = congelar(construidas.map((c) => c.alerta));
        const riesgo = riesgoPorDepartamento(alertas, ahora);
        expect(Object.keys(riesgo).sort(), 'exactamente los 25 códigos').toEqual(CODIGOS);

        let apariciones = 0;
        for (const codigo of CODIGOS) {
          const esperadas = construidas.filter((c) => c.vigente && c.departamentos.includes(codigo));
          const enMapa = riesgo[codigo as CodigoDepartamento];
          // Mapa: las mismas alertas, en el orden del dataset (la misma referencia).
          expect(enMapa.alertas.length, `${codigo}: alertas del mapa`).toBe(esperadas.length);
          esperadas.forEach((c, i) => expect(enMapa.alertas[i], `${codigo}: alerta ${c.alerta.id}`).toBe(c.alerta));
          // Detalle: las mismas alertas (el orden del detalle es la Property 32).
          const detalle = detalleDepartamento(codigo, alertas, ahora);
          expect(mismosObjetos(detalle, esperadas.map((c) => c.alerta)), `${codigo}: detalle`).toBe(true);
          expect(detalle).toHaveLength(esperadas.length);
          // Nivel: el máximo entre las que lo cubren, o null si no hay ninguna. Nunca un nivel por defecto.
          const maximo = esperadas.length === 0 ? null : NIVELES[Math.max(...esperadas.map((c) => c.rango))];
          expect(enMapa.nivel, `${codigo}: nivel`).toBe(maximo);
          apariciones += detalle.length;
        }
        // Cada alerta vigente está exactamente una vez por cada Departamento que cubre: ni en uno más ni en uno menos.
        expect(apariciones).toBe(construidas.filter((c) => c.vigente).reduce((suma, c) => suma + c.departamentos.length, 0));
        for (const c of construidas) {
          const dondeAparece = CODIGOS.filter((codigo) => detalleDepartamento(codigo, alertas, ahora).includes(c.alerta));
          expect(dondeAparece, `${c.alerta.id} (${c.vigente ? 'vigente' : 'no vigente'})`).toEqual(c.vigente ? [...c.departamentos].sort() : []);
        }
      }),
      { numRuns: 100 },
    );

    // 2. Metamórfica: al agregar una alerta vigente que cubre `S` con nivel `L`, el nivel de cada Departamento de `S` pasa a ser el máximo entre el que tenía y `L`
    //    (su nivel contribuye al máximo), la alerta se añade a la lista de cada uno de ellos, y los demás Departamentos no cambian. No usa ningún cálculo de máximos propio.
    fc.assert(
      fc.property(
        arbAhora,
        fc.array(arbSemilla(ESTADOS_LEGIBLES), { maxLength: 30 }),
        arbSemilla(['vigente']),
        (ahora, semillas, semillaExtra) => {
          const base = construirTodas(semillas, ahora).map((c) => c.alerta);
          const extra = construir(semillaExtra, ahora, 'extra');
          const antes = riesgoPorDepartamento(base, ahora);
          const despues = riesgoPorDepartamento([...base, extra.alerta], ahora);
          const rangoDe = (nivel: string | null): number => (nivel === null ? -1 : RANGO[nivel as Nivel]);
          for (const codigo of CODIGOS) {
            const antesD = antes[codigo as CodigoDepartamento];
            const despuesD = despues[codigo as CodigoDepartamento];
            if (extra.departamentos.includes(codigo)) {
              expect(rangoDe(despuesD.nivel), `${codigo}: el nivel de la nueva contribuye al máximo`).toBe(Math.max(rangoDe(antesD.nivel), extra.rango));
              expect(despuesD.alertas, `${codigo}: la nueva alerta se añade`).toEqual([...antesD.alertas, extra.alerta]);
            } else {
              expect(despuesD.nivel, `${codigo}: un Departamento que no cubre no cambia`).toBe(antesD.nivel);
              expect(despuesD.alertas, `${codigo}: no recibe la alerta`).toEqual(antesD.alertas);
            }
          }
        },
      ),
      { numRuns: 100 },
    );

    // 3. Límites exactos de vigencia, con cada `ahora`: una alerta con inicio igual a `ahora`, otra con fin igual a `ahora` y otra con inicio igual a fin igual a `ahora` SÍ cuentan
    //    (los dos extremos son inclusivos); la que terminó 1 ms antes y la que empieza 1 ms después NO. Cada una cubre un Departamento distinto.
    fc.assert(
      fc.property(arbAhora, fc.constantFrom(...NIVELES), fc.integer({ min: 1, max: 50 }), (ahora, nivel, ancho) => {
        const casos: { codigo: string; inicio: number; fin: number; cuenta: boolean }[] = [
          { codigo: '01', inicio: ahora, fin: ahora + ancho, cuenta: true }, // inicio igual a ahora
          { codigo: '02', inicio: ahora - ancho, fin: ahora, cuenta: true }, // fin igual a ahora
          { codigo: '03', inicio: ahora, fin: ahora, cuenta: true }, // inicio igual a fin igual a ahora
          { codigo: '04', inicio: ahora - ancho - 1, fin: ahora - 1, cuenta: false }, // terminó 1 ms antes
          { codigo: '05', inicio: ahora + 1, fin: ahora + ancho + 1, cuenta: false }, // empieza 1 ms después
        ];
        const alertas = casos.map(({ codigo, inicio, fin }) => ({
          id: `limite-${codigo}`,
          nivel,
          departamentos: [codigo],
          vigencia: { inicio: iso(inicio), fin: iso(fin) },
          publicadoEn: iso(T0),
          actualizadoEn: iso(T0),
          fuente: 'SENAMHI',
        })) as unknown as AlertaRiesgo[];
        const riesgo = riesgoPorDepartamento(alertas, ahora);
        casos.forEach(({ codigo, cuenta }, i) => {
          expect(riesgo[codigo as CodigoDepartamento].nivel, `${codigo}: ${cuenta ? 'cuenta' : 'no cuenta'}`).toBe(cuenta ? nivel : null);
          expect(detalleDepartamento(codigo, alertas, ahora), codigo).toEqual(cuenta ? [alertas[i]] : []);
        });
      }),
      { numRuns: 100 },
    );

    // 4. Los casos de tamaño: una alerta que cubre uno solo, y otra que cubre los 25, están donde deben y en ningún otro lugar.
    fc.assert(
      fc.property(arbAhora, fc.constantFrom(...NIVELES), fc.constantFrom(...CODIGOS), (ahora, nivel, unico) => {
        const alerta = (id: string, departamentos: string[]): AlertaRiesgo =>
          construir({ nivel, fuente: 'SENAMHI', departamentos, ruido: 'ninguno', estado: 'vigente', variante: 0, margenInicio: 0, margenFin: 0, publicadoMs: T0, actualizadoMs: T0 }, ahora, id).alerta;
        const una = alerta('una', [unico]);
        const todas = alerta('todas', [...CODIGOS]);
        const rUna = riesgoPorDepartamento([una], ahora);
        const rTodas = riesgoPorDepartamento([todas], ahora);
        for (const codigo of CODIGOS) {
          expect(rUna[codigo as CodigoDepartamento].nivel, codigo).toBe(codigo === unico ? nivel : null);
          expect(detalleDepartamento(codigo, [una], ahora), codigo).toEqual(codigo === unico ? [una] : []);
          expect(rTodas[codigo as CodigoDepartamento].nivel, codigo).toBe(nivel);
          expect(detalleDepartamento(codigo, [todas], ahora), codigo).toEqual([todas]);
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 29: decisiones de la implementación (NO son el Requisito 4.16)', () => {
  it('un código repetido en la misma alerta cuenta una sola vez, y los códigos que no son de los 25 se ignoran', () => {
    fc.assert(
      fc.property(arbAhora, fc.array(arbSemilla(ESTADOS_LEGIBLES, true), { maxLength: 30 }), (ahora, semillas) => {
        const construidas = construirTodas(semillas, ahora);
        const alertas = construidas.map((c) => c.alerta);
        const riesgo = riesgoPorDepartamento(alertas, ahora);
        for (const codigo of CODIGOS) {
          const esperadas = construidas.filter((c) => c.vigente && c.departamentos.includes(codigo)).map((c) => c.alerta);
          const enMapa = riesgo[codigo as CodigoDepartamento].alertas;
          expect(enMapa.length, `${codigo}: una vez por alerta, aunque el código esté repetido`).toBe(esperadas.length);
          esperadas.forEach((a, i) => expect(enMapa[i]).toBe(a));
          expect(detalleDepartamento(codigo, alertas, ahora)).toHaveLength(esperadas.length);
        }
        // Los códigos inválidos ('99', '00', 'abc', '1') no aparecen como Departamento: solo hay 25 claves.
        expect(Object.keys(riesgo).sort()).toEqual(CODIGOS);
        for (const codigo of ['99', '00', 'abc', '1', '']) expect(detalleDepartamento(codigo, alertas, ahora)).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// Property 30
// ------------------------------------------------------------------------------------------------

/** Las dos vistas, calculadas con el mismo instante y la misma función de vigencia: la lista de la Página 101 y los detalles de los 25 Departamentos de la 400. */
function vistas(dataset: DatasetAlertas, ahora: number) {
  const vigentes = alertasVigentes(dataset, ahora);
  return {
    pagina101: sortAlerts(vigentes),
    riesgo: riesgoPorDepartamento(vigentes, ahora),
    detalles: Object.fromEntries(CODIGOS.map((codigo) => [codigo, detalleDepartamento(codigo, vigentes, ahora)])) as Record<string, AlertaRiesgo[]>,
  };
}

/** Lo que un lector ve de una alerta: su nivel, su vigencia y su lista de Departamentos, escritos a texto para compararlos con una instantánea. */
const aspecto = (a: AlertaRiesgo): string => JSON.stringify({ nivel: a.nivel, vigencia: a.vigencia, departamentos: a.departamentos });

function datasetDe(alertas: AlertaRiesgo[]): DatasetAlertas {
  return { metadatos: { fuente: 'VARIAS', publicadoEn: iso(T0), actualizadoEn: iso(T0) }, esDatoDePrueba: true, alertas };
}

/** Comprueba, en un instante, que las dos páginas muestran las mismas alertas con el mismo nivel, vigencia y Departamentos. */
function comprobarConsistencia(dataset: DatasetAlertas, construidas: readonly Construida[], instantaneas: ReadonlyMap<AlertaRiesgo, string>, t: number, donde: string): void {
  const esperadas = construidas.filter((c) => vigenteEn(c, t));
  const { pagina101, riesgo, detalles } = vistas(dataset, t);

  // Mismo conjunto de alertas: el de la 101 es el de las vigentes por construcción, y la unión de los 25 detalles de la 400 es igual a él.
  expect(mismosObjetos(pagina101, esperadas.map((c) => c.alerta)), `${donde}: la Página 101 muestra las alertas vigentes`).toBe(true);
  const union = new Set(CODIGOS.flatMap((codigo) => detalles[codigo] as AlertaRiesgo[]));
  expect(mismosObjetos([...union], pagina101), `${donde}: la unión de los Departamentos de la 400 es la lista de la 101`).toBe(true);
  expect(new Set(ids(pagina101)), `${donde}: por identificador`).toEqual(new Set(CODIGOS.flatMap((codigo) => ids(detalles[codigo] as AlertaRiesgo[]))));

  for (const c of esperadas) {
    // Cada alerta está en la 400 exactamente en los Departamentos que declara, y en las dos páginas conserva su nivel, su vigencia y su lista de Departamentos.
    const donde400 = CODIGOS.filter((codigo) => (detalles[codigo] as AlertaRiesgo[]).includes(c.alerta));
    expect(donde400, `${donde}: ${c.alerta.id} en la 400`).toEqual([...c.departamentos].sort());
    for (const vista of [pagina101.filter((a) => a === c.alerta), ...donde400.map((codigo) => (detalles[codigo] as AlertaRiesgo[]).filter((a) => a === c.alerta))]) {
      expect(vista, `${donde}: ${c.alerta.id} aparece una vez en cada vista`).toHaveLength(1);
      expect(aspecto(vista[0] as AlertaRiesgo), `${donde}: ${c.alerta.id} igual que en el dataset`).toBe(instantaneas.get(c.alerta));
    }
  }

  // El nivel de cada Departamento es el máximo de las alertas de la 101 que lo cubren (rangos de la construcción), o null; y su lista es la de su detalle.
  for (const codigo of CODIGOS) {
    const cubren = esperadas.filter((c) => c.departamentos.includes(codigo));
    expect(riesgo[codigo as CodigoDepartamento].nivel, `${donde}: nivel de ${codigo}`).toBe(cubren.length === 0 ? null : NIVELES[Math.max(...cubren.map((c) => c.rango))]);
    expect(mismosObjetos(riesgo[codigo as CodigoDepartamento].alertas, detalles[codigo] as AlertaRiesgo[]), `${donde}: lista de ${codigo}`).toBe(true);
  }

  // La 400 da lo mismo si recibe todas las alertas del dataset que si recibe solo las vigentes: la vigencia se decide igual en las dos vías.
  const sinFiltrar = riesgoPorDepartamento(dataset.alertas, t);
  for (const codigo of CODIGOS) {
    expect(sinFiltrar[codigo as CodigoDepartamento].nivel, `${donde}: ${codigo} sin filtrar`).toBe(riesgo[codigo as CodigoDepartamento].nivel);
    expect(mismosObjetos(sinFiltrar[codigo as CodigoDepartamento].alertas, riesgo[codigo as CodigoDepartamento].alertas), `${donde}: ${codigo} sin filtrar`).toBe(true);
  }
}

describe('Property 30: consistencia entre las Páginas 101 y 400 (alertasVigentes, sortAlerts, riesgoPorDepartamento, detalleDepartamento)', () => {
  // Feature: teletexto-2-0
  // Property 30: Consistencia entre las Páginas 101 y 400
  // Validates: Requirements 2.8, 4.13
  it('Feature: teletexto-2-0, Property 30: Consistencia entre las Páginas 101 y 400. Validates: Requirements 2.8, 4.13', () => {
    // 1. Para todo dataset (hasta 50 alertas: ver las limitaciones del encabezado) y todo `ahora`, con alertas vigentes, vencidas, futuras y mal formadas: la lista de la 101
    //    es igual, por identificador y por objeto, a la unión de las alertas de los 25 Departamentos de la 400, y cada alerta tiene el mismo nivel, vigencia y Departamentos
    //    en las dos vistas. La verdad de qué es vigente sale de los milisegundos de la construcción. El dataset va congelado: ninguna vista puede modificarlo.
    fc.assert(
      fc.property(arbAhora, fc.array(arbSemilla(ESTADOS_CON_INVALIDAS), { maxLength: 50 }), (ahora, semillas) => {
        const construidas = construirTodas(semillas, ahora);
        expect(construidas.every((c) => vigenteEn(c, ahora) === c.vigente), 'la verdad por construcción es coherente').toBe(true);
        const instantaneas = new Map(construidas.map((c) => [c.alerta, aspecto(c.alerta)]));
        const dataset = congelar(datasetDe(construidas.map((c) => c.alerta)));
        comprobarConsistencia(dataset, construidas, instantaneas, ahora, `ahora ${iso(ahora)}`);
      }),
      { numRuns: 100 },
    );

    // 2. El reloj avanza sobre un dataset YA cargado: en los bordes exactos de una alerta vigente (su inicio, 1 ms antes, su fin y 1 ms después) las dos páginas cambian
    //    juntas y siguen coincidiendo entre sí y con la verdad por construcción. La alerta está en las dos en su inicio y en su fin, y en ninguna 1 ms antes ni 1 ms después.
    fc.assert(
      fc.property(arbAhora, fc.array(arbSemilla(ESTADOS_CON_INVALIDAS), { minLength: 1, maxLength: 50 }), fc.nat(), (ahora, semillas, elegida) => {
        const construidas = construirTodas(semillas, ahora);
        const instantaneas = new Map(construidas.map((c) => [c.alerta, aspecto(c.alerta)]));
        const dataset = congelar(datasetDe(construidas.map((c) => c.alerta)));
        const legibles = construidas.filter((c) => c.valida);
        if (legibles.length === 0) return;
        const x = legibles[elegida % legibles.length] as Construida;
        const instantes: [string, number, boolean][] = [
          ['1 ms antes del inicio', x.inicioMs - 1, false],
          ['en el inicio', x.inicioMs, true],
          ['en el fin', x.finMs, true],
          ['1 ms después del fin', x.finMs + 1, false],
        ];
        for (const [etiqueta, t, debeEstar] of instantes) {
          comprobarConsistencia(dataset, construidas, instantaneas, t, `${etiqueta} (${x.alerta.id})`);
          const { pagina101, detalles } = vistas(dataset, t);
          expect(pagina101.includes(x.alerta), `${etiqueta}: Página 101`).toBe(debeEstar);
          expect(CODIGOS.some((codigo) => (detalles[codigo] as AlertaRiesgo[]).includes(x.alerta)), `${etiqueta}: Página 400`).toBe(debeEstar);
        }
      }),
      { numRuns: 100 },
    );

    // 3. Con identificadores repetidos (varias alertas con el mismo id): igual por identificador y, además, cada objeto está en la 400 exactamente en sus Departamentos.
    fc.assert(
      fc.property(arbAhora, fc.array(arbSemilla(ESTADOS_CON_INVALIDAS), { minLength: 1, maxLength: 50 }), fc.integer({ min: 1, max: 4 }), (ahora, semillas, cuantos) => {
        const construidas = construirTodas(semillas, ahora, (i) => `repetido-${i % cuantos}`);
        const instantaneas = new Map(construidas.map((c) => [c.alerta, aspecto(c.alerta)]));
        const dataset = congelar(datasetDe(construidas.map((c) => c.alerta)));
        const { pagina101, detalles } = vistas(dataset, ahora);
        const esperadas = construidas.filter((c) => vigenteEn(c, ahora));
        expect(new Set(ids(pagina101)), 'por identificador').toEqual(new Set(esperadas.map((c) => c.alerta.id)));
        expect(new Set(CODIGOS.flatMap((codigo) => ids(detalles[codigo] as AlertaRiesgo[]))), 'por identificador, en la 400').toEqual(new Set(ids(pagina101)));
        for (const c of esperadas) {
          expect(CODIGOS.filter((codigo) => (detalles[codigo] as AlertaRiesgo[]).includes(c.alerta)), `${c.alerta.id}`).toEqual([...c.departamentos].sort());
          expect(aspecto(c.alerta)).toBe(instantaneas.get(c.alerta));
        }
        expect(pagina101).toHaveLength(esperadas.length);
      }),
      { numRuns: 100 },
    );
  });
});
