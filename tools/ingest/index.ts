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
// Tarea 2.8: CLI de ingesta, generación de la salida, manifiesto, bloqueo y escritor de dist/.
export { crearConectorDePrueba, ID_FUENTE_PRUEBA } from './fuentePrueba.ts';
export {
  construirManifiesto,
  printManifiesto,
  RUTA_ALERTAS,
  RUTA_GEO,
  RUTA_MANIFIESTO,
  rutaDePagina,
  rutaEnDisco,
  sha256Hex,
  UMBRALES_MVP,
  validarManifiesto,
  VERSION_MANIFIESTO,
} from './manifiesto.ts';
export {
  generarSalida,
  PROPIEDAD_DE_LA_INGESTA,
  validarGeometria,
  type ArchivoGenerado,
  type EntradaGeneracion,
  type ErrorGeneracion,
  type SalidaGenerada,
} from './generarSalida.ts';
export { adquirirBloqueo, procesoExisteReal, type DependenciasBloqueo, type EstadoProceso, type ResultadoBloqueo } from './bloqueo.ts';
export {
  fsReal,
  MARCADOR_TEMPORAL,
  publicar,
  rutasDeSalida,
  type DependenciasPublicacion,
  type EntradaPublicacion,
  type EstadoPublicacion,
  type FsOps,
  type ResultadoPublicacion,
} from './escritorAtomico.ts';
export { CODIGOS_DE_SALIDA, ejecutarIngesta, type DependenciasCli } from './cli.ts';
