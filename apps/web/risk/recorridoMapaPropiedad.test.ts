import { readFileSync } from 'node:fs';
import type { CodigoDepartamento, Geometria } from '@teletexto/modelo';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { mover, ordenRecorrido, type DireccionMapa, type GeometriaNavegable } from './mapNav.ts';

// Tarea 5.15. Property 33 (recorrido del mapa por teclado; Requisitos 4.10, 6.2 y 6.6) sobre apps/web/risk/mapNav.ts.
//
// ORÁCULOS INDEPENDIENTES. Ninguna respuesta esperada se calcula con `ordenRecorrido` ni con `mover`. Los 25 códigos están escritos aquí. Los centroides son enteros pequeños (o los de la
// geometría real, de los que solo se compara con `<` y `>`), así que las comparaciones son exactas. A partir de ellos la prueba calcula por su cuenta quiénes son los candidatos en una
// dirección (los que están ESTRICTAMENTE en ella), el vecino circular en el orden de los códigos y, en el bloque de decisiones, el coste `axial² + 4 × lateral²` con enteros.
//
// ESTE ARCHIVO NO REPITE mapNav.test.ts. Allí hay ejemplos, la geometría real con destinos calculados, 60 semillas pseudoaleatorias y los modelos exactos de coordenadas extremas. Aquí se
// generan geometrías de 25 Departamentos de muchas formas (libres, alineadas, con todos los centroides iguales, en diagonal y en cuadrícula, con empates) y la geometría real con las
// entradas mezcladas, y se comprueba la Property 33 con secuencias de teclas. La aritmética de coordenadas extremas no se prueba aquí: es de mapNav.test.ts.
//
// REQUISITOS CONTRA DECISIONES DE LA IMPLEMENTACIÓN. El `describe` de la propiedad prueba lo que dicen la Property 33 y los Requisitos 4.10, 6.2 y 6.6 (Tab visita cada Departamento una vez, `mover`
// devuelve siempre un Departamento válido, va a uno que está en esa dirección cuando lo hay y, si no lo hay, avanza o retrocede por el orden de recorrido sin repetir). Lo que `mapNav.ts` decide
// por su cuenta y los requisitos no dicen va en `describe` aparte: el orden canónico, el sentido del respaldo (derecha y abajo avanzan; izquierda y arriba retroceden) y que sea circular, el
// coste axial y lateral con peso 4, el desempate por el primer código, el mapa vacío y el Departamento único, los centroides inválidos y las entradas inválidas.
//
// LIMITACIONES (qué NO se prueba aquí)
//   - Las flechas solas no garantizan alcanzar los 25 Departamentos con una geometría arbitraria (lo documenta mapNav.ts). Lo que garantiza la propiedad es el orden de Tab y el avance de respaldo.
//     Que con la geometría real las flechas lleguen a los 25 lo comprueba mapNav.test.ts.
//   - No hay componente del mapa todavía (tarea 12.1). No se prueba el indicador de foco visible, su contraste de 3:1, los 100 ms del Requisito 6.6, la tecla de confirmación (Enter), la traducción de
//     teclas a direcciones ni el `tabindex` de foco itinerante. Tampoco Shift+Tab ni Escape, que ningún requisito define. Esas pruebas son de la tarea 12.6 y de Playwright (tarea 15).
//   - El diseño dice a la vez que el mapa usa un solo Departamento con `tabindex=0` (foco itinerante) y que "Tab recorre `ordenRecorrido`". Con un `tabindex` itinerante estricto, Tab saldría del mapa.
//     Aquí se prueba solo el orden; cómo se recorre con Tab lo decide la tarea 12.1.
//   - El modelo de teclas de este archivo es un caminante de prueba (Tab pasa al siguiente de `ordenRecorrido` y, al llegar al último, el foco no cambia dentro del mapa): no define cómo se comporta
//     el componente.

// Cada propiedad recorre cientos de geometrías de 25 Departamentos en un solo `it`: con toda la suite en paralelo puede acercarse al límite por defecto de 5 s.
vi.setConfig({ testTimeout: 60_000 });

const CODIGOS = Array.from({ length: 25 }, (_, i) => String(i + 1).padStart(2, '0'));
const DIRECCIONES: readonly DireccionMapa[] = ['arriba', 'abajo', 'izquierda', 'derecha'];
const TECLAS = { ArrowUp: 'arriba', ArrowDown: 'abajo', ArrowLeft: 'izquierda', ArrowRight: 'derecha' } as const;

