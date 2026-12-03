import type { DatasetAlertas, Manifiesto, Page } from '@teletexto/modelo';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CONTENIDO_REAL, GEO_REAL, T0, sha256 } from './ayudas-de-prueba.ts';
import { generarSalida } from './generarSalida.ts';
import { arbDataset, arbDatasetConAlertas } from './generadores.ts';
import { validarManifiesto } from './manifiesto.ts';
import { parseAlertas } from './parser.ts';
import { printAlertas } from './printer.ts';
import type { ContentSet } from './tipos.ts';

// Feature: teletexto-2-0, Property 30 (generación en la ingesta): Consistencia entre las Páginas 101 y 400
// Validates: Requirements 2.8, 4.13, 9.6, 9.7
//
// Para cualquier conjunto de alertas válido y cualesquiera metadatos y marcas que traigan los archivos de las páginas 101 y 400, la
// ingesta genera las dos páginas con los metadatos del MISMO conjunto, sin bajar nunca `esDatoDePrueba`, y el manifiesto describe
// exactamente los bytes generados. No depende de que los archivos de entrada coincidan entre sí.

const pagina = (contenido: ContentSet, numero: number): Page => {
  const p = contenido.paginas.find((x) => x.numero === numero);
  if (p === undefined) throw new Error(`No existe la página ${numero}`);
  return p;
};
const arbMetadatos = arbDataset.map((d) => d.metadatos);
const arbAhora = fc.integer({ min: T0, max: T0 + 400 * 24 * 3600 * 1000 });

describe('generarSalida: propiedades', () => {
  it('las páginas 101 y 400 salen siempre de los metadatos del conjunto, y esDatoDePrueba nunca baja', () => {
    fc.assert(
      fc.property(arbDatasetConAlertas, arbMetadatos, arbMetadatos, fc.boolean(), fc.boolean(), arbAhora, (dataset, meta101, meta400, esPrueba101, esPrueba400, ahora) => {
        const contenido = structuredClone(CONTENIDO_REAL);
        pagina(contenido, 101).metadatos = meta101;
        pagina(contenido, 101).esDatoDePrueba = esPrueba101;
        pagina(contenido, 400).metadatos = meta400;
        pagina(contenido, 400).esDatoDePrueba = esPrueba400;
        contenido.alertas = structuredClone(dataset);
        const entrada = structuredClone(contenido);

        const r = generarSalida({ contenido, geo: GEO_REAL, ahora });
        expect(r.ok, JSON.stringify(r.ok ? '' : r.error)).toBe(true);
        if (!r.ok) return;
        expect(contenido).toEqual(entrada); // pura: no modifica la entrada

        const archivo = (ruta: string): string => r.valor.archivos.find((a) => a.ruta === ruta)?.bytes.toString('utf8') ?? '';
        const p101 = JSON.parse(archivo('p/101.json')) as Page;
        const p400 = JSON.parse(archivo('p/400.json')) as Page;
        // Los metadatos de las dos páginas son los del conjunto y, por tanto, idénticos entre sí.
        expect(p101.metadatos).toEqual(dataset.metadatos);
        expect(p400.metadatos).toEqual(dataset.metadatos);
        expect(p101.metadatos).toEqual(p400.metadatos);
        // Una página de prueba, un conjunto de prueba o una alerta de prueba nunca producen una página oficial.
        const hayPrueba = dataset.esDatoDePrueba || dataset.alertas.some((a) => a.esDatoDePrueba);
        expect(p101.esDatoDePrueba).toBe(esPrueba101 || hayPrueba);
        expect(p400.esDatoDePrueba).toBe(esPrueba400 || hayPrueba);
        if (esPrueba101) expect(p101.esDatoDePrueba).toBe(true);
        if (esPrueba400) expect(p400.esDatoDePrueba).toBe(true);
        // Sin copia de las alertas en las páginas.
        for (const p of [p101, p400]) {
          expect(Object.keys(p)).not.toContain('registros');
          expect(Object.keys(p)).not.toContain('alertas');
        }
      }),
      { numRuns: 100 },
    );
  });

  it('el archivo de alertas es el conjunto, una sola vez, y el manifiesto describe cada archivo generado', () => {
    fc.assert(
      fc.property(arbDatasetConAlertas, arbAhora, (dataset: DatasetAlertas, ahora) => {
        const contenido = structuredClone(CONTENIDO_REAL);
        contenido.alertas = structuredClone(dataset);
        const r = generarSalida({ contenido, geo: GEO_REAL, ahora });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const texto = r.valor.archivos.find((a) => a.ruta === 'd/alertas.json')?.bytes.toString('utf8') ?? '';
        const leido = parseAlertas(texto, 'alertas.json');
        expect(leido.ok).toBe(true);
        if (leido.ok) expect(printAlertas(leido.valor)).toBe(texto); // ida y vuelta: no se perdió ni se inventó nada
        expect(texto).toBe(printAlertas(dataset));

        const manifiesto = JSON.parse(r.valor.archivos.find((a) => a.ruta === 'manifest.json')?.bytes.toString('utf8') ?? '') as Manifiesto;
        expect(validarManifiesto(manifiesto).ok).toBe(true);
        expect(manifiesto).toEqual(r.valor.manifiesto);
        for (const entrada of [...manifiesto.paginas, ...manifiesto.recursos]) {
          const bytes = r.valor.archivos.find((a) => a.ruta === entrada.ruta.slice(1))?.bytes;
          expect(bytes).toBeDefined();
          expect(entrada.bytes).toBe(bytes?.length);
          expect(entrada.hash).toBe(sha256(bytes ?? ''));
        }
        expect(manifiesto.paginas.map((p) => p.umbralHoras)).toEqual([24, 6, 24, 6]);
        expect(manifiesto.generadoEn).toBe(`${new Date(ahora).toISOString().slice(0, 19)}Z`);
      }),
      { numRuns: 100 },
    );
  });

  it('la geometría sale idéntica byte a byte sea cual sea el contenido, y nunca entra en una página', () => {
    fc.assert(
      fc.property(arbDatasetConAlertas, (dataset) => {
        const contenido = structuredClone(CONTENIDO_REAL);
        contenido.alertas = structuredClone(dataset);
        const r = generarSalida({ contenido, geo: GEO_REAL, ahora: T0 });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.valor.archivos.find((a) => a.ruta === 'geo/departamentos.json')?.bytes.equals(Buffer.from(GEO_REAL))).toBe(true);
        const sinGeo = r.valor.archivos.filter((a) => a.ruta !== 'geo/departamentos.json' && a.ruta !== 'manifest.json');
        const marca = GEO_REAL.toString('utf8').slice(1, 200);
        for (const a of sinGeo) expect(a.bytes.toString('utf8')).not.toContain(marca);
      }),
      { numRuns: 100 },
    );
  });
});
