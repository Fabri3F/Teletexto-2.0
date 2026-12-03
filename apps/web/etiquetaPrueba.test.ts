import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { esDatoDePrueba, esDatoDePruebaDe, etiquetaDePrueba, etiquetaDePruebaDe } from './etiquetaPrueba.ts';
import { ETIQUETA_DE_PRUEBA } from './textos.ts';

// Tarea 7.4, bloque 2. Requisitos 10.1, 10.3, 10.4 y 10.6. Pruebas de `etiquetaPrueba.ts`.
//
// Pruebas de apoyo del bloque 2. La Propiedad 5 completa (la etiqueta como primera línea visible del render, desde la red y desde la caché) es de la tarea 7.8 y
// necesita los componentes del bloque 5.
//
// ORÁCULO INDEPENDIENTE. Lo esperado se fija al generar cada caso, no se calcula con la función probada: el generador de "oculta" produce solo el booleano `false`, y el de
// "muestra" produce `true` o cualquier otro valor que no sea `false`.

/** El literal que exige el Requisito 10.1, escrito a mano. */
const LITERAL = 'DATOS DE PRUEBA - NO OFICIAL';
const RUTA_DATOS = new URL('../../data/prueba/', import.meta.url);

const congelar = <T>(valor: T): T => {
  if (typeof valor === 'object' && valor !== null && !Object.isFrozen(valor)) {
    Object.freeze(valor);
    for (const hijo of Object.values(valor)) congelar(hijo);
  }
  return valor;
};
const sinComentarios = (fuente: string): string => fuente.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '');

/** Valores que NO son el booleano `false`: todos deben dar etiqueta. */
const arbNoFalse: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(true),
  fc.constantFrom<unknown>(undefined, null, 0, 1, -1, Number.NaN, '', 'false', 'true', 'FALSE', ' false', 'no', [], [false], {}, { valueOf: () => false }, new Boolean(false), 0n, Symbol('x'), () => false),
  fc.anything().filter((v) => v !== false),
);

