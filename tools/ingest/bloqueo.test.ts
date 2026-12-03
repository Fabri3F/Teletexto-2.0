import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { errorDeDisco, instrumentar } from './ayudas-de-prueba.ts';
import { adquirirBloqueo, codigoDe, conReintentos, ESPERAS_REINTENTO_MS, mensajeDe, procesoExisteReal, type DependenciasBloqueo } from './bloqueo.ts';
import { fsReal } from './escritorAtomico.ts';

// Validates: Requirements 13.2 (bloqueo de la salida: dos ingestas no limpian ni intercambian a la vez)

let base: string;
let lock: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'teletexto-bloqueo-'));
  lock = join(base, 'dist.lock');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const deps = (extra: Partial<DependenciasBloqueo> = {}): DependenciasBloqueo => ({
  fs: fsReal,
  pid: 1111,
  equipo: 'equipo-a',
  ahoraIso: () => '2026-11-21T12:00:00.000Z',
  procesoExiste: () => false,
  ...extra,
});
const ponerBloqueo = (contenido: unknown): void => {
  mkdirSync(lock);
  writeFileSync(join(lock, 'propietario.json'), typeof contenido === 'string' ? contenido : `${JSON.stringify(contenido)}\n`);
};
const hermanos = (): string[] => readdirSync(base).sort();

