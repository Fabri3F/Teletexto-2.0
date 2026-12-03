import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  claseDeElemento,
  DIRECCIONES,
  esEnfocable,
  moverFoco,
  siguienteControl,
  type AdaptadorDeFoco,
  type ClaseDeElemento,
  type ControlEnfocable,
  type DescriptorDeElemento,
  type Direccion,
} from './foco.ts';

// Tarea 7.4, bloque 3. Requisitos 6.2, 6.6, 18.2 y 18.3. Pruebas de `foco.ts`.
//
// ORÁCULOS INDEPENDIENTES.
//   - Destino de una flecha: en una cuadrícula completa el destino es la celda vecina (fila y columna), y el oráculo sale de los índices con que se construye la
//     cuadrícula, no de la fórmula de coste. Además hay propiedades metamórficas (espejo, transposición, traslación y escala) y una condición necesaria (ningún
//     candidato domina al elegido).
//   - Clase de elemento: se fija al generar cada descriptor, a partir de la categoría con que se construye.

const congelar = <T>(valor: T): T => {
  if (typeof valor === 'object' && valor !== null && !Object.isFrozen(valor)) {
    Object.freeze(valor);
    for (const hijo of Object.values(valor)) congelar(hijo);
  }
  return valor;
};
const sinComentarios = (fuente: string): string => fuente.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '');
const ctl = (id: string, x: number, y: number, ancho = 10, alto = 10): ControlEnfocable => ({ id, rect: { x, y, ancho, alto } });

// ------------------------------------------------------------------------------------------------
// Clase de elemento y elementos enfocables
// ------------------------------------------------------------------------------------------------

