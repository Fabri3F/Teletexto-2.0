// Manifiesto de contenido (tarea 2.8; Requisitos 9.7 y 17.2): qué páginas existen, su umbral de desactualización y los recursos
// compartidos (`alertas` y `geo`), con el SHA-256 y el tamaño de cada archivo tal como se escribió. Los tipos son los de
// @teletexto/modelo (`Manifiesto`) y el esquema es `manifest.schema.json`. Este módulo es puro: no toca el disco.
//
// El hash y los bytes se calculan SIEMPRE sobre los bytes serializados que se escriben, nunca sobre los objetos previos a la
// serialización. La ingesta vuelve a calcularlos leyendo los archivos del disco antes de publicar (escritorAtomico.ts).
import { createHash } from 'node:crypto';
import type { EntradaManifiestoPagina, Manifiesto, Page, RecursoManifiesto } from '@teletexto/modelo';
import { ESQUEMAS, ID_ESQUEMA_MANIFEST } from '@teletexto/modelo/esquemas';
import { Ajv, type ValidateFunction } from 'ajv';
import { esFechaHoraUtcReal } from './fechas.ts';
import { err, ok, type Result } from './result.ts';

/** Versión del formato del manifiesto. No es la versión del contenido. */
export const VERSION_MANIFIESTO = '1';

