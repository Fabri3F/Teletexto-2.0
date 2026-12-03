import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ARCHIVOS_VITE,
  GEO_REAL,
  T0,
  T1,
  arbolDe,
  arbolNuevoEsperado,
  crearEntorno,
  dependencias,
  escribirArchivos,
  generarReal,
  hashesDe,
  igualesMapas,
  instrumentar,
  residuosEn,
  sha256,
  type Entorno,
  type EstadoAnterior,
} from './ayudas-de-prueba.ts';
import { MARCADOR_TEMPORAL, publicar, type EntradaPublicacion, type ResultadoPublicacion } from './escritorAtomico.ts';
import type { ArchivoGenerado } from './generarSalida.ts';

// Validates: Requirements 9.6, 13.2 (escritura en dist.tmp/, verificación y publicación; la versión anterior no se pierde)
//
// Todas las pruebas usan carpetas temporales con el disco real. El intercambio de directorios NO se afirma atómico: se comprueba lo que
// sí se garantiza (la versión anterior se conserva hasta que la nueva está publicada y verificada).

const entornos: Entorno[] = [];
const nuevo = (estado: EstadoAnterior): Entorno => {
  const e = crearEntorno(estado);
  entornos.push(e);
  return e;
};
afterEach(() => {
  for (const e of entornos.splice(0)) e.limpiar();
});

const entrada = (env: Entorno, extra: Partial<EntradaPublicacion> = {}): EntradaPublicacion => ({
  salida: env.dist,
  generados: generarReal(T1).archivos,
  geoOriginal: GEO_REAL,
  soloContenido: false,
  ...extra,
});
const publicarEn = (env: Entorno, extra: Partial<EntradaPublicacion> = {}, deps = dependencias()): ResultadoPublicacion => publicar(entrada(env, extra), deps);
const soloGenerados = (ahora: number): Map<string, string> => new Map(generarReal(ahora).archivos.map((a) => [a.ruta, sha256(a.bytes)]).sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)) as Array<[string, string]>);
const sinCambios = (env: Entorno): void => {
  expect(igualesMapas(arbolDe(env.dist), env.anterior)).toBe(true);
  expect(residuosEn(env.base)).toEqual([]);
};

