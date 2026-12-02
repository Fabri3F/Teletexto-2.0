// Capa de mapeo de niveles (tarea 2.6; Requisitos 4.15, 13.6 y 13.8). Convierte el valor de la escala oficial de una fuente
// (SENAMHI o INDECI) en el `NivelRiesgo` normalizado, con la tabla de datos `data/mapeo-niveles.json`.
//
// Reglas:
//   - Se consulta solo la escala de la fuente indicada. Un valor que existe únicamente en la escala de otra fuente no sirve.
//   - La coincidencia es exacta: no se ignoran mayúsculas, tildes ni espacios, y no hay equivalencias aproximadas.
//   - Un valor que no está en la tabla produce un error. No existe ningún nivel por defecto.
//   - Se conservan el texto oficial y `esMaximo` tal como los declara la tabla.
//   - Las fuentes de alertas son SENAMHI e INDECI. MIDAGRI no tiene escala de riesgo.
//
// El contenido de la tabla es un supuesto por confirmar con las escalas publicadas (`confirmadoPorEquipo`). Este módulo no lo
// cambia ni exige la confirmación: solo aplica la tabla que recibe.
import { readFileSync } from 'node:fs';
import { FUENTES_ALERTA, NIVELES_RIESGO, type AlertaRiesgo, type FuenteAlerta, type NivelOficial, type NivelRiesgo } from '@teletexto/modelo';
import { err, ok, type Result } from './result.ts';

/** Un valor de la escala oficial de una fuente y su nivel normalizado. */
export interface EntradaEscala {
  /** Texto oficial, tal como lo publica la fuente. */
  readonly oficial: string;
  readonly nivel: NivelRiesgo;
  /** Verdadero si es el nivel más alto de la escala de esa fuente. */
  readonly esMaximo: boolean;
}

/**
 * Tabla de mapeo. Cada escala va de menor a mayor severidad: el orden del arreglo es el orden de severidad, y los niveles
 * normalizados no bajan de una entrada a la siguiente.
 */
export interface TablaMapeo {
  readonly version: string;
  readonly confirmadoPorEquipo: boolean;
  readonly escalas: Readonly<Record<FuenteAlerta, readonly EntradaEscala[]>>;
}

/** Resultado de normalizar un valor oficial: lo que se guarda en `AlertaRiesgo.nivel` y `AlertaRiesgo.nivelOficial`. */
export interface NivelNormalizado {
  nivel: NivelRiesgo;
  nivelOficial: NivelOficial;
}

/** Por qué no se pudo normalizar un valor oficial. */
export interface ErrorMapeo {
  /**
   * `fuente_no_admitida`: la fuente no tiene escala de riesgo. `valor_sin_mapeo`: el valor no está en la escala de la fuente.
   * `nivel_inconsistente`: el valor está en la escala, pero el nivel o `esMaximo` que declara una alerta no son los de la tabla.
   */
  tipo: 'fuente_no_admitida' | 'valor_sin_mapeo' | 'nivel_inconsistente';
  /** Fuente recibida, tal cual. */
  fuente: string;
  /** Valor oficial recibido, tal cual (puede no ser un texto). */
  valorOficial: unknown;
  /** Regla incumplida, en español. */
  regla: string;
}

/**
 * Convierte el valor oficial de `fuente` en el nivel normalizado. Devuelve un error si la fuente no tiene escala o si el valor no
 * está registrado en ella; nunca devuelve un nivel por defecto. Cada llamada devuelve objetos nuevos, que no comparten estado con la tabla.
 */
export function normalizarNivel(tabla: TablaMapeo, fuente: FuenteAlerta, valorOficial: unknown): Result<NivelNormalizado, ErrorMapeo> {
  if (!Object.hasOwn(tabla.escalas, fuente)) {
    return err({
      tipo: 'fuente_no_admitida',
      fuente: String(fuente),
      valorOficial,
      regla: `La fuente "${String(fuente)}" no tiene una escala de niveles de riesgo`,
    });
  }
  const entrada = typeof valorOficial === 'string' ? tabla.escalas[fuente].find((e) => e.oficial === valorOficial) : undefined;
  if (entrada === undefined) {
    return err({
      tipo: 'valor_sin_mapeo',
      fuente,
      valorOficial,
      regla: `El valor oficial ${JSON.stringify(valorOficial) ?? String(valorOficial)} no está en la escala de ${fuente}`,
    });
  }
  return ok({ nivel: entrada.nivel, nivelOficial: { texto: entrada.oficial, esMaximo: entrada.esMaximo } });
}

