import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NO_DISPONIBLE } from './format/dates.ts';
import { SIN_DATO } from './format/money.ts';
import { ETIQUETA_DE_PRUEBA, NOMBRE_DE_LA_APLICACION, TEXTOS } from './textos.ts';

// Tarea 7.4, bloque 1. Requisitos 5.1, 5.4, 5.5, 5.6, 5.7, 5.9, 6.8, 9.1, 9.4, 10.1, 14.9, 18.4 y 18.7. Pruebas del catálogo de textos de `textos.ts`.
//
// Los literales exactos se escriben aquí a mano y, además, se contrastan con las comillas de requirements.md y design.md, que son una fuente independiente del código.
// El límite de 25 palabras (Requisito 18.7) se comprueba con una función propia de esta prueba, que a su vez se prueba con oraciones de 25 y de 26 palabras.

const RAIZ_WEB = fileURLToPath(new URL('.', import.meta.url));
const RAIZ_REPO = fileURLToPath(new URL('../../', import.meta.url));
const requisitos = readFileSync(join(RAIZ_REPO, '.kiro', 'specs', 'teletexto-2-0', 'requirements.md'), 'utf8');
const diseno = readFileSync(join(RAIZ_REPO, '.kiro', 'specs', 'teletexto-2-0', 'design.md'), 'utf8');
const html = readFileSync(join(RAIZ_WEB, 'index.html'), 'utf8');
const fuenteDelCatalogo = readFileSync(join(RAIZ_WEB, 'textos.ts'), 'utf8');

/** Todas las cadenas del catálogo con su ruta, por ejemplo `mensajes.reintentar`. */
function cadenas(): Array<{ ruta: string; texto: string }> {
  const lista: Array<{ ruta: string; texto: string }> = [
    { ruta: 'NOMBRE_DE_LA_APLICACION', texto: NOMBRE_DE_LA_APLICACION },
    { ruta: 'ETIQUETA_DE_PRUEBA', texto: ETIQUETA_DE_PRUEBA },
  ];
  for (const [grupo, textos] of Object.entries(TEXTOS)) {
    for (const [clave, texto] of Object.entries(textos as Record<string, unknown>)) lista.push({ ruta: `${grupo}.${clave}`, texto: texto as string });
  }
  return lista;
}

/** Palabras de un texto: separadas por espacios, sin contar signos sueltos como el guion de "A - B". */
const palabras = (texto: string): string[] => texto.split(/\s+/).filter((p) => /[\p{L}\p{N}]/u.test(p));
/** Oraciones de un texto: se cortan después de un punto, una exclamación o una interrogación. */
const oraciones = (texto: string): string[] => texto.split(/(?<=[.!?])\s+/).filter((o) => o.trim() !== '');
const maxPalabrasPorOracion = (texto: string): number => Math.max(0, ...oraciones(texto).map((o) => palabras(o).length));

/** Quita comentarios para buscar solo en el código. */
const sinComentarios = (fuente: string): string => fuente.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '');

