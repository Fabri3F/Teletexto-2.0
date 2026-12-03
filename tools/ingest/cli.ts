// CLI de ingesta (tarea 2.8; Requisitos 2.8, 4.13, 9.6, 9.7, 13.2, 13.7, 14.3, 14.4 y 17.2).
//
// Uso:  node tools/ingest/cli.ts [--salida <dist>] [--datos <carpeta>] [--geo <archivo>] [--solo-contenido]
//   --salida          carpeta de publicación (por defecto dist/). Debe contener la compilación de Vite (index.html).
//   --datos           carpeta con los archivos de datos (por defecto data/prueba/, el conector de prueba del MVP).
//   --geo             geometría del mapa (por defecto public/geo/departamentos.json). Se copia byte a byte.
//   --solo-contenido  publica solo p/, d/, geo/ y manifest.json. Solo si la salida no tiene index.html: es una distribución INCOMPLETA.
//
// Flujo: una sola carga del contenido -> generación completa en memoria -> bloqueo, recuperación, dist.tmp/, verificación y publicación
// (escritorAtomico.ts). Nada se escribe en el disco hasta que todo el contenido está generado y validado.
//
// Códigos de salida (la última línea de la salida es `RESULTADO: <estado>`):
//   0  publicado y verificado (con o sin residuos: si quedan, se advierte y se enumeran, y no se informa limpieza completa)
//   1  contenido o fuente inválidos: no se tocó nada
//   2  uso incorrecto o precondición (base de Vite, geometría, salida insegura, bloqueo ocupado o no demostrable): no se tocó nada
//   4  falló la publicación y la versión anterior se conserva (intacta o restaurada)
//   5  falló la publicación y hace falta recuperación manual (ver las instrucciones impresas)
import { hostname } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cargarContenido, type FallaConector } from './cargaConectores.ts';
import { procesoExisteReal, type EstadoProceso } from './bloqueo.ts';
import { fsReal, publicar, type EstadoPublicacion, type FsOps, type ResultadoPublicacion } from './escritorAtomico.ts';
import { crearConectorDePrueba } from './fuentePrueba.ts';
import { generarSalida } from './generarSalida.ts';
import type { ParseError } from './tipos.ts';

const RAIZ = fileURLToPath(new URL('../../', import.meta.url));

export const CODIGOS_DE_SALIDA = {
  PUBLICADO: 0,
  CONTENIDO_INVALIDO: 1,
  PRECONDICION_FALLIDA: 2,
  FALLIDO_ANTERIOR_CONSERVADA: 4,
  FALLIDO_RECUPERACION_MANUAL: 5,
} as const;

export interface DependenciasCli {
  fs?: FsOps;
  /** Reloj en milisegundos. Solo da `generadoEn` del manifiesto. */
  ahora?: () => number;
  /** Raíz del repositorio, de donde salen las rutas por omisión. */
  raiz?: string;
  stdout?: (linea: string) => void;
  stderr?: (linea: string) => void;
  pid?: number;
  equipo?: string;
  procesoExiste?: (pid: number) => EstadoProceso;
}

interface Argumentos {
  salida: string;
  datos: string | undefined;
  geo: string;
  soloContenido: boolean;
}

const AYUDA = 'Uso: node tools/ingest/cli.ts [--salida <dist>] [--datos <carpeta>] [--geo <archivo>] [--solo-contenido]';

function leerArgumentos(argumentos: readonly string[], raiz: string): Argumentos | string {
  const resultado: Argumentos = { salida: resolve(raiz, 'dist'), datos: undefined, geo: resolve(raiz, 'public', 'geo', 'departamentos.json'), soloContenido: false };
  for (let i = 0; i < argumentos.length; i += 1) {
    const argumento = argumentos[i];
    const valor = (): string | undefined => {
      const siguiente = argumentos[i + 1];
      if (siguiente === undefined || siguiente.startsWith('--')) return undefined;
      i += 1;
      return siguiente;
    };
    if (argumento === '--solo-contenido') resultado.soloContenido = true;
    else if (argumento === '--salida' || argumento === '--datos' || argumento === '--geo') {
      const v = valor();
      if (v === undefined) return `Falta el valor de ${argumento}.`;
      const ruta = isAbsolute(v) ? v : resolve(v);
      if (argumento === '--salida') resultado.salida = ruta;
      else if (argumento === '--datos') resultado.datos = ruta;
      else resultado.geo = ruta;
    } else return `Argumento desconocido: ${String(argumento)}`;
  }
  return resultado;
}

const CODIGO_POR_ESTADO: Record<EstadoPublicacion, number> = {
  PUBLICADO_COMPLETO: CODIGOS_DE_SALIDA.PUBLICADO,
  PUBLICADO_CON_RESIDUOS: CODIGOS_DE_SALIDA.PUBLICADO,
  FALLIDO_ANTERIOR_CONSERVADA: CODIGOS_DE_SALIDA.FALLIDO_ANTERIOR_CONSERVADA,
  FALLIDO_RECUPERACION_MANUAL: CODIGOS_DE_SALIDA.FALLIDO_RECUPERACION_MANUAL,
  PRECONDICION_FALLIDA: CODIGOS_DE_SALIDA.PRECONDICION_FALLIDA,
};

const describirErrorDeParser = (e: ParseError): string => `${e.archivo}${e.campo === undefined ? '' : ` ${e.campo}`}: ${e.regla}${e.causa === undefined ? '' : ` (${e.causa})`}`;

/**
 * Ejecuta la ingesta y devuelve el código de salida. No lanza para los fallos esperados. Toda la salida va a `stdout` y `stderr`
 * inyectables, y todo el disco pasa por `fs`, así que las pruebas pueden inyectar fallos e interrupciones.
 */