describe('adquirirBloqueo', () => {
  it('toma el bloqueo, escribe el propietario y lo libera', () => {
    const r = adquirirBloqueo(lock, deps());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(JSON.parse(readFileSync(join(lock, 'propietario.json'), 'utf8'))).toEqual({ pid: 1111, equipo: 'equipo-a', iniciadoEn: '2026-11-21T12:00:00.000Z' });
    expect(r.avisos).toEqual([]);
    expect(r.liberar()).toEqual({ ok: true });
    expect(hermanos()).toEqual([]);
  });

  it('un bloqueo de un proceso vivo no se toca y se informa como ocupado', () => {
    ponerBloqueo({ pid: 2222, equipo: 'equipo-a', iniciadoEn: '2026-11-21T11:00:00.000Z' });
    const antes = readFileSync(join(lock, 'propietario.json'), 'utf8');
    const r = adquirirBloqueo(lock, deps({ procesoExiste: () => true }));
    expect(r).toMatchObject({ ok: false, motivo: 'ocupado' });
    if (!r.ok) expect(r.detalle).toContain('2222');
    expect(readFileSync(join(lock, 'propietario.json'), 'utf8')).toBe(antes);
    expect(hermanos()).toEqual(['dist.lock']);
  });

  it('un bloqueo huérfano (mismo equipo, proceso inexistente) se retira y se toma uno nuevo, con aviso', () => {
    ponerBloqueo({ pid: 2222, equipo: 'equipo-a', iniciadoEn: '2026-11-21T11:00:00.000Z' });
    const r = adquirirBloqueo(lock, deps({ procesoExiste: (pid) => pid !== 2222 }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.avisos.join(' ')).toContain('2222');
    expect(JSON.parse(readFileSync(join(lock, 'propietario.json'), 'utf8')).pid).toBe(1111);
    expect(hermanos()).toEqual(['dist.lock']); // el huérfano apartado se borró
    expect(r.liberar().ok).toBe(true);
    expect(hermanos()).toEqual([]);
  });

  it('un bloqueo de otro equipo no se retira aunque el pid no exista aquí', () => {
    ponerBloqueo({ pid: 2222, equipo: 'equipo-b', iniciadoEn: '2026-11-21T11:00:00.000Z' });
    const r = adquirirBloqueo(lock, deps({ procesoExiste: () => false }));
    expect(r).toMatchObject({ ok: false, motivo: 'no_demostrable' });
    expect(hermanos()).toEqual(['dist.lock']);
  });

  it('si no se puede saber si el proceso existe, no se retira', () => {
    ponerBloqueo({ pid: 2222, equipo: 'equipo-a', iniciadoEn: '2026-11-21T11:00:00.000Z' });
    const r = adquirirBloqueo(lock, deps({ procesoExiste: () => 'desconocido' }));
    expect(r).toMatchObject({ ok: false, motivo: 'no_demostrable' });
    expect(hermanos()).toEqual(['dist.lock']);
  });

  it.each([
    ['sin propietario.json', undefined],
    ['con JSON corrupto', '{no es json'],
    ['con un valor que no es objeto', '[1,2]'],
    ['con pid no entero', { pid: 1.5, equipo: 'equipo-a', iniciadoEn: 'x' }],
    ['con equipo vacío', { pid: 5, equipo: '', iniciadoEn: 'x' }],
    ['con campos de otro tipo', { pid: '5', equipo: 'equipo-a', iniciadoEn: 3 }],
  ])('un bloqueo %s no se retira (puede estar creándose ahora mismo)', (_nombre, contenido) => {
    if (contenido === undefined) mkdirSync(lock);
    else ponerBloqueo(contenido);
    const r = adquirirBloqueo(lock, deps({ procesoExiste: () => false }));
    expect(r).toMatchObject({ ok: false, motivo: 'no_demostrable' });
    expect(existsSync(lock)).toBe(true);
    expect(hermanos()).toEqual(['dist.lock']);
  });

  it('carrera: si otro aspirante toma un bloqueo NUEVO entre la lectura y el apartado, se devuelve a su lugar y no se arrebata', () => {
    ponerBloqueo({ pid: 2222, equipo: 'equipo-a', iniciadoEn: '2026-11-21T11:00:00.000Z' });
    let sustituido = false;
    // Justo antes de apartar el huérfano, "otro proceso" lo retira y toma un bloqueo vivo nuevo.
    const { fs } = instrumentar(fsReal, {
      alLlamar: (llamada) => {
        if (llamada.op === 'rename' && !sustituido) {
          sustituido = true;
          rmSync(lock, { recursive: true, force: true });
          mkdirSync(lock);
          writeFileSync(join(lock, 'propietario.json'), `${JSON.stringify({ pid: 3333, equipo: 'equipo-a', iniciadoEn: '2026-11-21T11:59:00.000Z' })}\n`);
        }
      },
    });
    const r = adquirirBloqueo(lock, deps({ fs, procesoExiste: (pid) => pid !== 2222 }));
    expect(r).toMatchObject({ ok: false, motivo: 'ocupado' });
    expect(JSON.parse(readFileSync(join(lock, 'propietario.json'), 'utf8')).pid).toBe(3333); // el bloqueo vivo sigue en su sitio
    expect(hermanos()).toEqual(['dist.lock']); // y no quedó nada apartado
  });

  it('si falla escribir el propietario, no deja un bloqueo sin dueño', () => {
    const { fs } = instrumentar(fsReal, { falla: (l) => (l.op === 'writeFile' ? errorDeDisco('ENOSPC', 'disco lleno') : undefined) });
    const r = adquirirBloqueo(lock, deps({ fs }));
    expect(r).toMatchObject({ ok: false, motivo: 'error' });
    if (!r.ok) expect(r.detalle).toContain('disco lleno');
    expect(hermanos()).toEqual([]);
  });

  it('si falla mkdir por un motivo distinto de EEXIST, no se modifica nada', () => {
    const { fs } = instrumentar(fsReal, { falla: (l) => (l.op === 'mkdir' ? errorDeDisco('EACCES', 'sin permiso') : undefined) });
    const r = adquirirBloqueo(lock, deps({ fs }));
    expect(r).toMatchObject({ ok: false, motivo: 'error' });
    expect(hermanos()).toEqual([]);
  });

  it('liberar no borra un bloqueo que ya es de otro proceso', () => {
    const r = adquirirBloqueo(lock, deps());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    writeFileSync(join(lock, 'propietario.json'), `${JSON.stringify({ pid: 9999, equipo: 'equipo-a', iniciadoEn: 'otra' })}\n`);
    const l = r.liberar();
    expect(l.ok).toBe(false);
    expect(l.detalle).toContain('no es de este proceso');
    expect(existsSync(lock)).toBe(true);
  });

  it('si falla el borrado al liberar, lo informa y no lanza', () => {
    const r0 = adquirirBloqueo(lock, deps());
    expect(r0.ok).toBe(true);
    if (!r0.ok) return;
    const { fs } = instrumentar(fsReal, { falla: (l) => (l.op === 'rm' ? errorDeDisco('EIO', 'no se pudo') : undefined) });
    const r = adquirirBloqueo(join(base, 'otro.lock'), deps({ fs }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const l = r.liberar();
    expect(l.ok).toBe(false);
    expect(l.detalle).toContain('no se pudo');
    r0.liberar();
  });
});

describe('procesoExisteReal', () => {
  it('el proceso propio existe', () => expect(procesoExisteReal(process.pid)).toBe(true));

  it('un proceso hijo ya terminado no existe', () => {
    const hijo = spawnSync(process.execPath, ['-e', '0']);
    expect(hijo.pid).toBeGreaterThan(0);
    expect(procesoExisteReal(hijo.pid)).toBe(false);
  });

  it.each([0, -1, -1234, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('el pid inválido %s nunca recibe una señal y da "desconocido"', (pid) => {
    expect(procesoExisteReal(pid)).toBe('desconocido');
  });
});

describe('conReintentos', () => {
  it('no espera si la operación sale bien a la primera', () => {
    const { fs, esperas } = instrumentar();
    let n = 0;
    conReintentos(fs, () => void (n += 1));
    expect(n).toBe(1);
    expect(esperas).toEqual([]);
  });

  it.each(['EPERM', 'EBUSY', 'EACCES'])('repite ante %s con esperas crecientes y termina bien al tercer intento', (codigo) => {
    const { fs, esperas } = instrumentar();
    let n = 0;
    conReintentos(fs, () => {
      n += 1;
      if (n < 3) throw errorDeDisco(codigo);
    });
    expect(n).toBe(3);
    expect(esperas).toEqual([100, 200]);
  });

  it('con un error persistente agota las 5 esperas (6 intentos) y relanza el último', () => {
    const { fs, esperas } = instrumentar();
    let n = 0;
    expect(() =>
      conReintentos(fs, () => {
        n += 1;
        throw errorDeDisco('EPERM', `intento ${n}`);
      }),
    ).toThrow('intento 6');
    expect(n).toBe(6);
    expect(esperas).toEqual([...ESPERAS_REINTENTO_MS]);
    expect(ESPERAS_REINTENTO_MS).toEqual([100, 200, 400, 800, 1600]);
  });

  it.each(['ENOENT', 'EIO', 'ENOSPC', 'EEXIST', undefined])('no repite ante %s', (codigo) => {
    const { fs, esperas } = instrumentar();
    let n = 0;
    expect(() =>
      conReintentos(fs, () => {
        n += 1;
        throw codigo === undefined ? new Error('sin código') : errorDeDisco(codigo);
      }),
    ).toThrow();
    expect(n).toBe(1);
    expect(esperas).toEqual([]);
  });

  it('un valor lanzado que no es un Error tampoco se repite', () => {
    const { fs } = instrumentar();
    let n = 0;
    expect(() =>
      conReintentos(fs, () => {
        n += 1;
        throw 'texto';
      }),
    ).toThrow();
    expect(n).toBe(1);
  });
});

describe('codigoDe y mensajeDe', () => {
  it('extraen el código y el mensaje de cualquier valor lanzado', () => {
    expect(codigoDe(errorDeDisco('EPERM'))).toBe('EPERM');
    expect(codigoDe(new Error('x'))).toBeUndefined();
    expect(codigoDe('texto')).toBeUndefined();
    expect(codigoDe(null)).toBeUndefined();
    expect(mensajeDe(new Error('hola'))).toBe('hola');
    expect(mensajeDe('texto')).toBe('texto');
    expect(mensajeDe(42)).toBe('42');
  });
});
