import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { cargarContenido, type FallaConector } from './cargaConectores.ts';
import { ConectorPrueba } from './conectorPrueba.ts';
import { IDS_CONECTOR } from './conectores.ts';
import { crearConectorDePrueba, ID_FUENTE_PRUEBA } from './fuentePrueba.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Tarea 2.8. Requisito 13.7. La fuente de datos de prueba se registra con su identidad honesta, `prueba`, y no con la de una fuente oficial.

const OPCIONES = { timeoutMs: 10_000 };

describe('crearConectorDePrueba', () => {
  it('su identidad es "prueba", que no es una fuente oficial', () => {
    expect(ID_FUENTE_PRUEBA).toBe('prueba');
    expect(crearConectorDePrueba().id as string).toBe('prueba');
    expect(IDS_CONECTOR as readonly string[]).not.toContain('prueba');
    expect([...IDS_CONECTOR]).toEqual(['senamhi', 'indeci', 'midagri']);
  });

  it('lee lo mismo que ConectorPrueba, sin cambiar ningún archivo', async () => {
    const propios = await crearConectorDePrueba().leer(OPCIONES);
    const originales = await new ConectorPrueba({ id: 'senamhi' }).leer(OPCIONES);
    expect(propios).toEqual(originales);
    expect(propios.map((r) => r.nombre)).toEqual(['100.json', '101.json', '200.json', '400.json', 'alertas.json']);
  });

  it('una carga con éxito no registra ninguna falla', async () => {
    const registrarFalla = vi.fn();
    const r = await cargarContenido({ conectores: [crearConectorDePrueba()], registrarFalla });
    expect(r.ok).toBe(true);
    expect(registrarFalla).not.toHaveBeenCalled();
  });

  it('una falla se registra con la fuente "prueba" y ninguna fuente oficial aparece en el registro', async () => {
    const carpeta = mkdtempSync(join(tmpdir(), 'teletexto-fuente-'));
    try {
      const registradas: FallaConector[] = [];
      const r = await cargarContenido({
        conectores: [crearConectorDePrueba({ directorio: new URL('./no-existe-ninguna-carpeta/', pathToFileURL(`${carpeta}/`)) })],
        registrarFalla: (f) => registradas.push(f),
      });
      expect(r.ok).toBe(false);
      expect(registradas).toHaveLength(1);
      expect(registradas[0]?.fuente as string).toBe('prueba');
      if (!r.ok) expect(r.error.fallas.map((f) => f.fuente as string)).toEqual(['prueba']);
      const texto = JSON.stringify(registradas);
      for (const oficial of IDS_CONECTOR) expect(texto).not.toContain(oficial);
    } finally {
      rmSync(carpeta, { recursive: true, force: true });
    }
  });

  it('un contenido inválido también se atribuye a "prueba"', async () => {
    const carpeta = mkdtempSync(join(tmpdir(), 'teletexto-fuente-'));
    try {
      writeFileSync(join(carpeta, '100.json'), '{ roto');
      const registradas: FallaConector[] = [];
      const r = await cargarContenido({ conectores: [crearConectorDePrueba({ directorio: pathToFileURL(`${carpeta}/`) })], registrarFalla: (f) => registradas.push(f) });
      expect(r.ok).toBe(false);
      expect(registradas.map((f) => [f.fuente as string, f.error.tipo])).toEqual([['prueba', 'contenido_invalido']]);
    } finally {
      rmSync(carpeta, { recursive: true, force: true });
    }
  });

  it('respeta el tiempo límite del conector', async () => {
    await expect(crearConectorDePrueba().leer({ timeoutMs: 10_000 })).resolves.toBeDefined();
    await expect(crearConectorDePrueba().leer({ timeoutMs: 0 })).rejects.toBeInstanceOf(RangeError);
  });

  it('el módulo tiene una sola coerción de tipo, aislada y comentada', () => {
    const fuente = readFileSync(new URL('./fuentePrueba.ts', import.meta.url), 'utf8');
    const sinComentarios = fuente.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/**'));
    expect(sinComentarios.join('\n').match(/\bas unknown as\b/g)).toHaveLength(1);
    expect(fuente).toContain('ÚNICA coerción');
    for (const oficial of IDS_CONECTOR) expect(sinComentarios.join('\n')).not.toContain(`'${oficial}'`);
  });
});