/**
 * Comprueba que cada alerta ya normalizada coincida con la tabla: su texto oficial debe estar en la escala de su fuente, y su `nivel` y
 * `nivelOficial.esMaximo` deben ser los que la tabla asigna a ese texto. Sirve a los conectores cuyos datos ya traen `nivel` y
 * `nivelOficial` (como `ConectorPrueba`) para dar la misma garantía que `normalizarNivel` da a los que convierten la escala oficial.
 *
 * Devuelve el primer problema, por orden de alerta, con su posición y su `id` en la regla:
 *   - `valor_sin_mapeo`: el texto oficial no está en la escala de la fuente de la alerta (o la fuente no tiene escala).
 *   - `nivel_inconsistente`: el texto está en la tabla, pero `nivel` o `esMaximo` no coinciden con ella.
 * No modifica las alertas ni asigna nunca un nivel.
 */
export function verificarNivelesDeAlertas(tabla: TablaMapeo, alertas: readonly AlertaRiesgo[]): Result<void, ErrorMapeo> {
  for (const [indice, alerta] of alertas.entries()) {
    const ubicacion = `alertas[${indice}] (${JSON.stringify(alerta.id)})`;
    const esperado = normalizarNivel(tabla, alerta.fuente, alerta.nivelOficial.texto);
    if (!esperado.ok) return err({ ...esperado.error, regla: `${ubicacion}: ${esperado.error.regla}` });

    const diferencias: string[] = [];
    if (alerta.nivel !== esperado.valor.nivel) {
      diferencias.push(`el nivel es "${alerta.nivel}" y la tabla indica "${esperado.valor.nivel}"`);
    }
    if (alerta.nivelOficial.esMaximo !== esperado.valor.nivelOficial.esMaximo) {
      diferencias.push(`esMaximo es ${String(alerta.nivelOficial.esMaximo)} y la tabla indica ${String(esperado.valor.nivelOficial.esMaximo)}`);
    }
    if (diferencias.length > 0) {
      return err({
        tipo: 'nivel_inconsistente',
        fuente: alerta.fuente,
        valorOficial: alerta.nivelOficial.texto,
        regla: `${ubicacion}: con el valor oficial ${JSON.stringify(alerta.nivelOficial.texto)} de ${alerta.fuente}, ${diferencias.join(' y ')}`,
      });
    }
  }
  return ok(undefined);
}

// ------------------------------------------------------------------------------------------------
// Lectura y validación de la tabla
// ------------------------------------------------------------------------------------------------

const CLAVES_RAIZ: readonly string[] = ['version', 'confirmadoPorEquipo', 'nota', 'escalas'];
const CLAVES_ENTRADA: readonly string[] = ['oficial', 'nivel', 'esMaximo'];

const esObjeto = (valor: unknown): valor is Record<string, unknown> => typeof valor === 'object' && valor !== null && !Array.isArray(valor);

/** Lista las claves de `objeto` que no están en `permitidas`. */
const clavesDesconocidas = (objeto: Record<string, unknown>, permitidas: readonly string[]): string[] =>
  Object.keys(objeto).filter((clave) => !permitidas.includes(clave));

