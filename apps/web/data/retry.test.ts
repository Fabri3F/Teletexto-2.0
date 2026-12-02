import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { backoffSchedule, MAX_REINTENTOS } from './retry.ts';

// Tarea 7.1. Requisito 14.7. La propiedad sobre secuencias de fallos (Propiedad 10) es de la tarea 7.2.

describe('backoffSchedule (Requisito 14.7)', () => {
  it('con 3 reintentos espera exactamente 1000, 2000 y 4000 ms', () => {
    expect(backoffSchedule(3)).toEqual([1000, 2000, 4000]);
  });

  it('el máximo de reintentos es 3, o sea 4 intentos en total con el inicial', () => {
    expect(MAX_REINTENTOS).toBe(3);
    expect(backoffSchedule(MAX_REINTENTOS)).toHaveLength(3);
    expect(1 + backoffSchedule(MAX_REINTENTOS).length).toBe(4);
  });

  it.each([
    [0, []],
    [1, [1000]],
    [2, [1000, 2000]],
    [3, [1000, 2000, 4000]],
  ])('con %i reintentos devuelve las primeras esperas: %j', (reintentos, esperado) => {
    expect(backoffSchedule(reintentos)).toEqual(esperado);
  });

  it('cada espera es el doble de la anterior', () => {
    const esperas = backoffSchedule(3);
    for (let i = 1; i < esperas.length; i++) expect(esperas[i]).toBe((esperas[i - 1] as number) * 2);
  });

  it.each([[4], [10], [1_000_000], [Number.MAX_SAFE_INTEGER]])('con %i reintentos no pasa de las 3 esperas del Requisito 14.7', (reintentos) => {
    expect(backoffSchedule(reintentos)).toEqual([1000, 2000, 4000]);
  });

  it.each([
    ['negativo', -1],
    ['decimal', 1.5],
    ['NaN', Number.NaN],
    ['infinito', Number.POSITIVE_INFINITY],
    ['menos infinito', Number.NEGATIVE_INFINITY],
    ['fuera de los enteros seguros', 2 ** 53],
    ['texto', '3'],
    ['null', null],
    ['undefined', undefined],
    ['booleano', true],
    ['objeto', {}],
  ])('con un valor inválido (%s) no hay reintentos y no lanza', (_etiqueta, valor) => {
    expect(backoffSchedule(valor as number)).toEqual([]);
  });

  it('devuelve una lista nueva en cada llamada: modificar una no afecta a la siguiente', () => {
    const primera = backoffSchedule(3);
    primera.push(99);
    primera[0] = 5;
    expect(backoffSchedule(3)).toEqual([1000, 2000, 4000]);
    expect(backoffSchedule(3)).not.toBe(backoffSchedule(3));
  });

  it('es determinista', () => {
    expect(backoffSchedule(3)).toEqual(backoffSchedule(3));
  });
});

describe('Lógica pura, sin reloj ni esperas', () => {
  const fuente = readFileSync(new URL('./retry.ts', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/.*$/gm, '');
  it('no usa red, almacenamiento, reloj, temporizadores ni azar', () => {
    for (const prohibido of ['window', 'document', 'navigator', 'fetch', 'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'Date', 'performance', 'setTimeout', 'setInterval', 'Promise', 'Math.random']) {
      expect(fuente, prohibido).not.toContain(prohibido);
    }
  });
  it('no importa nada', () => {
    expect(fuente).not.toMatch(/\bimport\b/);
  });
});
