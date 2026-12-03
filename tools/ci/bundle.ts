// Verificador del bundle del cliente (tarea 14.5, Requisitos 15.4 y 15.5).
//
// Uso:  node tools/ci/bundle.ts [--dist <carpeta>]      (por defecto `dist/`, que debe estar compilada)
//
// 1. Analiza todos los archivos de `dist/`: claves PEM y JWK privadas, canarios, nombres y valores de variables del servidor,
//    destinos externos, mecanismos de red, y que no haya source maps.
// 2. Hace una compilación temporal con source maps FUERA del repositorio, con canarios en el entorno. Comprueba que ninguna
//    fuga llegue a esa compilación y que todos los módulos del bundle estén aprobados. La carpeta temporal se borra siempre.
// Salida: 0 sin infracciones, 1 con infracciones, 2 si la comprobación no pudo ejecutarse. Cualquier valor distinto de 0 falla CI.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analizarArchivos, analizarFuentes, normalizarFuente, type ArchivoBundle, type Hallazgo } from './analisis.ts';
import { entornoConCanarios } from './constantes.ts';
import { construirCliente } from './construir.ts';
import { fallo, ok, type Resultado } from './result.ts';

const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
const MAXIMO_HALLAZGOS_IMPRESOS = 50;

/** Lee recursivamente todos los archivos de una carpeta (también los que empiezan por punto). Rutas relativas con `/`. */
export function leerArchivos(carpeta: string): ArchivoBundle[] {
  const archivos: ArchivoBundle[] = [];
  const recorrer = (actual: string, prefijo: string): void => {
    for (const entrada of readdirSync(actual, { withFileTypes: true })) {
      const ruta = prefijo === '' ? entrada.name : `${prefijo}/${entrada.name}`;
      if (entrada.isDirectory()) recorrer(join(actual, entrada.name), ruta);
      else if (entrada.isFile()) archivos.push({ ruta, contenido: readFileSync(join(actual, entrada.name), 'utf8') });
    }
  };
  recorrer(carpeta, '');
  return archivos;
}

export function formatearHallazgo(h: Hallazgo): string {
  const lugar = h.linea > 0 ? `${h.archivo}:${h.linea}:${h.columna}` : h.archivo;
  return `  [${h.regla}] ${lugar}: ${h.detalle}`;
}

/**
 * Módulos que declaran los source maps de una compilación, con su ruta relativa a la raíz del repositorio. `carpetaSalida` es
 * la carpeta donde se escribió la compilación: los mapas resuelven sus rutas desde su propia carpeta.
 */
export function fuentesDeMapas(
  archivos: readonly ArchivoBundle[],
  carpetaSalida: string,
  raiz: string,
): Resultado<{ readonly mapas: number; readonly fuentes: Array<{ mapa: string; fuente: string }> }> {
  const fuentes: Array<{ mapa: string; fuente: string }> = [];
  let mapas = 0;
  for (const archivo of archivos) {
    if (!archivo.ruta.endsWith('.map')) continue;
    mapas += 1;
    let datos: unknown;
    try {
      datos = JSON.parse(archivo.contenido);
    } catch {
      return fallo(`El source map ${archivo.ruta} no es JSON válido.`);
    }
    const lista = typeof datos === 'object' && datos !== null ? (datos as { sources?: unknown }).sources : undefined;
    if (!Array.isArray(lista)) return fallo(`El source map ${archivo.ruta} no declara «sources».`);
    const carpetaMapa = dirname(resolve(carpetaSalida, archivo.ruta));
    for (const fuente of lista) {
      if (typeof fuente !== 'string') return fallo(`El source map ${archivo.ruta} tiene una fuente que no es texto.`);
      fuentes.push({ mapa: `[compilación temporal] ${archivo.ruta}`, fuente: normalizarFuente(fuente, carpetaMapa, raiz) });
    }
  }
  return ok({ mapas, fuentes });
}

export interface ResultadoBundle {
  readonly hallazgos: readonly Hallazgo[];
  readonly archivosDist: number;
  readonly archivosTemporales: number;
  readonly mapas: number;
  readonly fuentes: number;
}
export type SalidaBundle = { readonly ok: true; readonly valor: ResultadoBundle } | { readonly ok: false; readonly error: string };

