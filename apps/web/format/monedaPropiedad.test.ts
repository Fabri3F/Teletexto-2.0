import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatSoles } from './money.ts';

// Tarea 4.4. Property 16 (design.md): formato de moneda. Requisito 3.2.
//
// Para todo precio entero en céntimos no negativo, `formatSoles` produce una cadena que cumple `^S/ \d+\.\d{2}$`, y al interpretar
// el número otra vez se recupera el valor original.
//
// Oráculo de precisión: todo se calcula con `BigInt`, nunca con coma flotante. Con `Number`, un precio cercano a
// `Number.MAX_SAFE_INTEGER` ya no se puede multiplicar ni dividir entre 100 sin perder dígitos, así que una implementación con
// `(c / 100).toFixed(2)` parecería correcta con precios pequeños y fallaría con los grandes.
//
// Fuera del alcance de esta propiedad (la cubren las pruebas de ejemplos de money.test.ts y la Property 17 de la tarea 13.2): lo que se
// muestra cuando no hay un precio válido, es decir "Sin dato" para null, negativos, decimales y valores que no son enteros seguros.

/** Texto esperado, calculado con enteros grandes: `S/ <soles>.<céntimos con dos dígitos>`. */
function esperado(centimos: number): string {
  const c = BigInt(centimos);
  return `S/ ${c / 100n}.${String(c % 100n).padStart(2, '0')}`;
}

/** Potencias de 10 desde 10 hasta 10^15: en cada una cambia el número de dígitos de la parte entera. */
const POTENCIAS_DE_DIEZ = Array.from({ length: 15 }, (_, i) => 10 ** (i + 1));

/** Céntimos enteros no negativos: todo el rango seguro, pocos céntimos, los bordes de cada cantidad de dígitos y los múltiplos de 100. */
const arbCentimos: fc.Arbitrary<number> = fc.oneof(
  { weight: 4, arbitrary: fc.maxSafeNat() },
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 100_000 }) },
  { weight: 2, arbitrary: fc.constantFrom(...POTENCIAS_DE_DIEZ).chain((p) => fc.constantFrom(p - 1, p, p + 1)) },
  { weight: 1, arbitrary: fc.maxSafeNat().map((n) => n - (n % 100)) }, // sin céntimos: "S/ N.00"
  { weight: 1, arbitrary: fc.constantFrom(0, 1, 5, 9, 10, 99, 100, 101, 250, Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER) },
);

describe('Property 16: formato de moneda (formatSoles)', () => {
  // Feature: teletexto-2-0
  // Property 16: Formato de moneda
  // Validates: Requirements 3.2
  it('Feature: teletexto-2-0, Property 16: Formato de moneda. Validates: Requirements 3.2', () => {
    fc.assert(
      fc.property(arbCentimos, (centimos) => {
        const texto = formatSoles(centimos);

        // 1. La forma: prefijo "S/ ", enteros, punto y exactamente dos decimales.
        expect(texto, `${centimos}`).toMatch(/^S\/ \d+\.\d{2}$/);

        // 2. El valor: coincide con el cálculo exacto en BigInt (sin separador de miles, sin redondeo y sin coma flotante).
        expect(texto, `${centimos}`).toBe(esperado(centimos));

        // 3. Ida y vuelta: al interpretar el texto otra vez, en BigInt, se recupera el valor original.
        const partes = /^S\/ (\d+)\.(\d{2})$/.exec(texto);
        if (partes === null) throw new Error(`Formato inesperado: ${texto}`);
        const soles = partes[1] as string;
        const decimales = partes[2] as string;
        expect(BigInt(soles) * 100n + BigInt(decimales), `${centimos}`).toBe(BigInt(centimos));

        // 4. La parte entera no lleva ceros a la izquierda (salvo el propio "0") y los decimales son los dos últimos dígitos.
        expect(soles, `${centimos}`).toMatch(/^(?:0|[1-9]\d*)$/);
        expect(decimales, `${centimos}`).toBe(String(centimos % 100).padStart(2, '0'));
      }),
      { numRuns: 100 },
    );
  });
});