type Punto = readonly [number, number];

/** Una geometría de prueba y lo que se sabe de ella sin ejecutar `mapNav.ts`. */
interface Plano {
  readonly etiqueta: string;
  /** La geometría que se pasa a `mapNav.ts`, con los Departamentos en un orden cualquiera. */
  readonly geometria: GeometriaNavegable;
  /** Centroide de un código, o `undefined` si no lo tiene o no es válido. */
  readonly puntoDe: (codigo: string) => Punto | undefined;
}

const indiceDe = (codigo: string): number => CODIGOS.indexOf(codigo);
const siguiente = (codigo: string): string => CODIGOS[(indiceDe(codigo) + 1) % 25] as string;
const anterior = (codigo: string): string => CODIGOS[(indiceDe(codigo) + 24) % 25] as string;

/** Plano con los 25 Departamentos en `orden`. `puntos` va por posición canónica. `invalidos` reemplaza el centroide de algunos códigos por un valor que no es un par de números finitos. */
function plano(etiqueta: string, orden: readonly string[], puntos: readonly Punto[], invalidos: ReadonlyMap<string, unknown> = new Map()): Plano {
  const departamentos = orden.map((codigo) => ({
    codigo: codigo as CodigoDepartamento,
    centroide: (invalidos.has(codigo) ? invalidos.get(codigo) : puntos[indiceDe(codigo)]) as [number, number],
  }));
  return { etiqueta, geometria: { departamentos }, puntoDe: (codigo) => (invalidos.has(codigo) ? undefined : puntos[indiceDe(codigo)]) };
}

/** Candidatos en una dirección: los demás Departamentos con centroide válido que están ESTRICTAMENTE en ella (el eje y crece hacia abajo). */
function candidatos(p: Plano, origen: string, direccion: DireccionMapa): string[] {
  const o = p.puntoDe(origen);
  if (o === undefined) return [];
  return CODIGOS.filter((otro) => {
    const q = p.puntoDe(otro);
    if (otro === origen || q === undefined) return false;
    if (direccion === 'derecha') return q[0] > o[0];
    if (direccion === 'izquierda') return q[0] < o[0];
    if (direccion === 'abajo') return q[1] > o[1];
    return q[1] < o[1];
  });
}

const aMover = (p: Plano, origen: string, direccion: DireccionMapa): string => mover(p.geometria, origen as CodigoDepartamento, direccion);

// ------------------------------------------------------------------------------------------------
// Generadores
// ------------------------------------------------------------------------------------------------

type Modo = 'libre' | 'mismaX' | 'mismaY' | 'iguales' | 'diagonal' | 'cuadricula';
const TODOS_LOS_MODOS: readonly Modo[] = ['libre', 'mismaX', 'mismaY', 'iguales', 'diagonal', 'cuadricula'];
const CAMBIAN_DE_DIRECCION: readonly Modo[] = ['mismaX', 'mismaY', 'iguales'];

/** Entero dentro de [-radio, radio] sin acumular todo en los extremos. */
const envolver = (valor: number, radio: number): number => (((valor % (2 * radio + 1)) + (2 * radio + 1)) % (2 * radio + 1)) - radio;

const arbOrdenCompleto = fc.shuffledSubarray(CODIGOS, { minLength: 25, maxLength: 25 });
const arbPuntosCrudos = fc.array(fc.tuple(fc.integer({ min: -1000, max: 1000 }), fc.integer({ min: -1000, max: 1000 })), { minLength: 25, maxLength: 25 });

