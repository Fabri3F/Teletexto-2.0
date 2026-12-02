// Carga de contenido desde conectores (tarea 2.6; Requisitos 13.6, 13.7 y 13.8). Lee todos los conectores con el tiempo límite de
// 10 s, entrega los archivos al Parser (`loadAll`, todo o nada) y, si algo falla, registra la falla con su fuente, conserva el último
// contenido válido y devuelve el error a quien pidió la carga.
//
// No tiene estado propio: el último contenido válido entra como parámetro y sale sin cambios en el error. Quien llama decide qué
// hacer con él y dónde guardar las fallas (`registrarFalla`). El Parser no sabe nada de los conectores.
import {
  conTiempoLimite,
  ErrorTiempoLimite,
  ErrorValorSinMapeo,
  TIEMPO_LIMITE_CONECTOR_MS,
  validarTiempoLimite,
  type ConectorFuente,
  type IdConector,
  type RegistroCrudo,
} from './conectores.ts';
import type { ErrorMapeo } from './mapeoNiveles.ts';
import { loadAll } from './parser.ts';
import { err, ok, type Result } from './result.ts';
import type { ContentSet, ParseError } from './tipos.ts';

/** Por qué falló la carga de una fuente. Cada caso es distinto y no se mezclan. */
export type ErrorConector =
  /** La fuente falló o devolvió registros con un formato que no es el del contrato. */
  | { tipo: 'falla_conector'; mensaje: string }
  /** La fuente no respondió dentro del tiempo límite. */
  | { tipo: 'tiempo_excedido'; timeoutMs: number; mensaje: string }
  /** Un valor oficial no está en la tabla de mapeo de niveles (o su fuente no tiene escala). */
  | { tipo: 'valor_sin_mapeo'; detalle: ErrorMapeo; mensaje: string }
  /** El valor oficial está en la tabla, pero el nivel o `esMaximo` que declara la alerta no son los de la tabla. */
  | { tipo: 'nivel_inconsistente'; detalle: ErrorMapeo; mensaje: string }
  /** Los archivos de la fuente no pasaron el Parser. Se rechazan completos. */
  | { tipo: 'contenido_invalido'; errores: ParseError[]; mensaje: string };

/** Registro de una falla (Requisito 13.7): la fuente y el error. */
export interface FallaConector {
  fuente: IdConector;
  error: ErrorConector;
}

/** Lo que recibe quien pidió la carga cuando falla. */
export interface ErrorDeCarga {
  /** Una por cada fuente que falló, en el orden de los conectores. Nunca está vacía. */
  fallas: FallaConector[];
  /** El último contenido válido recibido, la misma referencia y sin cambios. `undefined` si no había uno. */
  conservado: ContentSet | undefined;
}

export interface OpcionesCarga {
  /** Al menos uno. */
  conectores: readonly ConectorFuente[];
  /** Se llama una vez por cada falla, en el orden de los conectores, antes de devolver el error. */
  registrarFalla: (falla: FallaConector) => void;
  /** Por omisión, 10 s. */
  timeoutMs?: number;
  /** Último contenido válido cargado, si existe. */
  ultimoValido?: ContentSet;
}

const mensajeDe = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function clasificar(error: unknown): ErrorConector {
  if (error instanceof ErrorTiempoLimite) return { tipo: 'tiempo_excedido', timeoutMs: error.timeoutMs, mensaje: error.message };
  if (error instanceof ErrorValorSinMapeo) {
    const tipo = error.detalle.tipo === 'nivel_inconsistente' ? 'nivel_inconsistente' : 'valor_sin_mapeo';
    return { tipo, detalle: error.detalle, mensaje: error.message };
  }
  return { tipo: 'falla_conector', mensaje: mensajeDe(error) };
}

const esRegistro = (valor: unknown): valor is RegistroCrudo =>
  typeof valor === 'object' && valor !== null && typeof (valor as RegistroCrudo).nombre === 'string' && typeof (valor as RegistroCrudo).texto === 'string';

async function leerConector(conector: ConectorFuente, timeoutMs: number): Promise<Result<RegistroCrudo[], ErrorConector>> {
  try {
    const registros: unknown = await conTiempoLimite(() => conector.leer({ timeoutMs }), timeoutMs);
    if (!Array.isArray(registros) || !registros.every(esRegistro)) {
      return err({ tipo: 'falla_conector', mensaje: 'El conector devolvió registros que no son archivos con nombre y texto' });
    }
    return ok(registros);
  } catch (error) {
    return err(clasificar(error));
  }
}

/** Fuentes que entregaron cada archivo, por nombre. */
function origenesPorArchivo(lecturas: readonly { id: IdConector; registros: RegistroCrudo[] }[]): Map<string, IdConector[]> {
  const origenes = new Map<string, IdConector[]>();
  for (const { id, registros } of lecturas) {
    for (const registro of registros) {
      const ids = origenes.get(registro.nombre) ?? [];
      if (!ids.includes(id)) ids.push(id);
      origenes.set(registro.nombre, ids);
    }
  }
  return origenes;
}

/**
 * Carga el contenido de todos los conectores. Es de todo o nada, como `loadAll`: si una fuente falla, no responde en el tiempo límite
 * o entrega archivos inválidos, no se usa nada de lo leído y el error devuelve el último contenido válido recibido.
 * Cuando un archivo inválido lo entregaron varias fuentes con el mismo nombre, la falla se registra para todas ellas.
 *
 * Lanza `RangeError` si `timeoutMs` no es válido o no hay conectores: son errores de programación, no de la fuente.
 */
export async function cargarContenido(opciones: OpcionesCarga): Promise<Result<ContentSet, ErrorDeCarga>> {
  const { conectores, registrarFalla, ultimoValido } = opciones;
  const timeoutMs = opciones.timeoutMs ?? TIEMPO_LIMITE_CONECTOR_MS;
  validarTiempoLimite(timeoutMs);
  if (conectores.length === 0) throw new RangeError('Se necesita al menos un conector para cargar contenido');

  const lecturas = await Promise.all(conectores.map(async (conector) => ({ id: conector.id, lectura: await leerConector(conector, timeoutMs) })));

  const fallas: FallaConector[] = [];
  const leidos: { id: IdConector; registros: RegistroCrudo[] }[] = [];
  for (const { id, lectura } of lecturas) {
    if (lectura.ok) leidos.push({ id, registros: lectura.valor });
    else fallas.push({ fuente: id, error: lectura.error });
  }

  if (fallas.length === 0) {
    const contenido = loadAll(leidos.flatMap(({ registros }) => registros));
    if (contenido.ok) return ok(contenido.valor);

    // Cada error del Parser lleva el nombre de su archivo: se atribuye a la fuente que lo entregó.
    const origenes = origenesPorArchivo(leidos);
    const porFuente = new Map<IdConector, ParseError[]>();
    for (const error of contenido.error) {
      for (const id of origenes.get(error.archivo) ?? leidos.map((l) => l.id)) porFuente.set(id, [...(porFuente.get(id) ?? []), error]);
    }
    for (const { id } of leidos) {
      const errores = porFuente.get(id);
      if (errores === undefined) continue;
      const archivos = [...new Set(errores.map((e) => e.archivo))].join(', ');
      fallas.push({ fuente: id, error: { tipo: 'contenido_invalido', errores, mensaje: `Los archivos no son válidos (${archivos}). Se rechazaron completos` } });
    }
  }

  for (const falla of fallas) registrarFalla(falla);
  return err({ fallas, conservado: ultimoValido });
}
