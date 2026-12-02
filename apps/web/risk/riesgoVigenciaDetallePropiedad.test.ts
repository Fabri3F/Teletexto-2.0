import { CODIGOS_DEPARTAMENTO, type AlertaRiesgo, type CodigoDepartamento, type DatasetAlertas, type FuenteAlerta } from '@teletexto/modelo';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { alertasVigentes, detalleDepartamento, esVigente, riesgoPorDepartamento, type RiesgoDepartamento } from './alertas.ts';

// Tareas 5.3, 5.4 y 5.7. Property 27 (riesgo por Departamento; Requisitos 4.1, 4.2, 4.5, 4.9 y 18.8), Property 28 (vigencia con reloj inyectado; Requisitos 4.6 y 2.1)
// y Property 32 (detalle y orden de alertas del Departamento; Requisitos 4.7, 4.8, 4.9, 4.20 y 9.5), sobre apps/web/risk/alertas.ts.
//
// TRES PROPIEDADES INDEPENDIENTES. Cada una tiene su `it` y su oráculo. Solo se comparten las utilidades y los generadores locales. Este archivo no importa nada de
// alertasPropiedad.test.ts (importar un archivo de pruebas registraría sus pruebas aquí): las utilidades están repetidas a propósito.
//
// ORÁCULOS INDEPENDIENTES. Ninguna respuesta esperada se calcula con `esVigente`, `riesgoPorDepartamento` ni `detalleDepartamento`. Las alertas se CONSTRUYEN a partir de
// enteros en milisegundos (el texto ISO se escribe con `Date.toISOString`), así que antes de ejecutar nada se sabe cuáles son vigentes, qué Departamentos cubren y de
// qué rango son. La vigencia esperada es la desigualdad `inicio <= t <= fin` escrita en esta prueba. El rango de cada nivel sale de un arreglo escrito aquí.
// Las listas se comparan por identidad de objeto.
//
// REQUISITOS CONTRA DECISIONES DE LA IMPLEMENTACIÓN. Lo que dice la especificación se prueba en el `describe` de cada propiedad. Lo que `alertas.ts` decide por su cuenta
// y los requisitos no dicen (desempate por `id`, fecha de actualización ilegible al final, `ahora` que no es un número finito, textos de fecha que no son UTC con `Z`,
// no quitar `id` repetidos, código de Departamento que no es de los 25) va en un `describe` aparte que lo dice.
//
// LIMITACIONES (qué NO se prueba aquí)
//   - Property 27: su cláusula de vista (Estilo_Neutro, texto exacto "Sin información disponible", que ningún color ni nombre de nivel aparezca en el render, el nombre
//     accesible o el detalle de un Departamento sin alertas; Requisitos 4.1 (el mapa), 4.9 (el texto) y 18.8) es del componente del mapa y de su panel de detalle
//     (tareas 12.1, 12.2 y 12.6), que todavía no existen. Aquí se prueba su señal lógica: nivel `null`, lista de alertas vacía y detalle vacío.
//   - Property 28: la zona horaria de Perú (UTC-5) del Requisito 4.6 solo interviene al mostrar fechas (tarea 4.2). `esVigente` compara instantes UTC. El tope de 50 alertas y
//     la vista de la Página 101 (Requisito 2.1; tarea 7.6) no existen: solo se prueba la parte "lista de alertas vigentes". "Dato de la red o de la Caché_Local" se modela
//     como dos copias equivalentes del dataset (la segunda, reconstruida desde JSON): `alertas.ts` no distingue el origen, así que lo que se demuestra es que el resultado
//     depende solo de los datos y de `ahora`, no que exista una ruta de caché.
//   - Property 32: el formato `DD/MM/AAAA HH:mm`, el texto "Sin información disponible", el enlace o referencia (y "No disponible" sin ellos; Requisito 9.5) y el límite de 1 s
//     de mostrar el detalle (Requisito 4.7) son de la vista (tareas 12.2 y 12.6, y 7.9 para el Requisito 9). `detalleDepartamento` solo devuelve las alertas. Aquí se
//     comprueba que las entrega completas, sin recortar ningún campo, y en el orden correcto.

// Cada propiedad ejecuta cientos de datasets en un solo `it`: con toda la suite en paralelo puede acercarse al límite por defecto de 5 s.
vi.setConfig({ testTimeout: 60_000 });

// Seguro adicional: si una prueba fallara a medias, el reloj del sistema se restaura siempre.
afterEach(() => {
  vi.useRealTimers();
});

// ------------------------------------------------------------------------------------------------
// Utilidades y datos de referencia (escritos aquí)
// ------------------------------------------------------------------------------------------------

const NIVELES = ['Bajo', 'Moderado', 'Alto', 'Muy alto'] as const;
type Nivel = (typeof NIVELES)[number];
/** Rango de cada nivel, de menor a mayor, según el glosario de los requisitos. */
const RANGO: Readonly<Record<Nivel, number>> = { Bajo: 0, Moderado: 1, Alto: 2, 'Muy alto': 3 };
/** Los 25 códigos, escritos aparte del modelo. */
const CODIGOS = Array.from({ length: 25 }, (_, i) => String(i + 1).padStart(2, '0'));
const DIA = 86_400_000;

const iso = (ms: number): string => new Date(ms).toISOString();
/** Texto de una fecha: con milisegundos, o sin ellos (`...:00Z`) cuando la fecha es un segundo exacto y se pide la forma corta. */
const texto = (ms: number, sinMs: boolean): string => (sinMs && ms % 1000 === 0 ? iso(ms).replace('.000Z', 'Z') : iso(ms));
const ids = (alertas: readonly AlertaRiesgo[]): string[] => alertas.map((a) => a.id);
const de = (riesgo: Record<CodigoDepartamento, RiesgoDepartamento>, codigo: string): RiesgoDepartamento => riesgo[codigo as CodigoDepartamento];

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

/** Misma lista, objeto por objeto y en el mismo orden. */
function esperarIdentidad(real: readonly unknown[], esperado: readonly unknown[], donde: string): void {
  expect(real.length, `${donde}: cantidad`).toBe(esperado.length);
  esperado.forEach((e, i) => expect(real[i], `${donde}: posición ${i}`).toBe(e));
}

/** Mezcla determinista (la misma semilla da el mismo orden): no depende de `Math.random`. */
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
// Construcción de alertas con su verdad conocida
// ------------------------------------------------------------------------------------------------

/** Todo lo necesario para escribir una alerta bien formada. Las fechas son enteros en milisegundos. */
interface Datos {
  id: string;
  nivel: Nivel;
  departamentos: readonly string[];
  inicioMs: number;
  finMs: number;
  publicadoMs: number;
  actualizadoMs: number;
  /** Escribe las fechas que son un segundo exacto sin milisegundos (`...:00Z`). */
  sinMs: boolean;
  fuente: FuenteAlerta;
  tipoRiesgo: string;
}

function crearAlerta(d: Datos): AlertaRiesgo {
  return {
    id: d.id,
    esDatoDePrueba: true,
    titulo: `Alerta ${d.id}`,
    tipoRiesgo: d.tipoRiesgo,
    nivel: d.nivel,
    nivelOficial: { texto: d.nivel, esMaximo: d.nivel === 'Muy alto' },
    departamentos: [...d.departamentos],
    vigencia: { inicio: texto(d.inicioMs, d.sinMs), fin: texto(d.finMs, d.sinMs) },
    publicadoEn: texto(d.publicadoMs, d.sinMs),
    actualizadoEn: texto(d.actualizadoMs, d.sinMs),
    fuente: d.fuente,
    aviso: { id: `aviso-${d.id}`, textoOriginal: 'Texto del aviso.', referencia: `Aviso oficial ${d.id}`, recomendaciones: [] },
  } as unknown as AlertaRiesgo;
}

