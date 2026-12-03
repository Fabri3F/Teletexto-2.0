import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GEO_REAL,
  T1,
  arbolDe,
  arbolNuevoEsperado,
  crearEntorno,
  dependencias,
  errorDeDisco,
  generarReal,
  igualesMapas,
  instrumentar,
  residuosEn,
  sha256,
  type Entorno,
  type EstadoAnterior,
  type Llamada,
} from './ayudas-de-prueba.ts';
import { MARCADOR_TEMPORAL, publicar, type EntradaPublicacion, type ResultadoPublicacion } from './escritorAtomico.ts';

// Validates: Requirements 9.6, 13.2 (si falla cualquier operación de disco, la versión anterior no se pierde y la ejecución siguiente se recupera)
//
// Estas pruebas hacen fallar, una por una, TODAS las operaciones de disco de una publicación y comprueban un invariante: tras el fallo,
//   A) dist/ es exactamente la versión anterior, o
//   B) dist/ es exactamente la versión nueva (con, como mucho, el marcador interno) y dist.old/ conserva la anterior, o
//   C) dist/ no existe y dist.old/ es exactamente la versión anterior.
// En ningún caso se pierde la versión anterior. Después, una ejecución normal (otro proceso, el anterior ya no existe) deja la versión
// nueva publicada y sin residuos.

const entornos: Entorno[] = [];
const nuevo = (estado: EstadoAnterior): Entorno => {
  const e = crearEntorno(estado);
  entornos.push(e);
  return e;
};
afterEach(() => {
  for (const e of entornos.splice(0)) e.limpiar();
});

const entrada = (env: Entorno, soloContenido: boolean): EntradaPublicacion => ({ salida: env.dist, generados: generarReal(T1).archivos, geoOriginal: GEO_REAL, soloContenido });
const sinMarcador = (mapa: Map<string, string> | undefined): Map<string, string> | undefined => (mapa === undefined ? undefined : new Map([...mapa].filter(([ruta]) => ruta !== MARCADOR_TEMPORAL)));
const mismo = (a: ReadonlyMap<string, string> | undefined, b: ReadonlyMap<string, string> | undefined): boolean => (a === undefined && b === undefined) || igualesMapas(a, b);

/** Árbol que debe tener dist/ tras publicar, según el modo. */
const esperadoNuevo = (soloContenido: boolean): Map<string, string> =>
  soloContenido ? new Map(generarReal(T1).archivos.map((a) => [a.ruta, sha256(a.bytes)] as [string, string]).sort(([a], [b]) => (a < b ? -1 : 1))) : arbolNuevoEsperado(T1);

type Situacion = 'A' | 'B' | 'C';
function situacion(env: Entorno, soloContenido: boolean): Situacion | undefined {
  const dist = arbolDe(env.dist);
  const old = arbolDe(`${env.dist}.old`);
  if (mismo(dist, env.anterior)) return 'A';
  // B: la nueva está publicada. dist.old puede haberse borrado ya (publicación completa) o seguir ahí con la anterior exacta.
  if (dist !== undefined && mismo(sinMarcador(dist), esperadoNuevo(soloContenido)) && (old === undefined || mismo(old, env.anterior))) return 'B';
  if (dist === undefined && old !== undefined && mismo(old, env.anterior)) return 'C';
  return undefined;
}

/** Ejecución posterior: otro proceso (el anterior ya no existe) con el disco real y sin fallos. */
function recuperar(env: Entorno, soloContenido: boolean): ResultadoPublicacion {
  return publicar(entrada(env, soloContenido), dependencias(undefined, { pid: 5555, procesoExiste: () => false }));
}
function comprobarRecuperacion(env: Entorno, soloContenido: boolean): void {
  const r = recuperar(env, soloContenido);
  expect(r.estado, JSON.stringify(r)).toBe('PUBLICADO_COMPLETO');
  expect(mismo(arbolDe(env.dist), esperadoNuevo(soloContenido))).toBe(true);
  expect(residuosEn(env.base)).toEqual([]);
}

const configuraciones: Array<{ nombre: string; estado: EstadoAnterior; soloContenido: boolean }> = [
  { nombre: 'sobre una publicación anterior (Vite más contenido viejo)', estado: 'publicada', soloContenido: false },
  { nombre: 'sobre la compilación de Vite', estado: 'vite', soloContenido: false },
  { nombre: 'primera publicación solo-contenido (sin dist/)', estado: 'ninguna', soloContenido: true },
];