export interface OpcionesBundle {
  readonly raiz: string;
  readonly dist: string;
  readonly entorno: Readonly<Record<string, string | undefined>>;
}

export function verificarBundle(opciones: OpcionesBundle): SalidaBundle {
  // Las compilaciones reciben canarios en lugar de cualquier valor de las variables del servidor. El análisis, en cambio, busca
  // los canarios (por su prefijo) y también los valores reales que tenga el entorno, por si algún día el build los recibiera.
  const entornoDeCanarios = entornoConCanarios(opciones.entorno);
  const hallazgos: Hallazgo[] = [];

  // 1. Artefacto final.
  if (!existsSync(opciones.dist) || !statSync(opciones.dist).isDirectory()) {
    return { ok: false, error: `No existe la carpeta del bundle (${opciones.dist}). Compílela antes con \`node tools/ci/construirConCanarios.ts\`.` };
  }
  const archivosDist = leerArchivos(opciones.dist);
  hallazgos.push(...analizarArchivos(archivosDist, { entorno: opciones.entorno }));

  // 2. Compilación temporal con source maps, fuera del repositorio.
  const temporal = mkdtempSync(join(tmpdir(), 'teletexto-bundle-'));
  try {
    const construccion = construirCliente({ raiz: opciones.raiz, salida: temporal, sourcemap: true, entorno: entornoDeCanarios });
    if (!construccion.ok) return { ok: false, error: construccion.error };
    const archivosTemporales = leerArchivos(temporal);
    for (const h of analizarArchivos(archivosTemporales, { entorno: opciones.entorno, esCompilacionTemporal: true })) {
      hallazgos.push({ ...h, archivo: `[compilación temporal] ${h.archivo}` });
    }
    const extraidas = fuentesDeMapas(archivosTemporales, temporal, opciones.raiz);
    if (!extraidas.ok) return { ok: false, error: extraidas.error };
    hallazgos.push(...analizarFuentes(extraidas.valor.fuentes));
    return {
      ok: true,
      valor: { hallazgos, archivosDist: archivosDist.length, archivosTemporales: archivosTemporales.length, mapas: extraidas.valor.mapas, fuentes: extraidas.valor.fuentes.length },
    };
  } finally {
    rmSync(temporal, { recursive: true, force: true });
  }
}

export function ejecutarBundle(argumentos: readonly string[], entorno: Readonly<Record<string, string | undefined>> = process.env): number {
  let dist = join(RAIZ, 'dist');
  for (let i = 0; i < argumentos.length; i += 1) {
    if (argumentos[i] === '--dist') {
      const valor = argumentos[i + 1];
      if (valor === undefined) {
        console.error('Falta el valor de --dist.');
        return 2;
      }
      dist = resolve(valor);
      i += 1;
    } else {
      console.error(`Argumento desconocido: ${argumentos[i]}`);
      return 2;
    }
  }
  const salida = verificarBundle({ raiz: RAIZ, dist, entorno });
  if (!salida.ok) {
    console.error(`No se pudo comprobar el bundle: ${salida.error}`);
    return 2;
  }
  const { hallazgos, archivosDist, archivosTemporales, mapas, fuentes } = salida.valor;
  console.log(`Bundle analizado: ${archivosDist} archivo(s) en ${dist}.`);
  console.log(`Compilación temporal: ${archivosTemporales} archivo(s), ${mapas} source map(s), ${fuentes} módulo(s) comprobados.`);
  if (hallazgos.length > 0) {
    console.error(`FALLO: ${hallazgos.length} infracción(es) en el bundle del cliente (Requisitos 15.4 y 15.5).`);
    for (const h of hallazgos.slice(0, MAXIMO_HALLAZGOS_IMPRESOS)) console.error(formatearHallazgo(h));
    if (hallazgos.length > MAXIMO_HALLAZGOS_IMPRESOS) console.error(`  ... y ${hallazgos.length - MAXIMO_HALLAZGOS_IMPRESOS} más.`);
    return 1;
  }
  console.log('Bundle sin infracciones.');
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = ejecutarBundle(process.argv.slice(2));
}