export async function ejecutarIngesta(argumentos: readonly string[], dependencias: DependenciasCli = {}): Promise<number> {
  const raiz = dependencias.raiz ?? RAIZ;
  const fs = dependencias.fs ?? fsReal;
  const ahora = dependencias.ahora ?? Date.now;
  const salida = dependencias.stdout ?? ((linea: string) => console.log(linea));
  const error = dependencias.stderr ?? ((linea: string) => console.error(linea));
  const terminar = (estado: string, codigo: number): number => {
    salida(`RESULTADO: ${estado}`);
    return codigo;
  };

  if (argumentos.includes('--ayuda')) {
    salida(AYUDA);
    return 0;
  }
  const leidos = leerArgumentos(argumentos, raiz);
  if (typeof leidos === 'string') {
    error(`${leidos} ${AYUDA}`);
    return terminar('PRECONDICION_FALLIDA', CODIGOS_DE_SALIDA.PRECONDICION_FALLIDA);
  }

  // 1. Una sola carga del contenido. Si una fuente falla, se registra con su identidad y no se toca el disco (Requisito 13.7).
  const conector = crearConectorDePrueba(leidos.datos === undefined ? {} : { directorio: pathToFileURL(`${leidos.datos}/`) });
  let carga: Awaited<ReturnType<typeof cargarContenido>>;
  try {
    carga = await cargarContenido({
      conectores: [conector],
      registrarFalla: (falla: FallaConector) => error(`FALLA [${falla.fuente}] ${falla.error.mensaje}`),
    });
  } catch (excepcion) {
    error(`No se pudo cargar el contenido: ${excepcion instanceof Error ? excepcion.message : String(excepcion)}`);
    return terminar('PRECONDICION_FALLIDA', CODIGOS_DE_SALIDA.PRECONDICION_FALLIDA);
  }
  if (!carga.ok) {
    for (const falla of carga.error.fallas) {
      if (falla.error.tipo === 'contenido_invalido') for (const e of falla.error.errores) error(`  ${describirErrorDeParser(e)}`);
    }
    error('No se publicó nada: dist/ conserva el último contenido válido.');
    return terminar('CONTENIDO_INVALIDO', CODIGOS_DE_SALIDA.CONTENIDO_INVALIDO);
  }

  // 2. Geometría: bytes tal cual.
  let geo: Buffer;
  try {
    geo = fs.readFile(leidos.geo);
  } catch (excepcion) {
    error(`No se pudo leer la geometría (${leidos.geo}): ${excepcion instanceof Error ? excepcion.message : String(excepcion)}`);
    return terminar('PRECONDICION_FALLIDA', CODIGOS_DE_SALIDA.PRECONDICION_FALLIDA);
  }

  // 3. Todo en memoria, antes de tocar la salida.
  const generada = generarSalida({ contenido: carga.valor, geo, ahora: ahora() });
  if (!generada.ok) {
    for (const mensaje of generada.error.mensajes) error(`  ${mensaje}`);
    if (generada.error.tipo === 'geometria') {
      error('La geometría no sirve. No se publicó nada.');
      return terminar('PRECONDICION_FALLIDA', CODIGOS_DE_SALIDA.PRECONDICION_FALLIDA);
    }
    error('El contenido no es coherente. No se publicó nada: dist/ conserva el último contenido válido.');
    return terminar('CONTENIDO_INVALIDO', CODIGOS_DE_SALIDA.CONTENIDO_INVALIDO);
  }

  if (leidos.soloContenido) error('ADVERTENCIA: DISTRIBUCIÓN INCOMPLETA: se publica solo el contenido, sin la aplicación (no hay index.html ni archivos de Vite).');

  // 4. Publicación.
  const resultado: ResultadoPublicacion = publicar(
    { salida: leidos.salida, generados: generada.valor.archivos, geoOriginal: geo, soloContenido: leidos.soloContenido },
    {
      fs,
      pid: dependencias.pid ?? process.pid,
      equipo: dependencias.equipo ?? hostname(),
      ahoraIso: () => new Date(ahora()).toISOString(),
      procesoExiste: dependencias.procesoExiste ?? procesoExisteReal,
    },
  );
  for (const mensaje of resultado.mensajes) (resultado.estado.startsWith('PUBLICADO') ? salida : error)(mensaje);
  for (const aviso of resultado.avisos) error(`AVISO: ${aviso}`);
  if (resultado.estado === 'PUBLICADO_CON_RESIDUOS') {
    error('ADVERTENCIA: la versión nueva está publicada y verificada, pero NO es una limpieza completa. Quedan:');
    for (const residuo of resultado.residuos) error(`  - ${residuo}`);
    error('La ejecución siguiente los recupera o los borra si es seguro.');
  } else if (resultado.residuos.length > 0) {
    error('Quedan estos directorios o archivos sin limpiar:');
    for (const residuo of resultado.residuos) error(`  - ${residuo}`);
  }
  if (resultado.estado === 'FALLIDO_RECUPERACION_MANUAL') {
    error('RECUPERACIÓN MANUAL NECESARIA:');
    for (const paso of resultado.instrucciones) error(`  - ${paso}`);
  }
  if (resultado.estado === 'PUBLICADO_COMPLETO') {
    salida(`Publicadas ${generada.valor.manifiesto.paginas.length} páginas, el conjunto de alertas y la geometría. Limpieza completa.`);
  }
  return terminar(resultado.estado, CODIGO_POR_ESTADO[resultado.estado]);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await ejecutarIngesta(process.argv.slice(2));
}