describe.each(configuraciones)('barrido de fallos de disco: $nombre', ({ estado, soloContenido }) => {
  it('con un fallo en CADA operación, la versión anterior nunca se pierde y la ejecución siguiente se recupera', () => {
    // Recorrido sin fallos para saber cuántas operaciones hay y comprobar que el recorrido normal es correcto.
    const referencia = nuevo(estado);
    const medicion = instrumentar();
    const r0 = publicar(entrada(referencia, soloContenido), dependencias(medicion.fs));
    expect(r0.estado).toBe('PUBLICADO_COMPLETO');
    const total = medicion.llamadas.length;
    expect(total).toBeGreaterThan(30);

    const resumen: string[] = [];
    for (let k = 1; k <= total; k += 1) {
      const env = nuevo(estado);
      let fallada: Llamada | undefined;
      const { fs } = instrumentar(undefined, {
        falla: (llamada) => {
          if (llamada.n !== k) return undefined;
          fallada = llamada;
          return errorDeDisco('EIO');
        },
      });
      const r = publicar(entrada(env, soloContenido), dependencias(fs));
      const donde = `fallo en la operación ${k}/${total} (${fallada?.op} ${fallada?.ruta.replaceAll(env.base, '<base>')})`;

      const s = situacion(env, soloContenido);
      expect(s, `${donde}: se perdió la versión anterior o dist/ quedó en un estado desconocido. Resultado: ${JSON.stringify(r)}`).toBeDefined();
      // El estado informado debe decir la verdad sobre el disco.
      if (r.estado === 'PUBLICADO_COMPLETO' || r.estado === 'PUBLICADO_CON_RESIDUOS') expect(s, `${donde}: informó publicación sin que dist/ sea la versión nueva`).toBe('B');
      if (r.estado === 'FALLIDO_ANTERIOR_CONSERVADA' || r.estado === 'PRECONDICION_FALLIDA') expect(s, `${donde}: informó la anterior conservada y no lo está`).toBe('A');
      if (r.estado === 'PUBLICADO_COMPLETO') expect(residuosEn(env.base), donde).toEqual([]);
      if (r.estado === 'FALLIDO_RECUPERACION_MANUAL') expect(r.instrucciones.length, donde).toBeGreaterThan(0);
      resumen.push(`${r.estado}/${s}`);

      comprobarRecuperacion(env, soloContenido);
    }
    // El barrido cubre todos los desenlaces importantes, no solo "falla y se conserva".
    const vistos = new Set(resumen.map((x) => x.split('/')[0]));
    expect(vistos.has('FALLIDO_ANTERIOR_CONSERVADA') || vistos.has('PRECONDICION_FALLIDA')).toBe(true);
    expect(vistos.has('PUBLICADO_CON_RESIDUOS')).toBe(true);
  }, 600_000);
});

