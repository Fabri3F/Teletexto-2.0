// ConectorPrueba (tarea 2.6; Requisitos 4.15 y 13.6): el conector del MVP. Lee los archivos `*.json` de `data/prueba/` y los entrega
// sin interpretar, como `RegistroCrudo`. No cambia ningún dato: el Parser (`loadAll`) valida después, y `esDatoDePrueba` sigue
// siendo el que declara cada archivo. No se conecta a SENAMHI, INDECI ni MIDAGRI.
//
// Capa de mapeo de niveles: los datos de prueba ya traen `nivel` y `nivelOficial`, así que no hay valor oficial que convertir. Para dar
// la misma garantía que un conector real, antes de entregar los registros se comprueba que cada alerta de `alertas.json` coincida con
// la tabla de mapeo (`verificarNivelesDeAlertas`). Si no coincide, el conector rechaza la lectura con `ErrorValorSinMapeo`.
// El contenido se analiza con `parseAlertas`; si el Parser lo rechaza, no se hace nada aquí y `loadAll` informa el problema.
import { readdir, readFile } from 'node:fs/promises';
import { conTiempoLimite, ErrorValorSinMapeo, type ConectorFuente, type IdConector, type RegistroCrudo } from './conectores.ts';
import { cargarTablaMapeo, verificarNivelesDeAlertas, type TablaMapeo } from './mapeoNiveles.ts';
import { NOMBRE_ARCHIVO_ALERTAS, parseAlertas } from './parser.ts';

/** Carpeta de los datos de prueba del proyecto. */
export const DIRECTORIO_DATOS_PRUEBA = new URL('../../data/prueba/', import.meta.url);

export interface OpcionesConectorPrueba {
  /** Fuente que representa esta instancia en los registros de fallas. */
  id: IdConector;
  /** Carpeta de lectura. Por omisión, `data/prueba/`. */
  directorio?: URL;
  /** Tabla de mapeo con la que se verifican las alertas. Por omisión, `data/mapeo-niveles.json` (`cargarTablaMapeo`). */
  tabla?: TablaMapeo;
}

export class ConectorPrueba implements ConectorFuente {
  readonly id: IdConector;
  readonly #directorio: URL;
  readonly #tabla: TablaMapeo | undefined;

  constructor(opciones: OpcionesConectorPrueba) {
    this.id = opciones.id;
    this.#tabla = opciones.tabla;
    const directorio = opciones.directorio ?? DIRECTORIO_DATOS_PRUEBA;
    // `new URL(nombre, directorio)` solo resuelve dentro de la carpeta si la ruta termina en "/".
    this.#directorio = directorio.href.endsWith('/') ? directorio : new URL(`${directorio.href}/`);
  }

  /**
   * Archivos `.json` de la carpeta, ordenados por nombre, con su texto en UTF-8. Rechaza si no responde en `timeoutMs`, si la lectura
   * falla o si una alerta no coincide con la tabla de mapeo (`ErrorValorSinMapeo`, con `detalle.tipo` `valor_sin_mapeo` o `nivel_inconsistente`).
   */
  leer(opts: { timeoutMs: number }): Promise<RegistroCrudo[]> {
    return conTiempoLimite(async () => {
      const registros = await this.#leerArchivos();
      this.#verificarNiveles(registros);
      return registros;
    }, opts.timeoutMs);
  }

  async #leerArchivos(): Promise<RegistroCrudo[]> {
    const entradas = await readdir(this.#directorio, { withFileTypes: true });
    const nombres = entradas
      .filter((entrada) => entrada.isFile() && entrada.name.endsWith('.json'))
      .map((entrada) => entrada.name)
      .sort();
    return Promise.all(nombres.map(async (nombre) => ({ nombre, texto: await readFile(new URL(encodeURIComponent(nombre), this.#directorio), 'utf8') })));
  }

  #verificarNiveles(registros: readonly RegistroCrudo[]): void {
    const archivo = registros.find((registro) => registro.nombre === NOMBRE_ARCHIVO_ALERTAS);
    if (archivo === undefined) return;
    const analisis = parseAlertas(archivo.texto, archivo.nombre);
    if (!analisis.ok) return;

    let tabla = this.#tabla;
    if (tabla === undefined) {
      const carga = cargarTablaMapeo();
      if (!carga.ok) throw new Error(carga.error.join('; '));
      tabla = carga.valor;
    }
    const verificacion = verificarNivelesDeAlertas(tabla, analisis.valor.alertas);
    if (!verificacion.ok) throw new ErrorValorSinMapeo(verificacion.error);
  }
}
