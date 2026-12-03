// Ayudas SOLO para las pruebas de la tarea 2.8 de `tools/ingest`. Ningún archivo de producción las importa.
// Todo se escribe en carpetas temporales fuera del repositorio. Nunca se toca `dist/` del proyecto.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cargarContenido } from './cargaConectores.ts';
import type { DependenciasPublicacion, FsOps } from './escritorAtomico.ts';
import { fsReal } from './escritorAtomico.ts';
import { crearConectorDePrueba } from './fuentePrueba.ts';
import { generarSalida, type ArchivoGenerado, type SalidaGenerada } from './generarSalida.ts';
import type { ContentSet } from './tipos.ts';

export const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
export const GEO_REAL: Buffer = readFileSync(join(RAIZ, 'public', 'geo', 'departamentos.json'));

/** Instante de la "versión anterior" y de la "versión nueva" de las pruebas. */
export const T0 = Date.UTC(2026, 10, 20, 12, 0, 0);
export const T1 = Date.UTC(2026, 10, 21, 12, 0, 0);

export const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

async function cargarContenidoReal(): Promise<ContentSet> {
  const carga = await cargarContenido({ conectores: [crearConectorDePrueba()], registrarFalla: () => undefined });
  if (!carga.ok) throw new Error(`Los datos de prueba no cargan: ${JSON.stringify(carga.error.fallas.map((f) => f.error.mensaje))}`);
  return carga.valor;
}
/** `data/prueba/` ya cargado y validado, igual que lo entrega `cargarContenido`. Cada prueba debe tratarlo como de solo lectura. */
export const CONTENIDO_REAL: ContentSet = await cargarContenidoReal();

/** Genera la salida con los datos y la geometría reales. */
const MEMORIA_DE_SALIDAS = new Map<number, SalidaGenerada>();
export function generarReal(ahora: number, contenido: ContentSet = CONTENIDO_REAL, geo: Uint8Array = GEO_REAL): SalidaGenerada {
  // Con los datos y la geometría por omisión el resultado depende solo de `ahora` (generarSalida es pura): se reutiliza.
  const porOmision = contenido === CONTENIDO_REAL && geo === GEO_REAL;
  const guardada = porOmision ? MEMORIA_DE_SALIDAS.get(ahora) : undefined;
  if (guardada !== undefined) return guardada;
  const r = generarSalida({ contenido, geo, ahora });
  if (!r.ok) throw new Error(`No se pudo generar la salida: ${r.error.mensajes.join('; ')}`);
  if (porOmision) MEMORIA_DE_SALIDAS.set(ahora, r.valor);
  return r.valor;
}

/** La compilación de Vite de las pruebas: lo que `dist/` tiene antes de la ingesta. Los contenidos son ficticios y determinista. */
export const ARCHIVOS_VITE: Readonly<Record<string, string>> = {
  'index.html': '<!doctype html><html lang="es"><head><link rel="stylesheet" href="/assets/app-3f2a1b.css"></head><body><div id="app"></div><script type="module" src="/assets/app-9c8d7e.js"></script></body></html>\n',
  '_headers': "/*\n  Content-Security-Policy: default-src 'self'\n  X-Content-Type-Options: nosniff\n",
  'assets/app-9c8d7e.js': 'console.log("aplicación de prueba");\n',
  'assets/app-3f2a1b.css': 'body{margin:0}\n',
  'assets/sub/icono.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>\n',
};

export function escribirArchivos(carpeta: string, archivos: Readonly<Record<string, string | Uint8Array>> | readonly ArchivoGenerado[]): void {
  const entradas: Array<[string, string | Uint8Array]> = Array.isArray(archivos)
    ? (archivos as readonly ArchivoGenerado[]).map((a) => [a.ruta, a.bytes])
    : Object.entries(archivos as Readonly<Record<string, string | Uint8Array>>);
  for (const [ruta, contenido] of entradas) {
    const destino = join(carpeta, ...ruta.split('/'));
    mkdirSync(dirname(destino), { recursive: true });
    writeFileSync(destino, contenido);
  }
}

/** Ruta relativa -> SHA-256 de todos los archivos de una carpeta, o `undefined` si no existe. Usa el disco real. */
export function arbolDe(carpeta: string): Map<string, string> | undefined {
  if (!existsSync(carpeta)) return undefined;
  const mapa = new Map<string, string>();
  const visitar = (relativa: string): void => {
    for (const e of readdirSync(relativa === '' ? carpeta : join(carpeta, relativa), { withFileTypes: true })) {
      const ruta = relativa === '' ? e.name : `${relativa}/${e.name}`;
      if (e.isSymbolicLink()) mapa.set(ruta, 'enlace'); // no se sigue: solo importa que siga ahí
      else if (e.isDirectory()) visitar(ruta);
      else mapa.set(ruta, sha256(readFileSync(join(carpeta, ...ruta.split('/')))));
    }
  };
  visitar('');
  return new Map([...mapa].sort(([a], [b]) => (a < b ? -1 : 1)));
}

export const hashesDe = (archivos: Readonly<Record<string, string | Uint8Array>>): Map<string, string> => new Map(Object.entries(archivos).map(([ruta, c]) => [ruta, sha256(c)]));
export const igualesMapas = (a: ReadonlyMap<string, string> | undefined, b: ReadonlyMap<string, string> | undefined): boolean =>
  a !== undefined && b !== undefined && a.size === b.size && [...a].every(([ruta, hash]) => b.get(ruta) === hash);