/** Verdad de vigencia con los milisegundos de la construcción, sin `esVigente`: `inicio <= t <= fin`, ambos extremos incluidos. */
const vigenteEn = (d: Datos, t: number): boolean => d.inicioMs <= t && t <= d.finMs;

/** Cada una rompe UNA regla de lectura: la alerta deja de ser vigente aunque sus fechas incluyan `ahora`. */
const ROTURAS: readonly ((a: Record<string, unknown>) => Record<string, unknown>)[] = [
  (a) => ({ ...a, nivel: 'Extremo' }),
  (a) => ({ ...a, nivel: 'bajo' }),
  (a) => ({ ...a, vigencia: { ...(a['vigencia'] as object), inicio: 'ayer' } }),
  (a) => ({ ...a, vigencia: { ...(a['vigencia'] as object), fin: '' } }),
  (a) => ({ ...a, vigencia: { ...(a['vigencia'] as object), fin: '2026-02-30T00:00:00Z' } }),
  (a) => ({ ...a, vigencia: undefined }),
  (a) => ({ ...a, departamentos: [] }),
  (a) => ({ ...a, departamentos: ['99', '00', 'abc'] }),
  (a) => ({ ...a, departamentos: 'ninguno' }),
  (a) => ({ ...a, vigencia: { ...(a['vigencia'] as Record<string, unknown>), inicio: String((a['vigencia'] as Record<string, unknown>)['inicio']).replace('Z', '-05:00') } }),
  (a) => ({ ...a, vigencia: { ...(a['vigencia'] as Record<string, unknown>), fin: String((a['vigencia'] as Record<string, unknown>)['fin']).replace('Z', '') } }),
  (a) => ({ ...a, vigencia: { ...(a['vigencia'] as Record<string, unknown>), inicio: String((a['vigencia'] as Record<string, unknown>)['inicio']).slice(0, 10) } }),
  (a) => ({ ...a, vigencia: { ...(a['vigencia'] as Record<string, unknown>), fin: String((a['vigencia'] as Record<string, unknown>)['fin']).replace('T', ' ') } }),
];

const romper = (alerta: AlertaRiesgo, variante: number): AlertaRiesgo =>
  (ROTURAS[variante % ROTURAS.length] as (a: Record<string, unknown>) => Record<string, unknown>)(alerta as unknown as Record<string, unknown>) as unknown as AlertaRiesgo;

type Estado = 'vigente' | 'vencida' | 'futura' | 'invalida';

/** Vigencia de una alerta respecto de `ahora`: vigente (incluye `ahora`), vencida (terminó 1 ms antes o más), futura (empieza 1 ms después o más). */
function fechasDe(estado: Estado, ahora: number, m1: number, m2: number): { inicioMs: number; finMs: number } {
  if (estado === 'vencida') {
    const finMs = ahora - 1 - m2;
    return { inicioMs: finMs - m1, finMs };
  }
  if (estado === 'futura') {
    const inicioMs = ahora + 1 + m1;
    return { inicioMs, finMs: inicioMs + m2 };
  }
  return { inicioMs: ahora - m1, finMs: ahora + m2 };
}

interface Spec {
  nivel: Nivel;
  departamentos: readonly string[];
  estado: Estado;
  variante: number;
  m1: number;
  m2: number;
  publicadoMs: number;
  actualizadoMs: number;
  sinMs: boolean;
  fuente: FuenteAlerta;
  tipoRiesgo: string;
}

interface Construida {
  alerta: AlertaRiesgo;
  datos: Datos;
  /** Verdadero si es vigente en el `ahora` con que se construyó. */
  vigente: boolean;
  /** Departamentos válidos y distintos que cubre. Vacío si la alerta es ilegible. */
  departamentos: string[];
  rango: number;
}

const T0 = Date.parse('2026-11-15T14:00:00Z');

function spec(cambios: Partial<Spec>): Spec {
  return { nivel: 'Bajo', departamentos: ['01'], estado: 'vigente', variante: 0, m1: 0, m2: 0, publicadoMs: T0, actualizadoMs: T0, sinMs: false, fuente: 'SENAMHI', tipoRiesgo: 'Helada', ...cambios };
}

function construirDe(s: Spec, ahora: number, id: string): Construida {
  const { inicioMs, finMs } = fechasDe(s.estado, ahora, s.m1, s.m2);
  const datos: Datos = {
    id,
    nivel: s.nivel,
    departamentos: s.departamentos,
    inicioMs,
    finMs,
    publicadoMs: s.publicadoMs,
    actualizadoMs: s.actualizadoMs,
    sinMs: s.sinMs,
    fuente: s.fuente,
    tipoRiesgo: s.tipoRiesgo,
  };
  const invalida = s.estado === 'invalida';
  const alerta = invalida ? romper(crearAlerta(datos), s.variante) : crearAlerta(datos);
  return { alerta, datos, vigente: s.estado === 'vigente', departamentos: invalida ? [] : [...new Set(s.departamentos)], rango: RANGO[s.nivel] };
}

const datasetDe = (alertas: AlertaRiesgo[]): DatasetAlertas => ({ metadatos: { fuente: 'VARIAS', publicadoEn: iso(T0), actualizadoEn: iso(T0) }, esDatoDePrueba: true, alertas });

// ------------------------------------------------------------------------------------------------
// Generadores
// ------------------------------------------------------------------------------------------------

const INSTANTE_MINIMO = Date.parse('2020-01-01T00:00:00Z');
const INSTANTE_MAXIMO = Date.parse('2040-12-31T23:59:59Z');
/** Instante de la consulta: cualquiera, o un segundo exacto (para que las fechas puedan escribirse sin milisegundos). */
const arbAhora = fc.oneof(
  fc.integer({ min: INSTANTE_MINIMO, max: INSTANTE_MAXIMO }),
  fc.integer({ min: Math.ceil(INSTANTE_MINIMO / 1000), max: Math.floor(INSTANTE_MAXIMO / 1000) }).map((s) => s * 1000),
);

/** Márgenes de vigencia en ms: incluye 0 (el límite exacto), 1 ms, 1 s y valores grandes. */
const arbMargen = fc.oneof({ weight: 3, arbitrary: fc.constantFrom(0, 1, 999, 1000) }, { weight: 2, arbitrary: fc.integer({ min: 0, max: 40 * DIA }) });
/** Desfase de un extremo de la vigencia respecto de `ahora`: los bordes (-1, 0, 1 ms y 1 s) pesan más que los valores cualquiera. */
const arbDesfase = fc.oneof({ weight: 4, arbitrary: fc.constantFrom(-1000, -1, 0, 1, 1000) }, { weight: 2, arbitrary: fc.integer({ min: -40 * DIA, max: 40 * DIA }) });
/** Fechas de publicación y actualización: pocos valores repetidos (para que haya empates exactos y diferencias de milisegundos) y otros cualquiera. */
const arbFecha = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(T0, T0 + 1, T0 + 500, T0 + 1000, T0 + 60_000) },
  { weight: 2, arbitrary: fc.integer({ min: T0 - 30 * DIA, max: T0 + 30 * DIA }) },
);

/** Conjunto de Departamentos: uno, pocos, muchos o los 25. Siempre códigos válidos y distintos. */
const arbDepartamentos: fc.Arbitrary<readonly string[]> = fc.oneof(
  { weight: 3, arbitrary: fc.subarray(CODIGOS, { minLength: 1, maxLength: 5 }) },
  { weight: 2, arbitrary: fc.subarray(CODIGOS, { minLength: 1 }) },
  { weight: 1, arbitrary: fc.constantFrom(...CODIGOS).map((c) => [c]) },
  { weight: 1, arbitrary: fc.constant([...CODIGOS]) },
);