describe('fallos puntuales de la publicación', () => {
  const rutasDe = (env: Entorno): { dist: string; tmp: string; old: string; lock: string } => ({ dist: env.dist, tmp: `${env.dist}.tmp`, old: `${env.dist}.old`, lock: `${env.dist}.lock` });

  it('EPERM persistente al apartar dist (P1): agota los reintentos y la versión anterior queda intacta', () => {
    const env = nuevo('publicada');
    const { dist, old } = rutasDe(env);
    const { fs, esperas } = instrumentar(undefined, { falla: (l) => (l.op === 'rename' && l.ruta === `${dist} -> ${old}` ? errorDeDisco('EPERM', 'archivo en uso') : undefined) });
    const r = publicar(entrada(env, false), dependencias(fs));
    expect(r.estado).toBe('FALLIDO_ANTERIOR_CONSERVADA');
    expect(r.anterior).toBe('intacta');
    expect(r.mensajes.join(' ')).toContain('Cierre');
    expect(esperas).toEqual([100, 200, 400, 800, 1600]);
    expect(mismo(arbolDe(env.dist), env.anterior)).toBe(true);
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('EPERM transitorio al apartar dist: con reintentos se publica', () => {
    const env = nuevo('publicada');
    const { dist, old } = rutasDe(env);
    let intentos = 0;
    const { fs, esperas } = instrumentar(undefined, {
      falla: (l) => (l.op === 'rename' && l.ruta === `${dist} -> ${old}` && (intentos += 1) <= 2 ? errorDeDisco('EBUSY', 'ocupado un momento') : undefined),
    });
    const r = publicar(entrada(env, false), dependencias(fs));
    expect(r.estado).toBe('PUBLICADO_COMPLETO');
    expect(esperas).toEqual([100, 200]);
    expect(mismo(arbolDe(env.dist), esperadoNuevo(false))).toBe(true);
  });

  it('falla P2 (tmp -> dist): se restaura la anterior y se comprueba contra su huella', () => {
    const env = nuevo('publicada');
    const { dist, tmp } = rutasDe(env);
    const { fs } = instrumentar(undefined, { falla: (l) => (l.op === 'rename' && l.ruta === `${tmp} -> ${dist}` ? errorDeDisco('EIO') : undefined) });
    const r = publicar(entrada(env, false), dependencias(fs));
    expect(r.estado).toBe('FALLIDO_ANTERIOR_CONSERVADA');
    expect(r.anterior).toBe('restaurada');
    expect(mismo(arbolDe(env.dist), env.anterior)).toBe(true);
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('falla P2 sin versión anterior: no hay nada que restaurar y no queda dist ni temporales', () => {
    const env = nuevo('ninguna');
    const { dist, tmp } = rutasDe(env);
    const { fs } = instrumentar(undefined, { falla: (l) => (l.op === 'rename' && l.ruta === `${tmp} -> ${dist}` ? errorDeDisco('EIO') : undefined) });
    const r = publicar(entrada(env, true), dependencias(fs));
    expect(r.estado).toBe('FALLIDO_ANTERIOR_CONSERVADA');
    expect(r.anterior).toBe('inexistente');
    expect(existsSync(env.dist)).toBe(false);
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('falla P2 y también la restauración: recuperación manual, con dist.old intacto y dist.tmp conservado; la siguiente ejecución lo repara', () => {
    const env = nuevo('publicada');
    const { dist, tmp, old } = rutasDe(env);
    const { fs } = instrumentar(undefined, {
      falla: (l) => (l.op === 'rename' && (l.ruta === `${tmp} -> ${dist}` || l.ruta === `${old} -> ${dist}`) ? errorDeDisco('EIO') : undefined),
    });
    const r = publicar(entrada(env, false), dependencias(fs));
    expect(r.estado).toBe('FALLIDO_RECUPERACION_MANUAL');
    expect(r.instrucciones.join(' ')).toContain(old);
    expect(r.mensajes.join(' ')).toContain('Tampoco');
    expect(existsSync(env.dist)).toBe(false);
    expect(mismo(arbolDe(old), env.anterior)).toBe(true); // la versión anterior sigue entera
    expect(existsSync(tmp)).toBe(true); // y la nueva ya verificada también
    expect(r.residuos).toEqual(expect.arrayContaining([tmp, old]));
    comprobarRecuperacion(env, false);
  });

  it('falla el borrado de dist.old: publicado con residuos, nunca "completo"; la siguiente ejecución lo limpia', () => {
    const env = nuevo('publicada');
    const { old } = rutasDe(env);
    const { fs } = instrumentar(undefined, { falla: (l) => (l.op === 'rm' && l.ruta === old ? errorDeDisco('EBUSY_NO', 'no se puede borrar') : undefined) });
    const r = publicar(entrada(env, false), dependencias(fs));
    expect(r.estado).toBe('PUBLICADO_CON_RESIDUOS');
    expect(r.residuos).toContain(old);
    expect(r.avisos.join(' ')).toContain('dist.old');
    expect(mismo(arbolDe(env.dist), esperadoNuevo(false))).toBe(true);
    expect(mismo(arbolDe(old), env.anterior)).toBe(true);
    comprobarRecuperacion(env, false);
  });

  it('falla el borrado del bloqueo: publicado con residuos, y la siguiente ejecución retira el bloqueo huérfano', () => {
    const env = nuevo('vite');
    const { lock } = rutasDe(env);
    const { fs } = instrumentar(undefined, { falla: (l) => (l.op === 'rm' && l.ruta === lock ? errorDeDisco('EIO', 'no se pudo') : undefined) });
    const r = publicar(entrada(env, false), dependencias(fs));
    expect(r.estado).toBe('PUBLICADO_CON_RESIDUOS');
    expect(r.residuos).toContain(lock);
    expect(r.avisos.join(' ')).toContain('bloqueo');
    expect(mismo(arbolDe(env.dist), esperadoNuevo(false))).toBe(true);
    const siguiente = recuperar(env, false);
    expect(siguiente.estado).toBe('PUBLICADO_COMPLETO');
    expect(siguiente.avisos.join(' ')).toContain('huérfano');
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('falla el borrado del marcador en dist/: publicado con residuos que lo nombran; la siguiente ejecución lo elimina', () => {
    const env = nuevo('vite');
    const marcador = join(env.dist, MARCADOR_TEMPORAL);
    const { fs } = instrumentar(undefined, { falla: (l) => (l.op === 'rm' && l.ruta === marcador ? errorDeDisco('EIO') : undefined) });
    const r = publicar(entrada(env, false), dependencias(fs));
    expect(r.estado).toBe('PUBLICADO_CON_RESIDUOS');
    expect(r.residuos).toContain(marcador);
    expect(existsSync(marcador)).toBe(true);
    comprobarRecuperacion(env, false);
    expect(existsSync(marcador)).toBe(false);
  });

  it('una lectura corrupta de lo publicado hace fallar la verificación posterior: recuperación manual, y dist.old NO se borra', () => {
    const env = nuevo('publicada');
    const { dist, tmp } = rutasDe(env);
    let publicado = false;
    const { fs } = instrumentar(undefined, {
      alLlamar: (l) => {
        if (l.op === 'rename' && l.ruta === `${tmp} -> ${dist}`) publicado = true;
      },
      alLeer: (ruta, bytes) => (publicado && ruta === join(dist, 'manifest.json') ? Buffer.concat([bytes, Buffer.from('basura')]) : bytes),
    });
    const r = publicar(entrada(env, false), dependencias(fs));
    expect(r.estado).toBe('FALLIDO_RECUPERACION_MANUAL');
    expect(r.mensajes.join(' ')).toContain('no pasó la verificación');
    expect(r.instrucciones.join(' ')).toContain('.old');
    expect(mismo(arbolDe(`${env.dist}.old`), env.anterior)).toBe(true);
    comprobarRecuperacion(env, false);
  });

  it('ENOSPC al escribir un archivo de dist.tmp: se abandona, se borra el temporal y dist queda intacto', () => {
    const env = nuevo('publicada');
    const { tmp } = rutasDe(env);
    const { fs } = instrumentar(undefined, { falla: (l) => (l.op === 'writeFile' && l.ruta === join(tmp, 'p', '200.json') ? errorDeDisco('ENOSPC', 'no queda espacio') : undefined) });
    const r = publicar(entrada(env, false), dependencias(fs));
    expect(r.estado).toBe('FALLIDO_ANTERIOR_CONSERVADA');
    expect(r.anterior).toBe('intacta');
    expect(r.mensajes.join(' ')).toContain('no queda espacio');
    expect(mismo(arbolDe(env.dist), env.anterior)).toBe(true);
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('ENOSPC y además no se puede borrar dist.tmp: queda como residuo informado, dist intacto', () => {
    const env = nuevo('publicada');
    const { tmp } = rutasDe(env);
    const { fs } = instrumentar(undefined, {
      falla: (l) => (l.op === 'writeFile' && l.ruta === join(tmp, 'p', '200.json') ? errorDeDisco('ENOSPC') : l.op === 'rm' && l.ruta === tmp ? errorDeDisco('EIO') : undefined),
    });
    const r = publicar(entrada(env, false), dependencias(fs));
    expect(r.estado).toBe('FALLIDO_ANTERIOR_CONSERVADA');
    expect(r.residuos).toContain(tmp);
    expect(r.avisos.join(' ')).toContain('residuo');
    expect(mismo(arbolDe(env.dist), env.anterior)).toBe(true);
    comprobarRecuperacion(env, false);
  });

  it('falla mkdir del bloqueo: no se hace nada', () => {
    const env = nuevo('vite');
    const { lock } = rutasDe(env);
    const { fs } = instrumentar(undefined, { falla: (l) => (l.op === 'mkdir' && l.ruta === lock ? errorDeDisco('EACCES', 'sin permiso') : undefined) });
    const r = publicar(entrada(env, false), dependencias(fs));
    expect(r.estado).toBe('PRECONDICION_FALLIDA');
    expect(mismo(arbolDe(env.dist), env.anterior)).toBe(true);
    expect(residuosEn(env.base)).toEqual([]);
  });

  it('falla borrar un dist.tmp de una ejecución anterior: no se publica y dist queda intacto', () => {
    const env = nuevo('vite');
    const { tmp } = rutasDe(env);
    mkdirSync(tmp);
    writeFileSync(join(tmp, MARCADOR_TEMPORAL), '{}\n');
    const { fs } = instrumentar(undefined, { falla: (l) => (l.op === 'rm' && l.ruta === tmp ? errorDeDisco('EIO') : undefined) });
    const r = publicar(entrada(env, false), dependencias(fs));
    expect(r.estado).toBe('FALLIDO_ANTERIOR_CONSERVADA');
    expect(r.mensajes.join(' ')).toContain('No se pudo borrar el temporal');
    expect(readFileSync(join(tmp, MARCADOR_TEMPORAL), 'utf8')).toBe('{}\n');
    expect(mismo(arbolDe(env.dist), env.anterior)).toBe(true);
  });
});