/** Geometrías de 25 Departamentos con centroides enteros válidos, de las formas pedidas, con las entradas en un orden cualquiera. */
const arbPlanoDe = (modos: readonly Modo[]): fc.Arbitrary<Plano & { modo: Modo }> =>
  fc
    .record({
      orden: arbOrdenCompleto,
      modo: fc.constantFrom(...modos),
      radio: fc.constantFrom(3, 50, 1000),
      crudos: arbPuntosCrudos,
      constante: fc.integer({ min: -100, max: 100 }),
      paso: fc.integer({ min: 1, max: 40 }),
      celdas: fc.shuffledSubarray(
        Array.from({ length: 25 }, (_, i) => i),
        { minLength: 25, maxLength: 25 },
      ),
    })
    .map(({ orden, modo, radio, crudos, constante, paso, celdas }) => {
      const puntos: Punto[] = crudos.map(([a, b], i): Punto => {
        const x = envolver(a, radio);
        const y = envolver(b, radio);
        if (modo === 'mismaX') return [constante, y];
        if (modo === 'mismaY') return [x, constante];
        if (modo === 'iguales') return [constante, constante + 1];
        if (modo === 'diagonal') return [x, x];
        if (modo === 'cuadricula') return [((celdas[i] as number) % 5) * paso, Math.floor((celdas[i] as number) / 5) * paso];
        return [x, y];
      });
      return { ...plano(`${modo}, radio ${radio}`, orden, puntos), modo };
    });
const arbPlano = arbPlanoDe(TODOS_LOS_MODOS);

const REAL = JSON.parse(readFileSync(new URL('../../../public/geo/departamentos.json', import.meta.url), 'utf8')) as Geometria;
const PUNTOS_REALES: Punto[] = CODIGOS.map((codigo) => {
  const d = REAL.departamentos.find((e) => e.codigo === codigo);
  if (d === undefined) throw new Error(`falta ${codigo} en la geometría real`);
  return d.centroide;
});
/** La geometría real con las entradas en un orden cualquiera. */
const arbPlanoReal = arbOrdenCompleto.map((orden) => plano('geometría real', orden, PUNTOS_REALES));
/** Cualquiera de las dos. */
const arbPlanoCualquiera = fc.oneof({ weight: 4, arbitrary: arbPlano }, { weight: 1, arbitrary: arbPlanoReal });

// ------------------------------------------------------------------------------------------------
// Comprobaciones compartidas
// ------------------------------------------------------------------------------------------------

/** Lo que dice la propiedad de un movimiento con una geometría de centroides válidos: un Departamento de los 25, distinto del actual, en la dirección si hay alguno, o el vecino del orden si no. */
function comprobarMovimiento(p: Plano, origen: string, direccion: DireccionMapa, destino: string, donde: string): void {
  const etiqueta = `${donde}: ${p.etiqueta}, ${origen} ${direccion}`;
  expect(CODIGOS, `${etiqueta}: un código de los 25`).toContain(destino);
  expect(destino, `${etiqueta}: no se queda en el mismo`).not.toBe(origen);
  const enLaDireccion = candidatos(p, origen, direccion);
  if (enLaDireccion.length > 0) expect(enLaDireccion, `${etiqueta}: va a uno que está en esa dirección`).toContain(destino);
  else expect([siguiente(origen), anterior(origen)], `${etiqueta}: sin ninguno en esa dirección, avanza o retrocede por el orden`).toContain(destino);
}

// ------------------------------------------------------------------------------------------------
// Property 33
// ------------------------------------------------------------------------------------------------