describe('claseDeElemento', () => {
  const d = (etiqueta: string, resto: Omit<DescriptorDeElemento, 'etiqueta'> = {}): DescriptorDeElemento => ({ etiqueta, ...resto });

  it.each<[string, DescriptorDeElemento]>([
    ['textarea', d('textarea')],
    ['TEXTAREA en mayúsculas', d('TEXTAREA')],
    ['select', d('SELECT')],
    ['input sin tipo', d('input')],
    ['input text', d('INPUT', { tipo: 'text' })],
    ['input search', d('input', { tipo: 'search' })],
    ['input email', d('input', { tipo: 'email' })],
    ['input password', d('input', { tipo: 'password' })],
    ['input number', d('input', { tipo: 'number' })],
    ['input date', d('input', { tipo: 'date' })],
    ['input range (las flechas cambian su valor)', d('input', { tipo: 'range' })],
    ['input radio (las flechas cambian la opción)', d('input', { tipo: 'radio' })],
    ['input file', d('input', { tipo: 'file' })],
    ['input con un tipo desconocido', d('input', { tipo: 'algo-raro' })],
    ['input TEXT en mayúsculas', d('input', { tipo: ' TEXT ' })],
    ['contenido editable', d('div', { editable: true })],
    ['contenido editable que también tiene role=button', d('div', { editable: true, rol: 'button' })],
    ['role textbox', d('div', { rol: 'textbox' })],
    ['role searchbox', d('div', { rol: 'searchbox' })],
    ['role combobox', d('div', { rol: 'combobox' })],
    ['role spinbutton', d('div', { rol: 'spinbutton' })],
    ['role slider', d('div', { rol: 'slider' })],
    ['role listbox', d('ul', { rol: 'listbox' })],
    ['role scrollbar', d('div', { rol: 'scrollbar' })],
    ['role en mayúsculas y con varios valores', d('div', { rol: ' TextBox presentation' })],
  ])('entrada: %s', (_nombre, descriptor) => {
    expect(claseDeElemento(descriptor)).toBe('entrada');
  });

  it.each<[string, DescriptorDeElemento]>([
    ['button', d('button')],
    ['BUTTON en mayúsculas', d('BUTTON')],
    ['summary', d('summary')],
    ['enlace con href', d('a', { tieneHref: true })],
    ['area con href', d('area', { tieneHref: true })],
    ['input button', d('input', { tipo: 'button' })],
    ['input submit', d('input', { tipo: 'submit' })],
    ['input reset', d('input', { tipo: 'reset' })],
    ['input image', d('input', { tipo: 'image' })],
    ['input checkbox', d('input', { tipo: 'checkbox' })],
    ['role button', d('div', { rol: 'button' })],
    ['role link', d('span', { rol: 'link' })],
    ['role checkbox', d('div', { rol: 'checkbox' })],
    ['role switch', d('div', { rol: 'switch' })],
    ['role menuitem', d('li', { rol: 'menuitem' })],
    ['role tab', d('div', { rol: 'tab' })],
    ['role option', d('li', { rol: 'option' })],
    ['role treeitem', d('li', { rol: 'treeitem' })],
    ['un grupo de mapa con role=button (como los Departamentos)', d('g', { rol: 'button', tabindex: 0 })],
    ['un elemento cualquiera con tabindex 0', d('div', { tabindex: 0 })],
    ['un elemento cualquiera con tabindex 5', d('span', { tabindex: 5 })],
  ])('interactivo: %s', (_nombre, descriptor) => {
    expect(claseDeElemento(descriptor)).toBe('interactivo');
  });

  it.each<[string, DescriptorDeElemento | null | undefined]>([
    ['null', null],
    ['undefined', undefined],
    ['body', d('body')],
    ['div', d('div')],
    ['main con tabindex -1 (el contenido al que se lleva el foco)', d('main', { tabindex: -1 })],
    ['un título', d('h1')],
    ['un párrafo', d('p')],
    ['enlace sin href', d('a')],
    ['enlace sin href y con tabindex -1', d('a', { tabindex: -1 })],
    ['area sin href', d('area')],
    ['input hidden', d('input', { tipo: 'hidden' })],
    ['div con tabindex -1', d('div', { tabindex: -1 })],
    ['un grupo svg sin role', d('g')],
    ['un grupo svg con role img', d('g', { rol: 'img' })],
    ['una etiqueta vacía', d('')],
  ])('otro: %s', (_nombre, descriptor) => {
    expect(claseDeElemento(descriptor)).toBe('otro');
  });

  it('el contenido editable manda sobre cualquier otro dato, y un role de entrada manda sobre la etiqueta', () => {
    expect(claseDeElemento(d('button', { editable: true }))).toBe('entrada');
    expect(claseDeElemento(d('button', { rol: 'textbox' }))).toBe('entrada');
    expect(claseDeElemento(d('div', { rol: 'button', tabindex: -1 }))).toBe('interactivo');
  });

  it('un valor que no es un descriptor, o con datos inesperados, es "otro" y no lanza errores', () => {
    for (const valor of ['button', 5, true, [], () => undefined, { etiqueta: 5 }, { etiqueta: null }, { etiqueta: {} }]) {
      expect(claseDeElemento(valor as unknown as DescriptorDeElemento), JSON.stringify(valor)).toBe('otro');
    }
    // Campos de tipo inesperado se ignoran.
    expect(claseDeElemento({ etiqueta: 'div', rol: 5 as unknown as string, tipo: {} as unknown as string, tabindex: '0' as unknown as number })).toBe('otro');
    expect(claseDeElemento({ etiqueta: 'div', tabindex: Number.NaN })).toBe('otro');
    expect(claseDeElemento({ etiqueta: 'div', tabindex: Number.POSITIVE_INFINITY })).toBe('otro');
  });

  it('propiedad: la clase sale de la categoría con que se construye el descriptor, sea cual sea el resto de sus datos', () => {
    const mayus = fc.array(fc.boolean(), { minLength: 1, maxLength: 8 });
    const cambiarCaso = (texto: string, mascara: readonly boolean[]): string => [...texto].map((c, i) => (mascara[i % mascara.length] ? c.toUpperCase() : c)).join('');
    const arbTabindexLibre = fc.option(fc.constantFrom(-1, 0, 1, 7), { nil: undefined });
    const arbDesactivado = fc.option(fc.boolean(), { nil: undefined });
    const arbEntrada: fc.Arbitrary<DescriptorDeElemento> = fc.oneof(
      fc.tuple(fc.constantFrom('textarea', 'select'), mayus, arbTabindexLibre, arbDesactivado).map(([e, m, t, x]) => ({ etiqueta: cambiarCaso(e, m), ...(t === undefined ? {} : { tabindex: t }), ...(x === undefined ? {} : { desactivado: x }) })),
      fc.tuple(fc.constantFrom(undefined, 'text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'time', 'range', 'radio', 'file', 'color', 'desconocido'), mayus).map(([tipo, m]) => ({ etiqueta: cambiarCaso('input', m), ...(tipo === undefined ? {} : { tipo }) })),
      fc.tuple(fc.constantFrom('div', 'span', 'p', 'button', 'a', 'li'), fc.constantFrom('button', 'link', undefined)).map(([e, rol]) => ({ etiqueta: e, editable: true, ...(rol === undefined ? {} : { rol }) })),
      fc.tuple(fc.constantFrom('div', 'span', 'ul', 'button'), fc.constantFrom('textbox', 'searchbox', 'combobox', 'spinbutton', 'slider', 'listbox', 'scrollbar'), mayus).map(([e, rol, m]) => ({ etiqueta: e, rol: `${cambiarCaso(rol, m)} presentation` })),
    );
    const arbInteractivo: fc.Arbitrary<DescriptorDeElemento> = fc.oneof(
      fc.tuple(fc.constantFrom('button', 'summary'), mayus, arbTabindexLibre, arbDesactivado).map(([e, m, t, x]) => ({ etiqueta: cambiarCaso(e, m), ...(t === undefined ? {} : { tabindex: t }), ...(x === undefined ? {} : { desactivado: x }) })),
      fc.tuple(fc.constantFrom('a', 'area'), mayus, arbTabindexLibre).map(([e, m, t]) => ({ etiqueta: cambiarCaso(e, m), tieneHref: true, ...(t === undefined ? {} : { tabindex: t }) })),
      fc.tuple(fc.constantFrom('button', 'submit', 'reset', 'image', 'checkbox'), mayus).map(([tipo, m]) => ({ etiqueta: 'input', tipo: cambiarCaso(tipo, m) })),
      fc.tuple(fc.constantFrom('div', 'span', 'g', 'li', 'td'), fc.constantFrom('button', 'link', 'checkbox', 'switch', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'tab', 'treeitem'), arbTabindexLibre).map(([e, rol, t]) => ({ etiqueta: e, rol, ...(t === undefined ? {} : { tabindex: t }) })),
      fc.tuple(fc.constantFrom('div', 'span', 'p', 'g', 'li'), fc.integer({ min: 0, max: 100 })).map(([e, t]) => ({ etiqueta: e, tabindex: t })),
    );
    const arbOtro: fc.Arbitrary<DescriptorDeElemento> = fc.oneof(
      fc.tuple(fc.constantFrom('body', 'div', 'span', 'main', 'p', 'h1', 'section', 'li', 'g', 'svg', 'nav'), fc.constantFrom(undefined, 'img', 'presentation', 'region', 'heading', 'list'), fc.constantFrom(undefined, -1, -5)).map(([e, rol, t]) => ({ etiqueta: e, ...(rol === undefined ? {} : { rol }), ...(t === undefined ? {} : { tabindex: t }) })),
      fc.constantFrom('a', 'area').map((e) => ({ etiqueta: e })),
      fc.constant({ etiqueta: 'input', tipo: 'hidden' }),
    );
    const casos: Array<[fc.Arbitrary<DescriptorDeElemento>, ClaseDeElemento]> = [
      [arbEntrada, 'entrada'],
      [arbInteractivo, 'interactivo'],
      [arbOtro, 'otro'],
    ];
    for (const [arb, esperada] of casos) {
      fc.assert(
        fc.property(arb, (descriptor) => {
          expect(claseDeElemento(descriptor), JSON.stringify(descriptor)).toBe(esperada);
        }),
        { numRuns: 300 },
      );
    }
  });
});

describe('esEnfocable', () => {
  it.each<[string, DescriptorDeElemento | null | undefined, boolean]>([
    ['un botón', { etiqueta: 'button' }, true],
    ['un botón con tabindex 0', { etiqueta: 'button', tabindex: 0 }, true],
    ['un enlace con href', { etiqueta: 'a', tieneHref: true }, true],
    ['un cuadro de texto', { etiqueta: 'input', tipo: 'text' }, true],
    ['un grupo del mapa con role=button y tabindex 0', { etiqueta: 'g', rol: 'button', tabindex: 0 }, true],
    ['un botón desactivado', { etiqueta: 'button', desactivado: true }, false],
    ['un cuadro de texto desactivado', { etiqueta: 'input', desactivado: true }, false],
    ['un botón con tabindex -1', { etiqueta: 'button', tabindex: -1 }, false],
    ['el contenido principal con tabindex -1', { etiqueta: 'main', tabindex: -1 }, false],
    ['un párrafo', { etiqueta: 'p' }, false],
    ['un enlace sin href', { etiqueta: 'a' }, false],
    ['input hidden', { etiqueta: 'input', tipo: 'hidden' }, false],
    ['null', null, false],
    ['undefined', undefined, false],
  ])('%s', (_nombre, descriptor, esperado) => {
    expect(esEnfocable(descriptor)).toBe(esperado);
  });
});

// ------------------------------------------------------------------------------------------------
// Destino de una flecha
// ------------------------------------------------------------------------------------------------

/** Cuadrícula completa de `filas` x `columnas`, con celdas de tamaño distinto centradas en su casilla. Los ids son `f-c`. */
interface Cuadricula {
  readonly filas: number;
  readonly columnas: number;
  readonly controles: ControlEnfocable[];
  readonly id: (fila: number, columna: number) => string;
}
function cuadricula(filas: number, columnas: number, pasoX: number, pasoY: number, origenX: number, origenY: number, tamanos: readonly (readonly [number, number])[]): Cuadricula {
  const controles: ControlEnfocable[] = [];
  let k = 0;
  for (let f = 0; f < filas; f++) {
    for (let c = 0; c < columnas; c++) {
      const [ancho, alto] = tamanos[k % tamanos.length] as readonly [number, number];
      k++;
      // El centro de la celda es el de la casilla: origen + índice × paso + paso / 2. Los tamaños son pares y los pasos también, así que las cuentas son exactas.
      controles.push({ id: `${f}-${c}`, rect: { x: origenX + c * pasoX + (pasoX - ancho) / 2, y: origenY + f * pasoY + (pasoY - alto) / 2, ancho, alto } });
    }
  }
  return { filas, columnas, controles, id: (fila, columna) => `${fila}-${columna}` };
}
const arbCuadricula: fc.Arbitrary<Cuadricula> = fc
  .record({
    filas: fc.integer({ min: 1, max: 6 }),
    columnas: fc.integer({ min: 1, max: 6 }),
    pasoX: fc.constantFrom(40, 60, 80, 120, 200),
    pasoY: fc.constantFrom(40, 60, 80, 120, 200),
    origenX: fc.integer({ min: -500, max: 500 }),
    origenY: fc.integer({ min: -500, max: 500 }),
    tamanos: fc.array(fc.tuple(fc.integer({ min: 1, max: 18 }).map((n) => n * 2), fc.integer({ min: 1, max: 18 }).map((n) => n * 2)), { minLength: 1, maxLength: 8 }),
  })
  .map((r) => cuadricula(r.filas, r.columnas, r.pasoX, r.pasoY, r.origenX, r.origenY, r.tamanos));

/** Vecino de una celda en una cuadrícula completa, o `undefined` si cae fuera. Es el oráculo: sale de los índices, no de las coordenadas. */
function vecino(g: Cuadricula, fila: number, columna: number, direccion: Direccion): string | undefined {
  const [df, dc] = direccion === 'arriba' ? [-1, 0] : direccion === 'abajo' ? [1, 0] : direccion === 'izquierda' ? [0, -1] : [0, 1];
  const f = fila + df;
  const c = columna + dc;
  return f >= 0 && f < g.filas && c >= 0 && c < g.columnas ? g.id(f, c) : undefined;
}

describe('siguienteControl: cuadrículas', () => {
  it('ejemplo: un teclado de 3 columnas y 4 filas, con la tecla 0 sola abajo', () => {
    // 1 2 3 / 4 5 6 / 7 8 9 / _ 0 _
    const teclas = [['1', 0, 0], ['2', 1, 0], ['3', 2, 0], ['4', 0, 1], ['5', 1, 1], ['6', 2, 1], ['7', 0, 2], ['8', 1, 2], ['9', 2, 2], ['0', 1, 3]] as const;
    const controles = teclas.map(([id, c, f]) => ctl(id, c * 50, f * 50, 44, 44));
    expect(siguienteControl('5', controles, 'derecha')).toBe('6');
    expect(siguienteControl('5', controles, 'izquierda')).toBe('4');
    expect(siguienteControl('5', controles, 'abajo')).toBe('8');
    expect(siguienteControl('5', controles, 'arriba')).toBe('2');
    expect(siguienteControl('8', controles, 'abajo')).toBe('0');
    expect(siguienteControl('0', controles, 'arriba')).toBe('8');
    // Desde el 7 hacia abajo no hay nada justo debajo: gana la tecla 0, que es la más cercana por debajo.
    expect(siguienteControl('7', controles, 'abajo')).toBe('0');
    expect(siguienteControl('9', controles, 'abajo')).toBe('0');
    // Los bordes no dan la vuelta.
    expect(siguienteControl('3', controles, 'derecha')).toBeUndefined();
    expect(siguienteControl('1', controles, 'izquierda')).toBeUndefined();
    expect(siguienteControl('1', controles, 'arriba')).toBeUndefined();
    expect(siguienteControl('0', controles, 'abajo')).toBeUndefined();
  });

  it('propiedad: en una cuadrícula completa, cada flecha lleva a la celda vecina, y en el borde no hay destino (sin vuelta)', () => {
    fc.assert(
      fc.property(arbCuadricula, (g) => {
        for (let f = 0; f < g.filas; f++) {
          for (let c = 0; c < g.columnas; c++) {
            for (const direccion of DIRECCIONES) {
              expect(siguienteControl(g.id(f, c), g.controles, direccion), `(${f},${c}) ${direccion}`).toBe(vecino(g, f, c, direccion));
            }
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it('propiedad: el resultado no depende del orden en que llegan los controles (sin empates en una cuadrícula)', () => {
    fc.assert(
      fc.property(
        arbCuadricula.chain((g) => fc.tuple(fc.constant(g), fc.shuffledSubarray(g.controles, { minLength: g.controles.length, maxLength: g.controles.length }), fc.nat(g.controles.length - 1), fc.constantFrom(...DIRECCIONES))),
        ([g, barajados, indice, direccion]) => {
          const origen = g.controles[indice] as ControlEnfocable;
          expect(siguienteControl(origen.id, barajados, direccion)).toBe(siguienteControl(origen.id, g.controles, direccion));
        },
      ),
      { numRuns: 200 },
    );
  });

  it('propiedad: desde cualquier celda de una cuadrícula completa, repitiendo flechas se llega a todas las celdas (Requisito 6.2)', () => {
    fc.assert(
      fc.property(arbCuadricula, fc.nat(35), (g, semilla) => {
        const inicio = g.controles[semilla % g.controles.length] as ControlEnfocable;
        const vistos = new Set<string>([inicio.id]);
        const pendientes = [inicio.id];
        while (pendientes.length > 0) {
          const id = pendientes.pop() as string;
          for (const direccion of DIRECCIONES) {
            const destino = siguienteControl(id, g.controles, direccion);
            if (destino !== undefined && !vistos.has(destino)) {
              vistos.add(destino);
              pendientes.push(destino);
            }
          }
        }
        expect(vistos.size).toBe(g.controles.length);
      }),
      { numRuns: 100 },
    );
  });

  it('propiedad: una flecha y la contraria son inversas en una cuadrícula completa', () => {
    const contraria: Record<Direccion, Direccion> = { arriba: 'abajo', abajo: 'arriba', izquierda: 'derecha', derecha: 'izquierda' };
    fc.assert(
      fc.property(arbCuadricula, fc.nat(35), fc.constantFrom(...DIRECCIONES), (g, semilla, direccion) => {
        const origen = g.controles[semilla % g.controles.length] as ControlEnfocable;
        const ida = siguienteControl(origen.id, g.controles, direccion);
        if (ida === undefined) return;
        expect(siguienteControl(ida, g.controles, contraria[direccion])).toBe(origen.id);
      }),
      { numRuns: 200 },
    );
  });
});

describe('siguienteControl: disposiciones cualquiera (propiedades metamórficas e invariantes)', () => {
  /** Controles en posiciones enteras distintas, con tamaños enteros: el centro es x + ancho / 2, así que se usan tamaños pares y las cuentas son exactas. */
  const arbControles: fc.Arbitrary<ControlEnfocable[]> = fc
    .array(
      fc.record({
        x: fc.integer({ min: -300, max: 300 }),
        y: fc.integer({ min: -300, max: 300 }),
        ancho: fc.integer({ min: 1, max: 20 }).map((n) => n * 2),
        alto: fc.integer({ min: 1, max: 20 }).map((n) => n * 2),
      }),
      { minLength: 1, maxLength: 12 },
    )
    .map((rs) => rs.map((rect, i) => ({ id: `c${i}`, rect })));
  const centro = (c: ControlEnfocable): { cx: number; cy: number } => ({ cx: c.rect.x + c.rect.ancho / 2, cy: c.rect.y + c.rect.alto / 2 });
  const arbCaso = arbControles.chain((controles) => fc.tuple(fc.constant(controles), fc.nat(controles.length - 1), fc.constantFrom(...DIRECCIONES)));

  it('propiedad: el destino es otro control de la lista, está estrictamente en la dirección pedida y ningún candidato lo domina', () => {
    fc.assert(
      fc.property(arbCaso, ([controles, i, direccion]) => {
        const actual = controles[i] as ControlEnfocable;
        const destino = siguienteControl(actual.id, controles, direccion);
        const { cx, cy } = centro(actual);
        const axial = (c: ControlEnfocable): number => {
          const p = centro(c);
          return direccion === 'derecha' ? p.cx - cx : direccion === 'izquierda' ? cx - p.cx : direccion === 'abajo' ? p.cy - cy : cy - p.cy;
        };
        const lateral = (c: ControlEnfocable): number => {
          const p = centro(c);
          return Math.abs(direccion === 'derecha' || direccion === 'izquierda' ? p.cy - cy : p.cx - cx);
        };
        const candidatos = controles.filter((c) => c.id !== actual.id && axial(c) > 0);
        if (destino === undefined) {
          // Sin destino solo si no hay ningún control estrictamente en esa dirección.
          expect(candidatos).toHaveLength(0);
          return;
        }
        const elegido = controles.find((c) => c.id === destino) as ControlEnfocable;
        expect(elegido).toBeDefined();
        expect(destino).not.toBe(actual.id);
        expect(axial(elegido)).toBeGreaterThan(0);
        for (const c of candidatos) {
          const dominaEstricto = axial(c) <= axial(elegido) && lateral(c) <= lateral(elegido) && (axial(c) < axial(elegido) || lateral(c) < lateral(elegido));
          expect(dominaEstricto, `${c.id} domina a ${destino}`).toBe(false);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('propiedad (espejo): derecha en una disposición equivale a izquierda en su imagen especular, e igual con arriba y abajo', () => {
    const espejoX = (cs: ControlEnfocable[]): ControlEnfocable[] => cs.map((c) => ({ id: c.id, rect: { ...c.rect, x: -c.rect.x - c.rect.ancho } }));
    const espejoY = (cs: ControlEnfocable[]): ControlEnfocable[] => cs.map((c) => ({ id: c.id, rect: { ...c.rect, y: -c.rect.y - c.rect.alto } }));
    fc.assert(
      fc.property(arbCaso, ([controles, i]) => {
        const id = (controles[i] as ControlEnfocable).id;
        expect(siguienteControl(id, espejoX(controles), 'izquierda')).toBe(siguienteControl(id, controles, 'derecha'));
        expect(siguienteControl(id, espejoX(controles), 'derecha')).toBe(siguienteControl(id, controles, 'izquierda'));
        expect(siguienteControl(id, espejoY(controles), 'arriba')).toBe(siguienteControl(id, controles, 'abajo'));
        expect(siguienteControl(id, espejoY(controles), 'abajo')).toBe(siguienteControl(id, controles, 'arriba'));
      }),
      { numRuns: 300 },
    );
  });

  it('propiedad (transposición): derecha equivale a abajo con los ejes intercambiados, e izquierda a arriba', () => {
    const transponer = (cs: ControlEnfocable[]): ControlEnfocable[] => cs.map((c) => ({ id: c.id, rect: { x: c.rect.y, y: c.rect.x, ancho: c.rect.alto, alto: c.rect.ancho } }));
    fc.assert(
      fc.property(arbCaso, ([controles, i]) => {
        const id = (controles[i] as ControlEnfocable).id;
        expect(siguienteControl(id, transponer(controles), 'abajo')).toBe(siguienteControl(id, controles, 'derecha'));
        expect(siguienteControl(id, transponer(controles), 'arriba')).toBe(siguienteControl(id, controles, 'izquierda'));
        expect(siguienteControl(id, transponer(controles), 'derecha')).toBe(siguienteControl(id, controles, 'abajo'));
        expect(siguienteControl(id, transponer(controles), 'izquierda')).toBe(siguienteControl(id, controles, 'arriba'));
      }),
      { numRuns: 300 },
    );
  });

  it('propiedad (traslación y escala): mover toda la disposición o multiplicarla por 2 no cambia el destino', () => {
    fc.assert(
      fc.property(arbCaso, fc.integer({ min: -1000, max: 1000 }), fc.integer({ min: -1000, max: 1000 }), ([controles, i, direccion], tx, ty) => {
        const id = (controles[i] as ControlEnfocable).id;
        const base = siguienteControl(id, controles, direccion);
        const trasladados = controles.map((c) => ({ id: c.id, rect: { ...c.rect, x: c.rect.x + tx, y: c.rect.y + ty } }));
        const doble = controles.map((c) => ({ id: c.id, rect: { x: c.rect.x * 2, y: c.rect.y * 2, ancho: c.rect.ancho * 2, alto: c.rect.alto * 2 } }));
        expect(siguienteControl(id, trasladados, direccion)).toBe(base);
        expect(siguienteControl(id, doble, direccion)).toBe(base);
      }),
      { numRuns: 300 },
    );
  });
});

describe('siguienteControl: casos límite y datos inválidos', () => {
  it('sin controles no hay destino', () => {
    for (const direccion of DIRECCIONES) {
      expect(siguienteControl(undefined, [], direccion)).toBeUndefined();
      expect(siguienteControl('a', [], direccion)).toBeUndefined();
    }
  });

  it('con un solo control y ese control enfocado no hay destino; sin foco en la lista, el destino es ese control', () => {
    const unico = [ctl('a', 0, 0)];
    for (const direccion of DIRECCIONES) {
      expect(siguienteControl('a', unico, direccion)).toBeUndefined();
      expect(siguienteControl(undefined, unico, direccion)).toBe('a');
    }
  });

  it('sin un control actual (ninguno, o uno que no está en la lista) cualquier flecha lleva al primer control de la lista', () => {
    const lista = [ctl('b', 100, 100), ctl('a', 0, 0), ctl('c', 200, 0)];
    for (const direccion of DIRECCIONES) {
      expect(siguienteControl(undefined, lista, direccion)).toBe('b');
      expect(siguienteControl('no-existe', lista, direccion)).toBe('b');
      expect(siguienteControl('', lista, direccion)).toBe('b');
    }
  });

  it('en un empate de costes gana el primero de la lista', () => {
    // Desde el centro, los dos de la derecha están a la misma distancia, uno arriba y otro abajo.
    const centroDe = ctl('o', 0, 100);
    const arriba = ctl('arriba', 100, 50);
    const abajo = ctl('abajo', 100, 150);
    expect(siguienteControl('o', [centroDe, arriba, abajo], 'derecha')).toBe('arriba');
    expect(siguienteControl('o', [centroDe, abajo, arriba], 'derecha')).toBe('abajo');
  });

  it('un control justo en la misma fila gana a uno más cercano pero desalineado (el desvío lateral pesa cuatro veces)', () => {
    const origen = ctl('o', 0, 0);
    const cercaDesalineado = ctl('d', 60, 40); // axial 60, lateral 40: coste 3600 + 6400 = 10000
    const lejosAlineado = ctl('l', 90, 0); // axial 90, lateral 0: coste 8100
    expect(siguienteControl('o', [origen, cercaDesalineado, lejosAlineado], 'derecha')).toBe('l');
  });

  it('el desvío lateral pesa exactamente cuatro veces: con 25 px gana el desalineado (6100 < 6400) y con 27 px gana el alineado (6516 > 6400)', () => {
    const origen = ctl('o', 0, 0);
    const alineado = ctl('b', 80, 0); // axial 80, lateral 0: coste 6400
    expect(siguienteControl('o', [origen, ctl('a', 60, 25), alineado], 'derecha')).toBe('a'); // axial 60, lateral 25: 3600 + 4 × 625 = 6100
    expect(siguienteControl('o', [origen, ctl('a', 60, 27), alineado], 'derecha')).toBe('b'); // axial 60, lateral 27: 3600 + 4 × 729 = 6516
    // Lo mismo en vertical, con los ejes intercambiados.
    expect(siguienteControl('o', [origen, ctl('a', 25, 60), ctl('b', 0, 80)], 'abajo')).toBe('a');
    expect(siguienteControl('o', [origen, ctl('a', 27, 60), ctl('b', 0, 80)], 'abajo')).toBe('b');
  });

  it('dos controles con el mismo centro no son candidatos entre sí en ninguna dirección', () => {
    const a = ctl('a', 0, 0, 20, 20);
    const b = ctl('b', 5, 5, 10, 10); // mismo centro (10, 10)
    for (const direccion of DIRECCIONES) {
      expect(siguienteControl('a', [a, b], direccion)).toBeUndefined();
      expect(siguienteControl('b', [a, b], direccion)).toBeUndefined();
    }
  });

  it('los controles con un rectángulo inválido o invisible no son candidatos ni pueden ser el actual', () => {
    const origen = ctl('o', 0, 0);
    const malos: ControlEnfocable[] = [
      { id: 'nan', rect: { x: Number.NaN, y: 0, ancho: 10, alto: 10 } },
      { id: 'inf', rect: { x: 100, y: 0, ancho: Number.POSITIVE_INFINITY, alto: 10 } },
      { id: 'cero-ancho', rect: { x: 100, y: 0, ancho: 0, alto: 10 } },
      { id: 'cero-alto', rect: { x: 100, y: 0, ancho: 10, alto: 0 } },
      { id: 'negativo', rect: { x: 100, y: 0, ancho: -10, alto: 10 } },
      { id: 'texto', rect: { x: '100' as unknown as number, y: 0, ancho: 10, alto: 10 } },
      { id: 'sin-rect' } as unknown as ControlEnfocable,
      { id: 'rect-nulo', rect: null as unknown as ControlEnfocable['rect'] },
      null as unknown as ControlEnfocable,
      'texto' as unknown as ControlEnfocable,
      { id: 5 as unknown as string, rect: { x: 100, y: 0, ancho: 10, alto: 10 } },
      { id: '', rect: { x: 100, y: 0, ancho: 10, alto: 10 } },
      { id: 'desborde', rect: { x: Number.MAX_VALUE, y: 0, ancho: Number.MAX_VALUE, alto: 10 } },
    ];
    expect(siguienteControl('o', [origen, ...malos], 'derecha')).toBeUndefined();
    const bueno = ctl('bueno', 100, 0);
    expect(siguienteControl('o', [origen, ...malos, bueno], 'derecha')).toBe('bueno');
    // Un control inválido tampoco puede ser el actual: es como no tener actual, así que gana el primero válido.
    for (const malo of malos) {
      const id = (malo as { id?: unknown } | null)?.id;
      if (typeof id === 'string' && id !== '') expect(siguienteControl(id, [...malos, origen, bueno], 'derecha'), id).toBe('o');
    }
  });

  it('de un identificador repetido vale el primero: el segundo no es un candidato ni el actual', () => {
    // Si el segundo "a" (en x = 100) contara, sería el candidato más cercano y el resultado sería el propio "a".
    const lista = [ctl('a', 0, 0), ctl('b', 300, 0), ctl('a', 100, 0)];
    expect(siguienteControl('a', lista, 'derecha')).toBe('b');
    expect(siguienteControl('a', lista, 'izquierda')).toBeUndefined();
    // El actual es el primero "a": desde él, el segundo "a" no existe como control aparte.
    expect(siguienteControl('b', lista, 'izquierda')).toBe('a');
  });

  it('una dirección que no es una de las cuatro no tiene destino, aunque haya controles en las cuatro direcciones', () => {
    // El control "c" tiene vecinos arriba, abajo, a la izquierda y a la derecha: cualquier dirección por defecto encontraría un destino.
    const lista = [ctl('c', 100, 100), ctl('arriba', 100, 0), ctl('abajo', 100, 200), ctl('izq', 0, 100), ctl('der', 200, 100)];
    for (const direccion of DIRECCIONES) expect(siguienteControl('c', lista, direccion), direccion).toBeDefined();
    for (const mala of ['', 'ArrowRight', 'derechaa', 'DERECHA', 'up', undefined, null, 5, {}]) {
      expect(siguienteControl('c', lista, mala as unknown as Direccion), String(mala)).toBeUndefined();
      // También sin control actual: una dirección inválida no lleva al primer control.
      expect(siguienteControl(undefined, lista, mala as unknown as Direccion), `${String(mala)} sin actual`).toBeUndefined();
    }
  });

  it('una lista que no es un arreglo no tiene destino y no lanza errores', () => {
    for (const mala of [undefined, null, 'abc', 5, {}]) expect(siguienteControl('a', mala as unknown as ControlEnfocable[], 'derecha')).toBeUndefined();
  });

  it('con coordenadas enormes no se desborda ni se lanza un error', () => {
    const lista = [ctl('a', 0, 0), ctl('b', 1e150, 0), ctl('c', 1e200, 0)];
    expect(siguienteControl('a', lista, 'derecha')).toBe('b');
  });

  it('no modifica la lista (congelada en profundidad) y es determinista', () => {
    fc.assert(
      fc.property(arbCuadricula, fc.nat(35), fc.constantFrom(...DIRECCIONES), (g, semilla, direccion) => {
        const controles = congelar(g.controles.map((c) => ({ id: c.id, rect: { ...c.rect } })));
        const antes = JSON.stringify(controles);
        const id = (controles[semilla % controles.length] as ControlEnfocable).id;
        expect(siguienteControl(id, controles, direccion)).toBe(siguienteControl(id, controles, direccion));
        expect(JSON.stringify(controles)).toBe(antes);
      }),
      { numRuns: 100 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// moverFoco
// ------------------------------------------------------------------------------------------------

describe('moverFoco', () => {
  /** Adaptador simulado: guarda en qué orden se llamó a cada función y qué se enfocó. */
  function adaptadorSimulado(controles: readonly ControlEnfocable[], enfocado: string | undefined) {
    const llamadas: string[] = [];
    const enfocados: string[] = [];
    const adaptador: AdaptadorDeFoco = {
      controles: () => {
        llamadas.push('controles');
        return controles;
      },
      idEnfocado: () => {
        llamadas.push('idEnfocado');
        return enfocado;
      },
      enfocar: (id) => {
        llamadas.push(`enfocar:${id}`);
        enfocados.push(id);
      },
    };
    return { adaptador, llamadas, enfocados };
  }

  it('con un destino lo enfoca, una sola vez, y devuelve movido con ese destino', () => {
    const lista = [ctl('a', 0, 0), ctl('b', 100, 0)];
    const { adaptador, enfocados } = adaptadorSimulado(lista, 'a');
    expect(moverFoco(adaptador, 'derecha')).toEqual({ movido: true, destino: 'b' });
    expect(enfocados).toEqual(['b']);
  });

  it('sin destino NO enfoca nada y devuelve movido falso: la flecha no se intercepta', () => {
    const lista = [ctl('a', 0, 0), ctl('b', 100, 0)];
    for (const [direccion, actual] of [['derecha', 'b'], ['izquierda', 'a'], ['arriba', 'a'], ['abajo', 'b']] as const) {
      const { adaptador, enfocados, llamadas } = adaptadorSimulado(lista, actual);
      const r = moverFoco(adaptador, direccion);
      expect(r.movido, direccion).toBe(false);
      expect(r.destino).toBeUndefined();
      expect(enfocados, direccion).toEqual([]);
      expect(llamadas.some((l) => l.startsWith('enfocar')), direccion).toBe(false);
    }
  });

  it('sin controles enfocables no mueve nada', () => {
    const { adaptador, enfocados } = adaptadorSimulado([], undefined);
    for (const direccion of DIRECCIONES) expect(moverFoco(adaptador, direccion)).toEqual({ movido: false });
    expect(enfocados).toEqual([]);
  });

  it('sin un control enfocado en la lista, la flecha enfoca el primero', () => {
    const lista = [ctl('a', 0, 0), ctl('b', 100, 0)];
    const { adaptador, enfocados } = adaptadorSimulado(lista, undefined);
    expect(moverFoco(adaptador, 'abajo')).toEqual({ movido: true, destino: 'a' });
    expect(enfocados).toEqual(['a']);
  });

  it('lee los controles y el enfocado una vez cada uno, antes de enfocar', () => {
    const lista = [ctl('a', 0, 0), ctl('b', 100, 0)];
    const { adaptador, llamadas } = adaptadorSimulado(lista, 'a');
    moverFoco(adaptador, 'derecha');
    expect(llamadas.filter((l) => l === 'controles')).toHaveLength(1);
    expect(llamadas.filter((l) => l === 'idEnfocado')).toHaveLength(1);
    expect(llamadas[llamadas.length - 1]).toBe('enfocar:b');
  });

  it('propiedad: en una cuadrícula completa se mueve exactamente cuando hay una celda vecina, y enfoca esa celda', () => {
    fc.assert(
      fc.property(arbCuadricula, fc.nat(35), fc.constantFrom(...DIRECCIONES), (g, semilla, direccion) => {
        const origen = g.controles[semilla % g.controles.length] as ControlEnfocable;
        const [fila, columna] = origen.id.split('-').map(Number) as [number, number];
        const esperado = vecino(g, fila, columna, direccion);
        const { adaptador, enfocados } = adaptadorSimulado(g.controles, origen.id);
        const r = moverFoco(adaptador, direccion);
        expect(r.movido).toBe(esperado !== undefined);
        expect(r.destino).toBe(esperado);
        expect(enfocados).toEqual(esperado === undefined ? [] : [esperado]);
      }),
      { numRuns: 200 },
    );
  });

  it('el resultado sin movimiento está congelado y el de movimiento también', () => {
    const lista = [ctl('a', 0, 0), ctl('b', 100, 0)];
    expect(Object.isFrozen(moverFoco(adaptadorSimulado(lista, 'b').adaptador, 'derecha'))).toBe(true);
    expect(Object.isFrozen(moverFoco(adaptadorSimulado(lista, 'a').adaptador, 'derecha'))).toBe(true);
  });

  it('un error del adaptador al enfocar no se oculta', () => {
    const adaptador: AdaptadorDeFoco = {
      controles: () => [ctl('a', 0, 0), ctl('b', 100, 0)],
      idEnfocado: () => 'a',
      enfocar: () => {
        throw new Error('no se pudo enfocar');
      },
    };
    expect(() => moverFoco(adaptador, 'derecha')).toThrow('no se pudo enfocar');
  });
});

// ------------------------------------------------------------------------------------------------
// Pureza
// ------------------------------------------------------------------------------------------------

describe('foco.ts es lógica pura, sin DOM', () => {
  const codigo = sinComentarios(readFileSync(new URL('./foco.ts', import.meta.url), 'utf8'));

  it('no usa el DOM, eventos, temporizadores, reloj, azar, red ni almacenamiento', () => {
    for (const prohibido of [
      'document',
      'window',
      'querySelector',
      'getBoundingClientRect',
      'addEventListener',
      'activeElement',
      '.focus(',
      'preventDefault',
      'setTimeout',
      'setInterval',
      'requestAnimationFrame',
      'Date',
      'performance',
      'Math.random',
      'fetch',
      'localStorage',
      'sessionStorage',
      'console',
    ]) {
      expect(codigo, prohibido).not.toContain(prohibido);
    }
  });

  it('no importa nada', () => {
    expect(codigo).not.toMatch(/\bimport\b/);
  });
});
