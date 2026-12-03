import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { tituloVisible } from './tituloDePagina.ts';

// Tarea 7.4, bloque 5: título que se muestra de una página (G9). El texto "No disponible" se escribe aquí a mano: es el literal del Requisito 9.3.
const NO_DISPONIBLE = 'No disponible';

describe('tituloVisible: un título con contenido se muestra tal como llegó', () => {
  it.each(['Alertas y emergencias', 'Portada', 'Precios agrícolas', 'Mapa de riesgos climáticos', 'A', '0', 'ñandú ☃ 😀'])('%j', (titulo) => {
    expect(tituloVisible(titulo)).toBe(titulo);
  });

  it('no recorta los espacios de los extremos ni cambia el texto', () => {
    expect(tituloVisible('  Alertas  ')).toBe('  Alertas  ');
    expect(tituloVisible('Alertas\n')).toBe('Alertas\n');
  });

  it('un título largo no se trunca (el límite de 40 caracteres es del esquema, no del cliente)', () => {
    const largo = 'x'.repeat(500);
    expect(tituloVisible(largo)).toBe(largo);
  });

  it('un texto con marcas de HTML es un texto más: no se altera ni se escapa aquí (Preact lo escapa al pintarlo)', () => {
    const hostil = '<img src=x onerror=alert(1)> & "comillas" \'simples\'';
    expect(tituloVisible(hostil)).toBe(hostil);
  });
});

describe('tituloVisible: un título ausente, vacío o inválido se muestra como "No disponible"', () => {
  it.each([
    ['cadena vacía', ''],
    ['un espacio', ' '],
    ['solo espacios', '     '],
    ['tabulador y salto de línea', '\t\n\r'],
    ['espacio de no separación y separadores Unicode', '\u00a0\u2003\u2028\u2029\ufeff'],
    ['undefined', undefined],
    ['null', null],
    ['un número', 101],
    ['cero', 0],
    ['NaN', Number.NaN],
    ['true', true],
    ['false', false],
    ['un objeto', { titulo: 'Alertas' }],
    ['un arreglo con un texto', ['Alertas']],
    ['un String envuelto', new String('Alertas')],
    ['una función', () => 'Alertas'],
    ['un símbolo', Symbol('t')],
    ['un bigint', 10n],
  ])('%s', (_nombre, valor) => {
    expect(tituloVisible(valor)).toBe(NO_DISPONIBLE);
  });
});

describe('tituloVisible: propiedades', () => {
  // Oráculo independiente: la expresión regular `\S` (un carácter que no es espacio), no `trim()`.
  it('un texto con al menos un carácter que no es un espacio se devuelve sin cambios', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (texto) => {
        fc.pre(/\S/.test(texto));
        expect(tituloVisible(texto)).toBe(texto);
      }),
    );
  });

  it('un texto sin ningún carácter que no sea un espacio da "No disponible"', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(' ', '\t', '\n', '\r', '\u00a0', '\u2003', '\u3000', '\ufeff'), { maxLength: 20 }), (partes) => {
        expect(tituloVisible(partes.join(''))).toBe(NO_DISPONIBLE);
      }),
    );
  });

  it('todo lo que no es un texto da "No disponible", sin lanzar errores', () => {
    fc.assert(
      fc.property(fc.anything(), (valor) => {
        fc.pre(typeof valor !== 'string');
        expect(tituloVisible(valor)).toBe(NO_DISPONIBLE);
      }),
    );
  });

  it('el resultado siempre es un texto con contenido y es el mismo en dos llamadas', () => {
    fc.assert(
      fc.property(fc.anything(), (valor) => {
        const resultado = tituloVisible(valor);
        expect(typeof resultado).toBe('string');
        expect(/\S/.test(resultado)).toBe(true);
        expect(tituloVisible(valor)).toBe(resultado);
      }),
    );
  });
});
