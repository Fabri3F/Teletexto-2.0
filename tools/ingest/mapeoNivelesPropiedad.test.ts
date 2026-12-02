import { NIVELES_RIESGO, type AlertaRiesgo, type FuenteAlerta, type NivelRiesgo } from '@teletexto/modelo';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { cargarTablaMapeo, normalizarNivel, parsearTablaMapeo, verificarNivelesDeAlertas, type EntradaEscala, type TablaMapeo } from './mapeoNiveles.ts';

// Tarea 2.6: Property 31 (design.md), mapeo de escalas oficiales. Requisitos 4.15, 13.6 y 13.8.
//
// Se prueba contra tablas generadas, que cumplen las reglas de una tabla válida pero no se parecen a la real, y contra la tabla real
// de data/mapeo-niveles.json. Así la propiedad no depende del supuesto actual de verde, amarillo, naranja y rojo.
//
// Oráculos independientes de la implementación: las entradas con que se construye cada tabla (valor oficial, nivel y esMaximo) y la
// pertenencia a un conjunto de valores oficiales. La severidad de una escala es el orden de sus entradas, que es como la define la tabla.

const posicion = (nivel: NivelRiesgo): number => NIVELES_RIESGO.indexOf(nivel);

interface EscalaGenerada {
  entradas: EntradaEscala[];
}

/** Escala de 1 a 10 valores: oficiales únicos, niveles que no bajan, esMaximo libre (se conserva sin interpretarlo). */
const arbEscala = (prefijo: string): fc.Arbitrary<EscalaGenerada> =>
  fc
    .uniqueArray(fc.tuple(fc.string({ minLength: 1, maxLength: 10 }), fc.integer({ min: 0, max: 3 }), fc.boolean()), {
      selector: ([oficial]) => oficial,
      minLength: 1,
      maxLength: 10,
    })
    .map((tuplas) => ({
      // El prefijo hace disjuntos los valores de las dos fuentes. El orden por nivel (estable) es el orden de severidad.
      entradas: tuplas
        .map(([oficial, indice, esMaximo]) => ({ oficial: `${prefijo}${oficial}`, nivel: NIVELES_RIESGO[indice] as NivelRiesgo, esMaximo }))
        .sort((a, b) => posicion(a.nivel) - posicion(b.nivel)),
    }));

interface TablaGenerada {
  tabla: TablaMapeo;
  escalas: Record<FuenteAlerta, EntradaEscala[]>;
}

const arbTabla: fc.Arbitrary<TablaGenerada> = fc.tuple(arbEscala('S|'), arbEscala('I|')).map(([senamhi, indeci]) => {
  const escalas = { SENAMHI: senamhi.entradas, INDECI: indeci.entradas };
  const r = parsearTablaMapeo(JSON.stringify({ version: 'generada', confirmadoPorEquipo: false, escalas }));
  if (!r.ok) throw new Error(`El generador produjo una tabla inválida: ${r.error.join('; ')}`);
  return { tabla: r.valor, escalas };
});

const FUENTES = ['SENAMHI', 'INDECI'] as const;
const otraFuente = (fuente: FuenteAlerta): FuenteAlerta => (fuente === 'SENAMHI' ? 'INDECI' : 'SENAMHI');

/** Valores muy parecidos a uno oficial (otra capitalización, con espacios, con un carácter de más) que no deben reconocerse. */
const variantes = (oficial: string): string[] =>
  [oficial.toLowerCase(), oficial.toUpperCase(), ` ${oficial}`, `${oficial} `, `${oficial}x`, oficial.slice(1), oficial.normalize('NFD')].filter((v) => v !== oficial);

/** Lo que se pregunta a `normalizarNivel`: valores oficiales de la escala, de la otra escala, parecidos y cualquier texto. */
function arbConsulta(g: TablaGenerada, fuente: FuenteAlerta): fc.Arbitrary<unknown> {
  const propios = g.escalas[fuente].map((e) => e.oficial);
  const ajenos = g.escalas[otraFuente(fuente)].map((e) => e.oficial);
  return fc.oneof(
    { weight: 3, arbitrary: fc.constantFrom(...propios) },
    { weight: 2, arbitrary: fc.constantFrom(...ajenos) },
    { weight: 2, arbitrary: fc.constantFrom(...propios).chain((oficial) => fc.constantFrom(...variantes(oficial), 'sin-variante')) },
    { weight: 2, arbitrary: fc.string() },
    { weight: 1, arbitrary: fc.constantFrom<unknown>(undefined, null, 0, 1, true, {}, [], ['x'], NIVELES_RIESGO[0], ...NIVELES_RIESGO) },
    { weight: 1, arbitrary: fc.jsonValue() },
  );
}