describe('Property 33: recorrido del mapa por teclado (ordenRecorrido, mover)', () => {
  // Feature: teletexto-2-0
  // Property 33: Recorrido del mapa por teclado
  // Validates: Requirements 4.10, 6.2, 6.6
  it('Feature: teletexto-2-0, Property 33: Recorrido del mapa por teclado. Validates: Requirements 4.10, 6.2, 6.6', () => {
    // 1. Tab (4.10). Para toda geometría con los 25 Departamentos (libre, alineada, con todos los centroides iguales, en diagonal, en cuadrícula con empates, o la real, con las entradas en cualquier
    //    orden), `ordenRecorrido` es una permutación exacta de los 25 códigos: 25 elementos, sin repetir y sin omitir ninguno. Recorrer el arreglo, como hace Tab, visita cada Departamento una vez.
    fc.assert(
      fc.property(arbPlanoCualquiera, (p) => {
        const orden = ordenRecorrido(p.geometria);
        expect(orden, `${p.etiqueta}: 25 elementos`).toHaveLength(25);
        expect(new Set(orden).size, `${p.etiqueta}: sin repetir`).toBe(25);
        expect([...orden].sort(), `${p.etiqueta}: exactamente los 25 códigos`).toEqual(CODIGOS);
        const visitas = new Map<string, number>();
        for (const codigo of orden) visitas.set(codigo, (visitas.get(codigo) ?? 0) + 1);
        for (const codigo of CODIGOS) expect(visitas.get(codigo), `${p.etiqueta}: ${codigo} se visita exactamente una vez`).toBe(1);
      }),
      { numRuns: 100 },
    );

    // 2. Flechas (4.10, 6.2, 6.6). Para todo Departamento de partida y toda dirección (los 25 por 4, en cada muestra), `mover` devuelve un código de los 25, distinto del actual; si hay Departamentos
    //    estrictamente en esa dirección, va a uno de ellos; si no los hay, avanza o retrocede por el orden de recorrido.
    fc.assert(
      fc.property(arbPlanoCualquiera, (p) => {
        for (const origen of CODIGOS) {
          for (const direccion of DIRECCIONES) comprobarMovimiento(p, origen, direccion, aMover(p, origen, direccion), 'flecha');
        }
      }),
      { numRuns: 100 },
    );

    // 3. Avance de respaldo. En geometrías donde, por construcción, ningún Departamento está en la dirección elegida (todos con la misma x para derecha e izquierda; todos con la misma y para arriba
    //    y abajo; todos los centroides iguales para las cuatro), seguir ese movimiento desde cualquiera de los 25 visita los 25 sin repetir ninguno en 24 pasos. Se comprueba antes, con el oráculo,
    //    que de verdad no hay candidatos en esa dirección.
    fc.assert(
      fc.property(arbPlanoDe(CAMBIAN_DE_DIRECCION), (p) => {
        let probadas = 0;
        for (const direccion of DIRECCIONES) {
          if (!CODIGOS.every((c) => candidatos(p, c, direccion).length === 0)) continue;
          probadas++;
          for (const inicio of CODIGOS) {
            const visitados = new Set<string>([inicio]);
            let actual = inicio;
            for (let paso = 0; paso < 24; paso++) {
              actual = aMover(p, actual, direccion);
              visitados.add(actual);
            }
            expect(visitados.size, `${p.etiqueta}: ${direccion} desde ${inicio} visita los 25 sin repetir`).toBe(25);
          }
        }
        expect(probadas, `${p.etiqueta}: al menos dos direcciones sin candidatos`).toBeGreaterThanOrEqual(2);
      }),
      { numRuns: 100 },
    );

    // 4. Secuencias de teclas. Desde cualquier Departamento y con cualquier secuencia de hasta 60 teclas entre Tab y las cuatro flechas, el foco siempre queda en uno de los 25 Departamentos, y cada
    //    flecha cumple lo anterior (en esa dirección si hay alguno, o el vecino del orden). Tab pasa al siguiente de `ordenRecorrido`; al llegar al último, el foco no cambia dentro del mapa.
    fc.assert(
      fc.property(
        arbPlanoCualquiera,
        fc.constantFrom(...CODIGOS),
        fc.array(fc.constantFrom('Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'), { maxLength: 60 }),
        (p, inicio, teclas) => {
          const orden = ordenRecorrido(p.geometria);
          let foco = inicio;
          teclas.forEach((tecla, i) => {
            const antes = foco;
            if (tecla === 'Tab') {
              const k = orden.indexOf(antes as CodigoDepartamento);
              expect(k, `tecla ${i + 1}: el foco está en el recorrido`).toBeGreaterThanOrEqual(0);
              foco = k < orden.length - 1 ? (orden[k + 1] as string) : antes;
            } else {
              const direccion = TECLAS[tecla as keyof typeof TECLAS];
              foco = aMover(p, antes, direccion);
              comprobarMovimiento(p, antes, direccion, foco, `tecla ${i + 1} (${tecla})`);
            }
            expect(CODIGOS, `tecla ${i + 1} (${tecla}): el foco sigue en un Departamento válido`).toContain(foco);
          });
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('Property 33: decisiones de la implementación (NO son los Requisitos 4.10, 6.2 ni 6.6)', () => {
  // Lo que sigue lo decide `mapNav.ts` y los requisitos no lo dicen. Se prueba para que un cambio sea consciente; si el equipo decide otra cosa, se ajusta aquí.

  it('el orden de recorrido es siempre el canónico de los códigos (01 a 25), sin importar el orden de entrada ni los centroides', () => {
    fc.assert(
      fc.property(arbPlanoCualquiera, (p) => {
        expect(ordenRecorrido(p.geometria), p.etiqueta).toEqual(CODIGOS);
      }),
      { numRuns: 100 },
    );
  });

  it('sin Departamentos en la dirección, derecha y abajo avanzan al siguiente del orden, izquierda y arriba retroceden al anterior, y es circular: a los 25 pasos se vuelve al inicio', () => {
    fc.assert(
      fc.property(arbPlanoDe(CAMBIAN_DE_DIRECCION), (p) => {
        for (const direccion of DIRECCIONES) {
          if (!CODIGOS.every((c) => candidatos(p, c, direccion).length === 0)) continue;
          const avanza = direccion === 'derecha' || direccion === 'abajo';
          for (const inicio of CODIGOS) {
            expect(aMover(p, inicio, direccion), `${p.etiqueta}: ${direccion} desde ${inicio}`).toBe(avanza ? siguiente(inicio) : anterior(inicio));
            let actual = inicio;
            for (let paso = 0; paso < 25; paso++) actual = aMover(p, actual, direccion);
            expect(actual, `${p.etiqueta}: ${direccion} desde ${inicio}, 25 pasos`).toBe(inicio);
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it('con candidatos, gana el de menor coste axial² + 4 × lateral² (con enteros), y en un empate gana el primero según el orden de los códigos', () => {
    fc.assert(
      fc.property(arbPlanoDe(['libre', 'diagonal', 'cuadricula']), (p) => {
        for (const origen of CODIGOS) {
          const o = p.puntoDe(origen) as Punto;
          for (const direccion of DIRECCIONES) {
            const lista = candidatos(p, origen, direccion);
            if (lista.length === 0) continue;
            const coste = (codigo: string): number => {
              const q = p.puntoDe(codigo) as Punto;
              const axial = direccion === 'derecha' ? q[0] - o[0] : direccion === 'izquierda' ? o[0] - q[0] : direccion === 'abajo' ? q[1] - o[1] : o[1] - q[1];
              const lateral = direccion === 'derecha' || direccion === 'izquierda' ? q[1] - o[1] : q[0] - o[0];
              return axial * axial + 4 * lateral * lateral;
            };
            const minimo = Math.min(...lista.map(coste));
            const esperado = lista.find((codigo) => coste(codigo) === minimo);
            expect(aMover(p, origen, direccion), `${p.etiqueta}: ${origen} ${direccion}`).toBe(esperado);
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it('mapa vacío (`mover` devuelve el actual), un único Departamento (devuelve el mismo) y un actual que no está en el recorrido (devuelve el primero del recorrido); los demás resultados quedan dentro de los presentes', () => {
    fc.assert(
      fc.property(fc.shuffledSubarray(CODIGOS, { minLength: 0, maxLength: 24 }), arbPuntosCrudos, fc.constantFrom(...CODIGOS), (presentes, crudos, ajeno) => {
        const puntos: Punto[] = crudos.map(([a, b]): Punto => [envolver(a, 20), envolver(b, 20)]);
        const p = plano('subconjunto', presentes, puntos);
        const geometria: GeometriaNavegable = { departamentos: presentes.map((codigo) => ({ codigo: codigo as CodigoDepartamento, centroide: puntos[indiceDe(codigo)] as [number, number] })) };
        const ordenado = CODIGOS.filter((c) => presentes.includes(c));
        expect(ordenRecorrido(geometria), 'solo los presentes, en el orden canónico').toEqual(ordenado);
        for (const direccion of DIRECCIONES) {
          if (ordenado.length === 0) {
            expect(mover(geometria, ajeno as CodigoDepartamento, direccion), 'mapa vacío').toBe(ajeno);
            continue;
          }
          if (!ordenado.includes(ajeno)) expect(mover(geometria, ajeno as CodigoDepartamento, direccion), `${ajeno} no está: el primero`).toBe(ordenado[0]);
          for (const origen of ordenado) {
            const destino = mover(geometria, origen as CodigoDepartamento, direccion);
            expect(ordenado, `${origen} ${direccion}: un presente`).toContain(destino);
            if (ordenado.length === 1) expect(destino, 'un único Departamento').toBe(origen);
            else {
              const enLaDireccion = candidatos({ ...p, puntoDe: (c) => (ordenado.includes(c) ? p.puntoDe(c) : undefined) }, origen, direccion);
              const k = ordenado.indexOf(origen);
              const vecinos = [ordenado[(k + 1) % ordenado.length], ordenado[(k + ordenado.length - 1) % ordenado.length]];
              if (enLaDireccion.length > 0) expect(enLaDireccion, `${origen} ${direccion}`).toContain(destino);
              else expect(vecinos, `${origen} ${direccion}: vecino del orden entre los presentes`).toContain(destino);
            }
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it('un Departamento con el centroide inválido sigue en el orden de Tab, no es candidato de las flechas, y desde él las flechas usan el avance de respaldo', () => {
    const INVALIDOS: readonly unknown[] = [[Number.NaN, Number.NaN], [Number.POSITIVE_INFINITY, 0], [0, Number.NEGATIVE_INFINITY], [1], [1, 2, 3], null, undefined, 'x', { x: 1, y: 2 }, ['1', '2'], [Number.NaN, 5]];
    fc.assert(
      fc.property(arbOrdenCompleto, arbPuntosCrudos, fc.shuffledSubarray(CODIGOS, { minLength: 1, maxLength: 12 }), fc.nat(), (orden, crudos, danados, semilla) => {
        const puntos: Punto[] = crudos.map(([a, b]): Punto => [envolver(a, 5), envolver(b, 5)]);
        const invalidos = new Map<string, unknown>(danados.map((codigo, i) => [codigo, INVALIDOS[(semilla + i) % INVALIDOS.length]]));
        const p = plano('con centroides inválidos', orden, puntos, invalidos);
        expect(ordenRecorrido(p.geometria), 'los 25 siguen en el recorrido').toEqual(CODIGOS);
        for (const origen of CODIGOS) {
          for (const direccion of DIRECCIONES) {
            const destino = aMover(p, origen, direccion);
            const avanza = direccion === 'derecha' || direccion === 'abajo';
            if (invalidos.has(origen)) expect(destino, `${origen} (inválido) ${direccion}: respaldo`).toBe(avanza ? siguiente(origen) : anterior(origen));
            else {
              const enLaDireccion = candidatos(p, origen, direccion);
              if (enLaDireccion.length > 0) expect(enLaDireccion, `${origen} ${direccion}: nunca un inválido por proximidad`).toContain(destino);
              else expect(destino, `${origen} ${direccion}: respaldo`).toBe(avanza ? siguiente(origen) : anterior(origen));
            }
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it('las entradas que no son Departamentos (nulas, números, texto, códigos inválidos) y los códigos repetidos (vale el primero) no cambian el resultado; una dirección desconocida devuelve el actual', () => {
    const RUIDO: readonly unknown[] = [null, undefined, 5, 'x', [], {}, { codigo: 7 }, { codigo: '99', centroide: [0, 0] }, { codigo: '00', centroide: [1, 1] }, { codigo: '1', centroide: [2, 2] }, { codigo: '25 ', centroide: [3, 3] }];
    fc.assert(
      fc.property(arbPlano, fc.array(fc.tuple(fc.nat(), fc.constantFrom(...RUIDO)), { maxLength: 10 }), fc.array(fc.constantFrom(...CODIGOS), { maxLength: 6 }), (base, ruido, repetidos) => {
        const entradas: unknown[] = [...base.geometria.departamentos];
        for (const [posicion, elemento] of ruido) entradas.splice(posicion % (entradas.length + 1), 0, elemento);
        // Los repetidos van al final, con un centroide distinto: la primera aparición manda.
        for (const codigo of repetidos) entradas.push({ codigo, centroide: [9999, -9999] });
        const geometria = { departamentos: entradas } as unknown as GeometriaNavegable;
        const p: Plano = { ...base, geometria };
        expect(ordenRecorrido(geometria), 'los mismos 25').toEqual(CODIGOS);
        for (const origen of CODIGOS) {
          for (const direccion of DIRECCIONES) comprobarMovimiento(p, origen, direccion, aMover(p, origen, direccion), 'con ruido');
          for (const rara of ['diagonal', 'ARRIBA', '', undefined, 5, null]) expect(mover(geometria, origen as CodigoDepartamento, rara as DireccionMapa), `${origen} con dirección ${String(rara)}`).toBe(origen);
        }
      }),
      { numRuns: 100 },
    );
  });
});
