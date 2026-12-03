// Ejecución de Gitleaks (tarea 14.5, Requisito 15.4). Falla de forma segura: si el binario falta, tiene otra versión, no se puede
// ejecutar o no analiza nada, el resultado es un error. Nunca se interpreta como "sin secretos".
//
// No usa exclusiones propias ni línea base. Siempre pasa `--config .gitleaks.toml`, `--redact` (los registros de CI no muestran
// valores) e `--ignore-gitleaks-allow` (los comentarios `gitleaks:allow` en el código no ocultan nada). Rechaza un
// `.gitleaksignore` en la raíz por la misma razón.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ARCHIVOS_DE_EXCLUSION_PROHIBIDOS,
  ARCHIVO_CONFIG_GITLEAKS,
  CODIGO_SALIDA_SECRETOS,
  VARIABLE_BINARIO_GITLEAKS,
  VERSION_GITLEAKS,
} from './constantes.ts';
import { fallo, ok, type Resultado } from './result.ts';

export type CodigoErrorGitleaks =
  | 'no_encontrado'
  | 'version_distinta'
  | 'no_ejecutable'
  | 'configuracion_ausente'
  | 'exclusion_no_autorizada'
  | 'objetivo_inexistente'
  | 'fallo_ejecucion'
  | 'secretos_detectados'
  | 'nada_analizado';

export interface HallazgoGitleaks {
  readonly regla: string;
  readonly archivo: string;
  readonly linea: number;
  /** Primeros 8 caracteres del commit, solo en el modo `git`. */
  readonly commit?: string;
}

export interface ErrorGitleaks {
  readonly codigo: CodigoErrorGitleaks;
  readonly mensaje: string;
  readonly hallazgos?: readonly HallazgoGitleaks[];
}

export interface Ejecucion {
  readonly estado: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Mensaje del sistema cuando el proceso no pudo iniciarse (por ejemplo ENOENT). */
  readonly errorInicio?: string;
}
export type Ejecutor = (comando: string, argumentos: readonly string[], opciones: { readonly cwd: string; readonly tiempoLimiteMs: number }) => Ejecucion;

export const TIEMPO_LIMITE_GITLEAKS_MS = 120_000;

export const ejecutorReal: Ejecutor = (comando, argumentos, opciones) => {
  const r = spawnSync(comando, [...argumentos], { cwd: opciones.cwd, encoding: 'utf8', timeout: opciones.tiempoLimiteMs, windowsHide: true });
  return {
    estado: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    ...(r.error === undefined ? {} : { errorInicio: `${(r.error as NodeJS.ErrnoException).code ?? 'ERROR'}: ${r.error.message}` }),
  };
};

/** Binario indicado por `GITLEAKS_BIN`, o `gitleaks` en el PATH. */
export function rutaDelBinario(entorno: Readonly<Record<string, string | undefined>>): string {
  const indicada = entorno[VARIABLE_BINARIO_GITLEAKS];
  return indicada !== undefined && indicada.trim().length > 0 ? indicada.trim() : 'gitleaks';
}

const INSTRUCCIONES_INSTALACION =
  `Instale Gitleaks ${VERSION_GITLEAKS} y verifique su SHA-256 (ver tools/ci/constantes.ts y .github/workflows/seguridad.yml). ` +
  `Indique su ruta con la variable ${VARIABLE_BINARIO_GITLEAKS} o agréguelo al PATH.`;

/** Comprueba que el binario existe, se ejecuta y es exactamente la versión fijada. */
export function comprobarBinario(binario: string, ejecutar: Ejecutor, cwd: string): Resultado<string, ErrorGitleaks> {
  const r = ejecutar(binario, ['version'], { cwd, tiempoLimiteMs: 30_000 });
  if (r.errorInicio !== undefined) {
    const noExiste = r.errorInicio.startsWith('ENOENT');
    return fallo({
      codigo: noExiste ? 'no_encontrado' : 'no_ejecutable',
      mensaje: noExiste
        ? `No se encontró el binario de Gitleaks («${binario}»). ${INSTRUCCIONES_INSTALACION}`
        : `No se pudo ejecutar Gitleaks («${binario}»): ${r.errorInicio}`,
    });
  }
  if (r.estado !== 0) {
    return fallo({ codigo: 'no_ejecutable', mensaje: `Gitleaks («${binario}») terminó con código ${String(r.estado)} al pedir su versión.` });
  }
  const version = r.stdout.trim().replace(/^v/, '');
  if (version !== VERSION_GITLEAKS) {
    return fallo({
      codigo: 'version_distinta',
      mensaje: `La versión de Gitleaks es «${version.slice(0, 40)}» y se exige exactamente ${VERSION_GITLEAKS}. ${INSTRUCCIONES_INSTALACION}`,
    });
  }
  return ok(version);
}

export type ModoGitleaks = 'git' | 'dir';

export interface OpcionesEscaneo {
  readonly modo: ModoGitleaks;
  /** Carpeta del repositorio (`git`) o del bundle (`dir`). */
  readonly objetivo: string;
  /** Raíz del repositorio: allí están `.gitleaks.toml` y se buscaría un `.gitleaksignore`. */
  readonly raiz: string;
  readonly binario: string;
  readonly ejecutar: Ejecutor;
}

export interface ResumenEscaneo {
  readonly modo: ModoGitleaks;
  readonly bytes: number;
  /** Solo en el modo `git`. */
  readonly commits?: number;
}

