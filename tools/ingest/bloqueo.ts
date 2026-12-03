// Bloqueo de la salida de la ingesta (tarea 2.8, Requisito 13.2): evita que dos procesos limpien, escriban o intercambien
// `dist.tmp/`, `dist.old/` y `dist/` a la vez. Es un directorio `dist.lock/` que se crea con `mkdir` (la creación es atómica: solo un
// proceso la logra) y que lleva `propietario.json` con el proceso y el equipo que lo tomaron.
//
// Un bloqueo ajeno solo se retira si se DEMUESTRA que su propietario ya no existe: el archivo se lee bien, el equipo es este y el
// sistema operativo dice que ese proceso no existe. En cualquier otro caso (archivo ausente, ilegible, de otro equipo, proceso vivo
// o estado dudoso) no se toca nada y se informa. Un propietario ausente puede ser un proceso que acaba de crear el directorio y aún
// no escribió su archivo, así que también se trata como ocupado.
import { join } from 'node:path';
import type { FsOps } from './escritorAtomico.ts';

export const ARCHIVO_PROPIETARIO = 'propietario.json';

export interface Propietario {
  pid: number;
  equipo: string;
  iniciadoEn: string;
}

/** `true` existe, `false` no existe, `'desconocido'` no se pudo determinar (se trata como si existiera). */
export type EstadoProceso = boolean | 'desconocido';

/** Pregunta al sistema operativo si un proceso existe. No lo afecta: la señal 0 solo comprueba. */
export function procesoExisteReal(pid: number): EstadoProceso {
  // Un pid <= 0 se interpretaría como un grupo de procesos: nunca se envía una señal con él.
  if (!Number.isInteger(pid) || pid <= 0) return 'desconocido';
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const codigo = (error as NodeJS.ErrnoException).code;
    if (codigo === 'ESRCH') return false;
    if (codigo === 'EPERM') return true;
    return 'desconocido';
  }
}

export interface DependenciasBloqueo {
  fs: FsOps;
  pid: number;
  equipo: string;
  ahoraIso: () => string;
  procesoExiste: (pid: number) => EstadoProceso;
}

export interface ResultadoLiberacion {
  ok: boolean;
  detalle?: string;
}

export type ResultadoBloqueo =
  | { ok: true; avisos: string[]; liberar: () => ResultadoLiberacion }
  | { ok: false; motivo: 'ocupado' | 'no_demostrable' | 'error'; detalle: string };

const CODIGOS_REINTENTABLES = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** Esperas entre intentos: 100 ms, 200, 400, 800 y 1 600 ms (6 intentos, unos 3 s en total). */
export const ESPERAS_REINTENTO_MS: readonly number[] = [100, 200, 400, 800, 1600];

export const codigoDe = (error: unknown): string | undefined => (typeof error === 'object' && error !== null ? (error as { code?: string }).code : undefined);
export const mensajeDe = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Ejecuta una operación de disco y la repite si falla con `EPERM`, `EBUSY` o `EACCES`, que en Windows suelen ser pasajeros (antivirus,
 * OneDrive, un explorador abierto). Cualquier otro error, o el último intento fallido, se relanza.
 */
export function conReintentos(fs: FsOps, operacion: () => void): void {
  for (let intento = 0; ; intento += 1) {
    try {
      operacion();
      return;
    } catch (error) {
      const espera = ESPERAS_REINTENTO_MS[intento];
      const codigo = codigoDe(error);
      if (espera === undefined || codigo === undefined || !CODIGOS_REINTENTABLES.has(codigo)) throw error;
      fs.esperar(espera);
    }
  }
}

function leerPropietario(fs: FsOps, ruta: string): Propietario | undefined {
  try {
    const dato: unknown = JSON.parse(fs.readFile(join(ruta, ARCHIVO_PROPIETARIO)).toString('utf8'));
    if (typeof dato !== 'object' || dato === null) return undefined;
    const { pid, equipo, iniciadoEn } = dato as Record<string, unknown>;
    if (typeof pid !== 'number' || !Number.isInteger(pid) || typeof equipo !== 'string' || equipo.length === 0 || typeof iniciadoEn !== 'string') return undefined;
    return { pid, equipo, iniciadoEn };
  } catch {
    return undefined;
  }
}

/** Intenta crear el directorio del bloqueo. `false` si ya existe. */
function crear(ruta: string, propietario: Propietario, fs: FsOps): boolean {
  try {
    fs.mkdir(ruta);
  } catch (error) {
    if (codigoDe(error) === 'EEXIST') return false;
    throw error;
  }
  try {
    fs.writeFile(join(ruta, ARCHIVO_PROPIETARIO), Buffer.from(`${JSON.stringify(propietario)}\n`, 'utf8'));
  } catch (error) {
    try {
      fs.rm(ruta, { recursive: true, force: true });
    } catch {
      // Si tampoco se puede borrar, queda un bloqueo sin propietario: la siguiente ejecución lo tratará como "no demostrable".
    }
    throw error;
  }
  return true;
}