/** Archivos .ts y .tsx de apps/web que no son pruebas, sin node_modules ni dist. */
function archivosDeProduccion(): string[] {
  return (readdirSync(RAIZ_WEB, { recursive: true, encoding: 'utf8' }) as string[])
    .map((r) => r.replaceAll('\\', '/'))
    .filter((r) => /\.(ts|tsx)$/.test(r) && !/\.(test|e2e)\.tsx?$/.test(r) && !/(^|\/)(node_modules|dist)\//.test(r))
    .sort();
}

describe('Literales exactos que exigen los requisitos', () => {
  it('Etiqueta_de_Prueba: "DATOS DE PRUEBA - NO OFICIAL" (Requisito 10.1)', () => {
    expect(ETIQUETA_DE_PRUEBA).toBe('DATOS DE PRUEBA - NO OFICIAL');
    // Solo ASCII: el guion es el simple (U+002D), no una raya, y hay un solo espacio entre palabras.
    expect([...ETIQUETA_DE_PRUEBA].every((c) => c.charCodeAt(0) < 128)).toBe(true);
    expect(ETIQUETA_DE_PRUEBA.charCodeAt(ETIQUETA_DE_PRUEBA.indexOf('-'))).toBe(45);
    expect(ETIQUETA_DE_PRUEBA).not.toMatch(/\s{2,}/);
    expect(ETIQUETA_DE_PRUEBA).toBe(ETIQUETA_DE_PRUEBA.toUpperCase());
  });

  it('el literal de la etiqueta es el que cita requirements.md en los Requisitos 10.1, 10.5 y 10.7', () => {
    const citas = [...requisitos.matchAll(/"(DATOS DE PRUEBA[^"]*)"/g)].map((m) => m[1]);
    expect(citas.length).toBeGreaterThanOrEqual(3);
    for (const cita of citas) expect(cita).toBe(ETIQUETA_DE_PRUEBA);
  });

  it('"Página no encontrada" (Requisitos 5.4 y 5.13) coincide con la cita de requirements.md', () => {
    expect(TEXTOS.mensajes.paginaNoEncontrada).toBe('Página no encontrada');
    const citas = [...requisitos.matchAll(/"(Página no encontrada)"/g)].map((m) => m[1]);
    expect(citas.length).toBeGreaterThanOrEqual(2);
    for (const cita of citas) expect(cita).toBe(TEXTOS.mensajes.paginaNoEncontrada);
  });

  it('"Volver a Portada" es la acción que cita design.md para la página inexistente', () => {
    expect(TEXTOS.mensajes.volverAPortada).toBe('Volver a Portada');
    expect(diseno).toContain(`acción "${TEXTOS.mensajes.volverAPortada}"`);
  });

  it('las acciones "Inicio" y "Atrás" (Requisitos 5.6 y 5.7)', () => {
    expect(TEXTOS.navegacion.inicio).toBe('Inicio');
    expect(TEXTOS.navegacion.atras).toBe('Atrás');
    // "Atrás" lleva tilde en la a (U+00E1), no una a con un acento combinado.
    expect(TEXTOS.navegacion.atras.charCodeAt(3)).toBe(0xe1);
    expect(TEXTOS.navegacion.atras).toHaveLength(5);
  });

  it('los textos de los errores de carga (Requisitos 5.5 y 14.9) dicen lo que exige cada requisito', () => {
    expect(TEXTOS.mensajes.noSePudoCargar).toBe('No se pudo cargar la página.');
    // 14.9: "no hay conexión ni contenido guardado".
    expect(TEXTOS.mensajes.sinConexionNiContenido.toLowerCase()).toContain('no hay conexión ni contenido guardado');
    expect(TEXTOS.mensajes.reintentar).toBe('Reintentar');
    // 6.8: el mensaje dice que la página no existe.
    expect(TEXTOS.mensajes.paginaNoExiste.toLowerCase()).toContain('no existe');
  });

  it('las tres etiquetas de los metadatos (Requisito 9.1) y los nombres accesibles del Requisito 18.4', () => {
    expect(TEXTOS.pagina.fuenteOficial).toBe('Fuente oficial');
    expect(TEXTOS.pagina.fechaDePublicacion).toBe('Fecha de publicación');
    expect(TEXTOS.pagina.fechaDeActualizacion).toBe('Fecha de última actualización');
    expect(TEXTOS.pagina.numeroDePagina).toBe('Número de página');
    expect(TEXTOS.pagina.metadatos).toBe('Metadatos de la página');
    expect(TEXTOS.pagina.verDocumentoOriginal).toBe('Ver documento original');
    expect(TEXTOS.pagina.seAbreEnPestanaNueva).toBe('Se abre en una pestaña nueva');
  });

  it('el teclado en pantalla y lo que se digita tienen nombre accesible (Requisitos 5.1 y 5.9)', () => {
    expect(TEXTOS.navegacion.tecladoNumerico).toBe('Teclado numérico');
    expect(TEXTOS.navegacion.numeroQueSeIngresa).toBe('Número que se está ingresando');
  });

  it('el nombre de la aplicación es el de la pantalla de carga de index.html', () => {
    expect(NOMBRE_DE_LA_APLICACION).toBe('Teletexto 2.0');
    expect(html).toContain(`<p class="splash-nombre">${NOMBRE_DE_LA_APLICACION}</p>`);
  });
});

describe('Forma del catálogo', () => {
  it('cada requisito de la tarea que pide un texto tiene su clave en el catálogo', () => {
    const exigidos: Record<string, Array<readonly [string, string]>> = {
      '5.1': [['navegacion', 'tecladoNumerico']],
      '5.4': [['mensajes', 'paginaNoEncontrada'], ['mensajes', 'volverAPortada']],
      '5.5': [['mensajes', 'noSePudoCargar'], ['mensajes', 'reintentar']],
      '5.6': [['navegacion', 'inicio']],
      '5.7': [['navegacion', 'atras']],
      '5.9': [['navegacion', 'numeroQueSeIngresa']],
      '6.8': [['mensajes', 'paginaNoExiste']],
      '9.1': [['pagina', 'fuenteOficial'], ['pagina', 'fechaDePublicacion'], ['pagina', 'fechaDeActualizacion']],
      '9.4': [['pagina', 'verDocumentoOriginal'], ['pagina', 'seAbreEnPestanaNueva']],
      '14.9': [['mensajes', 'sinConexionNiContenido'], ['mensajes', 'reintentar']],
      '18.4': [['pagina', 'numeroDePagina'], ['pagina', 'metadatos']],
    };
    const grupos = TEXTOS as unknown as Record<string, Record<string, unknown>>;
    for (const [requisito, claves] of Object.entries(exigidos)) {
      for (const [grupo, clave] of claves) {
        const valor = grupos[grupo]?.[clave];
        expect(typeof valor, `Requisito ${requisito}: falta ${grupo}.${clave}`).toBe('string');
        expect((valor as string).length, `Requisito ${requisito}: ${grupo}.${clave} está vacío`).toBeGreaterThan(0);
      }
    }
  });

  it('todo valor es un texto limpio: sin espacios sobrantes, sin saltos de línea, sin marcado y normalizado (NFC)', () => {
    const lista = cadenas();
    expect(lista.length).toBeGreaterThanOrEqual(18);
    for (const { ruta, texto } of lista) {
      expect(typeof texto, ruta).toBe('string');
      expect(texto.length, `${ruta} vacío`).toBeGreaterThan(0);
      expect(texto, `${ruta}: espacios al borde`).toBe(texto.trim());
      expect(texto, `${ruta}: espacios repetidos o saltos de línea`).not.toMatch(/\s{2,}|[\n\r\t]/);
      expect(texto, `${ruta}: marcado`).not.toMatch(/[<>&]/);
      expect(texto, `${ruta}: caracteres de control`).not.toMatch(/[\u0000-\u001f\u007f]/);
      expect(texto.normalize('NFC'), `${ruta}: no está en NFC`).toBe(texto);
    }
  });

  it('no hay dos textos iguales: un valor repetido suele ser un error de copia', () => {
    const valores = cadenas().map((c) => c.texto);
    expect(new Set(valores).size).toBe(valores.length);
  });

  it('el catálogo y todos sus grupos están congelados y no se pueden modificar', () => {
    expect(Object.isFrozen(TEXTOS)).toBe(true);
    for (const [grupo, textos] of Object.entries(TEXTOS)) expect(Object.isFrozen(textos), `grupo ${grupo}`).toBe(true);
    const modificable = TEXTOS as unknown as { mensajes: { reintentar: string }; nuevo?: string };
    expect(() => {
      modificable.mensajes.reintentar = 'Otro';
    }).toThrow(TypeError);
    expect(() => {
      modificable.nuevo = 'x';
    }).toThrow(TypeError);
    expect(TEXTOS.mensajes.reintentar).toBe('Reintentar');
  });
});

describe('Oraciones de 25 palabras o menos (Requisito 18.7)', () => {
  it('la función que cuenta palabras funciona: 25 palabras pasan, 26 no, y cada oración se cuenta aparte', () => {
    const veinticinco = Array.from({ length: 25 }, (_, i) => `p${i}`).join(' ');
    const veintiseis = `${veinticinco} extra`;
    expect(palabras(veinticinco)).toHaveLength(25);
    expect(palabras(veintiseis)).toHaveLength(26);
    expect(maxPalabrasPorOracion(veinticinco)).toBe(25);
    expect(maxPalabrasPorOracion(veintiseis)).toBe(26);
    // Dos oraciones de 25 palabras son 50 palabras, pero cada una cumple.
    expect(maxPalabrasPorOracion(`${veinticinco}. ${veinticinco}.`)).toBe(25);
    // Un guion suelto no es una palabra.
    expect(palabras('DATOS DE PRUEBA - NO OFICIAL')).toHaveLength(5);
  });

  it('ningún texto del catálogo tiene una oración de más de 25 palabras', () => {
    for (const { ruta, texto } of cadenas()) {
      expect(maxPalabrasPorOracion(texto), `${ruta}: "${texto}"`).toBeLessThanOrEqual(25);
      expect(palabras(texto).length, `${ruta} sin palabras`).toBeGreaterThan(0);
    }
  });

  it('un texto con varias oraciones se mide por oración: cada una puede tener hasta 25 palabras', () => {
    // Regla del Requisito 18.7: el límite es por oración, no por texto.
    const trece = Array.from({ length: 13 }, (_, i) => `a${i}`).join(' ');
    expect(maxPalabrasPorOracion(`${trece}. ${trece}.`)).toBe(13);
    expect(maxPalabrasPorOracion(`${trece}. ${trece} ${trece}.`)).toBe(26);
  });
});

describe('Solo datos, sin lógica ni duplicados', () => {
  const codigo = sinComentarios(fuenteDelCatalogo);

  it('el archivo no importa nada, no define funciones y no usa plantillas', () => {
    expect(codigo).not.toMatch(/\bimport\b/);
    expect(codigo).not.toMatch(/\bfunction\b/);
    expect(codigo).not.toMatch(/=>/);
    expect(codigo).not.toMatch(/`/);
    expect(codigo).not.toMatch(/\bclass\b/);
    expect(codigo).not.toMatch(/\bnew\b/);
  });

  it('exporta solo el nombre de la aplicación, la etiqueta de prueba y el catálogo', () => {
    const exportaciones = [...codigo.matchAll(/^export\s+(?:const|function|let|var|class|type|interface)\s+(\w+)/gm)].map((m) => m[1]);
    expect(exportaciones).toEqual(['NOMBRE_DE_LA_APLICACION', 'ETIQUETA_DE_PRUEBA', 'TEXTOS']);
  });

  it('no repite "No disponible" ni "Sin dato", que ya tienen su constante en format/', () => {
    expect(NO_DISPONIBLE).toBe('No disponible');
    expect(SIN_DATO).toBe('Sin dato');
    const valores = cadenas().map((c) => c.texto);
    expect(valores).not.toContain(NO_DISPONIBLE);
    expect(valores).not.toContain(SIN_DATO);
    expect(codigo).not.toContain(NO_DISPONIBLE);
    expect(codigo).not.toContain(SIN_DATO);
  });

  it('ningún otro archivo de producción del cliente escribe los literales del catálogo (una sola definición)', () => {
    const literales = [ETIQUETA_DE_PRUEBA, TEXTOS.mensajes.paginaNoEncontrada, TEXTOS.mensajes.volverAPortada, TEXTOS.mensajes.reintentar, TEXTOS.navegacion.inicio, TEXTOS.navegacion.atras];
    const propios: string[] = [];
    for (const archivo of archivosDeProduccion()) {
      if (archivo === 'textos.ts') continue;
      const fuente = sinComentarios(readFileSync(join(RAIZ_WEB, archivo), 'utf8'));
      for (const literal of literales) if (fuente.includes(`'${literal}'`) || fuente.includes(`"${literal}"`)) propios.push(`${relative(RAIZ_WEB, join(RAIZ_WEB, archivo))}: ${literal}`);
    }
    expect(propios).toEqual([]);
  });
});