export interface Entorno {
  /** Carpeta temporal que contiene `dist` y sus hermanos (`dist.tmp`, `dist.old`, `dist.lock`). */
  base: string;
  dist: string;
  limpiar: () => void;
  /** Huella (ruta -> SHA-256) de `dist` tal como se creó, antes de cualquier ingesta. */
  anterior: Map<string, string> | undefined;
}

export type EstadoAnterior = 'ninguna' | 'vite' | 'publicada';

/**
 * Carpeta temporal con un `dist/` de partida:
 *  - `ninguna`: no hay `dist/`.
 *  - `vite`: solo la compilación de Vite.
 *  - `publicada`: Vite más una ingesta anterior (de T0) con archivos viejos que la nueva debe eliminar (`p/300.json`, `d/obsoleto.json`).
 */
export function crearEntorno(estado: EstadoAnterior): Entorno {
  const base = mkdtempSync(join(tmpdir(), 'teletexto-ingesta-'));
  const dist = join(base, 'dist');
  if (estado !== 'ninguna') {
    escribirArchivos(dist, ARCHIVOS_VITE);
    if (estado === 'publicada') {
      escribirArchivos(dist, generarReal(T0).archivos);
      escribirArchivos(dist, { 'p/300.json': '{"obsoleta":true}\n', 'd/obsoleto.json': '[]\n' });
    }
  }
  return { base, dist, limpiar: () => rmSync(base, { recursive: true, force: true }), anterior: arbolDe(dist) };
}

/** Árbol que debe tener `dist/` tras publicar la versión nueva (T1) sobre la compilación de Vite. */
export function arbolNuevoEsperado(ahora = T1): Map<string, string> {
  const mapa = hashesDe(ARCHIVOS_VITE);
  for (const a of generarReal(ahora).archivos) mapa.set(a.ruta, sha256(a.bytes));
  return new Map([...mapa].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Los directorios temporales hermanos que existen, por nombre. */
export const residuosEn = (base: string): string[] => ['dist.tmp', 'dist.old', 'dist.lock'].filter((nombre) => existsSync(join(base, nombre)));

export function dependencias(fs: FsOps = fsReal, extra: Partial<DependenciasPublicacion> = {}): DependenciasPublicacion {
  return { fs, pid: 4242, equipo: 'equipo-de-prueba', ahoraIso: () => '2026-11-21T12:00:00.000Z', procesoExiste: () => false, ...extra };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Fallos inyectados
// ---------------------------------------------------------------------------------------------------------------------------

export interface Llamada {
  /** Número de operación de disco, desde 1. `esperar` no cuenta. */
  n: number;
  op: Exclude<keyof FsOps, 'esperar'>;
  ruta: string;
}

export const errorDeDisco = (codigo = 'EIO', mensaje = 'fallo de disco inyectado'): Error => Object.assign(new Error(mensaje), { code: codigo });

export interface OpcionesInstrumento {
  /** Si devuelve un error, la operación NO se ejecuta y lanza ese error. */
  falla?: (llamada: Llamada) => Error | undefined;
  /** Se llama justo antes de cada operación (para simular una interrupción). */
  alLlamar?: (llamada: Llamada) => void;
  /** Transforma lo que devuelve `readFile` (para simular una lectura corrupta). */
  alLeer?: (ruta: string, bytes: Buffer) => Buffer;
}

/** Envuelve un `FsOps` contando y, si se pide, haciendo fallar operaciones. `esperar` no duerme: solo registra las esperas. */
export function instrumentar(base: FsOps = fsReal, opciones: OpcionesInstrumento = {}): { fs: FsOps; llamadas: Llamada[]; esperas: number[] } {
  const llamadas: Llamada[] = [];
  const esperas: number[] = [];
  const paso = <A extends unknown[], R>(op: Llamada['op'], ruta: (...a: A) => string, f: (...a: A) => R) =>
    (...argumentos: A): R => {
      const llamada: Llamada = { n: llamadas.length + 1, op, ruta: ruta(...argumentos) };
      llamadas.push(llamada);
      opciones.alLlamar?.(llamada);
      const falla = opciones.falla?.(llamada);
      if (falla !== undefined) throw falla;
      return f(...argumentos);
    };
  const fs: FsOps = {
    mkdir: paso('mkdir', (r: string) => r, (r: string, o?: { recursive?: boolean }) => base.mkdir(r, o)),
    rm: paso('rm', (r: string) => r, (r: string, o?: { recursive?: boolean; force?: boolean }) => base.rm(r, o)),
    rename: paso('rename', (a: string, b: string) => `${a} -> ${b}`, (a: string, b: string) => base.rename(a, b)),
    copyFile: paso('copyFile', (a: string, b: string) => `${a} -> ${b}`, (a: string, b: string) => base.copyFile(a, b)),
    writeFile: paso('writeFile', (r: string, _d: Uint8Array) => r, (r: string, d: Uint8Array) => base.writeFile(r, d)),
    readFile: paso('readFile', (r: string) => r, (r: string) => {
      const bytes = base.readFile(r);
      return opciones.alLeer === undefined ? bytes : opciones.alLeer(r, bytes);
    }),
    readdir: paso('readdir', (r: string) => r, (r: string) => base.readdir(r)),
    lstat: paso('lstat', (r: string) => r, (r: string) => base.lstat(r)),
    fsyncDir: paso('fsyncDir', (r: string) => r, (r: string) => base.fsyncDir(r)),
    esperar: (ms) => void esperas.push(ms),
  };
  return { fs, llamadas, esperas };
}

/** `dist` en la ruta tal como la ve `publicar`, para filtrar llamadas por ruta en las pruebas. */
export const nombreDe = (ruta: string): string => ruta.split(/[\\/]/).pop() ?? ruta;