/**
 * Toma el bloqueo `ruta`. Con éxito devuelve `liberar`, que solo borra el directorio si sigue siendo de este proceso.
 * Si el bloqueo es de otro proceso, o no se puede demostrar que ya no existe, no modifica nada y explica por qué.
 */
export function adquirirBloqueo(ruta: string, deps: DependenciasBloqueo): ResultadoBloqueo {
  const { fs } = deps;
  const propietario: Propietario = { pid: deps.pid, equipo: deps.equipo, iniciadoEn: deps.ahoraIso() };
  const avisos: string[] = [];

  const entregar = (): ResultadoBloqueo => ({
    ok: true,
    avisos,
    liberar: () => {
      try {
        const actual = leerPropietario(fs, ruta);
        if (actual === undefined || actual.pid !== propietario.pid || actual.iniciadoEn !== propietario.iniciadoEn) {
          return { ok: false, detalle: `El bloqueo ${ruta} ya no es de este proceso, así que no se borra` };
        }
        conReintentos(fs, () => fs.rm(ruta, { recursive: true, force: true }));
        return { ok: true };
      } catch (error) {
        return { ok: false, detalle: `No se pudo borrar el bloqueo ${ruta}: ${mensajeDe(error)}` };
      }
    },
  });

  try {
    if (crear(ruta, propietario, fs)) return entregar();

    // Ya existe: solo se retira si se demuestra que su propietario murió.
    const ajeno = leerPropietario(fs, ruta);
    if (ajeno === undefined) {
      return {
        ok: false,
        motivo: 'no_demostrable',
        detalle: `Existe el bloqueo ${ruta} pero no se puede leer su propietario (puede estar siendo creado ahora mismo). No se modificó nada. Si ningún proceso de la ingesta está en marcha, revise y borre ${ruta} a mano.`,
      };
    }
    if (ajeno.equipo !== deps.equipo) {
      return {
        ok: false,
        motivo: 'no_demostrable',
        detalle: `El bloqueo ${ruta} es del equipo «${ajeno.equipo}» (este es «${deps.equipo}»): no se puede comprobar si su proceso sigue vivo. No se modificó nada.`,
      };
    }
    const estado = deps.procesoExiste(ajeno.pid);
    if (estado !== false) {
      return {
        ok: false,
        motivo: estado === true ? 'ocupado' : 'no_demostrable',
        detalle:
          estado === true
            ? `Otra ingesta está en marcha (proceso ${ajeno.pid}, desde ${ajeno.iniciadoEn}) y tiene el bloqueo ${ruta}. No se modificó nada.`
            : `No se pudo comprobar si el proceso ${ajeno.pid} del bloqueo ${ruta} sigue vivo. No se modificó nada.`,
      };
    }

    // El propietario ya no existe: se aparta el bloqueo con un nombre único (solo un aspirante lo logra) y se toma uno nuevo.
    const apartado = `${ruta}.huerfano-${deps.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      conReintentos(fs, () => fs.rename(ruta, apartado));
    } catch (error) {
      return { ok: false, motivo: 'ocupado', detalle: `No se pudo retirar el bloqueo huérfano ${ruta} (${mensajeDe(error)}). Otro proceso pudo retirarlo antes. No se modificó nada.` };
    }
    // Entre leer el propietario y apartar el directorio, otro aspirante pudo retirar el huérfano y tomar un bloqueo NUEVO. Si lo apartado
    // no es el bloqueo huérfano que se leyó, se devuelve a su lugar y no se toma nada: nunca se arrebata un bloqueo vivo.
    const apartadoAhora = leerPropietario(fs, apartado);
    if (apartadoAhora?.pid !== ajeno.pid || apartadoAhora.iniciadoEn !== ajeno.iniciadoEn || apartadoAhora.equipo !== ajeno.equipo) {
      try {
        fs.rename(apartado, ruta);
      } catch (error) {
        return {
          ok: false,
          motivo: 'ocupado',
          detalle: `Otro proceso tomó el bloqueo ${ruta} mientras se retiraba uno huérfano y no se pudo devolver a su lugar (${mensajeDe(error)}): quedó en ${apartado}. Revíselo a mano.`,
        };
      }
      return { ok: false, motivo: 'ocupado', detalle: `Otro proceso tomó el bloqueo ${ruta} mientras se retiraba uno huérfano. No se modificó nada.` };
    }
    try {
      conReintentos(fs, () => fs.rm(apartado, { recursive: true, force: true }));
    } catch (error) {
      avisos.push(`No se pudo borrar el bloqueo huérfano apartado en ${apartado}: ${mensajeDe(error)}`);
    }
    avisos.push(`Se retiró el bloqueo huérfano del proceso ${ajeno.pid} (ya no existe), tomado el ${ajeno.iniciadoEn}`);
    if (!crear(ruta, propietario, fs)) {
      return { ok: false, motivo: 'ocupado', detalle: `Otro proceso tomó el bloqueo ${ruta} justo después de retirar el huérfano. No se modificó nada.` };
    }
    return entregar();
  } catch (error) {
    return { ok: false, motivo: 'error', detalle: `No se pudo tomar el bloqueo ${ruta}: ${mensajeDe(error)}. No se modificó nada.` };
  }
}