const arbSpec = (estados: readonly Estado[]): fc.Arbitrary<Spec> =>
  fc.record({
    nivel: fc.constantFrom(...NIVELES),
    departamentos: arbDepartamentos,
    estado: fc.constantFrom(...estados),
    variante: fc.nat(1000),
    m1: arbMargen,
    m2: arbMargen,
    publicadoMs: arbFecha,
    actualizadoMs: arbFecha,
    sinMs: fc.boolean(),
    fuente: fc.constantFrom<FuenteAlerta>('SENAMHI', 'INDECI'),
    tipoRiesgo: fc.constantFrom('Helada', 'Lluvia intensa', 'Sequía'),
  });

const ESTADOS_TODOS: readonly Estado[] = ['vigente', 'vigente', 'vigente', 'vencida', 'futura', 'invalida'];
const ESTADOS_SIN_VIGENTES = ['vencida', 'futura', 'invalida'] as const;

// ------------------------------------------------------------------------------------------------
// Property 27
// ------------------------------------------------------------------------------------------------

/** Una alerta con los códigos de los Departamentos que cubre y su verdad. */
interface Item {
  codigos: string[];
  c: Construida;
}

const arbTrampa = fc.record({
  estado: fc.constantFrom(...ESTADOS_SIN_VIGENTES),
  nivel: fc.constantFrom(...NIVELES),
  variante: fc.nat(1000),
  m1: arbMargen,
  m2: arbMargen,
});
const arbPlan = fc.record({
  /** Nivel máximo que debe tener el Departamento, o `null` si no debe tener ninguna alerta vigente. */
  objetivo: fc.option(fc.constantFrom(...NIVELES), { nil: null }),
  principal: fc.record({ m1: arbMargen, m2: arbMargen }),
  /** Otros Departamentos (por posición) con los que comparte una alerta vigente: su nivel es el menor de los objetivos que cubre, así que no cambia ningún máximo. */
  acompanantes: fc.array(fc.nat(24), { maxLength: 2 }),
  /** Alertas vigentes de otro nivel: solo se usan las que no superan al objetivo. */
  menores: fc.array(fc.record({ nivel: fc.constantFrom(...NIVELES), m1: arbMargen, m2: arbMargen }), { maxLength: 2 }),
  trampas: fc.array(arbTrampa, { maxLength: 3 }),
});
const arbPlanes = fc.array(arbPlan, { minLength: 25, maxLength: 25 });
type Plan = typeof arbPlan extends fc.Arbitrary<infer T> ? T : never;

/**
 * Un plan por Departamento (el índice es su código). Con objetivo: una alerta vigente de ese nivel, otras vigentes que no lo superan y, a veces, una alerta vigente que\n * comparte con otros Departamentos con objetivo (de nivel igual al menor de ellos). Siempre: alertas trampa que
 * NO son vigentes (vencidas, futuras o ilegibles), una de ellas de nivel "Muy alto". El nivel esperado del Departamento es su objetivo, y se sabe antes de ejecutar nada.
 */
function construirPlanes(planes: readonly Plan[], ahora: number, semilla: number): Item[] {
  const items: Item[] = [];
  let n = 0;
  const poner = (codigos: string[], cambios: Partial<Spec>): void => {
    items.push({ codigos, c: construirDe(spec({ ...cambios, departamentos: codigos }), ahora, `${codigos[0]}-${n++}`) });
  };
  planes.forEach((plan, i) => {
    const codigo = CODIGOS[i] as string;
    if (plan.objetivo !== null) {
      poner([codigo], { nivel: plan.objetivo, m1: plan.principal.m1, m2: plan.principal.m2 });
      for (const m of plan.menores) if (RANGO[m.nivel] <= RANGO[plan.objetivo]) poner([codigo], { nivel: m.nivel, m1: m.m1, m2: m.m2 });
      const cubiertos = [...new Set([i, ...plan.acompanantes])].filter((k) => (planes[k] as Plan).objetivo !== null);
      if (cubiertos.length >= 2) {
        const menor = Math.min(...cubiertos.map((k) => RANGO[(planes[k] as Plan).objetivo as Nivel]));
        poner(cubiertos.map((k) => CODIGOS[k] as string), { nivel: NIVELES[menor] as Nivel, m1: plan.principal.m1, m2: plan.principal.m2 });
      }
    }
    for (const t of plan.trampas) poner([codigo], { nivel: t.nivel, estado: t.estado, variante: t.variante, m1: t.m1, m2: t.m2 });
    poner([codigo], { nivel: 'Muy alto', estado: ESTADOS_SIN_VIGENTES[i % 3] as Estado, variante: i });
  });
  return barajar(items, semilla);
}

const arbRuido = fc.record({
  estado: fc.constantFrom(...ESTADOS_SIN_VIGENTES),
  nivel: fc.constantFrom(...NIVELES),
  departamentos: arbDepartamentos,
  variante: fc.nat(1000),
  m1: arbMargen,
  m2: arbMargen,
  posicion: fc.nat(),
});

