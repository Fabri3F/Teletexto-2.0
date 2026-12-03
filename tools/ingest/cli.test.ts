import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cargarContenido } from './cargaConectores.ts';
import { generarSalida } from './generarSalida.ts';
import {
  GEO_REAL,
  RAIZ,
  T1,
  arbolDe,
  arbolNuevoEsperado,
  crearEntorno,
  errorDeDisco,
  igualesMapas,
  instrumentar,
  residuosEn,
  type Entorno,
  type EstadoAnterior,
} from './ayudas-de-prueba.ts';
import { CODIGOS_DE_SALIDA, ejecutarIngesta, type DependenciasCli } from './cli.ts';
import { fsReal } from './escritorAtomico.ts';

// Validates: Requirements 2.8, 4.13, 9.6, 9.7, 13.2, 13.7, 14.3, 14.4, 17.2 (CLI de ingesta: códigos de salida y mensajes)

// Envolturas que dejan pasar la llamada real y permiten contarlas y, en casos puntuales, forzar un resultado.
vi.mock('./cargaConectores.ts', async (importarOriginal) => {
  const original = await importarOriginal<typeof import('./cargaConectores.ts')>();
  return { ...original, cargarContenido: vi.fn(original.cargarContenido) };
});
vi.mock('./generarSalida.ts', async (importarOriginal) => {
  const original = await importarOriginal<typeof import('./generarSalida.ts')>();
  return { ...original, generarSalida: vi.fn(original.generarSalida) };
});
const cargarEspia = vi.mocked(cargarContenido);
const generarEspia = vi.mocked(generarSalida);

const entornos: Entorno[] = [];
const carpetas: string[] = [];
const nuevo = (estado: EstadoAnterior): Entorno => {
  const e = crearEntorno(estado);
  entornos.push(e);
  return e;
};
const carpetaTemporal = (): string => {
  const c = mkdtempSync(join(tmpdir(), 'teletexto-ingesta-cli-'));
  carpetas.push(c);
  return c;
};
beforeEach(() => {
  cargarEspia.mockClear();
  generarEspia.mockClear();
});
afterEach(() => {
  for (const e of entornos.splice(0)) e.limpiar();
  for (const c of carpetas.splice(0)) rmSync(c, { recursive: true, force: true });
});

interface Corrida {
  codigo: number;
  stdout: string[];
  stderr: string[];
}
async function correr(args: string[], extra: DependenciasCli = {}): Promise<Corrida> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const codigo = await ejecutarIngesta(args, {
    stdout: (l) => void stdout.push(l),
    stderr: (l) => void stderr.push(l),
    ahora: () => T1,
    pid: 4242,
    equipo: 'equipo-de-prueba',
    procesoExiste: () => false,
    ...extra,
  });
  return { codigo, stdout, stderr };
}
const ultima = (c: Corrida): string => c.stdout[c.stdout.length - 1] ?? '';
const sinCambios = (env: Entorno): void => {
  expect(igualesMapas(arbolDe(env.dist), env.anterior)).toBe(true);
  expect(residuosEn(env.base)).toEqual([]);
};

describe('códigos de salida', () => {
  it('son 0, 1, 2, 4 y 5 (el 3 no se usa)', () => {
    expect(CODIGOS_DE_SALIDA).toEqual({ PUBLICADO: 0, CONTENIDO_INVALIDO: 1, PRECONDICION_FALLIDA: 2, FALLIDO_ANTERIOR_CONSERVADA: 4, FALLIDO_RECUPERACION_MANUAL: 5 });
    expect(Object.values(CODIGOS_DE_SALIDA)).not.toContain(3);
  });
});

