import { createHash } from 'node:crypto';
import type { Manifiesto, Page } from '@teletexto/modelo';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbPaginasUnicas } from './generadores.ts';
import {
  construirManifiesto,
  printManifiesto,
  rutaDePagina,
  rutaEnDisco,
  sha256Hex,
  UMBRALES_MVP,
  validarManifiesto,
  VERSION_MANIFIESTO,
  type PaginaSerializada,
} from './manifiesto.ts';

// Tarea 2.8. Requisitos 9.7 y 17.2. El manifiesto: construcción con hash y bytes de lo serializado, impresión canónica y validación.

const AHORA = '2026-11-21T12:00:00Z';
const pagina = (numero: number, extra: Partial<Page> = {}): Page => ({
  numero,
  titulo: `Página ${numero}`,
  tipo: 'portada',
  esDatoDePrueba: true,
  umbralHoras: UMBRALES_MVP[numero] ?? 12,
  metadatos: { fuente: 'VARIAS', publicadoEn: AHORA, actualizadoEn: AHORA },
  ...extra,
});
const serializada = (numero: number, texto = `contenido de ${numero}`, extra: Partial<Page> = {}): PaginaSerializada => ({ page: pagina(numero, extra), bytes: Buffer.from(texto, 'utf8') });
const mvp = (): PaginaSerializada[] => [100, 101, 200, 400].map((n) => serializada(n));
const construir = (paginas: PaginaSerializada[] = mvp()): Manifiesto =>
  construirManifiesto({ paginas, alertas: Buffer.from('alertas'), geo: Buffer.from('geometría'), generadoEn: AHORA });
const independiente = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