describe('Property 31: mapeo de escalas oficiales (normalizarNivel)', () => {
  // Feature: teletexto-2-0
  // Property 31: Mapeo de escalas oficiales
  // Validates: Requirements 4.15, 13.6, 13.8
  it('Feature: teletexto-2-0, Property 31: Mapeo de escalas oficiales. Validates: Requirements 4.15, 13.6, 13.8', () => {
    // 1. Todo valor de la tabla produce uno de los cuatro niveles, el de su entrada, y conserva su texto oficial y su esMaximo.
    fc.assert(
      fc.property(arbTabla, (g) => {
        for (const fuente of FUENTES) {
          for (const entrada of g.escalas[fuente]) {
            const r = normalizarNivel(g.tabla, fuente, entrada.oficial);
            expect(r.ok, `${fuente} ${entrada.oficial}`).toBe(true);
            if (!r.ok) continue;
            expect(NIVELES_RIESGO).toContain(r.valor.nivel);
            expect(r.valor).toStrictEqual({ nivel: entrada.nivel, nivelOficial: { texto: entrada.oficial, esMaximo: entrada.esMaximo } });
          }
        }
      }),
      { numRuns: 100 },
    );

    // 2. Cualquier consulta se resuelve solo por pertenencia a la escala de su fuente: si no está, es un error y nunca un nivel por defecto.
    fc.assert(
      fc.property(
        arbTabla.chain((g) => fc.tuple(fc.constant(g), fc.constantFrom(...FUENTES)).chain(([t, fuente]) => fc.tuple(fc.constant(t), fc.constant(fuente), arbConsulta(t, fuente)))),
        ([g, fuente, consulta]) => {
          const entrada = typeof consulta === 'string' ? g.escalas[fuente].find((e) => e.oficial === consulta) : undefined;
          const r = normalizarNivel(g.tabla, fuente, consulta);
          expect(r.ok, 'se reconoce si y solo si el valor está en la escala de esa fuente').toBe(entrada !== undefined);
          if (r.ok) {
            expect(r.valor.nivel).toBe(entrada?.nivel);
          } else {
            expect(r.error.tipo).toBe('valor_sin_mapeo');
            expect(r.error.valorOficial).toBe(consulta);
            expect(Object.keys(r), 'el error no trae nivel ni valor').toEqual(['ok', 'error']);
          }
        },
      ),
      { numRuns: 100 },
    );

    // 3. Monotonía: de un valor menos severo a uno más severo de la misma fuente, el nivel normalizado no baja.
    fc.assert(
      fc.property(arbTabla, (g) => {
        for (const fuente of FUENTES) {
          const niveles = g.escalas[fuente].map((entrada) => {
            const r = normalizarNivel(g.tabla, fuente, entrada.oficial);
            if (!r.ok) throw new Error('el valor de la tabla debe normalizarse');
            return posicion(r.valor.nivel);
          });
          for (let i = 0; i < niveles.length; i++) {
            for (let j = i + 1; j < niveles.length; j++) {
              expect(niveles[j], `${fuente}: la posición ${j} es más severa que la ${i}`).toBeGreaterThanOrEqual(niveles[i] as number);
            }
          }
        }
      }),
      { numRuns: 100 },
    );

    // 4. La tabla real cumple lo mismo: sus valores se reconocen, conservan texto y esMaximo, y no bajan de severidad.
    const real = cargarTablaMapeo();
    if (!real.ok) throw new Error(`La tabla real no cargó: ${real.error.join('; ')}`);
    for (const fuente of FUENTES) {
      let anterior = -1;
      for (const entrada of real.valor.escalas[fuente]) {
        const r = normalizarNivel(real.valor, fuente, entrada.oficial);
        expect(r).toStrictEqual({ ok: true, valor: { nivel: entrada.nivel, nivelOficial: { texto: entrada.oficial, esMaximo: entrada.esMaximo } } });
        const actual = posicion(entrada.nivel);
        expect(actual).toBeGreaterThanOrEqual(anterior);
        anterior = actual;
      }
    }
    fc.assert(
      fc.property(fc.constantFrom(...FUENTES), fc.string(), (fuente, texto) => {
        const conocido = real.valor.escalas[fuente].some((e) => e.oficial === texto);
        expect(normalizarNivel(real.valor, fuente, texto).ok).toBe(conocido);
      }),
      { numRuns: 100 },
    );
  });
});

describe('verificarNivelesDeAlertas: complemento de la Property 31', () => {
  // Alertas construidas desde las entradas de la tabla son consistentes. Dañar una sola, de una de tres maneras, produce exactamente
  // un error, en su posición y con el tipo que corresponde. Las entradas con que se construye la alerta son el oráculo.
  it('acepta las alertas que salen de la tabla y rechaza la primera que se daña, con el tipo de error correcto', () => {
    fc.assert(
      fc.property(
        arbTabla,
        fc.array(fc.tuple(fc.constantFrom(...FUENTES), fc.nat()), { minLength: 1, maxLength: 8 }),
        fc.nat(),
        fc.constantFrom('texto', 'nivel', 'esMaximo'),
        (g, pedidos, seleccion, dano) => {
          const alertas = pedidos.map(([fuente, n], i) => {
            const entrada = g.escalas[fuente][n % g.escalas[fuente].length] as EntradaEscala;
            return { id: `a${i}`, fuente, nivel: entrada.nivel, nivelOficial: { texto: entrada.oficial, esMaximo: entrada.esMaximo } } as AlertaRiesgo;
          });
          expect(verificarNivelesDeAlertas(g.tabla, alertas)).toStrictEqual({ ok: true, valor: undefined });

          const indice = seleccion % alertas.length;
          const danada = alertas[indice] as AlertaRiesgo;
          let tipo: 'valor_sin_mapeo' | 'nivel_inconsistente' = 'nivel_inconsistente';
          if (dano === 'texto') {
            danada.nivelOficial.texto = `Z|${danada.nivelOficial.texto}`; // el prefijo "Z|" no existe en ninguna escala generada
            tipo = 'valor_sin_mapeo';
          } else if (dano === 'nivel') {
            danada.nivel = NIVELES_RIESGO[(posicion(danada.nivel) + 1) % NIVELES_RIESGO.length] as NivelRiesgo;
          } else {
            danada.nivelOficial.esMaximo = !danada.nivelOficial.esMaximo;
          }

          const r = verificarNivelesDeAlertas(g.tabla, alertas);
          expect(r.ok).toBe(false);
          if (r.ok) return;
          expect(r.error.tipo).toBe(tipo);
          expect(r.error.regla).toContain(`alertas[${indice}] (`);
          expect(r.error.fuente).toBe(danada.fuente);
        },
      ),
      { numRuns: 100 },
    );
  });
});
