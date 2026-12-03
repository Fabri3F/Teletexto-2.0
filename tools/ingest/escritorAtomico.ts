// Escritor de la salida de la ingesta (tarea 2.8; Requisitos 9.6 y 13.2). Escribe el contenido nuevo en `dist.tmp/`, lo verifica leyendo
// los archivos del disco y solo entonces lo publica como `dist/`. Si algo falla, la versión anterior de `dist/` se conserva.
//
// IMPORTANTE: el intercambio de directorios NO es atómico a nivel del sistema operativo. En Windows un directorio no puede renombrarse
// sobre otro existente (ni siquiera vacío), así que la publicación son dos pasos: `dist` -> `dist.old` y `dist.tmp` -> `dist`.
// Entre ellos hay una ventana breve en la que `dist/` no existe. Lo que se garantiza es esto: la versión anterior no se borra hasta que
// la nueva está publicada y verificada, y si el segundo paso falla se restaura la anterior. Si ni siquiera eso es posible, `dist.old/` y
// `dist.tmp/` se conservan y se informa que hace falta recuperación manual. La ejecución siguiente repara una interrupción (paso 2 de `bajoBloqueo`).
//
// Orden: bloqueo (`dist.lock/`) -> recuperación -> comprobación de la base de Vite -> `dist.tmp/` -> verificación -> publicación
// -> verificación de `dist/` -> borrado de `dist.old/` -> liberación del bloqueo. El bloqueo se toma ANTES de recuperar o modificar
// cualquier temporal. Las operaciones de disco pasan por `FsOps` para poder inyectar fallos en las pruebas.
import {
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { Manifiesto, Page } from '@teletexto/modelo';
import { adquirirBloqueo, codigoDe, conReintentos, mensajeDe, type EstadoProceso } from './bloqueo.ts';
import { PROPIEDAD_DE_LA_INGESTA, validarGeometria, type ArchivoGenerado } from './generarSalida.ts';
import { rutaEnDisco, RUTA_MANIFIESTO, sha256Hex, validarManifiesto } from './manifiesto.ts';
import { parseAlertas, parsePage } from './parser.ts';

// ---------------------------------------------------------------------------------------------------------------------------
// Operaciones de disco
// ---------------------------------------------------------------------------------------------------------------------------

export interface EntradaDeDirectorio {
  nombre: string;
  esDirectorio: boolean;
  esArchivo: boolean;
  esEnlace: boolean;
}

export interface EstadoDeRuta {
  esDirectorio: boolean;
  esArchivo: boolean;
  esEnlace: boolean;
}

/** Todo lo que la ingesta hace en el disco. Las pruebas lo sustituyen para inyectar fallos o simular interrupciones. */
export interface FsOps {
  mkdir(ruta: string, opciones?: { recursive?: boolean }): void;
  rm(ruta: string, opciones?: { recursive?: boolean; force?: boolean }): void;
  rename(de: string, a: string): void;
  /** Copia sin sobrescribir: falla si el destino existe. */
  copyFile(de: string, a: string): void;
  /** Crea el archivo (falla si existe), escribe todos los bytes y hace `fsync`. */
  writeFile(ruta: string, datos: Uint8Array): void;
  readFile(ruta: string): Buffer;
  readdir(ruta: string): EntradaDeDirectorio[];
  /** `undefined` si la ruta no existe. No sigue enlaces simbólicos. */
  lstat(ruta: string): EstadoDeRuta | undefined;
  /** Mejor esfuerzo: Windows no permite abrir directorios, y ahí no se hace nada. */
  fsyncDir(ruta: string): void;
  esperar(ms: number): void;
}

export const fsReal: FsOps = {
  mkdir: (ruta, opciones) => void mkdirSync(ruta, opciones),
  rm: (ruta, opciones) => rmSync(ruta, { recursive: opciones?.recursive ?? false, force: opciones?.force ?? false }),
  rename: (de, a) => renameSync(de, a),
  copyFile: (de, a) => copyFileSync(de, a, constants.COPYFILE_EXCL),
  writeFile: (ruta, datos) => {
    const descriptor = openSync(ruta, 'wx');
    try {
      let escritos = 0;
      while (escritos < datos.length) escritos += writeSync(descriptor, datos, escritos, datos.length - escritos);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  },
  readFile: (ruta) => readFileSync(ruta),
  readdir: (ruta) =>
    readdirSync(ruta, { withFileTypes: true }).map((entrada) => ({
      nombre: entrada.name,
      esDirectorio: entrada.isDirectory(),
      esArchivo: entrada.isFile(),
      esEnlace: entrada.isSymbolicLink(),
    })),
  lstat: (ruta) => {
    try {
      const estado = lstatSync(ruta);
      return { esDirectorio: estado.isDirectory(), esArchivo: estado.isFile(), esEnlace: estado.isSymbolicLink() };
    } catch (error) {
      if (codigoDe(error) === 'ENOENT') return undefined;
      throw error;
    }
  },
  fsyncDir: (ruta) => {
    try {
      const descriptor = openSync(ruta, 'r');
      try {
        fsyncSync(descriptor);
      } finally {
        closeSync(descriptor);
      }
    } catch {
      // En Windows no se puede abrir un directorio para sincronizarlo. La durabilidad de sus metadatos no está garantizada ahí.
    }
  },
  esperar: (ms) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
};

// ---------------------------------------------------------------------------------------------------------------------------
// Tipos de la publicación
// ---------------------------------------------------------------------------------------------------------------------------

/** Archivo que la ingesta crea al empezar `dist.tmp/`: sin él, `dist.tmp/` se considera ajeno y no se borra. */
export const MARCADOR_TEMPORAL = '.ingesta-temporal';

export type EstadoPublicacion =
  /** La versión nueva está publicada y verificada, y no queda ningún directorio temporal. */
  | 'PUBLICADO_COMPLETO'
  /** La versión nueva está publicada y verificada, pero quedan residuos (`dist.old/`, `dist.tmp/`, `dist.lock/` u otros). */
  | 'PUBLICADO_CON_RESIDUOS'
  /** No se publicó. La versión anterior está en `dist/` (`anterior`: intacta o restaurada) o no existía. */
  | 'FALLIDO_ANTERIOR_CONSERVADA'
  /** No se publicó y no se puede asegurar `dist/`: hace falta recuperación manual (ver `instrucciones`). */
  | 'FALLIDO_RECUPERACION_MANUAL'
  /** No se hizo nada: la situación no permite empezar (bloqueo, base, salida insegura). */
  | 'PRECONDICION_FALLIDA';

export interface ResultadoPublicacion {
  estado: EstadoPublicacion;
  mensajes: string[];
  avisos: string[];
  /** Rutas que existen al terminar y no deberían: nunca se informa limpieza completa si esta lista no está vacía. */
  residuos: string[];
  /** Pasos para recuperar a mano, solo con `FALLIDO_RECUPERACION_MANUAL`. */
  instrucciones: string[];
  anterior?: 'intacta' | 'restaurada' | 'inexistente';
}

export interface EntradaPublicacion {
  /** Ruta absoluta de `dist/`. */
  salida: string;
  generados: readonly ArchivoGenerado[];
  /** Bytes de la geometría tal como se leyó del origen. */
  geoOriginal: Uint8Array;
  /** Publica solo p/, d/, geo/ y manifest.json. Solo se admite si `salida` no tiene `index.html`. */
  soloContenido: boolean;
}

export interface DependenciasPublicacion {
  fs: FsOps;
  pid: number;
  equipo: string;
  ahoraIso: () => string;
  procesoExiste: (pid: number) => EstadoProceso;
}

export interface RutasDeSalida {
  dist: string;
  tmp: string;
  old: string;
  lock: string;
}

export const rutasDeSalida = (salida: string): RutasDeSalida => ({ dist: salida, tmp: `${salida}.tmp`, old: `${salida}.old`, lock: `${salida}.lock` });

/** Carpetas del proyecto que nunca pueden ser la salida, para que un argumento equivocado no las reemplace. */
const NOMBRES_PROHIBIDOS = new Set(['public', 'data', 'tools', 'apps', 'packages', 'workers', 'src', 'node_modules', '.git', '.github', '.kiro', 'logs']);

// ---------------------------------------------------------------------------------------------------------------------------
// Árboles de archivos
// ---------------------------------------------------------------------------------------------------------------------------

interface Arbol {
  archivos: string[];
  enlaces: string[];
}

/** Rutas relativas (con `/`) de todos los archivos bajo `raiz`, y de los enlaces simbólicos encontrados (que no se recorren). */
function recorrer(fs: FsOps, raiz: string): Arbol {
  const arbol: Arbol = { archivos: [], enlaces: [] };
  const visitar = (relativa: string): void => {
    for (const entrada of fs.readdir(relativa === '' ? raiz : join(raiz, relativa))) {
      const ruta = relativa === '' ? entrada.nombre : `${relativa}/${entrada.nombre}`;
      if (entrada.esEnlace) arbol.enlaces.push(ruta);
      else if (entrada.esDirectorio) visitar(ruta);
      else if (entrada.esArchivo) arbol.archivos.push(ruta);
      else arbol.enlaces.push(ruta);
    }
  };
  visitar('');
  arbol.archivos.sort();
  arbol.enlaces.sort();
  return arbol;
}

/** Ruta relativa -> SHA-256 de cada archivo de `raiz`. */
function huellaDe(fs: FsOps, raiz: string, arbol: Arbol): Map<string, string> {
  return new Map(arbol.archivos.map((ruta) => [ruta, sha256Hex(fs.readFile(join(raiz, ...ruta.split('/'))))]));
}

const primerNombre = (ruta: string): string => ruta.split('/')[0] ?? ruta;

/** Compara el árbol del disco con el esperado: sin archivos de más ni de menos, sin enlaces y con el mismo hash. */
function verificarArbol(fs: FsOps, raiz: string, esperado: ReadonlyMap<string, string>, tolerar: ReadonlySet<string> = new Set()): string[] {
  const problemas: string[] = [];
  const arbol = recorrer(fs, raiz);
  for (const enlace of arbol.enlaces) problemas.push(`${enlace}: es un enlace simbólico o un tipo de archivo no admitido`);
  const reales = huellaDe(fs, raiz, arbol);
  for (const [ruta, hash] of esperado) {
    const real = reales.get(ruta);
    if (real === undefined) problemas.push(`${ruta}: falta en el disco`);
    else if (real !== hash) problemas.push(`${ruta}: el contenido del disco no es el esperado`);
  }
  for (const ruta of reales.keys()) {
    if (!esperado.has(ruta) && !tolerar.has(ruta)) problemas.push(`${ruta}: sobra en el disco`);
  }
  return problemas;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Verificación del contenido leyendo del disco
// ---------------------------------------------------------------------------------------------------------------------------

/** Comprueba que cada archivo que lista el manifiesto existe y tiene el hash y los bytes declarados. */
function verificarArchivosDelManifiesto(fs: FsOps, raiz: string, manifiesto: Manifiesto): string[] {
  const problemas: string[] = [];
  const entradas = [...manifiesto.paginas, ...manifiesto.recursos];
  for (const entrada of entradas) {
    const ruta = rutaEnDisco(entrada.ruta);
    let bytes: Buffer;
    try {
      bytes = fs.readFile(join(raiz, ...ruta.split('/')));
    } catch (error) {
      problemas.push(`${ruta}: no se pudo leer (${mensajeDe(error)})`);
      continue;
    }
    if (bytes.length !== entrada.bytes) problemas.push(`${ruta}: pesa ${bytes.length} bytes y el manifiesto declara ${entrada.bytes}`);
    if (sha256Hex(bytes) !== entrada.hash) problemas.push(`${ruta}: su SHA-256 no coincide con el del manifiesto`);
  }
  return problemas;
}

function leerManifiesto(fs: FsOps, raiz: string): { manifiesto?: Manifiesto; problemas: string[] } {
  let texto: string;
  try {
    texto = fs.readFile(join(raiz, RUTA_MANIFIESTO)).toString('utf8');
  } catch (error) {
    return { problemas: [`${RUTA_MANIFIESTO}: no se pudo leer (${mensajeDe(error)})`] };
  }
  let dato: unknown;
  try {
    dato = JSON.parse(texto);
  } catch (error) {
    return { problemas: [`${RUTA_MANIFIESTO}: no es JSON válido (${mensajeDe(error)})`] };
  }
  const validacion = validarManifiesto(dato);
  return validacion.ok ? { manifiesto: validacion.valor, problemas: [] } : { problemas: validacion.error };
}

/** Verificación mínima de un `dist/` ya publicado: su manifiesto es válido y todos sus archivos coinciden con él. */
function verificarPublicado(fs: FsOps, raiz: string): string[] {
  const { manifiesto, problemas } = leerManifiesto(fs, raiz);
  return manifiesto === undefined ? problemas : verificarArchivosDelManifiesto(fs, raiz, manifiesto);
}

/**
 * Verificación completa del contenido de una salida, siempre leyendo los archivos del disco (no los datos en memoria):
 * manifiesto válido; hash y bytes de cada archivo; cada página y el conjunto de alertas pasan el Parser; los metadatos de las páginas
 * que leen las alertas son los del conjunto; la geometría es idéntica a la de origen y no está en ninguna página.
 */
function verificarContenido(fs: FsOps, raiz: string, geoOriginal: Uint8Array): string[] {
  const { manifiesto, problemas } = leerManifiesto(fs, raiz);
  if (manifiesto === undefined) return problemas;
  problemas.push(...verificarArchivosDelManifiesto(fs, raiz, manifiesto));

  // Una lectura que falla es un problema de verificación, nunca un motivo para saltarse una comprobación en silencio.
  const leer = (ruta: string): Buffer | undefined => {
    try {
      return fs.readFile(join(raiz, ...ruta.split('/')));
    } catch (error) {
      problemas.push(`${ruta}: no se pudo leer para verificar su contenido (${mensajeDe(error)})`);
      return undefined;
    }
  };

  const geometria = validarGeometria(geoOriginal);
  const rutasDeGeometria = geometria.ok ? geometria.valor.rutas : [];
  if (!geometria.ok) problemas.push(...geometria.error);

  const archivoAlertas = leer(rutaEnDisco(manifiesto.recursos[0]?.ruta ?? ''));
  const alertas = archivoAlertas === undefined ? undefined : parseAlertas(archivoAlertas.toString('utf8'), 'd/alertas.json');
  if (alertas !== undefined && !alertas.ok) problemas.push(`d/alertas.json: ${alertas.error.regla}`);
  if (archivoAlertas !== undefined && rutasDeGeometria.some((d) => archivoAlertas.toString('utf8').includes(d))) problemas.push('d/alertas.json contiene geometría del mapa');

  const numeros = new Set<number>();
  for (const entrada of manifiesto.paginas) {
    const ruta = rutaEnDisco(entrada.ruta);
    const bytes = leer(ruta);
    if (bytes === undefined) continue;
    const texto = bytes.toString('utf8');
    const analisis = parsePage(texto, ruta);
    if (!analisis.ok) {
      problemas.push(`${ruta}: ${analisis.error.regla}`);
      continue;
    }
    const page: Page = analisis.valor;
    numeros.add(page.numero);
    if (page.numero !== entrada.numero || page.titulo !== entrada.titulo || page.umbralHoras !== entrada.umbralHoras) {
      problemas.push(`${ruta}: la página no coincide con su entrada del manifiesto (número, título o umbralHoras)`);
    }
    if (rutasDeGeometria.some((d) => texto.includes(d))) problemas.push(`${ruta}: contiene geometría del mapa`);
    if (page.datos === 'alertas') {
      if (page.registros !== undefined) problemas.push(`${ruta}: lee las alertas del conjunto único y no puede traer registros`);
      if (alertas?.ok === true && JSON.stringify(page.metadatos) !== JSON.stringify({ fuente: alertas.valor.metadatos.fuente, publicadoEn: alertas.valor.metadatos.publicadoEn, actualizadoEn: alertas.valor.metadatos.actualizadoEn })) {
        problemas.push(`${ruta}: sus metadatos no son los del conjunto de alertas`);
      }
    }
  }

  // La carpeta p/ contiene exactamente las páginas del manifiesto.
  try {
    const enDisco = fs.readdir(join(raiz, 'p')).map((e) => e.nombre).sort();
    const listadas = manifiesto.paginas.map((p) => rutaEnDisco(p.ruta).slice(2)).sort();
    if (JSON.stringify(enDisco) !== JSON.stringify(listadas)) problemas.push('p/: los archivos del disco no son exactamente las páginas del manifiesto');
  } catch (error) {
    problemas.push(`p/: no se pudo listar (${mensajeDe(error)})`);
  }

  const geoEnDisco = leer(rutaEnDisco(manifiesto.recursos[1]?.ruta ?? ''));
  if (geoEnDisco !== undefined && !geoEnDisco.equals(Buffer.from(geoOriginal))) problemas.push('geo/departamentos.json: no es idéntico, byte a byte, al archivo de origen');
  return problemas;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Publicación
// ---------------------------------------------------------------------------------------------------------------------------

/** Resultado de los pasos bajo bloqueo. `residuosExtra`: archivos sueltos que quedaron y que `residuosDe` no ve. */
type Parcial = Omit<ResultadoPublicacion, 'residuos'> & { residuosExtra?: string[] };

const parcial = (estado: EstadoPublicacion, mensajes: string[], extra: Partial<Parcial> = {}): Parcial => ({ estado, mensajes, avisos: [], instrucciones: [], ...extra });
const precondicion = (mensaje: string): Parcial => parcial('PRECONDICION_FALLIDA', [mensaje, 'No se modificó nada.']);

function comprobarSalida(salida: string, fs: FsOps): string | undefined {
  if (!isAbsolute(salida)) return `La ruta de salida debe ser absoluta (se recibió «${salida}»)`;
  const nombre = basename(salida);
  const padre = dirname(salida);
  if (nombre === '' || padre === salida) return 'La salida no puede ser la raíz de un disco';
  if (NOMBRES_PROHIBIDOS.has(nombre.toLowerCase())) return `«${nombre}» es una carpeta del proyecto y no puede ser la salida de la ingesta`;
  const estadoPadre = fs.lstat(padre);
  if (estadoPadre === undefined || !estadoPadre.esDirectorio) return `No existe la carpeta que debe contener la salida (${padre})`;
  return undefined;
}

/** Borra con reintentos. Devuelve `undefined` si se borró (o no existía) y el mensaje del error si no se pudo. */
function borrar(fs: FsOps, ruta: string): string | undefined {
  try {
    conReintentos(fs, () => fs.rm(ruta, { recursive: true, force: true }));
    return undefined;
  } catch (error) {
    return mensajeDe(error);
  }
}

const sinMarcador = (huella: ReadonlyMap<string, string>): Map<string, string> => new Map([...huella].filter(([ruta]) => ruta !== MARCADOR_TEMPORAL));

/** `modificado` pasa a verdadero justo antes de la primera operación que cambia el disco: sirve para clasificar un error inesperado. */
interface Contexto {
  modificado: boolean;
}

function bajoBloqueo(entrada: EntradaPublicacion, deps: DependenciasPublicacion, rutas: RutasDeSalida, contexto: Contexto): Parcial {
  const { fs } = deps;
  const { dist, tmp, old } = rutas;
  const avisos: string[] = [];
  const mensajes: string[] = [];

  // 1. Estructura de lo que ya existe. Solo lecturas: si algo no es nuestro, se detiene todo sin tocar nada.
  const sDist = fs.lstat(dist);
  const sOld = fs.lstat(old);
  const sTmp = fs.lstat(tmp);
  if (sDist !== undefined && (!sDist.esDirectorio || sDist.esEnlace)) return precondicion(`${dist} existe pero no es un directorio normal`);
  if (sTmp !== undefined) {
    if (!sTmp.esDirectorio || sTmp.esEnlace) return precondicion(`${tmp} existe pero no es un directorio normal`);
    // Un `dist.tmp` VACÍO es el rastro de una ejecución que murió entre crear el directorio y escribir el marcador. Con el bloqueo
    // tomado ningún escritor vivo lo está creando, y un directorio vacío no contiene nada que perder. Con cualquier contenido sin
    // marcador, no se toca.
    const estaVacio = fs.readdir(tmp).length === 0;
    if (!estaVacio && fs.lstat(join(tmp, MARCADOR_TEMPORAL))?.esArchivo !== true) {
      return precondicion(`${tmp} existe y no tiene el marcador ${MARCADOR_TEMPORAL}: no es de la ingesta y no se borra. Revíselo y bórrelo a mano si sobra.`);
    }
  }
  if (sOld !== undefined) {
    if (!sOld.esDirectorio || sOld.esEnlace) return precondicion(`${old} existe pero no es un directorio normal`);
    const pareceUnSitio = fs.lstat(join(old, RUTA_MANIFIESTO))?.esArchivo === true || fs.lstat(join(old, 'index.html'))?.esArchivo === true;
    if (!pareceUnSitio) return precondicion(`${old} existe y no tiene ni manifest.json ni index.html: no parece un respaldo de la ingesta y no se toca.`);
  }

  // 2. Recuperación de una ejecución interrumpida.
  if (sOld !== undefined) {
    if (sDist === undefined) {
      contexto.modificado = true;
      try {
        conReintentos(fs, () => fs.rename(old, dist));
      } catch (error) {
        return parcial('FALLIDO_RECUPERACION_MANUAL', [`Una ejecución anterior se interrumpió y no se pudo restaurar ${old} como ${dist}: ${mensajeDe(error)}`], {
          instrucciones: [`Con ninguna ingesta en marcha, renombre ${old} a ${dist}.`],
        });
      }
      mensajes.push(`Una ejecución anterior se interrumpió: se restauró ${dist} desde ${old}.`);
    } else {
      const problemas = verificarPublicado(fs, dist);
      if (problemas.length > 0) {
        return precondicion(`Existen ${dist} y ${old}, y ${dist} no se puede verificar con su manifiesto (${problemas[0] ?? ''}). No se borró ninguno de los dos; decida a mano cuál conservar.`);
      }
      contexto.modificado = true;
      const fallo = borrar(fs, old);
      if (fallo === undefined) mensajes.push(`Una ejecución anterior dejó ${old}: se borró porque ${dist} está publicado y verificado.`);
      else avisos.push(`No se pudo borrar ${old} (${fallo}). Quedará como residuo.`);
    }
  }
  if (sTmp !== undefined) {
    contexto.modificado = true;
    const fallo = borrar(fs, tmp);
    if (fallo !== undefined) {
      return parcial('FALLIDO_ANTERIOR_CONSERVADA', [`No se pudo borrar el temporal ${tmp} de una ejecución anterior: ${fallo}`], { avisos, anterior: 'intacta' });
    }
    mensajes.push(`Se borró el temporal ${tmp} de una ejecución interrumpida.`);
  }

  // 3. Base de Vite y huella de lo anterior.
  let huellaAnterior: Map<string, string> | undefined;
  const existeDist = fs.lstat(dist) !== undefined;
  if (existeDist) {
    try {
      const arbol = recorrer(fs, dist);
      if (arbol.enlaces.length > 0) return precondicion(`${dist} contiene enlaces simbólicos (${arbol.enlaces.slice(0, 3).join(', ')}): la ingesta no los copia ni los reemplaza.`);
      huellaAnterior = huellaDe(fs, dist, arbol);
    } catch (error) {
      return parcial('FALLIDO_ANTERIOR_CONSERVADA', [`No se pudo leer ${dist}: ${mensajeDe(error)}`, 'No se publicó nada: dist/ conserva la versión anterior.'], { avisos, anterior: 'intacta' });
    }
  }
  const hayAplicacion = huellaAnterior?.has('index.html') === true;
  if (!entrada.soloContenido && !hayAplicacion) {
    return precondicion(
      `No hay una compilación del cliente en ${dist} (falta index.html). Ejecute «npm run build» antes de la ingesta. Con --solo-contenido se publica solo el contenido, sin aplicación.`,
    );
  }
  if (entrada.soloContenido && hayAplicacion) {
    return precondicion(`${dist} contiene la aplicación (index.html): --solo-contenido la reemplazaría por una distribución incompleta. Use el modo normal.`);
  }

  // 4. Construcción de dist.tmp/.
  const esperado = new Map<string, string>();
  const marcador = Buffer.from(`${JSON.stringify({ creadoEn: deps.ahoraIso(), pid: deps.pid })}\n`, 'utf8');
  const crear = (ruta: string, bytes: Uint8Array): void => {
    const partes = ruta.split('/');
    if (partes.length > 1) fs.mkdir(join(tmp, ...partes.slice(0, -1)), { recursive: true });
    fs.writeFile(join(tmp, ...partes), bytes);
  };
  const abandonar = (mensaje: string): Parcial => {
    const fallo = borrar(fs, tmp);
    return parcial('FALLIDO_ANTERIOR_CONSERVADA', [mensaje, 'No se publicó nada: dist/ conserva la versión anterior.'], {
      avisos: fallo === undefined ? avisos : [...avisos, `No se pudo borrar ${tmp} (${fallo}). Quedará como residuo.`],
      anterior: existeDist ? 'intacta' : 'inexistente',
    });
  };
  try {
    contexto.modificado = true;
    fs.mkdir(tmp);
    fs.writeFile(join(tmp, MARCADOR_TEMPORAL), marcador);
    esperado.set(MARCADOR_TEMPORAL, sha256Hex(marcador));
    if (!entrada.soloContenido && huellaAnterior !== undefined) {
      for (const [ruta, hash] of huellaAnterior) {
        // Lo que la ingesta posee (p/, d/, geo/, manifest.json) se reemplaza; el resto de Vite se conserva sin cambios.
        if ((PROPIEDAD_DE_LA_INGESTA as readonly string[]).includes(primerNombre(ruta)) || ruta === MARCADOR_TEMPORAL) continue;
        const partes = ruta.split('/');
        if (partes.length > 1) fs.mkdir(join(tmp, ...partes.slice(0, -1)), { recursive: true });
        fs.copyFile(join(dist, ...partes), join(tmp, ...partes));
        esperado.set(ruta, hash);
      }
    }
    for (const archivo of entrada.generados) {
      crear(archivo.ruta, archivo.bytes);
      esperado.set(archivo.ruta, sha256Hex(archivo.bytes));
    }
    fs.fsyncDir(tmp);
  } catch (error) {
    return abandonar(`No se pudo escribir ${tmp}: ${mensajeDe(error)}`);
  }

  // 5. Verificación de dist.tmp/ leyendo del disco.
  let problemas: string[];
  try {
    problemas = [...verificarArbol(fs, tmp, esperado), ...verificarContenido(fs, tmp, entrada.geoOriginal)];
  } catch (error) {
    return abandonar(`No se pudo verificar ${tmp}: ${mensajeDe(error)}`);
  }
  if (problemas.length > 0) return abandonar(`La salida nueva no pasó la verificación: ${problemas.slice(0, 5).join('; ')}`);

  // 6. Publicación en dos pasos. Entre ellos dist/ no existe: no es un intercambio atómico.
  if (existeDist) {
    try {
      conReintentos(fs, () => fs.rename(dist, old));
    } catch (error) {
      const sugerencia = ['EPERM', 'EBUSY', 'EACCES'].includes(codigoDe(error) ?? '') ? ' Cierre lo que use dist/ (por ejemplo «vite preview» o un explorador de archivos) y repita.' : '';
      return abandonar(`No se pudo apartar la versión anterior (${dist} -> ${old}): ${mensajeDe(error)}.${sugerencia}`);
    }
  }
  try {
    conReintentos(fs, () => fs.rename(tmp, dist));
  } catch (errorPublicacion) {
    const motivo = `No se pudo publicar ${tmp} como ${dist}: ${mensajeDe(errorPublicacion)}`;
    if (!existeDist) {
      const fallo = borrar(fs, tmp);
      return parcial('FALLIDO_ANTERIOR_CONSERVADA', [motivo, 'No existía una versión anterior.'], {
        avisos: fallo === undefined ? avisos : [...avisos, `No se pudo borrar ${tmp} (${fallo}). Quedará como residuo.`],
        anterior: 'inexistente',
      });
    }
    // Restauración de la versión anterior y comprobación contra su huella.
    try {
      conReintentos(fs, () => fs.rename(old, dist));
      const actual = huellaDe(fs, dist, recorrer(fs, dist));
      const huella = huellaAnterior ?? new Map<string, string>();
      const distintas = [...huella].filter(([ruta, hash]) => actual.get(ruta) !== hash).length + [...actual.keys()].filter((ruta) => !huella.has(ruta)).length;
      if (distintas > 0) throw new Error(`la versión restaurada difiere de la anterior en ${distintas} archivo(s)`);
    } catch (errorRestauracion) {
      return parcial('FALLIDO_RECUPERACION_MANUAL', [motivo, `Tampoco se pudo restaurar la versión anterior: ${mensajeDe(errorRestauracion)}`], {
        avisos,
        instrucciones: [
          `${old} conserva la versión anterior y ${tmp} la versión nueva ya verificada.`,
          `Sin ninguna ingesta en marcha: si ${dist} no existe, renombre ${old} a ${dist}; si existe pero está incompleto, bórrelo y haga lo mismo.`,
          `Después puede repetir la ingesta: se recupera sola.`,
        ],
      });
    }
    const fallo = borrar(fs, tmp);
    return parcial('FALLIDO_ANTERIOR_CONSERVADA', [motivo, `Se restauró la versión anterior de ${dist} y se comprobó contra su huella.`], {
      avisos: fallo === undefined ? avisos : [...avisos, `No se pudo borrar ${tmp} (${fallo}). Quedará como residuo.`],
      anterior: 'restaurada',
    });
  }
  // 7. Verificación de lo publicado. El marcador del temporal no debe quedar en dist/.
  const falloMarcador = borrar(fs, join(dist, MARCADOR_TEMPORAL));
  const residuosExtra: string[] = [];
  if (falloMarcador !== undefined) {
    residuosExtra.push(join(dist, MARCADOR_TEMPORAL));
    avisos.push(`No se pudo borrar ${join(dist, MARCADOR_TEMPORAL)} (${falloMarcador}). Es un marcador interno de la ingesta: bórrelo a mano.`);
  }
  let problemasFinales: string[];
  try {
    const esperadoFinal = sinMarcador(esperado);
    problemasFinales = [
      ...verificarArbol(fs, dist, esperadoFinal, falloMarcador === undefined ? new Set() : new Set([MARCADOR_TEMPORAL])),
      ...verificarContenido(fs, dist, entrada.geoOriginal),
    ];
  } catch (error) {
    problemasFinales = [`no se pudo verificar: ${mensajeDe(error)}`];
  }
  if (problemasFinales.length > 0) {
    return parcial('FALLIDO_RECUPERACION_MANUAL', [`La versión publicada en ${dist} no pasó la verificación: ${problemasFinales.slice(0, 5).join('; ')}`], {
      avisos,
      instrucciones: [
        existeDist ? `${old} conserva la versión anterior y no se borró.` : 'No había una versión anterior.',
        `Revise ${dist}. Para volver atrás: con ninguna ingesta en marcha, borre ${dist} y renombre ${old} a ${dist}.`,
      ],
    });
  }

  // 8. Solo ahora, con la nueva verificada, se borra el respaldo.
  if (existeDist) {
    const fallo = borrar(fs, old);
    if (fallo !== undefined) avisos.push(`No se pudo borrar el respaldo ${old} (${fallo}). Quedará como residuo.`);
  }
  mensajes.push(`Se publicó y verificó ${dist}.`);
  return parcial('PUBLICADO_COMPLETO', mensajes, { avisos, residuosExtra });
}

/** Rutas de `dist.tmp`, `dist.old` y `dist.lock` que existen ahora. Comprueba el disco: no cree lo que se intentó borrar. */
function residuosDe(fs: FsOps, rutas: RutasDeSalida): string[] {
  const residuos: string[] = [];
  for (const ruta of [rutas.tmp, rutas.old, rutas.lock]) {
    try {
      if (fs.lstat(ruta) !== undefined) residuos.push(ruta);
    } catch {
      residuos.push(`${ruta} (no se pudo comprobar)`);
    }
  }
  return residuos;
}

/**
 * Publica `generados` en `salida`. Toma el bloqueo, recupera una ejecución interrumpida, escribe y verifica `salida.tmp/` y lo publica.
 * Nunca lanza: todo resultado, también el inesperado, es un `ResultadoPublicacion`. Los residuos se calculan mirando el disco al final.
 */
export function publicar(entrada: EntradaPublicacion, deps: DependenciasPublicacion): ResultadoPublicacion {
  const final = (p: Parcial, residuos: string[]): ResultadoPublicacion => ({ ...p, residuos });
  // Una ruta relativa se rechaza ANTES de resolverla: `resolve` la ataría al directorio de trabajo del proceso y la comprobación de
  // "ruta absoluta" nunca fallaría.
  if (!isAbsolute(entrada.salida)) return final(precondicion(`La ruta de salida debe ser absoluta (se recibió «${entrada.salida}»)`), []);
  const salida = resolve(entrada.salida);
  const rutas = rutasDeSalida(salida);

  let guarda: string | undefined;
  try {
    guarda = comprobarSalida(salida, deps.fs);
  } catch (error) {
    guarda = `No se pudo comprobar la carpeta de salida: ${mensajeDe(error)}`;
  }
  if (guarda !== undefined) return final(precondicion(guarda), []);

  const bloqueo = adquirirBloqueo(rutas.lock, { fs: deps.fs, pid: deps.pid, equipo: deps.equipo, ahoraIso: deps.ahoraIso, procesoExiste: deps.procesoExiste });
  if (!bloqueo.ok) return final(parcial('PRECONDICION_FALLIDA', [bloqueo.detalle]), []);

  let resultado: Parcial;
  const contexto: Contexto = { modificado: false };
  try {
    resultado = bajoBloqueo({ ...entrada, salida }, deps, rutas, contexto);
  } catch (error) {
    // Un error que ningún paso previó. Si ocurrió antes de cualquier cambio en el disco (una lectura), no se modificó nada. Si no, el
    // estado es desconocido y nunca se afirma que la versión anterior se conservó.
    resultado = contexto.modificado
      ? parcial('FALLIDO_RECUPERACION_MANUAL', [`Error inesperado durante la publicación: ${mensajeDe(error)}`], {
          instrucciones: [`Revise ${rutas.dist}, ${rutas.old} y ${rutas.tmp}. Si falta ${rutas.dist} y existe ${rutas.old}, renombre ${rutas.old} a ${rutas.dist}.`],
        })
      : precondicion(`Error de lectura antes de modificar nada: ${mensajeDe(error)}`);
  }
  resultado.avisos.push(...bloqueo.avisos);

  const liberacion = bloqueo.liberar();
  if (!liberacion.ok) resultado.avisos.push(liberacion.detalle ?? `No se pudo liberar el bloqueo ${rutas.lock}`);

  const residuos = [...residuosDe(deps.fs, rutas), ...(resultado.residuosExtra ?? [])];
  // Nunca se informa publicación completa si queda algún residuo: se informa publicación con residuos.
  const estado: EstadoPublicacion = resultado.estado === 'PUBLICADO_COMPLETO' && residuos.length > 0 ? 'PUBLICADO_CON_RESIDUOS' : resultado.estado;
  const { residuosExtra: _omitido, ...visible } = resultado;
  return final({ ...visible, estado }, residuos);
}