describe('publicar: primera publicación y sobre una compilación de Vite', () => {
  it('con --solo-contenido y sin dist/, crea dist/ con exactamente los archivos generados y sin residuos', () => {
    const env = nuevo('ninguna');
    const r = publicarEn(env, { soloContenido: true });
    expect(r.estado).toBe('PUBLICADO_COMPLETO');
    expect(r.residuos).toEqual([]);
    expect(r.avisos).toEqual([]);
    expect(igualesMapas(arbolDe(env.dist), soloGenerados(T1))).toBe(true);
    expect(residuosEn(env.base)).toEqual([]);
    expect(existsSync(join(env.dist, MARCADOR_TEMPORAL))).toBe(false);
  });

  it('sobre la compilación de Vite conserva cada archivo de Vite con el mismo hash y agrega el contenido', () => {
    const env = nuevo('vite');
    const r = publicarEn(env);
    expect(r.estado).toBe('PUBLICADO_COMPLETO');
    expect(r.residuos).toEqual([]);
    const despues = arbolDe(env.dist);
    expect(igualesMapas(despues, arbolNuevoEsperado(T1))).toBe(true);
    for (const [ruta, hash] of hashesDe(ARCHIVOS_VITE)) expect(despues?.get(ruta)).toBe(hash);
    expect(despues?.get('assets/sub/icono.svg')).toBe(sha256(ARCHIVOS_VITE['assets/sub/icono.svg'] ?? ''));
    expect(residuosEn(env.base)).toEqual([]);
    expect(existsSync(join(env.dist, MARCADOR_TEMPORAL))).toBe(false);
  });

  it('sobre una publicación anterior reemplaza p/, d/, geo/ y manifest.json y elimina lo obsoleto', () => {
    const env = nuevo('publicada');
    expect(env.anterior?.has('p/300.json')).toBe(true);
    expect(env.anterior?.has('d/obsoleto.json')).toBe(true);
    const r = publicarEn(env);
    expect(r.estado).toBe('PUBLICADO_COMPLETO');
    const despues = arbolDe(env.dist);
    expect(despues?.has('p/300.json')).toBe(false);
    expect(despues?.has('d/obsoleto.json')).toBe(false);
    expect(igualesMapas(despues, arbolNuevoEsperado(T1))).toBe(true);
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('la geometría publicada es idéntica byte a byte a la de origen, y las páginas no la contienen', () => {
    const env = nuevo('vite');
    publicarEn(env);
    expect(readFileSync(join(env.dist, 'geo', 'departamentos.json')).equals(GEO_REAL)).toBe(true);
    // Una página pesa una fracción de la geometría: ninguna la lleva dentro.
    for (const nombre of readdirSync(join(env.dist, 'p'))) expect(readFileSync(join(env.dist, 'p', nombre)).length).toBeLessThan(GEO_REAL.length / 4);
  });

  it('en la ruta normal no hay esperas ni reintentos', () => {
    const env = nuevo('vite');
    const { fs, esperas } = instrumentar();
    expect(publicarEn(env, {}, dependencias(fs)).estado).toBe('PUBLICADO_COMPLETO');
    expect(esperas).toEqual([]);
  });
});

describe('publicar: idempotencia', () => {
  it('publicar dos veces con el mismo instante deja un árbol idéntico', () => {
    const env = nuevo('vite');
    publicarEn(env);
    const primero = arbolDe(env.dist);
    expect(publicarEn(env).estado).toBe('PUBLICADO_COMPLETO');
    expect(igualesMapas(arbolDe(env.dist), primero)).toBe(true);
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('con otro instante solo cambia manifest.json', () => {
    const env = nuevo('vite');
    publicarEn(env, { generados: generarReal(T0).archivos });
    const antes = arbolDe(env.dist);
    expect(publicarEn(env).estado).toBe('PUBLICADO_COMPLETO');
    const despues = arbolDe(env.dist);
    const cambiaron = [...(despues ?? [])].filter(([ruta, hash]) => antes?.get(ruta) !== hash).map(([ruta]) => ruta);
    expect(cambiaron).toEqual(['manifest.json']);
    expect(despues?.size).toBe(antes?.size);
  });
});

describe('publicar: precondiciones (no se toca nada)', () => {
  it('sin index.html en modo normal', () => {
    const env = nuevo('ninguna');
    const r = publicarEn(env);
    expect(r.estado).toBe('PRECONDICION_FALLIDA');
    expect(r.mensajes.join(' ')).toContain('npm run build');
    expect(existsSync(env.dist)).toBe(false);
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('dist/ con contenido de una ingesta pero sin index.html en modo normal', () => {
    const env = nuevo('ninguna');
    escribirArchivos(env.dist, generarReal(T0).archivos);
    env.anterior = arbolDe(env.dist);
    expect(publicarEn(env).estado).toBe('PRECONDICION_FALLIDA');
    sinCambios(env);
  });

  it('--solo-contenido con index.html en dist/ se rechaza', () => {
    const env = nuevo('vite');
    const r = publicarEn(env, { soloContenido: true });
    expect(r.estado).toBe('PRECONDICION_FALLIDA');
    expect(r.mensajes.join(' ')).toContain('index.html');
    sinCambios(env);
  });

  it('--solo-contenido sobre un dist/ de solo contenido lo reemplaza y elimina lo obsoleto', () => {
    const env = nuevo('ninguna');
    escribirArchivos(env.dist, generarReal(T0).archivos);
    escribirArchivos(env.dist, { 'p/300.json': '{}\n' });
    expect(publicarEn(env, { soloContenido: true }).estado).toBe('PUBLICADO_COMPLETO');
    expect(igualesMapas(arbolDe(env.dist), soloGenerados(T1))).toBe(true);
  });

  it('dist es un archivo', () => {
    const env = nuevo('ninguna');
    writeFileSync(env.dist, 'no soy un directorio');
    const r = publicarEn(env, { soloContenido: true });
    expect(r.estado).toBe('PRECONDICION_FALLIDA');
    expect(readFileSync(env.dist, 'utf8')).toBe('no soy un directorio');
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('dist contiene un enlace simbólico (junction): no se copia ni se reemplaza', () => {
    const env = nuevo('vite');
    const objetivo = join(env.base, 'afuera');
    mkdirSync(objetivo);
    writeFileSync(join(objetivo, 'secreto.txt'), 'fuera del proyecto');
    symlinkSync(objetivo, join(env.dist, 'enlace'), 'junction');
    env.anterior = arbolDe(env.dist);
    const r = publicarEn(env);
    expect(r.estado).toBe('PRECONDICION_FALLIDA');
    expect(r.mensajes.join(' ')).toContain('enlaces simbólicos');
    expect(existsSync(join(objetivo, 'secreto.txt'))).toBe(true);
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('dist.tmp ajeno (sin el marcador) no se borra', () => {
    const env = nuevo('vite');
    mkdirSync(`${env.dist}.tmp`);
    writeFileSync(join(`${env.dist}.tmp`, 'importante.txt'), 'de otra persona');
    const r = publicarEn(env);
    expect(r.estado).toBe('PRECONDICION_FALLIDA');
    expect(r.mensajes.join(' ')).toContain(MARCADOR_TEMPORAL);
    expect(readFileSync(join(`${env.dist}.tmp`, 'importante.txt'), 'utf8')).toBe('de otra persona');
    expect(igualesMapas(arbolDe(env.dist), env.anterior)).toBe(true);
    expect(existsSync(`${env.dist}.lock`)).toBe(false); // el bloqueo se liberó
  });

  it('dist.tmp vacío (una ejecución murió antes de escribir el marcador) se borra y se publica', () => {
    const env = nuevo('vite');
    mkdirSync(`${env.dist}.tmp`);
    const r = publicarEn(env);
    expect(r.estado).toBe('PUBLICADO_COMPLETO');
    expect(residuosEn(env.base)).toEqual([]);
    expect(igualesMapas(arbolDe(env.dist), arbolNuevoEsperado(T1))).toBe(true);
  });

  it('dist.tmp que es un archivo no se toca', () => {
    const env = nuevo('vite');
    writeFileSync(`${env.dist}.tmp`, 'archivo');
    expect(publicarEn(env).estado).toBe('PRECONDICION_FALLIDA');
    expect(readFileSync(`${env.dist}.tmp`, 'utf8')).toBe('archivo');
  });

  it('dist.old ajeno (sin manifest.json ni index.html) no se toca', () => {
    const env = nuevo('vite');
    mkdirSync(`${env.dist}.old`);
    writeFileSync(join(`${env.dist}.old`, 'fotos.txt'), 'mis fotos');
    const r = publicarEn(env);
    expect(r.estado).toBe('PRECONDICION_FALLIDA');
    expect(readFileSync(join(`${env.dist}.old`, 'fotos.txt'), 'utf8')).toBe('mis fotos');
    expect(igualesMapas(arbolDe(env.dist), env.anterior)).toBe(true);
  });

  it('un bloqueo de un proceso vivo impide empezar y no se modifica nada', () => {
    const env = nuevo('vite');
    const lock = `${env.dist}.lock`;
    mkdirSync(lock);
    const propietario = `${JSON.stringify({ pid: 7777, equipo: 'equipo-de-prueba', iniciadoEn: '2026-11-21T11:00:00.000Z' })}\n`;
    writeFileSync(join(lock, 'propietario.json'), propietario);
    const r = publicarEn(env, {}, dependencias(undefined, { procesoExiste: () => true }));
    expect(r.estado).toBe('PRECONDICION_FALLIDA');
    expect(r.mensajes.join(' ')).toContain('7777');
    expect(readFileSync(join(lock, 'propietario.json'), 'utf8')).toBe(propietario);
    expect(igualesMapas(arbolDe(env.dist), env.anterior)).toBe(true);
    expect(existsSync(`${env.dist}.tmp`)).toBe(false);
  });

  it('un bloqueo huérfano se retira, se avisa y se publica', () => {
    const env = nuevo('vite');
    const lock = `${env.dist}.lock`;
    mkdirSync(lock);
    writeFileSync(join(lock, 'propietario.json'), `${JSON.stringify({ pid: 7777, equipo: 'equipo-de-prueba', iniciadoEn: '2026-11-21T11:00:00.000Z' })}\n`);
    const r = publicarEn(env, {}, dependencias(undefined, { procesoExiste: () => false }));
    expect(r.estado).toBe('PUBLICADO_COMPLETO');
    expect(r.avisos.join(' ')).toContain('huérfano');
    expect(residuosEn(env.base)).toEqual([]);
    expect(igualesMapas(arbolDe(env.dist), arbolNuevoEsperado(T1))).toBe(true);
  });

  it.each([
    ['una ruta relativa', () => 'dist'],
    ['una carpeta del proyecto (public)', (base: string) => join(base, 'public')],
    ['una carpeta del proyecto (tools)', (base: string) => join(base, 'tools')],
    ['la raíz de un disco', (base: string) => parse(base).root],
    ['una carpeta cuyo padre no existe', (base: string) => join(base, 'no-existe', 'dist')],
  ])('salida insegura: %s', (_nombre, ruta) => {
    const env = nuevo('vite');
    const salida = ruta(env.base);
    // Una carpeta del proyecto con una compilación dentro: solo el nombre prohibido debe impedir que se la reemplace.
    const esDelProyecto = /[\\/](public|tools)$/.test(salida);
    if (esDelProyecto) escribirArchivos(salida, ARCHIVOS_VITE);
    const contenidoDeLaSalida = esDelProyecto ? arbolDe(salida) : undefined;
    const antes = readdirSync(env.base).sort();
    const r = publicar(entrada(env, { salida }), dependencias());
    expect(r.estado).toBe('PRECONDICION_FALLIDA');
    expect(readdirSync(env.base).sort()).toEqual(antes);
    expect(igualesMapas(arbolDe(env.dist), env.anterior)).toBe(true);
    if (esDelProyecto) expect(igualesMapas(arbolDe(salida), contenidoDeLaSalida)).toBe(true);
  });
});

describe('publicar: recuperación de una ejecución interrumpida', () => {
  it('R1: dist ausente y dist.old presente -> se restaura, se publica y no quedan residuos', () => {
    const env = nuevo('vite');
    renameSync(env.dist, `${env.dist}.old`);
    const r = publicarEn(env);
    expect(r.estado).toBe('PUBLICADO_COMPLETO');
    expect(r.mensajes.join(' ')).toContain('restauró');
    expect(igualesMapas(arbolDe(env.dist), arbolNuevoEsperado(T1))).toBe(true);
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('R2: dist publicado y verificable más dist.old -> se borra dist.old y se publica', () => {
    const env = nuevo('publicada');
    cpSync(env.dist, `${env.dist}.old`, { recursive: true });
    const r = publicarEn(env);
    expect(r.estado).toBe('PUBLICADO_COMPLETO');
    expect(r.mensajes.join(' ')).toContain('dist.old');
    expect(igualesMapas(arbolDe(env.dist), arbolNuevoEsperado(T1))).toBe(true);
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('R2: dist que no se puede verificar y dist.old -> no se borra ninguno de los dos', () => {
    const env = nuevo('vite');
    cpSync(env.dist, `${env.dist}.old`, { recursive: true });
    const old = arbolDe(`${env.dist}.old`);
    const r = publicarEn(env);
    expect(r.estado).toBe('PRECONDICION_FALLIDA');
    expect(r.mensajes.join(' ')).toContain('decida a mano');
    expect(igualesMapas(arbolDe(env.dist), env.anterior)).toBe(true);
    expect(igualesMapas(arbolDe(`${env.dist}.old`), old)).toBe(true);
    expect(existsSync(`${env.dist}.lock`)).toBe(false);
  });

  it('un dist.tmp de la ingesta (con marcador) se borra y se publica', () => {
    const env = nuevo('vite');
    const tmp = `${env.dist}.tmp`;
    mkdirSync(join(tmp, 'p'), { recursive: true });
    writeFileSync(join(tmp, MARCADOR_TEMPORAL), '{}\n');
    writeFileSync(join(tmp, 'p', '100.json'), 'a medias');
    const r = publicarEn(env);
    expect(r.estado).toBe('PUBLICADO_COMPLETO');
    expect(r.mensajes.join(' ')).toContain('temporal');
    expect(igualesMapas(arbolDe(env.dist), arbolNuevoEsperado(T1))).toBe(true);
    expect(residuosEn(env.base)).toEqual([]);
  });
});

describe('publicar: la verificación detecta una salida mal generada y conserva la anterior', () => {
  const mutar = (ruta: string, f: (texto: string) => string | Buffer): ArchivoGenerado[] =>
    generarReal(T1).archivos.map((a) => (a.ruta === ruta ? { ...a, bytes: Buffer.from(f(a.bytes.toString('utf8'))) } : a));

  const caso = (nombre: string, extra: () => Partial<EntradaPublicacion>, motivo: RegExp): void => {
    it(nombre, () => {
      const env = nuevo('publicada');
      const r = publicarEn(env, extra());
      expect(r.estado).toBe('FALLIDO_ANTERIOR_CONSERVADA');
      expect(r.anterior).toBe('intacta');
      expect(r.mensajes.join(' ')).toMatch(motivo);
      sinCambios(env);
    });
  };

  caso(
    'manifiesto con un hash adulterado',
    () => ({
      generados: mutar('manifest.json', (t) => {
        const m = JSON.parse(t) as { paginas: Array<{ hash: string }> };
        m.paginas[0]!.hash = 'a'.repeat(64);
        return `${JSON.stringify(m, null, 2)}\n`;
      }),
    }),
    /SHA-256|verificación/,
  );
  caso(
    'manifiesto con bytes declarados distintos',
    () => ({
      generados: mutar('manifest.json', (t) => {
        const m = JSON.parse(t) as { paginas: Array<{ bytes: number }> };
        m.paginas[1]!.bytes += 1;
        return `${JSON.stringify(m, null, 2)}\n`;
      }),
    }),
    /pesa|verificación/,
  );
  caso('geometría de origen distinta de la copiada', () => ({ geoOriginal: Buffer.concat([GEO_REAL, Buffer.from(' ')]) }), /geometr|byte a byte|verificación/i);
  caso('una página alterada después de calcular su hash', () => ({ generados: mutar('p/200.json', (t) => t.replace('"titulo"', '"titulo "')) }), /verificación/);
  caso('un archivo de más en lo generado', () => ({ generados: [...generarReal(T1).archivos, { ruta: 'p/999.json', bytes: Buffer.from('{}\n') }] }), /verificación/);
  caso('manifiesto que no es JSON', () => ({ generados: mutar('manifest.json', () => 'no es json') }), /manifest/);
  caso('alertas que no pasan el Parser', () => ({ generados: mutar('d/alertas.json', () => '{"x":1}\n') }), /verificación/);
});
