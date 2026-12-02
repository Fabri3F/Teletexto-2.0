import { readdirSync, readFileSync } from 'node:fs';
import type { DatasetAlertas, Page } from '@teletexto/modelo';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { esFechaCalendarioReal, esFechaHoraUtcReal, instanteUtc } from './fechas.ts';
import {
  arbConjuntoValido,
  arbDataset,
  arbPage,
  archivosDe,
  contenidoEsperado,
  crearAzar,
  estaBienFormado,
  MS_MAXIMO_BASE,
  MS_MINIMO,
  permutarClaves,
} from './generadores.ts';
import { loadAll, NOMBRE_ARCHIVO_ALERTAS, parseAlertas, parsePage, printAlertas, printPage, TAMANO_MAXIMO_ARCHIVO_BYTES } from './index.ts';
import { validarAlertas, validarPage } from './validacion.ts';

// Tarea 2.2. Pruebas de propiedad del Parser_de_Contenido y el Pretty_Printer, con fast-check (100 iteraciones por propiedad).
// Complementan, sin sustituir, los ejemplos de printer.test.ts y parser.test.ts. No prueban atomicidad en disco (tarea 2.8).
//
// Límites conocidos que NO se prueban ni se corrigen aquí: el impresor escribe `-0` como `0` (el signo se pierde), y el Parser mide
// el tamaño de un archivo sin contar su BOM (3 bytes de holgura). Los generadores nunca producen `-0`.

const SEMILLA = fc.integer({ min: 0, max: 0xffffffff });
const PATRON_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

type Raiz = Page | DatasetAlertas;

/** Todas las cadenas, números y claves de fecha del árbol, para revisar la validez de lo generado. */
function recorrer(valor: unknown, visitar: (clave: string | undefined, hoja: unknown) => void, clave?: string): void {
  if (Array.isArray(valor)) {
    for (const elemento of valor) recorrer(elemento, visitar, clave);
  } else if (typeof valor === 'object' && valor !== null) {
    for (const [k, hijo] of Object.entries(valor)) recorrer(hijo, visitar, k);
  } else {
    visitar(clave, valor);
  }
}

const CLAVES_FECHA_HORA = new Set(['publicadoEn', 'actualizadoEn', 'inicio', 'fin', 'verificadoEn']);

/** Mensaje corto con los errores del esquema, para que un fallo sea legible. */
const errores = (validar: { errors?: unknown }): string => JSON.stringify(validar.errors ?? []).slice(0, 600);

/** Comprueba que el objeto cumple el esquema de su tipo y las reglas de fechas del Parser (fechas reales y fin >= inicio). */
function esValido(tipo: 'pagina' | 'alertas', objeto: Raiz): string | undefined {
  const validar = tipo === 'pagina' ? validarPage : validarAlertas;
  if (!validar(objeto)) return `incumple el esquema: ${errores(validar)}`;
  let problema: string | undefined;
  recorrer(objeto, (clave, hoja) => {
    if (typeof hoja === 'string') {
      if (!estaBienFormado(hoja)) problema = `cadena con sustituto suelto en ${clave ?? '?'}`;
      if (clave !== undefined && CLAVES_FECHA_HORA.has(clave) && !esFechaHoraUtcReal(hoja)) problema = `fecha inexistente ${hoja}`;
      if (clave === 'fecha' && !esFechaCalendarioReal(hoja)) problema = `fecha de calendario inexistente ${hoja}`;
    }
    if (typeof hoja === 'number' && Object.is(hoja, -0)) problema = `-0 en ${clave ?? '?'}`;
  });
  if (tipo === 'alertas') {
    for (const alerta of (objeto as DatasetAlertas).alertas) {
      if (instanteUtc(alerta.vigencia.fin) < instanteUtc(alerta.vigencia.inicio)) problema = `fin anterior a inicio en ${alerta.id}`;
    }
  }
  return problema;
}

// ------------------------------------------------------------------------------------------------
// Comprobación independiente de los generadores
// ------------------------------------------------------------------------------------------------