function validarEscala(fuente: string, escala: unknown, problemas: string[]): EntradaEscala[] {
  if (!Array.isArray(escala) || escala.length === 0) {
    problemas.push(`escalas.${fuente}: debe ser una lista con al menos un valor`);
    return [];
  }
  const entradas: EntradaEscala[] = [];
  const vistos = new Set<string>();
  let nivelAnterior = -1;
  escala.forEach((elemento: unknown, i) => {
    const ruta = `escalas.${fuente}[${i}]`;
    if (!esObjeto(elemento)) {
      problemas.push(`${ruta}: debe ser un objeto`);
      return;
    }
    for (const clave of clavesDesconocidas(elemento, CLAVES_ENTRADA)) problemas.push(`${ruta}.${clave}: la propiedad no está permitida`);
    const { oficial, nivel, esMaximo } = elemento;
    let valida = true;
    if (typeof oficial !== 'string' || oficial === '') {
      problemas.push(`${ruta}.oficial: debe ser un texto no vacío`);
      valida = false;
    } else if (vistos.has(oficial)) {
      problemas.push(`${ruta}.oficial: el valor ${JSON.stringify(oficial)} está repetido`);
      valida = false;
    } else {
      vistos.add(oficial);
    }
    const posicionNivel = NIVELES_RIESGO.findIndex((n) => n === nivel);
    if (posicionNivel < 0) {
      problemas.push(`${ruta}.nivel: debe ser uno de ${NIVELES_RIESGO.join(', ')}`);
      valida = false;
    } else if (posicionNivel < nivelAnterior) {
      problemas.push(`${ruta}.nivel: la escala va de menor a mayor severidad y este nivel es inferior al anterior`);
      valida = false;
    }
    if (typeof esMaximo !== 'boolean') {
      problemas.push(`${ruta}.esMaximo: debe ser verdadero o falso`);
      valida = false;
    }
    if (posicionNivel >= 0) nivelAnterior = posicionNivel;
    if (valida) entradas.push({ oficial: oficial as string, nivel: nivel as NivelRiesgo, esMaximo: esMaximo as boolean });
  });
  return entradas;
}

/**
 * Valida el texto de la tabla y la devuelve congelada. Rechaza una tabla con otras fuentes además de SENAMHI e INDECI, con claves
 * desconocidas (por ejemplo, un nivel por defecto), con valores oficiales repetidos, con niveles fuera de los cuatro permitidos o con
 * una escala que baja de severidad.
 */
export function parsearTablaMapeo(texto: string): Result<TablaMapeo, string[]> {
  let json: unknown;
  try {
    json = JSON.parse(texto);
  } catch {
    return err(['La tabla de mapeo de niveles no es JSON válido']);
  }
  if (!esObjeto(json)) return err(['La tabla de mapeo de niveles debe ser un objeto']);

  const problemas: string[] = [];
  for (const clave of clavesDesconocidas(json, CLAVES_RAIZ)) problemas.push(`${clave}: la propiedad no está permitida`);
  if (typeof json['version'] !== 'string') problemas.push('version: debe ser un texto');
  if (typeof json['confirmadoPorEquipo'] !== 'boolean') problemas.push('confirmadoPorEquipo: debe ser verdadero o falso');

  const escalasCrudas = json['escalas'];
  const escalas: Partial<Record<FuenteAlerta, EntradaEscala[]>> = {};
  if (!esObjeto(escalasCrudas)) {
    problemas.push('escalas: debe ser un objeto con una escala por fuente');
  } else {
    for (const clave of Object.keys(escalasCrudas)) {
      if (!FUENTES_ALERTA.some((f) => f === clave)) problemas.push(`escalas.${clave}: la fuente no tiene una escala de riesgo (solo ${FUENTES_ALERTA.join(' e ')})`);
    }
    for (const fuente of FUENTES_ALERTA) {
      if (!Object.hasOwn(escalasCrudas, fuente)) problemas.push(`escalas.${fuente}: falta la escala de la fuente`);
      else escalas[fuente] = validarEscala(fuente, escalasCrudas[fuente], problemas);
    }
  }
  if (problemas.length > 0) return err(problemas);

  const tabla: TablaMapeo = {
    version: json['version'] as string,
    confirmadoPorEquipo: json['confirmadoPorEquipo'] as boolean,
    escalas: {
      SENAMHI: (escalas.SENAMHI ?? []).map((e) => Object.freeze({ ...e })),
      INDECI: (escalas.INDECI ?? []).map((e) => Object.freeze({ ...e })),
    },
  };
  for (const fuente of FUENTES_ALERTA) Object.freeze(tabla.escalas[fuente]);
  Object.freeze(tabla.escalas);
  return ok(Object.freeze(tabla));
}

/** Ubicación de la tabla de mapeo del proyecto. */
export const RUTA_TABLA_MAPEO = new URL('../../data/mapeo-niveles.json', import.meta.url);

/** Lee y valida la tabla de mapeo desde un archivo. No la modifica. */
export function cargarTablaMapeo(ruta: URL = RUTA_TABLA_MAPEO): Result<TablaMapeo, string[]> {
  let texto: string;
  try {
    texto = readFileSync(ruta, 'utf8');
  } catch (error) {
    return err([`No se pudo leer la tabla de mapeo de niveles: ${error instanceof Error ? error.message : String(error)}`]);
  }
  return parsearTablaMapeo(texto);
}