describe('ejecutarIngesta: publicación correcta', () => {
  it('0, estado PUBLICADO_COMPLETO como última línea y limpieza completa informada', async () => {
    const env = nuevo('vite');
    const c = await correr(['--salida', env.dist]);
    expect(c.codigo, c.stderr.join('\n')).toBe(0);
    expect(ultima(c)).toBe('RESULTADO: PUBLICADO_COMPLETO');
    expect(c.stdout.join('\n')).toContain('Limpieza completa');
    expect(c.stderr).toEqual([]);
    expect(igualesMapas(arbolDe(env.dist), arbolNuevoEsperado(T1))).toBe(true);
    const manifiesto = JSON.parse(readFileSync(join(env.dist, 'manifest.json'), 'utf8')) as { generadoEn: string };
    expect(manifiesto.generadoEn).toBe(new Date(T1).toISOString().replace('.000Z', 'Z')); // UTC ISO 8601 sin milisegundos
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('carga el contenido una sola vez y genera la salida una sola vez con ESE contenido', async () => {
    const env = nuevo('vite');
    const c = await correr(['--salida', env.dist]);
    expect(c.codigo).toBe(0);
    expect(cargarEspia).toHaveBeenCalledTimes(1);
    expect(generarEspia).toHaveBeenCalledTimes(1);
    const cargado = await cargarEspia.mock.results[0]!.value;
    expect(cargado.ok).toBe(true);
    // El conjunto que recibe generarSalida es la misma instancia que devolvió la carga: las alertas no se vuelven a leer.
    expect(generarEspia.mock.calls[0]![0].contenido).toBe(cargado.valor);
    expect(generarEspia.mock.calls[0]![0].contenido.alertas).toBe(cargado.valor.alertas);
    // Y la carga recibe solo el conector de prueba, con su identidad honesta.
    expect(cargarEspia.mock.calls[0]![0].conectores.map((x) => x.id as string)).toEqual(['prueba']);
  });

  it('--ayuda muestra el uso y sale con 0 sin tocar nada', async () => {
    const c = await correr(['--ayuda']);
    expect(c.codigo).toBe(0);
    expect(c.stdout.join('\n')).toContain('Uso:');
    expect(cargarEspia).not.toHaveBeenCalled();
  });
});

describe('ejecutarIngesta: contenido inválido (1)', () => {
  const copiaDeDatos = (modificar: (carpeta: string) => void): string => {
    const carpeta = carpetaTemporal();
    cpSync(join(RAIZ, 'data', 'prueba'), carpeta, { recursive: true });
    modificar(carpeta);
    return carpeta;
  };

  it.each([
    ['una página con JSON roto', (d: string) => writeFileSync(join(d, '200.json'), '{"numero":')],
    ['un archivo de alertas que no cumple el esquema', (d: string) => writeFileSync(join(d, 'alertas.json'), '{"x":1}\n')],
    ['un archivo vacío', (d: string) => writeFileSync(join(d, '101.json'), '')],
  ])('%s: sale con 1, la falla se registra como [prueba] y no se toca la salida', async (_n, modificar) => {
    const env = nuevo('publicada');
    const datos = copiaDeDatos(modificar);
    const c = await correr(['--salida', env.dist, '--datos', datos]);
    expect(c.codigo, c.stderr.join('\n')).toBe(1);
    expect(ultima(c)).toBe('RESULTADO: CONTENIDO_INVALIDO');
    const errores = c.stderr.join('\n');
    expect(errores).toContain('FALLA [prueba]');
    expect(errores).not.toMatch(/\[(senamhi|indeci|midagri)\]/);
    sinCambios(env);
  });

  it('falta un archivo de datos: sale con 1 por contenido incoherente y no se toca la salida', async () => {
    const env = nuevo('publicada');
    const datos = copiaDeDatos((d) => rmSync(join(d, '400.json')));
    const c = await correr(['--salida', env.dist, '--datos', datos]);
    expect(c.codigo, c.stderr.join('\n')).toBe(1);
    expect(ultima(c)).toBe('RESULTADO: CONTENIDO_INVALIDO');
    expect(c.stderr.join('\n')).toContain('Falta la página 400');
    sinCambios(env);
  });

  it('una carpeta de datos que no existe sale con 1 y no toca la salida', async () => {
    const env = nuevo('publicada');
    const c = await correr(['--salida', env.dist, '--datos', join(carpetaTemporal(), 'no-existe')]);
    expect(c.codigo, c.stderr.join('\n')).toBe(1);
    expect(c.stderr.join('\n')).toContain('FALLA [prueba]');
    sinCambios(env);
  });

  it('una carga que lanza una excepción inesperada sale con 2 y no toca la salida', async () => {
    const env = nuevo('publicada');
    cargarEspia.mockRejectedValueOnce(new Error('explotó la carga'));
    const c = await correr(['--salida', env.dist]);
    expect(c.codigo).toBe(2);
    expect(c.stderr.join('\n')).toContain('explotó la carga');
    expect(ultima(c)).toBe('RESULTADO: PRECONDICION_FALLIDA');
    sinCambios(env);
  });

  it('un contenido incoherente detectado al generar sale con 1; una geometría inválida, con 2', async () => {
    const env = nuevo('publicada');
    generarEspia.mockReturnValueOnce({ ok: false, error: { tipo: 'contenido', mensajes: ['las páginas no concuerdan'] } });
    const a = await correr(['--salida', env.dist]);
    expect(a.codigo).toBe(1);
    expect(a.stderr.join('\n')).toContain('las páginas no concuerdan');
    sinCambios(env);
    generarEspia.mockReturnValueOnce({ ok: false, error: { tipo: 'geometria', mensajes: ['faltan departamentos'] } });
    const b = await correr(['--salida', env.dist]);
    expect(b.codigo).toBe(2);
    sinCambios(env);
  });
});

describe('ejecutarIngesta: uso y precondiciones (2)', () => {
  it.each([
    ['un argumento desconocido', ['--nada']],
    ['--salida sin valor', ['--salida']],
    ['--salida seguida de otra opción', ['--salida', '--geo', 'x']],
    ['--geo sin valor', ['--geo']],
    ['--datos sin valor', ['--datos']],
    ['un argumento suelto', ['dist']],
  ])('%s: sale con 2 y no carga nada', async (_n, args) => {
    const c = await correr(args);
    expect(c.codigo).toBe(2);
    expect(ultima(c)).toBe('RESULTADO: PRECONDICION_FALLIDA');
    expect(c.stderr.join('\n')).toContain('Uso:');
    expect(cargarEspia).not.toHaveBeenCalled();
  });

  it.each([
    ['una geometría que no es la del mapa', () => {
      const f = join(carpetaTemporal(), 'geo.json');
      writeFileSync(f, '{}\n');
      return f;
    }],
    ['una geometría que no existe', () => join(carpetaTemporal(), 'no-existe.json')],
    ['una geometría truncada', () => {
      const f = join(carpetaTemporal(), 'geo.json');
      writeFileSync(f, GEO_REAL.subarray(0, 1000));
      return f;
    }],
  ])('%s: sale con 2 y la salida no cambia', async (_n, crear) => {
    const env = nuevo('publicada');
    const c = await correr(['--salida', env.dist, '--geo', crear()]);
    expect(c.codigo, c.stderr.join('\n')).toBe(2);
    expect(ultima(c)).toBe('RESULTADO: PRECONDICION_FALLIDA');
    sinCambios(env);
  });

  it('sin compilación de Vite en la salida (modo normal) sale con 2 y pide npm run build', async () => {
    const env = nuevo('ninguna');
    const c = await correr(['--salida', env.dist]);
    expect(c.codigo).toBe(2);
    expect(c.stderr.join('\n')).toContain('npm run build');
    expect(existsSync(env.dist)).toBe(false);
  });

  it('--solo-contenido sobre una salida con index.html sale con 2', async () => {
    const env = nuevo('vite');
    const c = await correr(['--salida', env.dist, '--solo-contenido']);
    expect(c.codigo).toBe(2);
    sinCambios(env);
  });

  it('--solo-contenido sin index.html publica y advierte DISTRIBUCIÓN INCOMPLETA', async () => {
    const env = nuevo('ninguna');
    const c = await correr(['--salida', env.dist, '--solo-contenido']);
    expect(c.codigo, c.stderr.join('\n')).toBe(0);
    expect(c.stderr.join('\n')).toContain('DISTRIBUCIÓN INCOMPLETA');
    expect(existsSync(join(env.dist, 'index.html'))).toBe(false);
    expect(existsSync(join(env.dist, 'manifest.json'))).toBe(true);
  });

  it('un bloqueo de otro proceso vivo sale con 2 y no modifica nada', async () => {
    const env = nuevo('vite');
    const lock = `${env.dist}.lock`;
    cpSync(join(RAIZ, 'package.json'), join(env.base, 'ajeno.json'));
    const { mkdirSync } = await import('node:fs');
    mkdirSync(lock);
    writeFileSync(join(lock, 'propietario.json'), `${JSON.stringify({ pid: 9, equipo: 'equipo-de-prueba', iniciadoEn: 'ayer' })}\n`);
    const c = await correr(['--salida', env.dist], { procesoExiste: () => true });
    expect(c.codigo).toBe(2);
    expect(c.stderr.join('\n')).toMatch(/en marcha|bloqueo/);
    expect(igualesMapas(arbolDe(env.dist), env.anterior)).toBe(true);
    expect(readdirSync(env.base).sort()).toEqual(['ajeno.json', 'dist', 'dist.lock']);
  });
});

describe('ejecutarIngesta: fallos de publicación (4, 5) y residuos', () => {
  it('falla P2 con restauración correcta: 4 y la anterior conservada', async () => {
    const env = nuevo('publicada');
    const { fs } = instrumentar(fsReal, { falla: (l) => (l.op === 'rename' && l.ruta === `${env.dist}.tmp -> ${env.dist}` ? errorDeDisco('EIO') : undefined) });
    const c = await correr(['--salida', env.dist], { fs });
    expect(c.codigo, c.stderr.join('\n')).toBe(4);
    expect(ultima(c)).toBe('RESULTADO: FALLIDO_ANTERIOR_CONSERVADA');
    expect(c.stdout.join('\n')).not.toContain('Limpieza completa');
    sinCambios(env);
  });

  it('falla P2 y falla la restauración: 5, con instrucciones de recuperación manual', async () => {
    const env = nuevo('publicada');
    const { fs } = instrumentar(fsReal, {
      falla: (l) => (l.op === 'rename' && (l.ruta === `${env.dist}.tmp -> ${env.dist}` || l.ruta === `${env.dist}.old -> ${env.dist}`) ? errorDeDisco('EIO') : undefined),
    });
    const c = await correr(['--salida', env.dist], { fs });
    expect(c.codigo).toBe(5);
    expect(ultima(c)).toBe('RESULTADO: FALLIDO_RECUPERACION_MANUAL');
    const errores = c.stderr.join('\n');
    expect(errores).toContain('RECUPERACIÓN MANUAL NECESARIA');
    expect(errores).toContain(`${env.dist}.old`);
    expect(c.stdout.join('\n')).not.toContain('Limpieza completa');
    // La siguiente ejecución normal lo repara solo.
    const reparada = await correr(['--salida', env.dist]);
    expect(reparada.codigo, reparada.stderr.join('\n')).toBe(0);
    expect(ultima(reparada)).toBe('RESULTADO: PUBLICADO_COMPLETO');
    expect(igualesMapas(arbolDe(env.dist), arbolNuevoEsperado(T1))).toBe(true);
  });

  it('quedan residuos: sale con 0 pero con ADVERTENCIA, enumera los residuos y NO informa limpieza completa', async () => {
    const env = nuevo('publicada');
    const { fs } = instrumentar(fsReal, { falla: (l) => (l.op === 'rm' && l.ruta === `${env.dist}.old` ? errorDeDisco('EIO') : undefined) });
    const c = await correr(['--salida', env.dist], { fs });
    expect(c.codigo, c.stderr.join('\n')).toBe(0);
    expect(ultima(c)).toBe('RESULTADO: PUBLICADO_CON_RESIDUOS');
    const errores = c.stderr.join('\n');
    expect(errores).toContain('ADVERTENCIA');
    expect(errores).toContain(`  - ${env.dist}.old`);
    expect(errores).toContain('NO es una limpieza completa');
    expect(c.stdout.join('\n')).not.toMatch(/limpieza completa/i);
    expect(igualesMapas(arbolDe(env.dist), arbolNuevoEsperado(T1))).toBe(true);
  });
});

describe('la CLI como proceso real', () => {
  const cli = (...args: string[]) => spawnSync(process.execPath, [join(RAIZ, 'tools', 'ingest', 'cli.ts'), ...args], { cwd: RAIZ, encoding: 'utf8', env: { ...process.env, CI: '' } });

  it('--ayuda sale con 0', () => {
    const r = cli('--ayuda');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Uso:');
  });

  it('un argumento inválido sale con 2 y deja la línea RESULTADO', () => {
    const r = cli('--nada');
    expect(r.status).toBe(2);
    expect(r.stdout.trim().split('\n').pop()).toBe('RESULTADO: PRECONDICION_FALLIDA');
  });

  it('una salida sin compilación de Vite sale con 2 sin crear nada', () => {
    const base = carpetaTemporal();
    const r = cli('--salida', join(base, 'dist'));
    expect(r.status).toBe(2);
    expect(readdirSync(base)).toEqual([]);
  });
});