describe('Generadores de contenido válido (comprobación independiente con Ajv y las reglas de fechas)', () => {
  it('arbPage solo produce páginas que cumplen page.schema.json y las reglas de fechas del Parser', () => {
    fc.assert(
      fc.property(arbPage, (pagina) => {
        expect(esValido('pagina', pagina)).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });

  it('arbDataset solo produce conjuntos que cumplen alertas.schema.json, con fechas reales y fin igual o posterior a inicio', () => {
    fc.assert(
      fc.property(arbDataset, (dataset) => {
        expect(esValido('alertas', dataset)).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });

  it('loadAll acepta todo conjunto de archivos válido y devuelve exactamente su contenido, con las páginas ordenadas', () => {
    fc.assert(
      fc.property(arbConjuntoValido({ conAlertas: 'opcional' }), (conjunto) => {
        const r = loadAll(archivosDe(conjunto));
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.valor).toStrictEqual(contenidoEsperado(conjunto));
      }),
      { numRuns: 100 },
    );
  });

  it('los instantes generados están entre los años 0000 y 9999', () => {
    expect(new Date(MS_MINIMO).toISOString()).toBe('0000-01-01T00:00:00.000Z');
    expect(new Date(MS_MAXIMO_BASE).toISOString().slice(0, 4)).toBe('9990');
    fc.assert(
      fc.property(arbDataset, (dataset) => {
        recorrer(dataset, (clave, hoja) => {
          if (typeof hoja === 'string' && clave !== undefined && CLAVES_FECHA_HORA.has(clave)) expect(hoja).toMatch(PATRON_UTC);
        });
      }),
      { numRuns: 100 },
    );
  });

  it('con una semilla fija el generador cubre los casos relevantes (tipos de página, enlaces, resúmenes, dígitos de fracción, Unicode)', () => {
    const paginas = fc.sample(arbPage, { numRuns: 400, seed: 20260101 });
    expect(new Set(paginas.map((p) => p.tipo))).toEqual(new Set(['portada', 'precios', 'alertas', 'mapa']));
    expect(new Set(paginas.map((p) => p.esDatoDePrueba))).toEqual(new Set([true, false]));
    const precios = paginas.flatMap((p) => (p.tipo === 'precios' ? p.registros ?? [] : []));
    expect(precios.some((r) => 'precioCentimos' in r && r.precioCentimos === null)).toBe(true);
    expect(precios.some((r) => 'precioCentimos' in r && typeof r.precioCentimos === 'number')).toBe(true);
    const titulos = paginas.map((p) => p.titulo);
    expect(titulos.some((t) => Array.from(t).length === 40)).toBe(true);
    expect(titulos.some((t) => Array.from(t).length < t.length)).toBe(true);

    const conjuntos = fc.sample(arbDataset, { numRuns: 300, seed: 20260102 });
    const alertas = conjuntos.flatMap((d) => d.alertas);
    expect(conjuntos.some((d) => d.alertas.length === 0)).toBe(true);
    expect(alertas.length).toBeGreaterThan(100);
    expect(alertas.some((a) => a.aviso.urlOriginal !== undefined && a.aviso.referencia === undefined)).toBe(true);
    expect(alertas.some((a) => a.aviso.urlOriginal === undefined && a.aviso.referencia !== undefined)).toBe(true);
    expect(alertas.some((a) => a.aviso.urlOriginal !== undefined && a.aviso.referencia !== undefined)).toBe(true);
    expect(alertas.some((a) => a.aviso.resumen !== undefined)).toBe(true);
    expect(alertas.some((a) => a.aviso.resumen === undefined)).toBe(true);
    expect(alertas.some((a) => a.departamentos.length === 25)).toBe(true);
    expect(alertas.some((a) => a.vigencia.fin === a.vigencia.inicio)).toBe(true);
    const digitos = new Set(alertas.map((a) => /\.(\d+)Z$/.exec(a.vigencia.inicio)?.[1]?.length ?? 0));
    expect(digitos).toEqual(new Set([0, 1, 2, 3]));
  });

  it('permutarClaves cambia el orden de las claves, no los valores, y conserva el orden de las listas', () => {
    const paginas = fc.sample(arbPage, { numRuns: 60, seed: 7 });
    let cambios = 0;
    for (const pagina of paginas) {
      const permutada = permutarClaves(pagina, crearAzar(12345));
      expect(permutada).toStrictEqual(pagina);
      if (JSON.stringify(permutada) !== JSON.stringify(pagina)) cambios += 1;
      expect(permutada).not.toBe(pagina);
    }
    expect(cambios).toBeGreaterThan(30);
    expect(permutarClaves({ a: [3, 1, 2], b: { y: 1, x: 2 } }, crearAzar(1)).a).toEqual([3, 1, 2]);
  });

  it('ningún módulo de producción de tools/ingest importa los generadores', () => {
    const directorio = new URL('./', import.meta.url);
    const produccion = readdirSync(directorio).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && n !== 'generadores.ts');
    expect(produccion.length).toBeGreaterThan(3);
    for (const nombre of produccion) expect(readFileSync(new URL(nombre, directorio), 'utf8'), nombre).not.toContain('generadores');
  });
});

// ------------------------------------------------------------------------------------------------
// Property 1
// ------------------------------------------------------------------------------------------------

/** Comprueba la ida y vuelta, el formato y la canonicidad de un objeto válido. */
function comprobarIdaYVuelta(tipo: 'pagina' | 'alertas', objeto: Raiz, semilla: number): void {
  const imprimir = (valor: Raiz): string => (tipo === 'pagina' ? printPage(valor as Page) : printAlertas(valor as DatasetAlertas));
  const leer = (texto: string) => (tipo === 'pagina' ? parsePage(texto, '100.json') : parseAlertas(texto, NOMBRE_ARCHIVO_ALERTAS));
  const validar = tipo === 'pagina' ? validarPage : validarAlertas;

  const texto = imprimir(objeto);

  // 13.5: parsear lo impreso devuelve un objeto igual al original, campo por campo.
  const leido = leer(texto);
  expect(leido.ok, 'el texto impreso debe poder leerse').toBe(true);
  if (!leido.ok) return;
  expect(leido.valor).toStrictEqual(objeto);

  // 13.5: volver a imprimir produce un texto idéntico, y parsear de nuevo da lo mismo (parsear, imprimir, parsear).
  const segundoTexto = imprimir(leido.valor);
  expect(segundoTexto === texto, 'imprimir de nuevo debe dar el mismo texto').toBe(true);
  const releido = leer(segundoTexto);
  expect(releido.ok && releido.valor).toStrictEqual(leido.valor);

  // 13.4: JSON que cumple el esquema, en UTF-8.
  const json: unknown = JSON.parse(texto);
  expect(validar(json), errores(validar)).toBe(true);
  expect(estaBienFormado(texto)).toBe(true);
  expect(Buffer.from(texto, 'utf8').toString('utf8') === texto, 'el texto debe sobrevivir a una ida y vuelta por UTF-8').toBe(true);

  // Formato: sin BOM, un único salto de línea final y dentro del límite de 1 MiB.
  expect(texto.charCodeAt(0)).not.toBe(0xfeff);
  expect(texto.endsWith('}\n')).toBe(true);
  expect(texto.endsWith('\n\n')).toBe(false);
  expect(Buffer.byteLength(texto, 'utf8')).toBeLessThanOrEqual(TAMANO_MAXIMO_ARCHIVO_BYTES);

  // 9.7: los metadatos conservan la fuente y las fechas UTC ISO 8601 exactamente como se generaron.
  const metadatosImpresos = (json as { metadatos: Record<string, unknown> }).metadatos;
  expect(metadatosImpresos).toStrictEqual(objeto.metadatos);
  expect(Object.keys(metadatosImpresos)).toEqual(['fuente', 'publicadoEn', 'actualizadoEn']);
  for (const clave of ['publicadoEn', 'actualizadoEn'] as const) {
    const fecha = metadatosImpresos[clave];
    expect(typeof fecha === 'string' && PATRON_UTC.test(fecha) && esFechaHoraUtcReal(fecha), `${clave} debe ser UTC ISO 8601 real`).toBe(true);
  }

  // Canonicidad: permutar las claves de la entrada no cambia el texto impreso, ni lo que sale de leer ese JSON.
  const permutado = permutarClaves(objeto, crearAzar(semilla));
  expect(imprimir(permutado) === texto, 'permutar las claves no debe cambiar el texto impreso').toBe(true);
  const desdePermutado = leer(JSON.stringify(permutado));
  expect(desdePermutado.ok && imprimir(desdePermutado.valor) === texto).toBe(true);
}

describe('Property 1: ida y vuelta del contenido (Parser_de_Contenido y Pretty_Printer)', () => {
  // Feature: teletexto-2-0
  // Property 1: Ida y vuelta del contenido
  // Validates: Requirements 13.4, 13.5, 9.7
  it('Feature: teletexto-2-0, Property 1: Ida y vuelta del contenido (parser e impresor). Validates: Requirements 13.4, 13.5, 9.7', () => {
    fc.assert(
      fc.property(arbPage, SEMILLA, (pagina, semilla) => comprobarIdaYVuelta('pagina', pagina, semilla)),
      { numRuns: 100 },
    );
    fc.assert(
      fc.property(arbDataset, SEMILLA, (dataset, semilla) => comprobarIdaYVuelta('alertas', dataset, semilla)),
      { numRuns: 100 },
    );
  });
});
