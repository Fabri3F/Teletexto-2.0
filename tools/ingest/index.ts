// CLI de ingesta (Servicio_Contenido en build). Este módulo expone el Parser_de_Contenido y el
// Pretty_Printer (tarea 2.1) y los conectores con la capa de mapeo de niveles (tarea 2.6). El orquestador
// de resúmenes y el escritor atómico se añaden en las tareas 2.8 y 10.4.
export { err, ok, type Result } from './result.ts';
export {
  loadAll,
  NOMBRE_ARCHIVO_ALERTAS,
  parseAlertas,
  parsePage,
  TAMANO_MAXIMO_ARCHIVO_BYTES,
  validatePageConfig,
} from './parser.ts';
export { printAlertas, printPage } from './printer.ts';
export type { ConfigError, ConfigProblema, ContentSet, FileInput, PageConfig, ParseError } from './tipos.ts';
export {
  conTiempoLimite,
  ErrorTiempoLimite,
  ErrorValorSinMapeo,
  IDS_CONECTOR,
  TIEMPO_LIMITE_CONECTOR_MS,
  validarTiempoLimite,
  type ConectorFuente,
  type IdConector,
  type RegistroCrudo,
} from './conectores.ts';
export { ConectorPrueba, DIRECTORIO_DATOS_PRUEBA, type OpcionesConectorPrueba } from './conectorPrueba.ts';
export {
  cargarTablaMapeo,
  normalizarNivel,
  parsearTablaMapeo,
  RUTA_TABLA_MAPEO,
  verificarNivelesDeAlertas,
  type EntradaEscala,
  type ErrorMapeo,
  type NivelNormalizado,
  type TablaMapeo,
} from './mapeoNiveles.ts';
export { cargarContenido, type ErrorConector, type ErrorDeCarga, type FallaConector, type OpcionesCarga } from './cargaConectores.ts';
