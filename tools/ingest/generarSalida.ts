// Generación de la salida de la ingesta en memoria (tarea 2.8; Requisitos 2.8, 4.13, 9.6, 9.7, 14.3, 14.4 y 17.2).
//
// Función pura: recibe el contenido ya validado por `cargarContenido` (una sola carga), los bytes de la geometría y el instante
// actual, y devuelve todos los archivos con sus bytes exactos. No toca el disco: así cualquier error ocurre antes de modificar la salida.
//
//   - Las páginas con `datos: "alertas"` (101 y 400 en el MVP, pero se decide por el dato, no por el número: Requisito 17.2) reciben sus
//     Metadatos del MISMO conjunto de alertas, aunque su archivo traiga otros. El conjunto se serializa una sola vez.
//   - `esDatoDePrueba` de esas páginas nunca baja a `false` si la página, el conjunto o alguna alerta son de prueba (Requisito 10).
//   - La geometría se entrega tal cual, byte a byte: no se interpreta ni se vuelve a serializar, y no entra en ninguna página.
import { CODIGOS_DEPARTAMENTO, type Manifiesto, type Page } from '@teletexto/modelo';
import { construirManifiesto, printManifiesto, rutaDePagina, rutaEnDisco, RUTA_ALERTAS, RUTA_GEO, RUTA_MANIFIESTO, UMBRALES_MVP, validarManifiesto, type PaginaSerializada } from './manifiesto.ts';
import { printAlertas, printPage } from './printer.ts';
import { err, ok, type Result } from './result.ts';
import type { ContentSet } from './tipos.ts';

/** Nombres de primer nivel de `dist/` que pertenecen a la ingesta. Todo lo demás (Vite, `_headers`) se conserva. */
export const PROPIEDAD_DE_LA_INGESTA = ['p', 'd', 'geo', RUTA_MANIFIESTO] as const;

export interface ArchivoGenerado {
  /** Ruta relativa a `dist/`, con `/`: `p/101.json`, `d/alertas.json`, `geo/departamentos.json`, `manifest.json`. */
  ruta: string;
  bytes: Buffer;
}

export interface SalidaGenerada {
  /** Todos los archivos que escribe la ingesta, ordenados por ruta. */
  archivos: ArchivoGenerado[];
  manifiesto: Manifiesto;
  /** Páginas tal como se escribieron (con los metadatos derivados). */
  paginas: Page[];
}

/** `geometria`: el archivo de geometría no sirve (problema del entorno). `contenido`: los datos no son coherentes. */
export interface ErrorGeneracion {
  tipo: 'contenido' | 'geometria';
  mensajes: string[];
}

export interface EntradaGeneracion {
  contenido: ContentSet;
  /** Bytes del archivo de geometría, sin tocar. */
  geo: Uint8Array;
  /** Reloj en milisegundos desde 1970. Solo lo usa `generadoEn`. */
  ahora: number;
}

const esObjeto = (valor: unknown): valor is Record<string, unknown> => typeof valor === 'object' && valor !== null && !Array.isArray(valor);
const esNumeroFinito = (valor: unknown): valor is number => typeof valor === 'number' && Number.isFinite(valor);