describe('esDatoDePrueba: solo el booleano false oculta la etiqueta (Requisitos 10.3 y 10.6)', () => {
  it('true muestra la etiqueta y false la oculta', () => {
    expect(esDatoDePrueba(true)).toBe(true);
    expect(esDatoDePrueba(false)).toBe(false);
  });

  it.each<[string, unknown]>([
    ['undefined (ausente)', undefined],
    ['null', null],
    ['el número 0', 0],
    ['el número 1', 1],
    ['NaN', Number.NaN],
    ['texto vacío', ''],
    ['el texto "false"', 'false'],
    ['el texto "true"', 'true'],
    ['el texto "FALSE"', 'FALSE'],
    ['un arreglo vacío', []],
    ['un objeto vacío', {}],
    ['un Boolean envuelto con false', new Boolean(false)],
    ['un objeto cuyo valueOf da false', { valueOf: () => false }],
    ['un bigint 0n', 0n],
    ['un símbolo', Symbol('x')],
    ['una función', () => false],
  ])('un valor inválido (%s) se trata como dato de prueba y muestra la etiqueta (Requisito 10.3)', (_etiqueta, valor) => {
    expect(esDatoDePrueba(valor)).toBe(true);
    expect(etiquetaDePrueba(valor)).toBe(LITERAL);
  });

  it('propiedad: cualquier valor que no sea el booleano false muestra la etiqueta, y nunca lanza errores', () => {
    fc.assert(
      fc.property(arbNoFalse, (valor) => {
        expect(esDatoDePrueba(valor)).toBe(true);
        expect(etiquetaDePrueba(valor)).toBe(LITERAL);
      }),
      { numRuns: 300 },
    );
  });

  it('propiedad: el booleano false oculta la etiqueta siempre', () => {
    fc.assert(
      fc.property(fc.constant(false), (valor) => {
        expect(esDatoDePrueba(valor)).toBe(false);
        expect(etiquetaDePrueba(valor)).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });
});

describe('etiquetaDePrueba: el texto es el de textos.ts (Requisito 10.1)', () => {
  it('devuelve exactamente "DATOS DE PRUEBA - NO OFICIAL", que es ETIQUETA_DE_PRUEBA', () => {
    expect(etiquetaDePrueba(true)).toBe(LITERAL);
    expect(etiquetaDePrueba(true)).toBe(ETIQUETA_DE_PRUEBA);
    expect(etiquetaDePrueba(undefined)).toBe(ETIQUETA_DE_PRUEBA);
    expect(etiquetaDePrueba(false)).toBeUndefined();
  });

  it('no repite el literal: el módulo lo importa de textos.ts', () => {
    const fuente = readFileSync(new URL('./etiquetaPrueba.ts', import.meta.url), 'utf8');
    const codigo = sinComentarios(fuente);
    expect(codigo).toMatch(/import \{ ETIQUETA_DE_PRUEBA \} from '\.\/textos\.ts';/);
    expect(codigo).not.toContain('DATOS DE PRUEBA');
    expect(codigo).not.toContain('NO OFICIAL');
  });
});

describe('esDatoDePruebaDe y etiquetaDePruebaDe: leen el registro o la página completos', () => {
  const arbExtras = fc.dictionary(fc.stringMatching(/^[a-z][a-zA-Z0-9]{0,7}$/), fc.jsonValue(), { maxKeys: 5 }).map((e) => {
    const copia: Record<string, unknown> = { ...e };
    delete copia['esDatoDePrueba'];
    return copia;
  });

  it('propiedad: con la propiedad propia en false se oculta; con true o cualquier otro valor se muestra; con otros campos cualquiera', () => {
    fc.assert(
      fc.property(arbExtras, arbNoFalse, (extras, noFalse) => {
        const oculto = { ...extras, esDatoDePrueba: false };
        expect(esDatoDePruebaDe(oculto)).toBe(false);
        expect(etiquetaDePruebaDe(oculto)).toBeUndefined();
        const visible = { ...extras, esDatoDePrueba: noFalse };
        expect(esDatoDePruebaDe(visible)).toBe(true);
        expect(etiquetaDePruebaDe(visible)).toBe(LITERAL);
        // Sin la propiedad: ausente, así que es de prueba.
        expect(esDatoDePruebaDe(extras)).toBe(true);
        expect(etiquetaDePruebaDe(extras)).toBe(LITERAL);
      }),
      { numRuns: 300 },
    );
  });

  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['un número', 5],
    ['un texto', 'esDatoDePrueba'],
    ['true', true],
    ['false', false],
    ['un arreglo vacío', []],
    ['una función', () => undefined],
  ])('si lo recibido no es un registro (%s), es de prueba y no lanza errores', (_etiqueta, valor) => {
    expect(esDatoDePruebaDe(valor)).toBe(true);
    expect(etiquetaDePruebaDe(valor)).toBe(LITERAL);
  });

  it('una propiedad heredada no cuenta: un prototipo con esDatoDePrueba en false no oculta la etiqueta', () => {
    const heredado = Object.create({ esDatoDePrueba: false }) as unknown;
    expect(esDatoDePruebaDe(heredado)).toBe(true);
    expect(etiquetaDePruebaDe(heredado)).toBe(LITERAL);
    // Una propia en false sí oculta, aunque el prototipo diga otra cosa.
    const propio = Object.create({ esDatoDePrueba: true }) as Record<string, unknown>;
    propio['esDatoDePrueba'] = false;
    expect(esDatoDePruebaDe(propio)).toBe(false);
  });

  it('el objeto con la propiedad propia presente pero en undefined es de prueba', () => {
    expect(esDatoDePruebaDe({ esDatoDePrueba: undefined })).toBe(true);
    expect(esDatoDePruebaDe({ esDatoDePrueba: null })).toBe(true);
  });
});

describe('Misma decisión desde la red y desde la Caché_Local (Requisito 10.4)', () => {
  it('propiedad: el registro tal como llega de la red y tras guardarlo y leerlo de la caché (JSON) dan la misma decisión y el mismo texto', () => {
    const arbRegistro = fc.record({
      id: fc.string({ maxLength: 12 }),
      esDatoDePrueba: fc.oneof(fc.boolean(), fc.constantFrom<unknown>(null, 0, 'false', 'true', 1, {}, [])),
      otro: fc.jsonValue(),
    });
    fc.assert(
      fc.property(arbRegistro, fc.boolean(), (registro, quitarCampo) => {
        const deRed: Record<string, unknown> = { ...registro };
        if (quitarCampo) delete deRed['esDatoDePrueba'];
        const deCache = JSON.parse(JSON.stringify(deRed)) as unknown;
        expect(esDatoDePruebaDe(deCache)).toBe(esDatoDePruebaDe(deRed));
        expect(etiquetaDePruebaDe(deCache)).toBe(etiquetaDePruebaDe(deRed));
        // Y la decisión coincide con lo que se fijó al generar.
        const debeMostrar = quitarCampo || registro.esDatoDePrueba !== false;
        expect(etiquetaDePruebaDe(deRed)).toBe(debeMostrar ? LITERAL : undefined);
      }),
      { numRuns: 300 },
    );
  });

  it('con los datos de prueba reales del proyecto: todas las páginas y registros llevan la etiqueta; con el atributo en false, ninguna', () => {
    for (const nombre of ['100.json', '101.json', '200.json', '400.json', 'alertas.json']) {
      const contenido = JSON.parse(readFileSync(new URL(nombre, RUTA_DATOS), 'utf8')) as { esDatoDePrueba: unknown; registros?: Array<{ esDatoDePrueba: unknown }>; alertas?: Array<{ esDatoDePrueba: unknown }> };
      const deCache = JSON.parse(JSON.stringify(contenido)) as typeof contenido;
      for (const version of [contenido, deCache]) {
        expect(etiquetaDePruebaDe(version), nombre).toBe(LITERAL);
        for (const r of [...(version.registros ?? []), ...(version.alertas ?? [])]) expect(etiquetaDePruebaDe(r), `${nombre}: registro`).toBe(LITERAL);
      }
      // Si esos mismos datos fueran oficiales (atributo en false), la etiqueta desaparece de cada uno.
      const oficial = JSON.parse(JSON.stringify(contenido)) as typeof contenido;
      oficial.esDatoDePrueba = false;
      for (const r of [...(oficial.registros ?? []), ...(oficial.alertas ?? [])]) r.esDatoDePrueba = false;
      expect(etiquetaDePruebaDe(oficial), nombre).toBeUndefined();
      for (const r of [...(oficial.registros ?? []), ...(oficial.alertas ?? [])]) expect(etiquetaDePruebaDe(r), `${nombre}: registro oficial`).toBeUndefined();
    }
  });

  it('en una misma lista, cada registro se decide por separado (Requisito 10.6)', () => {
    const lista = [{ esDatoDePrueba: true }, { esDatoDePrueba: false }, {}, { esDatoDePrueba: 'false' }, { esDatoDePrueba: false }];
    expect(lista.map((r) => etiquetaDePruebaDe(r))).toEqual([LITERAL, undefined, LITERAL, LITERAL, undefined]);
  });
});

describe('Inmutabilidad y pureza', () => {
  it('no modifica lo que recibe (objetos congelados en profundidad) y es determinista', () => {
    fc.assert(
      fc.property(fc.jsonValue(), fc.boolean(), (extra, flag) => {
        const registro = congelar({ esDatoDePrueba: flag, extra });
        const antes = JSON.stringify(registro);
        const a = etiquetaDePruebaDe(registro);
        const b = etiquetaDePruebaDe(registro);
        expect(a).toBe(b);
        expect(a).toBe(flag ? LITERAL : undefined);
        expect(JSON.stringify(registro)).toBe(antes);
      }),
      { numRuns: 100 },
    );
  });

  it('el módulo no usa red, almacenamiento, reloj, azar ni el DOM', () => {
    const codigo = sinComentarios(readFileSync(new URL('./etiquetaPrueba.ts', import.meta.url), 'utf8'));
    for (const prohibido of ['window', 'document', 'navigator', 'fetch', 'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'Date', 'performance', 'setTimeout', 'Math.random', 'console']) {
      expect(codigo, prohibido).not.toContain(prohibido);
    }
    expect([...codigo.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1])).toEqual(['./textos.ts']);
  });
});