/** Argumentos de Gitleaks. Es una función pura para poder comprobarlos en las pruebas. */
export function argumentosDeEscaneo(modo: ModoGitleaks, objetivo: string, configuracion: string, reporte: string): string[] {
  return [
    modo,
    '--config',
    configuracion,
    '--no-banner',
    '--redact',
    '--ignore-gitleaks-allow',
    '--exit-code',
    String(CODIGO_SALIDA_SECRETOS),
    '--log-level',
    'info',
    '--report-format',
    'json',
    '--report-path',
    reporte,
    objetivo,
  ];
}

/** Lee un entero de la salida de Gitleaks, por ejemplo `scanned ~2404434 bytes`. `undefined` si no está. */
function leerNumero(texto: string, patron: RegExp): number | undefined {
  const m = patron.exec(texto);
  const numero = m?.[1] === undefined ? Number.NaN : Number(m[1]);
  return Number.isFinite(numero) ? numero : undefined;
}

function resumirHallazgos(reporte: string): HallazgoGitleaks[] {
  try {
    const datos: unknown = JSON.parse(reporte);
    if (!Array.isArray(datos)) return [];
    return datos.flatMap((d: unknown): HallazgoGitleaks[] => {
      if (typeof d !== 'object' || d === null) return [];
      const r = d as Record<string, unknown>;
      // Solo se copian la regla, el archivo, la línea y el commit. `Secret`, `Match` y `Line` nunca salen de aquí.
      const base = {
        regla: typeof r['RuleID'] === 'string' ? r['RuleID'] : 'desconocida',
        archivo: typeof r['File'] === 'string' ? r['File'] : 'desconocido',
        linea: typeof r['StartLine'] === 'number' ? r['StartLine'] : 0,
      };
      return [typeof r['Commit'] === 'string' && r['Commit'].length > 0 ? { ...base, commit: r['Commit'].slice(0, 8) } : base];
    });
  } catch {
    return [];
  }
}

/**
 * Ejecuta Gitleaks sobre el historial (`git`) o sobre una carpeta (`dir`). Devuelve un error si hay secretos, si la herramienta
 * falla o si no analizó nada. Quien llama debe haber comprobado el binario con `comprobarBinario`.
 */
export function escanear(opciones: OpcionesEscaneo): Resultado<ResumenEscaneo, ErrorGitleaks> {
  const { modo, objetivo, raiz, binario, ejecutar } = opciones;
  const configuracion = join(raiz, ARCHIVO_CONFIG_GITLEAKS);
  if (!existsSync(configuracion)) {
    return fallo({ codigo: 'configuracion_ausente', mensaje: `Falta ${ARCHIVO_CONFIG_GITLEAKS} en la raíz del repositorio.` });
  }
  for (const prohibido of ARCHIVOS_DE_EXCLUSION_PROHIBIDOS) {
    if (existsSync(join(raiz, prohibido))) {
      return fallo({
        codigo: 'exclusion_no_autorizada',
        mensaje: `Existe ${prohibido} en la raíz. No se aceptan archivos de exclusión: una excepción debe estar en ${ARCHIVO_CONFIG_GITLEAKS}, acotada y justificada.`,
      });
    }
  }
  if (!existsSync(objetivo)) {
    return fallo({ codigo: 'objetivo_inexistente', mensaje: `No existe la carpeta que se debía analizar (${objetivo}).` });
  }

  const carpetaTemporal = mkdtempSync(join(tmpdir(), 'teletexto-gitleaks-'));
  const reporte = join(carpetaTemporal, 'reporte.json');
  try {
    const r = ejecutar(binario, argumentosDeEscaneo(modo, objetivo, configuracion, reporte), { cwd: raiz, tiempoLimiteMs: TIEMPO_LIMITE_GITLEAKS_MS });
    if (r.errorInicio !== undefined) {
      return fallo({ codigo: 'no_ejecutable', mensaje: `No se pudo ejecutar Gitleaks: ${r.errorInicio}` });
    }
    const registro = `${r.stderr}\n${r.stdout}`;
    if (r.estado === CODIGO_SALIDA_SECRETOS) {
      const hallazgos = existsSync(reporte) ? resumirHallazgos(readFileSync(reporte, 'utf8')) : [];
      return fallo({
        codigo: 'secretos_detectados',
        mensaje: `Gitleaks detectó ${hallazgos.length > 0 ? hallazgos.length : 'uno o más'} posible(s) secreto(s). Los valores no se muestran.`,
        hallazgos,
      });
    }
    if (r.estado !== 0) {
      // El registro de error de Gitleaks no incluye secretos (la ejecución usa --redact), pero se recorta por prudencia.
      return fallo({ codigo: 'fallo_ejecucion', mensaje: `Gitleaks terminó con código ${String(r.estado)}: ${registro.trim().slice(0, 300)}` });
    }
    const bytes = leerNumero(registro, /scanned ~(\d+) bytes/);
    const commits = leerNumero(registro, /(\d+) commits? scanned/);
    if (bytes === undefined || bytes <= 0) {
      return fallo({ codigo: 'nada_analizado', mensaje: 'Gitleaks terminó sin errores pero no informó de ningún byte analizado.' });
    }
    if (modo === 'git' && (commits === undefined || commits <= 0)) {
      return fallo({ codigo: 'nada_analizado', mensaje: 'Gitleaks terminó sin errores pero no analizó ningún commit del historial.' });
    }
    return ok({ modo, bytes, ...(modo === 'git' && commits !== undefined ? { commits } : {}) });
  } finally {
    rmSync(carpetaTemporal, { recursive: true, force: true });
  }
}