export const RUTA_MANIFIESTO = 'manifest.json';
export const RUTA_ALERTAS = '/d/alertas.json';
export const RUTA_GEO = '/geo/departamentos.json';
/** Ruta del archivo de una página, tal como la pide el cliente: `/p/NNN.json`. */
export const rutaDePagina = (numero: number): string => `/p/${numero}.json`;
/** Ruta del archivo dentro de `dist/`: la misma sin la barra inicial. */
export const rutaEnDisco = (rutaPublica: string): string => rutaPublica.replace(/^\//, '');

/**
 * Umbral_de_Desactualización de las cuatro páginas del MVP, en horas (tareas 2.8 y 1.3): 100 y 200 a 24 h, 101 y 400 a 6 h.
 * Las demás páginas (Requisito 17.2) traen su propio valor en sus datos.
 */
export const UMBRALES_MVP: Readonly<Record<number, number>> = { 100: 24, 101: 6, 200: 24, 400: 6 };

/** SHA-256 en hexadecimal minúscula, sin prefijo. */
export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Archivo serializado de una página, tal como se escribe. */
export interface PaginaSerializada {
  page: Page;
  bytes: Uint8Array;
}

export interface EntradaManifiesto {
  paginas: readonly PaginaSerializada[];
  alertas: Uint8Array;
  geo: Uint8Array;
  /** UTC ISO 8601 con segundos y `Z`. */
  generadoEn: string;
}

/** Arma el manifiesto con hash y bytes de los archivos serializados. Las páginas salen ordenadas por número. */
export function construirManifiesto(entrada: EntradaManifiesto): Manifiesto {
  const paginas: EntradaManifiestoPagina[] = [...entrada.paginas]
    .sort((a, b) => a.page.numero - b.page.numero)
    .map(({ page, bytes }) => ({
      numero: page.numero,
      titulo: page.titulo,
      ruta: rutaDePagina(page.numero),
      hash: sha256Hex(bytes),
      bytes: bytes.length,
      umbralHoras: page.umbralHoras,
    }));
  const recursos: RecursoManifiesto[] = [
    { id: 'alertas', ruta: RUTA_ALERTAS, hash: sha256Hex(entrada.alertas), bytes: entrada.alertas.length },
    { id: 'geo', ruta: RUTA_GEO, hash: sha256Hex(entrada.geo), bytes: entrada.geo.length },
  ];
  return { version: VERSION_MANIFIESTO, generadoEn: entrada.generadoEn, paginas, recursos };
}

/** Orden fijo de las claves del manifiesto, igual que el de los demás archivos (un mismo contenido, un mismo texto). */
const ORDEN = {
  manifiesto: ['version', 'generadoEn', 'paginas', 'recursos'],
  pagina: ['numero', 'titulo', 'ruta', 'hash', 'bytes', 'umbralHoras'],
  recurso: ['id', 'ruta', 'hash', 'bytes'],
} as const;

const ordenar = (valor: Record<string, unknown>, claves: readonly string[]): Record<string, unknown> => {
  const conocidas = claves.filter((clave) => valor[clave] !== undefined);
  const otras = Object.keys(valor)
    .filter((clave) => !claves.includes(clave) && valor[clave] !== undefined)
    .sort();
  return Object.fromEntries([...conocidas, ...otras].map((clave) => [clave, valor[clave]]));
};

/** Serializa el manifiesto: UTF-8, claves en orden fijo, sangría de 2 espacios y `\n` final (como `printPage`). */
export function printManifiesto(manifiesto: Manifiesto): string {
  const ordenado = ordenar(
    {
      ...manifiesto,
      paginas: manifiesto.paginas.map((p) => ordenar({ ...p }, ORDEN.pagina)),
      recursos: manifiesto.recursos.map((r) => ordenar({ ...r }, ORDEN.recurso)),
    },
    ORDEN.manifiesto,
  );
  return `${JSON.stringify(ordenado, null, 2)}\n`;
}

const ajv = new Ajv({ allErrors: true, strict: true });
for (const esquema of ESQUEMAS) ajv.addSchema(esquema);
const validarEsquema: ValidateFunction<Manifiesto> = (() => {
  const validar = ajv.getSchema<Manifiesto>(ID_ESQUEMA_MANIFEST);
  if (!validar) throw new Error(`El esquema ${ID_ESQUEMA_MANIFEST} no está registrado en Ajv.`);
  return validar;
})();

/**
 * Valida un manifiesto contra el esquema y las reglas que el esquema no puede expresar: páginas ordenadas y sin repetir número,
 * `ruta` coherente con `numero`, recursos `alertas` y `geo` en ese orden, fecha real en el calendario y umbrales de las páginas
 * del MVP (100:24, 101:6, 200:24, 400:6). Devuelve todos los problemas encontrados, en español.
 */
export function validarManifiesto(valor: unknown): Result<Manifiesto, string[]> {
  if (!validarEsquema(valor)) {
    const problemas = (validarEsquema.errors ?? []).map((e) => `manifest.json${e.instancePath === '' ? '' : ` ${e.instancePath}`}: ${e.message ?? 'no es válido'}`);
    return err(problemas.length > 0 ? problemas : ['manifest.json no cumple manifest.schema.json']);
  }
  const problemas: string[] = [];
  const m = valor;
  if (!esFechaHoraUtcReal(m.generadoEn)) problemas.push(`generadoEn (${m.generadoEn}) no es una fecha y hora que exista en el calendario`);
  m.paginas.forEach((pagina, i) => {
    if (pagina.ruta !== rutaDePagina(pagina.numero)) problemas.push(`paginas[${i}]: la ruta ${pagina.ruta} no corresponde a la página ${pagina.numero}`);
    const anterior = m.paginas[i - 1];
    if (anterior !== undefined && pagina.numero <= anterior.numero) {
      problemas.push(`paginas[${i}]: las páginas deben estar ordenadas por número y sin repetirse (${anterior.numero} y luego ${pagina.numero})`);
    }
    const esperado = UMBRALES_MVP[pagina.numero];
    if (esperado !== undefined && pagina.umbralHoras !== esperado) {
      problemas.push(`paginas[${i}]: la página ${pagina.numero} declara umbralHoras ${pagina.umbralHoras} y debe ser ${esperado}`);
    }
  });
  const ids = m.recursos.map((r) => r.id);
  if (ids[0] !== 'alertas' || ids[1] !== 'geo') problemas.push(`recursos: deben ser "alertas" y "geo", en ese orden (se recibió ${JSON.stringify(ids)})`);
  return problemas.length === 0 ? ok(m) : err(problemas);
}