/** Lo mínimo que hace falta para publicar la geometría: JSON válido con 25 departamentos distintos. No la modifica ni la simplifica. */
export function validarGeometria(bytes: Uint8Array): Result<{ rutas: string[] }, string[]> {
  if (bytes.length === 0) return err(['El archivo de geometría está vacío']);
  let datos: unknown;
  try {
    datos = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch (error) {
    return err([`El archivo de geometría no es JSON válido: ${error instanceof Error ? error.message : String(error)}`]);
  }
  if (!esObjeto(datos)) return err(['La geometría debe ser un objeto JSON']);
  const problemas: string[] = [];
  for (const campo of ['version', 'fuente', 'licencia']) {
    if (typeof datos[campo] !== 'string' || datos[campo].length === 0) problemas.push(`La geometría no tiene «${campo}» (texto)`);
  }
  const viewBox = datos['viewBox'];
  if (!Array.isArray(viewBox) || viewBox.length !== 4 || !viewBox.every(esNumeroFinito)) problemas.push('La geometría no tiene un «viewBox» de 4 números');
  const departamentos = datos['departamentos'];
  const rutas: string[] = [];
  if (!Array.isArray(departamentos) || departamentos.length !== 25) {
    problemas.push(`La geometría debe tener exactamente 25 departamentos (tiene ${Array.isArray(departamentos) ? departamentos.length : 'ninguno'})`);
  } else {
    const codigos = new Set<string>();
    departamentos.forEach((departamento: unknown, i) => {
      if (!esObjeto(departamento)) return void problemas.push(`departamentos[${i}] no es un objeto`);
      const { codigo, nombre, d, centroide } = departamento;
      if (typeof codigo !== 'string' || !(CODIGOS_DEPARTAMENTO as readonly string[]).includes(codigo)) problemas.push(`departamentos[${i}]: código inválido (${String(codigo)})`);
      else if (codigos.has(codigo)) problemas.push(`departamentos[${i}]: código repetido (${codigo})`);
      else codigos.add(codigo);
      if (typeof nombre !== 'string' || nombre.length === 0) problemas.push(`departamentos[${i}]: falta el nombre`);
      if (typeof d !== 'string' || d.length === 0) problemas.push(`departamentos[${i}]: falta la ruta «d»`);
      else rutas.push(d);
      if (!Array.isArray(centroide) || centroide.length !== 2 || !centroide.every(esNumeroFinito)) problemas.push(`departamentos[${i}]: el centroide debe ser de 2 números`);
    });
  }
  return problemas.length === 0 ? ok({ rutas }) : err(problemas);
}

/**
 * Genera todos los archivos de salida. Nunca escribe nada. Devuelve todos los problemas de contenido de una vez, o el problema de la
 * geometría si ese archivo no sirve.
 */
export function generarSalida(entrada: EntradaGeneracion): Result<SalidaGenerada, ErrorGeneracion> {
  const geometria = validarGeometria(entrada.geo);
  if (!geometria.ok) return err({ tipo: 'geometria', mensajes: geometria.error });

  const { contenido } = entrada;
  const problemas: string[] = [];
  const dataset = contenido.alertas;
  for (const numero of Object.keys(UMBRALES_MVP).map(Number)) {
    if (!contenido.paginas.some((p) => p.numero === numero)) problemas.push(`Falta la página ${numero}, que es obligatoria en el MVP`);
  }
  if (dataset === undefined) problemas.push('Falta el conjunto de alertas (alertas.json): es el único origen de las páginas 101 y 400');
  if (!Number.isFinite(entrada.ahora)) problemas.push('El reloj de la ingesta no dio una fecha válida');
  if (dataset === undefined || problemas.length > 0) return err({ tipo: 'contenido', mensajes: problemas });

  // Un solo conjunto de alertas: de aquí salen sus metadatos para todas las páginas que lo usan y el archivo d/alertas.json.
  const metadatosDelConjunto = dataset.metadatos;
  const esDePrueba = dataset.esDatoDePrueba || dataset.alertas.some((alerta) => alerta.esDatoDePrueba);
  const paginas: Page[] = contenido.paginas.map((original) => {
    if (original.datos !== 'alertas') return original;
    if (original.registros !== undefined) {
      problemas.push(`La página ${original.numero} lee las alertas del conjunto único y no puede traer «registros»: serían una copia`);
    }
    return {
      ...original,
      esDatoDePrueba: original.esDatoDePrueba || esDePrueba,
      metadatos: {
        fuente: metadatosDelConjunto.fuente,
        publicadoEn: metadatosDelConjunto.publicadoEn,
        actualizadoEn: metadatosDelConjunto.actualizadoEn,
      },
    };
  });
  if (problemas.length > 0) return err({ tipo: 'contenido', mensajes: problemas });

  const serializadas: PaginaSerializada[] = paginas.map((page) => ({ page, bytes: Buffer.from(printPage(page), 'utf8') }));
  const alertas = Buffer.from(printAlertas(dataset), 'utf8');

  // La geometría no puede estar dentro de ninguna página ni del conjunto de alertas (Requisitos 14.3 y 14.4).
  for (const { page, bytes } of serializadas) {
    const texto = Buffer.from(bytes).toString('utf8');
    if (geometria.valor.rutas.some((d) => texto.includes(d))) problemas.push(`La página ${page.numero} contiene geometría del mapa`);
  }
  if (geometria.valor.rutas.some((d) => alertas.toString('utf8').includes(d))) problemas.push('El conjunto de alertas contiene geometría del mapa');
  if (problemas.length > 0) return err({ tipo: 'contenido', mensajes: problemas });

  const geo = Buffer.from(entrada.geo);
  const generadoEn = `${new Date(entrada.ahora).toISOString().slice(0, 19)}Z`;
  const manifiesto = construirManifiesto({ paginas: serializadas, alertas, geo, generadoEn });
  const validacion = validarManifiesto(manifiesto);
  if (!validacion.ok) return err({ tipo: 'contenido', mensajes: validacion.error });

  const archivos: ArchivoGenerado[] = [
    ...serializadas.map(({ page, bytes }) => ({ ruta: rutaEnDisco(rutaDePagina(page.numero)), bytes: Buffer.from(bytes) })),
    { ruta: rutaEnDisco(RUTA_ALERTAS), bytes: alertas },
    { ruta: rutaEnDisco(RUTA_GEO), bytes: geo },
    { ruta: RUTA_MANIFIESTO, bytes: Buffer.from(printManifiesto(manifiesto), 'utf8') },
  ].sort((a, b) => (a.ruta < b.ruta ? -1 : a.ruta > b.ruta ? 1 : 0));

  return ok({ archivos, manifiesto, paginas });
}