describe('Property 27: riesgo por Departamento (riesgoPorDepartamento)', () => {
  // Feature: teletexto-2-0
  // Property 27: Riesgo por departamento
  // Validates: Requirements 4.1, 4.2, 4.5, 4.9, 18.8
  it('Feature: teletexto-2-0, Property 27: Riesgo por departamento. Validates: Requirements 4.1, 4.2, 4.5, 4.9, 18.8', () => {
    expect([...CODIGOS_DEPARTAMENTO]).toEqual(CODIGOS); // las dos listas de los 25 códigos coinciden: el oráculo no depende de una sola

    // 1. Un nivel objetivo (o ninguno) por cada uno de los 25 Departamentos, con alertas vigentes de nivel igual o menor, alertas vigentes compartidas entre varios Departamentos (de nivel igual al menor de sus objetivos,
    //    así que cuentan para el máximo de cada uno sin cambiarlo) y alertas trampa (vencidas, futuras e ilegibles, una siempre "Muy alto"). Hay exactamente una entrada por código, y el nivel de cada una es su objetivo: el máximo por rango entre sus alertas vigentes, o `null`
    //    sin ninguna. Sin vigentes, el nivel es `null`, la lista de alertas está vacía y el detalle está vacío (la señal lógica de "Sin información disponible").
    fc.assert(
      fc.property(arbAhora, arbPlanes, fc.nat(), (ahora, planes, semilla) => {
        const items = construirPlanes(planes, ahora, semilla);
        const lista = congelar(items.map((x) => x.c.alerta));
        const riesgo = riesgoPorDepartamento(lista, ahora);
        expect(Object.keys(riesgo).sort(), 'exactamente los 25 códigos').toEqual(CODIGOS);
        planes.forEach((plan, i) => {
          const codigo = CODIGOS[i] as string;
          const entrada = de(riesgo, codigo);
          expect(Object.keys(entrada).sort(), `${codigo}: forma de la entrada`).toEqual(['alertas', 'nivel']);
          expect(entrada.nivel, `${codigo}: nivel`).toBe(plan.objetivo);
          esperarIdentidad(entrada.alertas, items.filter((x) => x.codigos.includes(codigo) && x.c.vigente).map((x) => x.c.alerta), `${codigo}: alertas vigentes`);
          if (plan.objetivo === null) {
            expect(entrada.nivel, `${codigo}: sin alertas vigentes no hay nivel, tampoco "Bajo"`).toBeNull();
            expect(entrada.alertas, `${codigo}: sin alertas`).toEqual([]);
            expect(detalleDepartamento(codigo, lista, ahora), `${codigo}: detalle vacío`).toEqual([]);
          } else {
            expect(NIVELES as readonly unknown[], `${codigo}: un nivel de los cuatro`).toContain(entrada.nivel);
          }
        });
      }),
      { numRuns: 100 },
    );

    // 2. Las 15 combinaciones no vacías de los cuatro niveles, cada una en un Departamento distinto y en cada muestra: el nivel es el más alto de la combinación (por ejemplo,
    //    "Alto" con "Bajo" da "Alto", que un máximo calculado por texto fallaría) y los otros 10 Departamentos quedan en `null`. Las alertas llegan mezcladas.
    fc.assert(
      fc.property(arbAhora, fc.nat(24), fc.nat(), arbMargen, arbMargen, (ahora, desplazamiento, semilla, m1, m2) => {
        const items: Item[] = [];
        const alto = new Map<string, number>();
        for (let mascara = 1; mascara <= 15; mascara++) {
          const codigo = CODIGOS[(mascara - 1 + desplazamiento) % 25] as string;
          let masAlto = -1;
          for (let bit = 0; bit < 4; bit++) {
            if (((mascara >> bit) & 1) === 0) continue;
            masAlto = bit;
            items.push({ codigos: [codigo], c: construirDe(spec({ nivel: NIVELES[bit] as Nivel, departamentos: [codigo], m1, m2 }), ahora, `${codigo}-${bit}`) });
          }
          alto.set(codigo, masAlto);
        }
        const lista = barajar(items, semilla).map((x) => x.c.alerta);
        const riesgo = riesgoPorDepartamento(lista, ahora);
        for (const codigo of CODIGOS) {
          const masAlto = alto.get(codigo);
          expect(de(riesgo, codigo).nivel, `${codigo}: combinación`).toBe(masAlto === undefined ? null : NIVELES[masAlto]);
          expect(de(riesgo, codigo).alertas, `${codigo}: alertas`).toHaveLength(masAlto === undefined ? 0 : items.filter((x) => x.codigos.includes(codigo)).length);
        }
      }),
      { numRuns: 100 },
    );

    // 3. Añadir alertas que NO son vigentes (vencidas, futuras o ilegibles, de cualquier nivel, también "Muy alto", y de cualquier conjunto de Departamentos) en cualquier
    //    posición no modifica el resultado: ni el nivel ni las alertas de ninguno de los 25 Departamentos.
    fc.assert(
      fc.property(arbAhora, arbPlanes, fc.nat(), fc.array(arbRuido, { maxLength: 20 }), (ahora, planes, semilla, ruido) => {
        const base = construirPlanes(planes, ahora, semilla).map((x) => x.c.alerta);
        const antes = riesgoPorDepartamento(base, ahora);
        const mezcla = [...base];
        ruido.forEach((r, i) => {
          const { alerta } = construirDe(spec({ nivel: r.nivel, departamentos: r.departamentos, estado: r.estado, variante: r.variante, m1: r.m1, m2: r.m2 }), ahora, `ruido-${i}`);
          mezcla.splice(r.posicion % (mezcla.length + 1), 0, alerta);
        });
        const despues = riesgoPorDepartamento(mezcla, ahora);
        for (const codigo of CODIGOS) {
          expect(de(despues, codigo).nivel, `${codigo}: nivel`).toBe(de(antes, codigo).nivel);
          esperarIdentidad(de(despues, codigo).alertas, de(antes, codigo).alertas, `${codigo}: alertas`);
        }
      }),
      { numRuns: 100 },
    );

    // 4. Nunca hay un nivel por defecto. Sin alertas, con solo alertas que no son vigentes, antes de que empiece la primera y después de que termine la última (sobre un
    //    dataset ya cargado), los 25 Departamentos quedan en `null` y sin alertas.
    fc.assert(
      fc.property(arbAhora, arbPlanes, fc.nat(), (ahora, planes, semilla) => {
        const items = construirPlanes(planes, ahora, semilla);
        const lista = congelar(items.map((x) => x.c.alerta));
        const finMaximo = Math.max(...items.map((x) => x.c.datos.finMs));
        const inicioMinimo = Math.min(...items.map((x) => x.c.datos.inicioMs));
        const casos: [string, readonly AlertaRiesgo[], number][] = [
          ['sin alertas', [], ahora],
          ['solo alertas que no son vigentes', items.filter((x) => !x.c.vigente).map((x) => x.c.alerta), ahora],
          ['1 ms antes de la primera vigencia', lista, inicioMinimo - 1],
          ['1 ms después de la última vigencia', lista, finMaximo + 1],
        ];
        for (const [etiqueta, alertas, t] of casos) {
          const riesgo = riesgoPorDepartamento(alertas, t);
          expect(Object.keys(riesgo).sort(), etiqueta).toEqual(CODIGOS);
          for (const codigo of CODIGOS) {
            expect(de(riesgo, codigo).nivel, `${etiqueta}: ${codigo}`).toBeNull();
            expect(de(riesgo, codigo).alertas, `${etiqueta}: ${codigo}`).toEqual([]);
          }
        }
      }),
      { numRuns: 100 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// Property 28
// ------------------------------------------------------------------------------------------------

const arbSpec28 = fc.record({ nivel: fc.constantFrom(...NIVELES), departamentos: arbDepartamentos, di: arbDesfase, df: arbDesfase, sinMs: fc.boolean() });
type Spec28 = typeof arbSpec28 extends fc.Arbitrary<infer T> ? T : never;

interface Item28 {
  alerta: AlertaRiesgo;
  datos: Datos;
}

/** Alertas cuyo inicio y fin están a `di` y `df` ms de `ahora`: pueden incluirlo, ser anteriores, posteriores o tener el fin antes del inicio. */
function construir28(specs: readonly Spec28[], ahora: number): Item28[] {
  return specs.map((s, i) => {
    const datos: Datos = {
      id: `a${i}`,
      nivel: s.nivel,
      departamentos: s.departamentos,
      inicioMs: ahora + s.di,
      finMs: ahora + s.df,
      publicadoMs: ahora - DIA,
      actualizadoMs: ahora - DIA,
      sinMs: s.sinMs,
      fuente: 'SENAMHI',
      tipoRiesgo: 'Helada',
    };
    return { alerta: crearAlerta(datos), datos };
  });
}

/**
 * Compara, en el instante `t`, las tres funciones con la verdad por construcción (`inicio <= t <= fin`): `alertasVigentes` (mismas alertas y orden del dataset),
 * `riesgoPorDepartamento` (lista y nivel máximo de los 25), `detalleDepartamento` (mismas alertas en `codigos`) y `esVigente` alerta por alerta. Toda alerta con `fin < t`
 * debe estar ausente de las tres, y no aportar al nivel.
 */
function compararConOraculo(items: readonly Item28[], dataset: DatasetAlertas, t: number, codigos: readonly string[], donde: string): void {
  const vigentes = items.filter((x) => vigenteEn(x.datos, t));
  const lista = alertasVigentes(dataset, t);
  esperarIdentidad(lista, vigentes.map((x) => x.alerta), `${donde}: alertasVigentes`);
  const riesgo = riesgoPorDepartamento(dataset.alertas, t);
  for (const codigo of CODIGOS) {
    const cubren = vigentes.filter((x) => x.datos.departamentos.includes(codigo));
    esperarIdentidad(de(riesgo, codigo).alertas, cubren.map((x) => x.alerta), `${donde}: riesgo ${codigo}`);
    expect(de(riesgo, codigo).nivel, `${donde}: nivel de ${codigo}`).toBe(cubren.length === 0 ? null : NIVELES[Math.max(...cubren.map((x) => RANGO[x.datos.nivel]))]);
  }
  for (const codigo of codigos) {
    const cubren = vigentes.filter((x) => x.datos.departamentos.includes(codigo));
    const detalle = detalleDepartamento(codigo, dataset.alertas, t);
    expect(mismosObjetos(detalle, cubren.map((x) => x.alerta)), `${donde}: detalle ${codigo}`).toBe(true);
    expect(new Set(detalle).size, `${donde}: detalle ${codigo} sin repetir`).toBe(detalle.length);
  }
  for (const x of items) {
    expect(esVigente(x.alerta, t), `${donde}: esVigente de ${x.datos.id}`).toBe(vigenteEn(x.datos, t));
    if (x.datos.finMs < t) {
      expect(lista.includes(x.alerta), `${donde}: ${x.datos.id} con fin anterior a ahora no está en alertasVigentes`).toBe(false);
      for (const codigo of CODIGOS) expect(de(riesgo, codigo).alertas.includes(x.alerta), `${donde}: ${x.datos.id} no está en el riesgo de ${codigo}`).toBe(false);
      for (const codigo of codigos) expect(detalleDepartamento(codigo, dataset.alertas, t).includes(x.alerta), `${donde}: ${x.datos.id} no está en el detalle de ${codigo}`).toBe(false);
    }
  }
}

/** Los instantes de una lista de alertas en que algo cambia (un milisegundo antes y en cada extremo de la vigencia) más `ahora`, de menor a mayor y sin repetir. */
function instantesDeCambio(items: readonly Item28[], ahora: number): number[] {
  const conjunto = new Set<number>([ahora]);
  for (const x of items) for (const t of [x.datos.inicioMs - 1, x.datos.inicioMs, x.datos.finMs, x.datos.finMs + 1]) conjunto.add(t);
  return [...conjunto].sort((a, b) => a - b);
}

/** Los booleanos verdaderos forman un solo tramo: la alerta empieza a ser vigente una vez y deja de serlo una vez. */
function esUnSoloTramo(serie: readonly boolean[]): boolean {
  const primero = serie.indexOf(true);
  if (primero === -1) return true;
  return serie.slice(primero, serie.lastIndexOf(true) + 1).every(Boolean);
}

describe('Property 28: vigencia con reloj inyectado (esVigente, alertasVigentes, riesgoPorDepartamento, detalleDepartamento)', () => {
  // Feature: teletexto-2-0
  // Property 28: Vigencia con reloj inyectado
  // Validates: Requirements 4.6, 2.1
  it('Feature: teletexto-2-0, Property 28: Vigencia con reloj inyectado. Validates: Requirements 4.6, 2.1', () => {
    // 1. Una alerta es vigente si y solo si `inicio <= ahora <= fin`, con los dos extremos incluidos. Con inicio y fin a cualquier distancia de `ahora` (también fin antes del
    //    inicio), con las fechas escritas con y sin milisegundos. Y una tabla literal de los 9 casos de borde (inicio y fin a -1, 0 y +1 ms de `ahora`), en cada muestra.
    fc.assert(
      fc.property(arbAhora, arbDesfase, arbDesfase, fc.boolean(), fc.constantFrom(...NIVELES), fc.constantFrom(...CODIGOS), (ahora, di, df, sinMs, nivel, codigo) => {
        const datos: Datos = { id: 'x', nivel, departamentos: [codigo], inicioMs: ahora + di, finMs: ahora + df, publicadoMs: T0, actualizadoMs: T0, sinMs, fuente: 'SENAMHI', tipoRiesgo: 'Helada' };
        expect(esVigente(crearAlerta(datos), ahora), `inicio ${di >= 0 ? '+' : ''}${di}, fin ${df >= 0 ? '+' : ''}${df}`).toBe(datos.inicioMs <= ahora && ahora <= datos.finMs);

        // Casos de borde literales, con `ahora` en un segundo exacto para que las dos formas de escribir la fecha sean posibles. [inicio, fin, vigente]
        const segundo = Math.floor(ahora / 1000) * 1000;
        const tabla: readonly (readonly [number, number, boolean])[] = [
          [-1, -1, false], // terminó 1 ms antes
          [-1, 0, true], // fin igual a ahora
          [-1, 1, true],
          [0, -1, false], // fin antes del inicio
          [0, 0, true], // inicio igual a fin igual a ahora
          [0, 1, true], // inicio igual a ahora
          [1, -1, false],
          [1, 0, false], // fin antes del inicio
          [1, 1, false], // empieza 1 ms después
        ];
        for (const conSinMs of [false, true]) {
          for (const [inicio, fin, vigente] of tabla) {
            const alerta = crearAlerta({ ...datos, inicioMs: segundo + inicio, finMs: segundo + fin, sinMs: conSinMs });
            expect(esVigente(alerta, segundo), `borde inicio ${inicio}, fin ${fin}, ${conSinMs ? 'sin' : 'con'} milisegundos`).toBe(vigente);
            expect(alertasVigentes(datasetDe([alerta]), segundo), `alertasVigentes, borde inicio ${inicio}, fin ${fin}`).toEqual(vigente ? [alerta] : []);
          }
        }
      }),
      { numRuns: 100 },
    );

    // 2. Toda alerta con `fin < ahora` (también 1 ms antes) está ausente de `alertasVigentes`, de las listas de `riesgoPorDepartamento` y del detalle de cada uno de los 25
    //    Departamentos, y no aporta al nivel. Las demás se comparan con la verdad por construcción. El mismo dataset reconstruido desde JSON (dato de la red o de la Caché_Local)
    //    da el mismo resultado: las mismas alertas, el mismo nivel y el mismo detalle.
    fc.assert(
      fc.property(arbAhora, fc.array(arbSpec28, { maxLength: 40 }), (ahora, specs) => {
        const items = construir28(specs, ahora);
        const dataset = congelar(datasetDe(items.map((x) => x.alerta)));
        compararConOraculo(items, dataset, ahora, CODIGOS, 'dataset de la red');

        const copia = JSON.parse(JSON.stringify(dataset)) as DatasetAlertas;
        expect(ids(alertasVigentes(copia, ahora)), 'caché: alertasVigentes').toEqual(ids(alertasVigentes(dataset, ahora)));
        const riesgoRed = riesgoPorDepartamento(dataset.alertas, ahora);
        const riesgoCache = riesgoPorDepartamento(copia.alertas, ahora);
        for (const codigo of CODIGOS) {
          expect(de(riesgoCache, codigo).nivel, `caché: nivel de ${codigo}`).toBe(de(riesgoRed, codigo).nivel);
          expect(ids(de(riesgoCache, codigo).alertas), `caché: riesgo de ${codigo}`).toEqual(ids(de(riesgoRed, codigo).alertas));
          expect(ids(detalleDepartamento(codigo, copia.alertas, ahora)), `caché: detalle de ${codigo}`).toEqual(ids(detalleDepartamento(codigo, dataset.alertas, ahora)));
        }
        for (const x of items) expect(esVigente(copia.alertas[items.indexOf(x)] as AlertaRiesgo, ahora), `caché: esVigente de ${x.datos.id}`).toBe(esVigente(x.alerta, ahora));
      }),
      { numRuns: 100 },
    );

    // 3. Avance del reloj sobre un MISMO dataset ya cargado (congelado, sin recargarlo): en una secuencia creciente de instantes que incluye, para cada alerta, 1 ms antes del
    //    inicio, el inicio, el fin y 1 ms después del fin, las tres funciones coinciden con la verdad en cada instante, y cada alerta es vigente en un solo tramo (una vez que
    //    pasa su fin, no vuelve). Evaluar los mismos instantes en otro orden da lo mismo: el resultado no guarda estado entre llamadas.
    fc.assert(
      fc.property(
        arbAhora,
        fc.array(arbSpec28, { maxLength: 15 }),
        fc.nat(),
        fc.subarray(CODIGOS, { minLength: 1, maxLength: 4 }),
        (ahora, specs, semilla, codigos) => {
          const items = construir28(specs, ahora);
          const dataset = congelar(datasetDe(items.map((x) => x.alerta)));
          const instantes = instantesDeCambio(items, ahora);
          const presencia = new Map<AlertaRiesgo, boolean[]>(items.map((x) => [x.alerta, []]));
          for (const t of instantes) {
            compararConOraculo(items, dataset, t, codigos, `avance a ${iso(t)}`);
            const vigentes = alertasVigentes(dataset, t);
            for (const x of items) (presencia.get(x.alerta) as boolean[]).push(vigentes.includes(x.alerta));
          }
          for (const x of items) expect(esUnSoloTramo(presencia.get(x.alerta) as boolean[]), `${x.datos.id}: vigente en un solo tramo`).toBe(true);
          for (const t of barajar(instantes, semilla)) compararConOraculo(items, dataset, t, codigos, `otro orden, ${iso(t)}`);
        },
      ),
      { numRuns: 100 },
    );

    // 4. El resultado no depende del reloj del sistema. Con `ahora` fijo, el reloj del sistema se pone en otros instantes (1970, antes de todas las vigencias, el propio `ahora`,
    //    después de todas y el año 2099) y las tres funciones siguen dando lo que dice la verdad por construcción. Además `Date.now` no se llama. El reloj se restaura siempre.
    fc.assert(
      fc.property(arbAhora, fc.array(arbSpec28, { minLength: 1, maxLength: 25 }), (ahora, specs) => {
        const items = construir28(specs, ahora);
        const dataset = congelar(datasetDe(items.map((x) => x.alerta)));
        const inicioMinimo = Math.min(...items.map((x) => x.datos.inicioMs));
        const finMaximo = Math.max(...items.map((x) => x.datos.finMs));
        for (const sistema of [0, inicioMinimo - 1, ahora, finMaximo + 1, Date.parse('2099-12-31T23:59:59Z')]) {
          vi.useFakeTimers({ toFake: ['Date'] });
          try {
            vi.setSystemTime(sistema);
            expect(new Date().getTime(), 'el reloj del sistema es el simulado').toBe(sistema);
            const espia = vi.spyOn(Date, 'now');
            try {
              compararConOraculo(items, dataset, ahora, CODIGOS, `reloj del sistema en ${iso(sistema)}`);
              expect(espia, 'ninguna función consulta Date.now').not.toHaveBeenCalled();
            } finally {
              espia.mockRestore();
            }
          } finally {
            vi.useRealTimers();
          }
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 28: decisiones de la implementación (NO son los Requisitos 4.6 ni 2.1)', () => {
  // Lo que sigue lo decide `alertas.ts` y los requisitos no lo dicen. Se prueba para que un cambio sea consciente; si el equipo decide otra cosa, se ajusta aquí.

  it('con un `ahora` que no es un número finito no hay alertas vigentes, ni nivel en ningún Departamento', () => {
    fc.assert(
      fc.property(
        arbAhora,
        fc.array(arbSpec28, { minLength: 1, maxLength: 15 }),
        fc.constantFrom<unknown>(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '1700000000000', null, undefined, {}, true),
        (ahora, specs, invalido) => {
          const items = construir28(specs, ahora);
          const dataset = congelar(datasetDe(items.map((x) => x.alerta)));
          const t = invalido as number;
          for (const x of items) expect(esVigente(x.alerta, t), `esVigente de ${x.datos.id}`).toBe(false);
          expect(alertasVigentes(dataset, t)).toEqual([]);
          const riesgo = riesgoPorDepartamento(dataset.alertas, t);
          for (const codigo of CODIGOS) {
            expect(de(riesgo, codigo).nivel, codigo).toBeNull();
            expect(de(riesgo, codigo).alertas, codigo).toEqual([]);
            expect(detalleDepartamento(codigo, dataset.alertas, t), codigo).toEqual([]);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('una alerta con un nivel, unos Departamentos o unas fechas que no se pueden leer no es vigente aunque `inicio <= ahora <= fin`, y las fechas solo valen en UTC con `Z`', () => {
    fc.assert(
      fc.property(arbAhora, fc.constantFrom(...NIVELES), fc.constantFrom(...CODIGOS), arbMargen, arbMargen, (ahora, nivel, codigo, m1, m2) => {
        const { alerta } = construirDe(spec({ nivel, departamentos: [codigo], m1, m2 }), ahora, 'x');
        expect(esVigente(alerta, ahora), 'control: la alerta sin romper es vigente').toBe(true);
        ROTURAS.forEach((_, variante) => {
          const rota = congelar(romper(alerta, variante));
          expect(esVigente(rota, ahora), `rotura ${variante}`).toBe(false);
          expect(alertasVigentes(datasetDe([rota]), ahora), `rotura ${variante}: alertasVigentes`).toEqual([]);
          expect(de(riesgoPorDepartamento([rota], ahora), codigo).nivel, `rotura ${variante}: nivel`).toBeNull();
          expect(detalleDepartamento(codigo, [rota], ahora), `rotura ${variante}: detalle`).toEqual([]);
        });
      }),
      { numRuns: 100 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// Property 32
// ------------------------------------------------------------------------------------------------

/**
 * Comprueba el orden del detalle sobre el resultado: cada par adyacente va de mayor a menor nivel y, a igual nivel, de la fecha de ACTUALIZACIÓN más reciente a la más antigua.
 * `rango` y `fecha` salen de la construcción de cada alerta.
 */
function comprobarOrden(resultado: readonly AlertaRiesgo[], rango: (a: AlertaRiesgo) => number, fecha: (a: AlertaRiesgo) => number, donde: string): void {
  for (let i = 1; i < resultado.length; i++) {
    const anterior = resultado[i - 1] as AlertaRiesgo;
    const actual = resultado[i] as AlertaRiesgo;
    expect(rango(anterior), `${donde}: posición ${i}, de mayor a menor nivel`).toBeGreaterThanOrEqual(rango(actual));
    if (rango(anterior) === rango(actual)) expect(fecha(anterior), `${donde}: posición ${i}, a igual nivel de la actualización más reciente a la más antigua`).toBeGreaterThanOrEqual(fecha(actual));
  }
}

/** Alerta vigente en `ahora` (inicio y fin a 5 ms) para el detalle de uno o más Departamentos. */
function vigente(id: string, nivel: Nivel, departamentos: readonly string[], ahora: number, publicadoMs: number, actualizadoMs: number, sinMs = false): AlertaRiesgo {
  return crearAlerta({ id, nivel, departamentos, inicioMs: ahora - 5, finMs: ahora + 5, publicadoMs, actualizadoMs, sinMs, fuente: 'SENAMHI', tipoRiesgo: 'Helada' });
}

describe('Property 32: detalle y orden de alertas del Departamento (detalleDepartamento)', () => {
  // Feature: teletexto-2-0
  // Property 32: Detalle y orden de alertas del departamento
  // Validates: Requirements 4.7, 4.8, 4.9, 4.20, 9.5
  it('Feature: teletexto-2-0, Property 32: Detalle y orden de alertas del departamento. Validates: Requirements 4.7, 4.8, 4.9, 4.20, 9.5', () => {
    // 1. Para cada uno de los 25 Departamentos y todo dataset (alertas vigentes, vencidas, futuras e ilegibles; de varios Departamentos; con empates exactos de nivel y de fecha,
    //    diferencias de milisegundos y fechas de publicación y de actualización independientes): el detalle es una PERMUTACIÓN de las alertas vigentes que cubren ese Departamento (los
    //    mismos objetos, ni uno más ni uno menos, sin repetir; nunca una vencida, una futura, una ilegible ni una de otro Departamento), ordenada por nivel de mayor a menor y,
    //    a igual nivel, por fecha de ACTUALIZACIÓN de la más reciente a la más antigua. Cada alerta llega completa y sin cambios. Sin vigentes, el detalle es una lista vacía. Su
    //    primera alerta tiene el nivel que da `riesgoPorDepartamento`, y su cantidad coincide con la de ese Departamento. No modifica la lista (congelada).
    fc.assert(
      fc.property(arbAhora, fc.array(arbSpec(ESTADOS_TODOS), { maxLength: 40 }), (ahora, specs) => {
        const construidas = specs.map((s, i) => construirDe(s, ahora, `a${i}`));
        const datos = new Map(construidas.map((c) => [c.alerta, c]));
        const instantaneas = new Map(construidas.map((c) => [c.alerta, JSON.stringify(c.alerta)]));
        const lista = congelar(construidas.map((c) => c.alerta));
        const riesgo = riesgoPorDepartamento(lista, ahora);
        for (const codigo of CODIGOS) {
          const esperadas = construidas.filter((c) => c.vigente && c.departamentos.includes(codigo));
          const detalle = detalleDepartamento(codigo, lista, ahora);
          expect(detalle, `${codigo}: lista nueva`).not.toBe(lista);
          expect(detalle, `${codigo}: cantidad`).toHaveLength(esperadas.length);
          expect(mismosObjetos(detalle, esperadas.map((c) => c.alerta)), `${codigo}: las mismas alertas, ni más ni menos`).toBe(true);
          expect(new Set(detalle).size, `${codigo}: sin repetir`).toBe(detalle.length);
          if (esperadas.length === 0) expect(detalle, `${codigo}: sin alertas vigentes`).toEqual([]);
          comprobarOrden(
            detalle,
            (a) => (datos.get(a) as Construida).rango,
            (a) => (datos.get(a) as Construida).datos.actualizadoMs,
            `detalle ${codigo}`,
          );
          for (const a of detalle) {
            const c = datos.get(a) as Construida;
            expect(JSON.stringify(a), `${codigo}: ${c.datos.id} sin cambios`).toBe(instantaneas.get(a));
            expect(a.tipoRiesgo, `${c.datos.id}: tipo de riesgo`).toBe(c.datos.tipoRiesgo);
            expect(a.nivel, `${c.datos.id}: nivel`).toBe(c.datos.nivel);
            expect(a.vigencia.inicio, `${c.datos.id}: inicio`).toBe(texto(c.datos.inicioMs, c.datos.sinMs));
            expect(a.vigencia.fin, `${c.datos.id}: fin`).toBe(texto(c.datos.finMs, c.datos.sinMs));
            expect(a.actualizadoEn, `${c.datos.id}: actualización`).toBe(texto(c.datos.actualizadoMs, c.datos.sinMs));
            expect(a.fuente, `${c.datos.id}: fuente`).toBe(c.datos.fuente);
            expect(a.aviso.referencia, `${c.datos.id}: referencia`).toBe(`Aviso oficial ${c.datos.id}`);
          }
          expect(de(riesgo, codigo).alertas, `${codigo}: misma cantidad que el mapa`).toHaveLength(detalle.length);
          expect(de(riesgo, codigo).nivel, `${codigo}: la primera alerta fija el nivel del mapa`).toBe(detalle.length === 0 ? null : (detalle[0] as AlertaRiesgo).nivel);
        }
        expect(ids(lista), 'la lista recibida no cambia').toEqual(construidas.map((c) => c.alerta.id));
      }),
      { numRuns: 100 },
    );

    // 2. Bloque determinista, en cada muestra y con cualquier orden de llegada. Alrededor hay siempre una alerta "Muy alto" muy reciente de OTRO Departamento y otras dos del mismo
    //    Departamento que no son vigentes (vencida y futura): ninguna debe aparecer.
    //    a) El nivel manda sobre la fecha: Bajo muy reciente va después de Muy alto antiguo.
    //    b) A igual nivel manda la fecha de ACTUALIZACIÓN y no la de publicación (publicación y actualización invertidas entre las dos alertas).
    //    c) Un milisegundo de diferencia decide.
    //    d) La fecha es un instante, no un texto: `...:00.500Z` es posterior a `...:00Z`, que es posterior a `...:59.500Z` del segundo anterior.
    //    e) Un empate exacto de nivel y fecha conserva las dos alertas, una escrita con milisegundos y otra sin ellos.
    fc.assert(
      fc.property(
        arbAhora,
        fc.integer({ min: Math.ceil(INSTANTE_MINIMO / 1000), max: Math.floor(INSTANTE_MAXIMO / 1000) }).map((s) => s * 1000),
        fc.constantFrom(...CODIGOS),
        fc.nat(),
        (ahora, t, codigo, semilla) => {
          const otro = CODIGOS[(CODIGOS.indexOf(codigo) + 1) % 25] as string;
          const intruso = vigente('intruso', 'Muy alto', [otro], ahora, t + 1e6, t + 1e6);
          const vencida = crearAlerta({ id: 'vencida', nivel: 'Muy alto', departamentos: [codigo], inicioMs: ahora - 10, finMs: ahora - 1, publicadoMs: t + 1e6, actualizadoMs: t + 1e6, sinMs: false, fuente: 'SENAMHI', tipoRiesgo: 'Helada' });
          const futura = crearAlerta({ id: 'futura', nivel: 'Muy alto', departamentos: [codigo], inicioMs: ahora + 1, finMs: ahora + 10, publicadoMs: t + 1e6, actualizadoMs: t + 1e6, sinMs: false, fuente: 'SENAMHI', tipoRiesgo: 'Helada' });
          const detalle = (alertas: readonly AlertaRiesgo[]): AlertaRiesgo[] => detalleDepartamento(codigo, congelar([intruso, vencida, futura, ...barajar(alertas, semilla)]), ahora);

          const bajo = vigente('bajo', 'Bajo', [codigo], ahora, t, t + 10_000);
          const moderado = vigente('moderado', 'Moderado', [codigo], ahora, t, t + 5000);
          const alto = vigente('alto', 'Alto', [codigo], ahora, t, t);
          const muyAlto = vigente('muyAlto', 'Muy alto', [codigo], ahora, t, t - 10_000);
          esperarIdentidad(detalle([bajo, moderado, alto, muyAlto]), [muyAlto, alto, moderado, bajo], 'a) el nivel manda sobre la fecha');

          const publicadoReciente = vigente('publicadoReciente', 'Alto', [codigo], ahora, t + 1000, t);
          const actualizadoReciente = vigente('actualizadoReciente', 'Alto', [codigo], ahora, t, t + 1000);
          esperarIdentidad(detalle([publicadoReciente, actualizadoReciente]), [actualizadoReciente, publicadoReciente], 'b) manda la fecha de actualización, no la de publicación');
          esperarIdentidad(detalle([actualizadoReciente, publicadoReciente]), [actualizadoReciente, publicadoReciente], 'b) con el otro orden de llegada');

          const masUno = vigente('masUno', 'Moderado', [codigo], ahora, t, t + 1);
          const base = vigente('base', 'Moderado', [codigo], ahora, t, t);
          esperarIdentidad(detalle([base, masUno]), [masUno, base], 'c) 1 ms de diferencia');

          const segundoExacto = vigente('segundoExacto', 'Alto', [codigo], ahora, t, t, true);
          const medioSegundoDespues = vigente('medioSegundoDespues', 'Alto', [codigo], ahora, t, t + 500);
          const medioSegundoAntes = vigente('medioSegundoAntes', 'Alto', [codigo], ahora, t, t - 500);
          esperarIdentidad(detalle([medioSegundoAntes, segundoExacto, medioSegundoDespues]), [medioSegundoDespues, segundoExacto, medioSegundoAntes], 'd) la fecha se compara como instante');

          const masNueva = vigente('masNueva', 'Alto', [codigo], ahora, t, t + 1000);
          const empateConMs = vigente('empateConMs', 'Alto', [codigo], ahora, t, t, false);
          const empateSinMs = vigente('empateSinMs', 'Alto', [codigo], ahora, t, t, true);
          const masAntigua = vigente('masAntigua', 'Alto', [codigo], ahora, t, t - 1000);
          const empate = detalle([masAntigua, empateConMs, masNueva, empateSinMs]);
          expect(empate, 'e) las cuatro alertas').toHaveLength(4);
          expect(empate[0], 'e) la más nueva primero').toBe(masNueva);
          expect(empate[3], 'e) la más antigua al final').toBe(masAntigua);
          expect(mismosObjetos([empate[1], empate[2]], [empateConMs, empateSinMs]), 'e) las dos del empate, sin perder ninguna').toBe(true);
        },
      ),
      { numRuns: 100 },
    );

    // 3. Un Departamento sin alertas vigentes (aunque otros las tengan, y aunque tenga alertas vencidas, futuras e ilegibles de cualquier nivel) tiene un detalle exactamente vacío,
    //    y su nivel en el mapa es `null`. Una alerta de varios Departamentos aparece en el detalle de todos los que cubre.
    fc.assert(
      fc.property(
        arbAhora,
        fc.constantFrom(...CODIGOS),
        fc.array(arbSpec(['vigente']), { maxLength: 20 }),
        fc.array(arbSpec(ESTADOS_SIN_VIGENTES), { maxLength: 10 }),
        (ahora, codigo, vigentes, noVigentes) => {
          const sinCodigo = (s: Spec): Spec => {
            const otros = s.departamentos.filter((d) => d !== codigo);
            return { ...s, departamentos: otros.length === 0 ? [CODIGOS[(CODIGOS.indexOf(codigo) + 1) % 25] as string] : otros };
          };
          const propias = vigentes.map((s, i) => construirDe(sinCodigo(s), ahora, `v${i}`));
          const cubriendo = noVigentes.map((s, i) => construirDe({ ...s, departamentos: [codigo, ...s.departamentos.filter((d) => d !== codigo)] }, ahora, `n${i}`));
          const lista = congelar([...propias, ...cubriendo].map((c) => c.alerta));
          expect(detalleDepartamento(codigo, lista, ahora), 'detalle vacío').toEqual([]);
          expect(de(riesgoPorDepartamento(lista, ahora), codigo).nivel, 'nivel null').toBeNull();
          for (const c of propias) {
            for (const otro of c.departamentos) expect(detalleDepartamento(otro, lista, ahora).includes(c.alerta), `${c.datos.id} en ${otro}`).toBe(true);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('Property 32: decisiones de la implementación (NO son el Requisito 4.20)', () => {
  // Lo que sigue lo decide `alertas.ts` y los requisitos no lo dicen. Se prueba para que un cambio sea consciente; si el equipo decide otra cosa, se ajusta aquí.

  it('un empate exacto de nivel y de fecha de actualización se desempata por id ascendente (orden de texto), y el resultado no depende del orden en que llegan las alertas (con id únicos)', () => {
    fc.assert(
      fc.property(arbAhora, fc.array(arbSpec(['vigente']), { minLength: 2, maxLength: 30 }), fc.nat(), fc.constantFrom(...CODIGOS), (ahora, specs, giro, codigo) => {
        const construidas = specs.map((s, i) => construirDe({ ...s, departamentos: [codigo] }, ahora, `a${i}`));
        const datos = new Map(construidas.map((c) => [c.alerta, c]));
        const alertas = construidas.map((c) => c.alerta);
        const detalle = detalleDepartamento(codigo, alertas, ahora);
        expect(detalle).toHaveLength(alertas.length);
        for (let i = 1; i < detalle.length; i++) {
          const a = datos.get(detalle[i - 1] as AlertaRiesgo) as Construida;
          const b = datos.get(detalle[i] as AlertaRiesgo) as Construida;
          if (a.rango === b.rango && a.datos.actualizadoMs === b.datos.actualizadoMs) {
            expect(String(a.alerta.id) < String(b.alerta.id), `empate exacto en la posición ${i}: ${a.alerta.id} antes que ${b.alerta.id}`).toBe(true);
          }
        }
        const k = giro % alertas.length;
        expect(ids(detalleDepartamento(codigo, [...alertas.slice(k), ...alertas.slice(0, k)], ahora)), 'rotada').toEqual(ids(detalle));
        expect(ids(detalleDepartamento(codigo, [...alertas].reverse(), ahora)), 'invertida').toEqual(ids(detalle));
      }),
      { numRuns: 100 },
    );
  });

  it('una fecha de actualización ilegible va al final de su nivel, y el nivel sigue mandando', () => {
    fc.assert(
      fc.property(arbAhora, fc.array(fc.tuple(arbSpec(['vigente']), fc.boolean()), { maxLength: 30 }), fc.constantFrom(...CODIGOS), (ahora, pares, codigo) => {
        const fechas = new Map<AlertaRiesgo, number>();
        const rangos = new Map<AlertaRiesgo, number>();
        const lista = pares.map(([s, ilegible], i) => {
          const c = construirDe({ ...s, departamentos: [codigo] }, ahora, `a${i}`);
          const alerta = (ilegible ? { ...c.alerta, actualizadoEn: 'ayer' } : c.alerta) as AlertaRiesgo;
          fechas.set(alerta, ilegible ? Number.NEGATIVE_INFINITY : c.datos.actualizadoMs);
          rangos.set(alerta, c.rango);
          return alerta;
        });
        const detalle = detalleDepartamento(codigo, congelar(lista), ahora);
        expect(mismosObjetos(detalle, lista)).toBe(true);
        comprobarOrden(detalle, (a) => rangos.get(a) as number, (a) => fechas.get(a) as number, 'detalle con fechas ilegibles');
      }),
      { numRuns: 100 },
    );
  });

  it('no quita los identificadores repetidos: cada alerta vigente del Departamento aparece, aunque comparta id', () => {
    fc.assert(
      fc.property(arbAhora, fc.array(arbSpec(['vigente', 'vigente', 'vencida']), { minLength: 1, maxLength: 30 }), fc.integer({ min: 1, max: 4 }), fc.constantFrom(...CODIGOS), (ahora, specs, cuantos, codigo) => {
        const construidas = specs.map((s, i) => construirDe({ ...s, departamentos: [codigo] }, ahora, `repetido-${i % cuantos}`));
        const detalle = detalleDepartamento(codigo, construidas.map((c) => c.alerta), ahora);
        const esperadas = construidas.filter((c) => c.vigente).map((c) => c.alerta);
        expect(detalle).toHaveLength(esperadas.length);
        expect(mismosObjetos(detalle, esperadas)).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('un código que no es uno de los 25 (o que no es un texto) da un detalle vacío', () => {
    fc.assert(
      fc.property(arbAhora, fc.array(arbSpec(['vigente']), { minLength: 1, maxLength: 10 }), (ahora, specs) => {
        const lista = specs.map((s, i) => construirDe(s, ahora, `a${i}`).alerta);
        for (const codigo of ['99', '00', 'abc', '1', '', ' 01', '01 ', '001', '26']) expect(detalleDepartamento(codigo, lista, ahora), `"${codigo}"`).toEqual([]);
        for (const codigo of [5, null, undefined, {}, ['01']]) expect(detalleDepartamento(codigo as unknown as string, lista, ahora), String(codigo)).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});