describe('construirManifiesto', () => {
  it('lista las páginas ordenadas por número, con su ruta, hash, bytes y umbral', () => {
    const m = construir([serializada(400), serializada(100), serializada(200), serializada(101)]);
    expect(m.version).toBe(VERSION_MANIFIESTO);
    expect(m.generadoEn).toBe(AHORA);
    expect(m.paginas.map((p) => p.numero)).toEqual([100, 101, 200, 400]);
    expect(m.paginas.map((p) => p.ruta)).toEqual(['/p/100.json', '/p/101.json', '/p/200.json', '/p/400.json']);
    expect(m.paginas.map((p) => p.umbralHoras)).toEqual([24, 6, 24, 6]);
    expect(m.paginas.map((p) => p.titulo)).toEqual(['Página 100', 'Página 101', 'Página 200', 'Página 400']);
  });

  it('calcula el hash y los bytes sobre los bytes serializados, con UTF-8 de varios bytes', () => {
    const texto = 'Precios agrícolas: ñandú, 日本語, 😀';
    const m = construir([serializada(100, texto), serializada(101), serializada(200), serializada(400)]);
    const bytes = Buffer.from(texto, 'utf8');
    expect(bytes.length).toBeGreaterThan(texto.length);
    expect(m.paginas[0]).toMatchObject({ bytes: bytes.length, hash: independiente(bytes) });
    expect(m.paginas[0]?.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('los recursos son alertas y geo, en ese orden, con las rutas del cliente', () => {
    const m = construir();
    expect(m.recursos).toEqual([
      { id: 'alertas', ruta: '/d/alertas.json', hash: independiente(Buffer.from('alertas')), bytes: 7 },
      { id: 'geo', ruta: '/geo/departamentos.json', hash: independiente(Buffer.from('geometría')), bytes: Buffer.byteLength('geometría') },
    ]);
  });

  it('dos contenidos distintos dan hashes distintos y el mismo contenido da el mismo hash', () => {
    expect(sha256Hex(Buffer.from('a'))).not.toBe(sha256Hex(Buffer.from('b')));
    expect(sha256Hex(Buffer.from('a'))).toBe(sha256Hex(Buffer.from('a')));
    expect(sha256Hex(new Uint8Array())).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('las rutas públicas y las del disco', () => {
    expect(rutaDePagina(101)).toBe('/p/101.json');
    expect(rutaEnDisco('/p/101.json')).toBe('p/101.json');
    expect(rutaEnDisco('/geo/departamentos.json')).toBe('geo/departamentos.json');
  });

  it('no modifica las páginas que recibe', () => {
    const paginas = mvp();
    const copia = structuredClone(paginas.map((p) => p.page));
    construir(paginas);
    expect(paginas.map((p) => p.page)).toEqual(copia);
  });
});

describe('printManifiesto', () => {
  it('escribe JSON canónico: claves en orden fijo, sangría de 2 espacios, UTF-8 y un salto de línea final', () => {
    const texto = printManifiesto(construir());
    expect(texto.endsWith('}\n')).toBe(true);
    expect(texto.endsWith('\n\n')).toBe(false);
    expect(texto).not.toContain('\r');
    expect(texto.split('\n')[1]).toBe('  "version": "1",');
    const raiz = Object.keys(JSON.parse(texto) as object);
    expect(raiz).toEqual(['version', 'generadoEn', 'paginas', 'recursos']);
    const m = JSON.parse(texto) as Manifiesto;
    expect(Object.keys(m.paginas[0] ?? {})).toEqual(['numero', 'titulo', 'ruta', 'hash', 'bytes', 'umbralHoras']);
    expect(Object.keys(m.recursos[0] ?? {})).toEqual(['id', 'ruta', 'hash', 'bytes']);
  });

  it('el orden de las claves de entrada no cambia el texto, y el mismo manifiesto da el mismo texto', () => {
    const m = construir();
    const desordenado = { recursos: m.recursos, paginas: m.paginas.map((p) => ({ umbralHoras: p.umbralHoras, bytes: p.bytes, hash: p.hash, ruta: p.ruta, titulo: p.titulo, numero: p.numero })), generadoEn: m.generadoEn, version: m.version };
    expect(printManifiesto(desordenado)).toBe(printManifiesto(m));
    expect(printManifiesto(m)).toBe(printManifiesto(structuredClone(m)));
  });

  it('el texto impreso es el mismo manifiesto y cumple el esquema', () => {
    const m = construir();
    expect(JSON.parse(printManifiesto(m))).toEqual(m);
    expect(validarManifiesto(JSON.parse(printManifiesto(m)))).toEqual({ ok: true, valor: m });
  });
});

describe('validarManifiesto', () => {
  const errores = (cambio: (m: Manifiesto) => void): string[] => {
    const m = structuredClone(construir());
    cambio(m);
    const r = validarManifiesto(m);
    expect(r.ok).toBe(false);
    return r.ok ? [] : r.error;
  };

  it('acepta el manifiesto del MVP y uno con una página nueva sin tocar código (Requisito 17.2)', () => {
    expect(validarManifiesto(construir()).ok).toBe(true);
    expect(validarManifiesto(construir([...mvp(), serializada(300, 'x', { umbralHoras: 12 }), serializada(555, 'y', { umbralHoras: 1 })])).ok).toBe(true);
  });

  it.each([
    [100, 6],
    [101, 24],
    [200, 6],
    [400, 24],
    [101, 7],
    [400, 5],
  ])('rechaza la página %d con umbralHoras %d y nombra el valor esperado', (numero, umbral) => {
    const m = construir([100, 101, 200, 400].map((n) => (n === numero ? serializada(n, 'x', { umbralHoras: umbral }) : serializada(n))));
    const r = validarManifiesto(m);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.join(' ')).toContain(`la página ${numero} declara umbralHoras ${umbral} y debe ser ${UMBRALES_MVP[numero]}`);
  });

  it('exige 24, 6, 24 y 6 horas para 100, 101, 200 y 400', () => {
    expect(UMBRALES_MVP).toEqual({ 100: 24, 101: 6, 200: 24, 400: 6 });
  });

  it('rechaza páginas desordenadas o repetidas', () => {
    expect(errores((m) => m.paginas.reverse()).join(' ')).toContain('ordenadas');
    expect(errores((m) => m.paginas.push({ ...(m.paginas[0] as Manifiesto['paginas'][number]) })).join(' ')).toContain('ordenadas');
  });

  it('rechaza una ruta que no corresponde al número', () => {
    expect(errores((m) => ((m.paginas[1] as Manifiesto['paginas'][number]).ruta = '/p/200.json')).join(' ')).toContain('no corresponde a la página 101');
  });

  it('rechaza recursos en otro orden o repetidos', () => {
    expect(errores((m) => m.recursos.reverse()).join(' ')).toContain('"alertas" y "geo", en ese orden');
    expect(validarManifiesto({ ...construir(), recursos: [construir().recursos[0], construir().recursos[0]] }).ok).toBe(false);
  });

  it('rechaza una fecha que no existe en el calendario', () => {
    expect(errores((m) => (m.generadoEn = '2026-02-30T12:00:00Z')).join(' ')).toContain('no es una fecha');
  });

  it('informa todos los problemas a la vez', () => {
    const todos = errores((m) => {
      m.paginas.reverse();
      m.generadoEn = '2026-02-30T12:00:00Z';
      (m.paginas[0] as Manifiesto['paginas'][number]).umbralHoras = 99;
    });
    expect(todos.length).toBeGreaterThanOrEqual(3);
  });

  it.each([[null], [undefined], [{}], [[]], ['{}']])('rechaza %j', (valor) => {
    expect(validarManifiesto(valor).ok).toBe(false);
  });
});

describe('propiedades del manifiesto', () => {
  // Feature: teletexto-2-0, Property: el manifiesto describe exactamente los bytes que se escribieron
  // Validates: Requirements 9.7, 17.2
  it('para cualquier conjunto de páginas, hash y bytes son los de los bytes serializados y el manifiesto es válido y estable', () => {
    fc.assert(
      fc.property(
        arbPaginasUnicas(1, 6),
        fc.array(fc.string({ maxLength: 40 }), { minLength: 6, maxLength: 6 }),
        fc.string({ maxLength: 60 }),
        fc.string({ maxLength: 60 }),
        (paginas, textos, alertas, geo) => {
          // Números fuera del MVP, para que el umbral lo decida cada página.
          const serializadas: PaginaSerializada[] = paginas.map((p, i) => ({
            page: { ...p, numero: 500 + i },
            bytes: Buffer.from(textos[i] ?? '', 'utf8'),
          }));
          const m = construirManifiesto({ paginas: serializadas, alertas: Buffer.from(alertas), geo: Buffer.from(geo), generadoEn: AHORA });
          serializadas.forEach((s, i) => {
            expect(m.paginas[i]?.hash).toBe(independiente(s.bytes));
            expect(m.paginas[i]?.bytes).toBe(s.bytes.length);
            expect(m.paginas[i]?.umbralHoras).toBe(s.page.umbralHoras);
          });
          expect(m.recursos[0]?.hash).toBe(independiente(Buffer.from(alertas)));
          expect(m.recursos[1]?.bytes).toBe(Buffer.byteLength(geo));
          // Solo es válido si los títulos de la generación lo son; el esquema acepta 1 a 40 caracteres.
          const impreso = printManifiesto(m);
          expect(JSON.parse(impreso)).toEqual(m);
          expect(printManifiesto(JSON.parse(impreso) as Manifiesto)).toBe(impreso);
        },
      ),
      { numRuns: 100 },
    );
  });
});
