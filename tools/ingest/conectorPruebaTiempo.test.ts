import { readFileSync as leerArchivo } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Tarea 2.6: el tiempo límite de ConectorPrueba (Requisito 13.7). Se simula el sistema de archivos para que la lectura nunca termine,
// sin esperas reales. Va en un archivo aparte porque `vi.mock` afecta a todo el archivo.

const { readdir, readFile, readFileSync } = vi.hoisted(() => ({
  readdir: vi.fn(),
  readFile: vi.fn(),
  readFileSync: vi.fn(),
}));
vi.mock('node:fs/promises', () => ({ readdir, readFile }));
// `readFileSync` solo se simula para la tabla de mapeo: por omisión llama al real, y una prueba puede hacerlo fallar una vez.
vi.mock('node:fs', async (importarOriginal) => {
  const original = await importarOriginal<typeof import('node:fs')>();
  readFileSync.mockImplementation(original.readFileSync);
  return { ...original, readFileSync };
});

import { ErrorTiempoLimite, ErrorValorSinMapeo } from './conectores.ts';
import { ConectorPrueba } from './conectorPrueba.ts';
import { parsearTablaMapeo } from './mapeoNiveles.ts';

beforeEach(() => {
  vi.useFakeTimers();
  readdir.mockReset();
  readFile.mockReset();
  readFileSync.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ConectorPrueba: tiempo límite', () => {
  it('rechaza con ErrorTiempoLimite a los 10 s si la lectura de la carpeta no termina, y no deja temporizadores', async () => {
    readdir.mockReturnValue(new Promise(() => undefined));
    let estado = 'pendiente';
    const resultado = new ConectorPrueba({ id: 'senamhi' }).leer({ timeoutMs: 10_000 });
    resultado.then(
      () => (estado = 'resuelta'),
      (error: unknown) => (estado = error instanceof ErrorTiempoLimite ? 'tiempo' : 'otro'),
    );
    await vi.advanceTimersByTimeAsync(9_999);
    expect(estado).toBe('pendiente');
    await vi.advanceTimersByTimeAsync(1);
    expect(estado).toBe('tiempo');
    await expect(resultado).rejects.toMatchObject({ timeoutMs: 10_000 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rechaza por tiempo si la carpeta se lee pero un archivo no termina de leerse', async () => {
    readdir.mockResolvedValue([{ name: 'a.json', isFile: () => true }]);
    readFile.mockReturnValue(new Promise(() => undefined));
    const resultado = new ConectorPrueba({ id: 'senamhi' }).leer({ timeoutMs: 500 });
    const aserto = expect(resultado).rejects.toMatchObject({ name: 'ErrorTiempoLimite', timeoutMs: 500 });
    await vi.advanceTimersByTimeAsync(500);
    await aserto;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('si la lectura termina a tiempo, devuelve los archivos y cancela el temporizador', async () => {
    readdir.mockResolvedValue([{ name: 'a.json', isFile: () => true }]);
    readFile.mockResolvedValue('{}');
    await expect(new ConectorPrueba({ id: 'senamhi' }).leer({ timeoutMs: 10_000 })).resolves.toEqual([{ nombre: 'a.json', texto: '{}' }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('entrega los archivos ordenados por nombre aunque el sistema de archivos los liste en otro orden', async () => {
    readdir.mockResolvedValue([
      { name: 'b.json', isFile: () => true },
      { name: 'alertas.json', isFile: () => true },
      { name: 'a.json', isFile: () => true },
    ]);
    readFile.mockImplementation((ruta: URL) => Promise.resolve(`texto de ${decodeURIComponent(ruta.pathname.split('/').pop() ?? '')}`));
    const registros = await new ConectorPrueba({ id: 'senamhi' }).leer({ timeoutMs: 10_000 });
    expect(registros.map((r) => r.nombre)).toEqual(['a.json', 'alertas.json', 'b.json']);
    expect(registros.map((r) => r.texto)).toEqual(['texto de a.json', 'texto de alertas.json', 'texto de b.json']);
  });

  it('propaga el error del sistema de archivos y cancela el temporizador', async () => {
    const falla = Object.assign(new Error('permiso denegado'), { code: 'EACCES' });
    readdir.mockRejectedValue(falla);
    await expect(new ConectorPrueba({ id: 'senamhi' }).leer({ timeoutMs: 10_000 })).rejects.toBe(falla);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('ConectorPrueba: tabla de mapeo ilegible', () => {
  const textoAlertas = (): string => leerArchivo(new URL('../../data/prueba/alertas.json', import.meta.url), 'utf8');

  it('si no se inyecta tabla y data/mapeo-niveles.json no se puede leer, rechaza con una falla del conector, no como valor sin mapeo', async () => {
    readdir.mockResolvedValue([{ name: 'alertas.json', isFile: () => true }]);
    readFile.mockResolvedValue(textoAlertas());
    readFileSync.mockImplementationOnce(() => {
      throw new Error('disco ilegible');
    });
    const error: unknown = await new ConectorPrueba({ id: 'senamhi' }).leer({ timeoutMs: 10_000 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ErrorValorSinMapeo);
    expect((error as Error).message).toContain('No se pudo leer la tabla de mapeo de niveles');
    expect((error as Error).message).toContain('disco ilegible');
  });

  it('con una tabla inyectada no se lee data/mapeo-niveles.json', async () => {
    const tabla = parsearTablaMapeo(leerArchivo(new URL('../../data/mapeo-niveles.json', import.meta.url), 'utf8'));
    if (!tabla.ok) throw new Error('La tabla real debe cargar');
    readdir.mockResolvedValue([{ name: 'alertas.json', isFile: () => true }]);
    readFile.mockResolvedValue(textoAlertas());
    readFileSync.mockClear();
    await expect(new ConectorPrueba({ id: 'senamhi', tabla: tabla.valor }).leer({ timeoutMs: 10_000 })).resolves.toHaveLength(1);
    expect(readFileSync).not.toHaveBeenCalled();
  });

  it('si el archivo de alertas no es válido para el Parser, no se necesita la tabla y no se lee', async () => {
    readdir.mockResolvedValue([{ name: 'alertas.json', isFile: () => true }]);
    readFile.mockResolvedValue('{ roto');
    await expect(new ConectorPrueba({ id: 'senamhi' }).leer({ timeoutMs: 10_000 })).resolves.toEqual([{ nombre: 'alertas.json', texto: '{ roto' }]);
    expect(readFileSync).not.toHaveBeenCalled();
  });
});
