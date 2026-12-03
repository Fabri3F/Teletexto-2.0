import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { EtiquetaDePrueba } from './EtiquetaDePrueba.tsx';
import { aNodos, buscarUno, clasesDe, conEtiqueta, elementos, problemasDelArbol, textoDe } from './vnodes.ts';

// Tarea 7.4, bloque 5: Etiqueta_de_Prueba (Requisitos 10.1, 10.3, 10.4 y 10.6). El texto exacto se escribe aquí a mano (Requisito 10.1).
const ETIQUETA = 'DATOS DE PRUEBA - NO OFICIAL';

const dibujar = (registro: unknown) => aNodos(<EtiquetaDePrueba registro={registro} />);

describe('EtiquetaDePrueba: cuando el registro es un dato de prueba', () => {
  it.each([
    ['esDatoDePrueba: true', { esDatoDePrueba: true }],
    ['una página completa con esDatoDePrueba: true', { numero: 101, titulo: 'Alertas', esDatoDePrueba: true, metadatos: {} }],
  ])('muestra un único párrafo con el texto exacto: %s', (_nombre, registro) => {
    const arbol = dibujar(registro);
    const p = buscarUno(arbol, conEtiqueta('p'));
    expect(elementos(arbol)).toHaveLength(1);
    expect(textoDe(arbol)).toBe(ETIQUETA);
    expect(clasesDe(p)).toEqual(['etiqueta-prueba']);
    expect(Object.keys(p.props)).toEqual(['class']);
    expect(p.hijos).toEqual([{ tipo: 'texto', texto: ETIQUETA }]);
  });

  it('el texto usa un guion simple, mayúsculas y un solo espacio entre palabras', () => {
    expect(textoDe(dibujar({ esDatoDePrueba: true }))).toBe('DATOS DE PRUEBA - NO OFICIAL');
    expect(textoDe(dibujar({ esDatoDePrueba: true }))).toMatch(/^DATOS DE PRUEBA - NO OFICIAL$/);
  });
});

describe('EtiquetaDePrueba: un valor ausente o inválido cuenta como dato de prueba (Requisito 10.3)', () => {
  const herencia = Object.create({ esDatoDePrueba: false }) as unknown;
  it.each([
    ['sin propiedad', {}],
    ['undefined', undefined],
    ['null', null],
    ['un texto', 'false'],
    ['un número', 0],
    ['un arreglo', [false]],
    ['esDatoDePrueba: "false"', { esDatoDePrueba: 'false' }],
    ['esDatoDePrueba: 0', { esDatoDePrueba: 0 }],
    ['esDatoDePrueba: null', { esDatoDePrueba: null }],
    ['esDatoDePrueba: undefined', { esDatoDePrueba: undefined }],
    ['esDatoDePrueba: new Boolean(false)', { esDatoDePrueba: new Boolean(false) }],
    ['esDatoDePrueba: []', { esDatoDePrueba: [] }],
    ['esDatoDePrueba heredada (false)', herencia],
  ])('%s: la etiqueta se muestra', (_nombre, registro) => {
    expect(textoDe(dibujar(registro))).toBe(ETIQUETA);
  });
});

describe('EtiquetaDePrueba: un dato oficial no lleva etiqueta (Requisito 10.6)', () => {
  it('con el booleano false no pinta nada', () => {
    expect(EtiquetaDePrueba({ registro: { esDatoDePrueba: false } })).toBeNull();
    expect(dibujar({ esDatoDePrueba: false })).toEqual([]);
    expect(dibujar({ numero: 101, esDatoDePrueba: false, titulo: 'Alertas' })).toEqual([]);
  });
});

describe('EtiquetaDePrueba: propiedades', () => {
  // Oráculo independiente del módulo etiquetaPrueba.ts: se mira la propiedad propia con su descriptor.
  const esOficial = (registro: unknown): boolean =>
    typeof registro === 'object' && registro !== null && Object.getOwnPropertyDescriptor(registro, 'esDatoDePrueba')?.value === false;

  const arbRegistro = fc.oneof(
    fc.anything(),
    fc.record({ esDatoDePrueba: fc.anything() }),
    fc.record({ numero: fc.integer({ min: 100, max: 999 }), titulo: fc.string(), esDatoDePrueba: fc.boolean() }),
    fc.constant({ esDatoDePrueba: false }),
    fc.constant({ esDatoDePrueba: true }),
  );

  it('la etiqueta aparece si y solo si el registro no tiene esDatoDePrueba === false como propiedad propia', () => {
    fc.assert(
      fc.property(arbRegistro, (registro) => {
        const arbol = dibujar(registro);
        if (esOficial(registro)) expect(arbol).toEqual([]);
        else expect(textoDe(arbol)).toBe(ETIQUETA);
      }),
    );
  });

  it('el resultado nunca depende de otras propiedades del registro (por ejemplo, de dónde salió)', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.constantFrom('red', 'cache', 'otro'), fc.integer(), (esDatoDePrueba, origen, otro) => {
        expect(textoDe(dibujar({ esDatoDePrueba, origen, otro }))).toBe(esDatoDePrueba ? ETIQUETA : '');
        expect(dibujar({ esDatoDePrueba, origen, otro })).toEqual(dibujar({ esDatoDePrueba }));
      }),
    );
  });

  it('no produce nada prohibido (estilos en línea, HTML crudo, manejadores de teclado)', () => {
    fc.assert(
      fc.property(arbRegistro, (registro) => {
        expect(problemasDelArbol(dibujar(registro))).toEqual([]);
      }),
    );
  });
});
