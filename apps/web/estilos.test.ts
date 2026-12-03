import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from './a11y/contrast.ts';
import { COLORES_TELETEXTO, FOCO, GROSOR_MINIMO_FOCO_PX } from './a11y/paleta.ts';

// Tarea 7.4, bloque 4. Requisitos 6.1, 6.3, 6.4, 6.5, 6.9, 6.10, 18.1, 18.2, 18.3, 18.4 y 18.5. Pruebas estáticas de `styles.css`.
//
// Son pruebas del texto de la hoja, sin navegador: lo que de verdad se ve (anchos, desplazamiento horizontal, áreas táctiles medidas, foco con el teclado) se comprueba
// con Playwright en el bloque 7. Aquí se comprueba que las reglas existen, que dicen lo aprobado y que ninguna regla prohibida se coló.
//
// ORÁCULOS INDEPENDIENTES.
//   - Contraste: una tabla escrita a mano con el texto y el fondo que debe tener cada selector. Se compara con lo que declara la hoja, y los pares se miden con `contrastRatio`.
//   - Escala tipográfica: la fórmula aprobada se evalúa con un evaluador propio de `max()` y `min()`, y se compara con la misma fórmula escrita en la prueba con `Math.max` y `Math.min`.
//   - Foco: sus colores y grosores salen de `FOCO` y `GROSOR_MINIMO_FOCO_PX` de a11y/paleta.ts, no de la hoja.

const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
const sinComentarios = (texto: string): string => texto.replace(/\/\*[\s\S]*?\*\//g, '');

// ------------------------------------------------------------------------------------------------
// Un analizador de CSS mínimo (probado más abajo): reglas, declaraciones y consultas de medios
// ------------------------------------------------------------------------------------------------

interface Regla {
  readonly selectores: readonly string[];
  readonly declaraciones: ReadonlyMap<string, string>;
  /** Consulta de medios que la envuelve, por ejemplo `(min-width: 1280px)`. */
  readonly media: string | undefined;
  /** La regla contiene otra regla dentro (CSS anidado). */
  readonly anidada: boolean;
  /** Es una regla `@` que no es `@media` (por ejemplo `@import`, `@font-face` o `@keyframes`). */
  readonly arroba: string | undefined;
}

const normalizar = (texto: string): string => texto.replace(/\s+/g, ' ').trim();

function parsear(texto: string): Regla[] {
  const limpio = sinComentarios(texto);
  const reglas: Regla[] = [];
  const bloque = (fragmento: string, media: string | undefined): void => {
    let i = 0;
    while (i < fragmento.length) {
      const abre = fragmento.indexOf('{', i);
      const punto = fragmento.indexOf(';', i);
      if (abre === -1 || (punto !== -1 && punto < abre && fragmento.slice(i, punto).trim().startsWith('@'))) {
        // Una regla `@` sin bloque, como `@import url(x);`.
        if (punto !== -1) reglas.push({ selectores: [], declaraciones: new Map(), media, anidada: false, arroba: normalizar(fragmento.slice(i, punto)) });
        if (punto === -1 || abre === -1) break;
        i = punto + 1;
        continue;
      }
      const preludio = normalizar(fragmento.slice(i, abre));
      let profundidad = 1;
      let j = abre + 1;
      while (j < fragmento.length && profundidad > 0) {
        if (fragmento[j] === '{') profundidad++;
        else if (fragmento[j] === '}') profundidad--;
        j++;
      }
      const cuerpo = fragmento.slice(abre + 1, j - 1);
      if (preludio.startsWith('@media')) {
        bloque(cuerpo, normalizar(preludio.slice(6)));
      } else if (preludio.startsWith('@')) {
        reglas.push({ selectores: [], declaraciones: new Map(), media, anidada: false, arroba: preludio });
      } else {
        const declaraciones = new Map<string, string>();
        for (const trozo of cuerpo.split(';')) {
          const dos = trozo.indexOf(':');
          if (dos === -1) continue;
          declaraciones.set(normalizar(trozo.slice(0, dos)).toLowerCase(), normalizar(trozo.slice(dos + 1)));
        }
        reglas.push({ selectores: preludio.split(',').map(normalizar), declaraciones, media, anidada: cuerpo.includes('{'), arroba: undefined });
      }
      i = j;
    }
  };
  bloque(limpio, undefined);
  return reglas;
}

const reglas = parsear(css);
/** Reglas que tienen ese selector, fuera de cualquier consulta de medios o dentro de la dada. */
const reglasDe = (selector: string, media?: string): Regla[] => reglas.filter((r) => r.selectores.includes(selector) && r.media === media);
/** Valor de una propiedad según la última regla que la declara para ese selector. */
function valor(selector: string, propiedad: string, media?: string): string | undefined {
  let encontrado: string | undefined;
  for (const r of reglasDe(selector, media)) {
    const v = r.declaraciones.get(propiedad);
    if (v !== undefined) encontrado = v;
  }
  return encontrado;
}

const variablesRaiz = new Map<string, string>();
for (const r of reglasDe(':root')) for (const [k, v] of r.declaraciones) if (k.startsWith('--')) variablesRaiz.set(k, v);
/** Sustituye cada `var(--x)` por su valor, también las anidadas. */
function resolver(texto: string): string {
  let actual = texto;
  for (let vuelta = 0; vuelta < 10 && actual.includes('var('); vuelta++) {
    actual = actual.replace(/var\((--[a-z-]+)\)/g, (_todo, nombre: string) => variablesRaiz.get(nombre) ?? `?${nombre}?`);
  }
  return actual;
}
/** Nombre del color de la paleta que corresponde a un valor (`var(--cian)` o `#00ffff`), o `undefined`. */
function nombreDeColor(texto: string | undefined): string | undefined {
  if (texto === undefined) return undefined;
  const hex = resolver(texto).toLowerCase();
  return Object.entries(COLORES_TELETEXTO).find(([, v]) => v === hex)?.[0];
}
const hexDe = (nombre: string): string => COLORES_TELETEXTO[nombre as keyof typeof COLORES_TELETEXTO];

describe('El analizador de CSS de esta prueba (para que las demás no sean vacuas)', () => {
  it('lee reglas, selectores, declaraciones y consultas de medios, y descarta los comentarios', () => {
    const r = parsear('/* a { x: y } */ a, b.c { color : red ; margin:0 auto } @media (min-width: 10px) { d { top: 1px } } e { }');
    expect(r.map((x) => [x.selectores, [...x.declaraciones], x.media])).toEqual([
      [['a', 'b.c'], [['color', 'red'], ['margin', '0 auto']], undefined],
      [['d'], [['top', '1px']], '(min-width: 10px)'],
      [['e'], [], undefined],
    ]);
  });

  it('detecta reglas @ con y sin bloque, y el CSS anidado', () => {
    expect(parsear('@import url(x.css); a { color: red }').map((x) => x.arroba)).toEqual(['@import url(x.css)', undefined]);
    expect(parsear('@font-face { font-family: x }').map((x) => x.arroba)).toEqual(['@font-face']);
    expect(parsear('@keyframes k { from { top: 0 } }').map((x) => x.arroba)).toEqual(['@keyframes k']);
    expect(parsear('a { color: red; b { top: 0 } }')[0]?.anidada).toBe(true);
    expect(parsear('a { color: red }')[0]?.anidada).toBe(false);
  });

  it('la hoja real tiene reglas y ninguna está anidada', () => {
    expect(reglas.length).toBeGreaterThan(20);
    expect(reglas.filter((r) => r.anidada)).toEqual([]);
  });

  it('resuelve las variables de la paleta y las anidadas', () => {
    expect(resolver('var(--cian)')).toBe('#00ffff');
    expect(resolver('var(--foco-linea)')).toBe('#ffffff');
    expect(nombreDeColor('var(--foco-contorno)')).toBe('negro');
    expect(nombreDeColor('#FFFF00')).toBe('amarillo');
    expect(nombreDeColor('var(--inexistente)')).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------------------
// Variables de color
// ------------------------------------------------------------------------------------------------

describe('Las ocho variables de color de la paleta', () => {
  it.each(Object.entries(COLORES_TELETEXTO))('--%s vale %s', (nombre, hex) => {
    expect(variablesRaiz.get(`--${nombre}`)).toBe(hex);
  });

  it('no hay otras variables con un color escrito en hexadecimal: la paleta de ocho colores no se amplía (el naranja es de las alertas y el mapa)', () => {
    const conHex = [...variablesRaiz].filter(([, v]) => /^#[0-9a-f]{3,8}$/i.test(v)).map(([k]) => k.slice(2));
    expect(conHex.sort()).toEqual(Object.keys(COLORES_TELETEXTO).sort());
  });

  it('ninguna regla escribe un color a mano: todo color sale de las variables de la paleta', () => {
    for (const r of reglas) {
      if (r.selectores.includes(':root')) continue;
      for (const [propiedad, v] of r.declaraciones) {
        expect(v, `${r.selectores.join(', ')} { ${propiedad} }`).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\bhwb\(|\blab\(|\blch\(|\boklch\(|\bcolor\(/i);
      }
    }
  });
});

// ------------------------------------------------------------------------------------------------
// Escala tipográfica (6.3 y 18.5)
// ------------------------------------------------------------------------------------------------

/** Evalúa `max()`, `min()` y números con `px`, `%` y `vw`. `porcentaje` es el tamaño del que parte el `%` (el texto del navegador) y `ancho` el de la ventana. */
function evaluar(expresion: string, ancho: number, porcentaje: number): number {
  let i = 0;
  const texto = expresion.replace(/\s+/g, '');
  const funcion = (): number => {
    const nombre = /^(max|min)\(/.exec(texto.slice(i));
    if (nombre === null) {
      const n = /^(\d+(?:\.\d+)?)(px|%|vw)/.exec(texto.slice(i));
      if (n === null) throw new Error(`no se entiende «${texto.slice(i)}»`);
      i += n[0].length;
      const cantidad = Number(n[1]);
      return n[2] === 'px' ? cantidad : n[2] === '%' ? (cantidad / 100) * porcentaje : (cantidad / 100) * ancho;
    }
    i += nombre[0].length;
    const valores: number[] = [funcion()];
    while (texto[i] === ',') {
      i++;
      valores.push(funcion());
    }
    if (texto[i] !== ')') throw new Error('falta un paréntesis');
    i++;
    return nombre[1] === 'max' ? Math.max(...valores) : Math.min(...valores);
  };
  const resultado = funcion();
  if (i !== texto.length) throw new Error(`sobra «${texto.slice(i)}»`);
  return resultado;
}

describe('Texto base de 24 px o más desde 1280 px, y escalable (Requisitos 6.3 y 18.5)', () => {
  const MEDIA = '(min-width: 1280px)';
  const formula = valor('html', 'font-size', MEDIA);
  /** La fórmula aprobada, escrita a mano. */
  const aprobada = (ancho: number, textoDelNavegador: number): number => Math.max(24, 1.5 * textoDelNavegador, Math.min(0.015 * ancho, 57.6));

  it('el evaluador de esta prueba funciona', () => {
    expect(evaluar('max(24px, 150%, min(1.5vw, 57.6px))', 1280, 16)).toBeCloseTo(24, 10);
    expect(evaluar('max(24px, 150%, min(1.5vw, 57.6px))', 1920, 16)).toBeCloseTo(28.8, 10);
    expect(evaluar('max(24px, 150%, min(1.5vw, 57.6px))', 5000, 16)).toBeCloseTo(57.6, 10);
    expect(evaluar('min(10px, 5px)', 0, 0)).toBe(5);
    expect(() => evaluar('max(1px', 0, 0)).toThrow();
    expect(() => evaluar('2em', 0, 0)).toThrow();
  });

  it('la fórmula es exactamente max(24px, 150%, min(1.5vw, 57.6px)) y solo vale desde 1280 px', () => {
    expect(formula).toBe('max(24px, 150%, min(1.5vw, 57.6px))');
    expect(reglasDe('html', MEDIA)).toHaveLength(1);
    // Sin la consulta de medios, `html` no fija ningún tamaño: por debajo de 1280 px manda el tamaño de texto del usuario.
    expect(valor('html', 'font-size')).toBeUndefined();
    expect(reglas.filter((r) => r.media?.includes('1280px')).map((r) => r.media)).toEqual([MEDIA]);
  });

  it('a 1280 px con el texto del navegador en 16 px son exactamente 24 px, y a 1920 px son 28,8 px', () => {
    expect(evaluar(formula ?? '', 1280, 16)).toBe(24);
    expect(evaluar(formula ?? '', 1920, 16)).toBeCloseTo(28.8, 10);
    expect(evaluar(formula ?? '', 3840, 16)).toBeCloseTo(57.6, 10);
  });

  it('propiedad: desde 1280 px nunca baja de 24 px, sea cual sea el tamaño de texto del usuario', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1280, max: 8000 }), fc.integer({ min: 8, max: 72 }), (ancho, textoDelNavegador) => {
        expect(evaluar(formula ?? '', ancho, textoDelNavegador)).toBeGreaterThanOrEqual(24);
      }),
      { numRuns: 300 },
    );
  });

  it('propiedad: respeta el tamaño de texto del usuario (150 % o más de él) y coincide con la fórmula aprobada', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1280, max: 8000 }), fc.integer({ min: 8, max: 72 }), (ancho, textoDelNavegador) => {
        const tamano = evaluar(formula ?? '', ancho, textoDelNavegador);
        expect(tamano).toBeGreaterThanOrEqual(1.5 * textoDelNavegador - 1e-9);
        expect(tamano).toBeCloseTo(aprobada(ancho, textoDelNavegador), 9);
      }),
      { numRuns: 300 },
    );
  });

  it('propiedad: escala con la pantalla (no decrece al ensanchar) y deja de crecer a 3840 px (Requisito 6.10)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1280, max: 8000 }), fc.integer({ min: 0, max: 2000 }), (ancho, mas) => {
        const a = evaluar(formula ?? '', ancho, 16);
        const b = evaluar(formula ?? '', ancho + mas, 16);
        expect(b).toBeGreaterThanOrEqual(a - 1e-9);
        if (ancho >= 3840) expect(b).toBeCloseTo(a, 9);
      }),
      { numRuns: 300 },
    );
    expect(evaluar(formula ?? '', 1920, 16)).toBeGreaterThan(evaluar(formula ?? '', 1280, 16));
    expect(evaluar(formula ?? '', 3840, 16)).toBeGreaterThan(evaluar(formula ?? '', 1920, 16));
  });

  it('con el texto ampliado al 200 % en una ventana de 1280 px (texto de 32 px) la letra es de 48 px: crece y no se queda en 24 px', () => {
    expect(evaluar(formula ?? '', 1280, 32)).toBe(48);
  });

  it('ningún texto es menor que 1rem, y solo html cambia el tamaño base', () => {
    for (const r of reglas) {
      const v = r.declaraciones.get('font-size');
      if (v === undefined) continue;
      const donde = r.selectores.join(', ');
      if (r.selectores.includes('html')) continue;
      const m = /^(\d+(?:\.\d+)?)rem$/.exec(v);
      expect(m, `${donde}: font-size ${v} debe estar en rem`).not.toBeNull();
      expect(Number(m?.[1]), `${donde}: font-size ${v}`).toBeGreaterThanOrEqual(1);
    }
    expect(valor('body', 'font-size')).toBe('1rem');
  });

  it('no hay tamaños de texto en píxeles, ni en vw, ni en vh fuera de la fórmula de html (así el zoom y el tamaño de texto del usuario siguen funcionando)', () => {
    for (const r of reglas) {
      if (r.selectores.includes('html')) continue;
      for (const propiedad of ['font-size', 'line-height']) {
        const v = r.declaraciones.get(propiedad);
        if (v !== undefined) expect(v, `${r.selectores.join(', ')} ${propiedad}`).not.toMatch(/px|vw|vh|vmin|vmax/);
      }
    }
  });
});

// ------------------------------------------------------------------------------------------------
// Dimensiones: ancho mínimo, ancho máximo, columna y áreas táctiles
// ------------------------------------------------------------------------------------------------

describe('Ancho mínimo de 320 px, ancho máximo de 3840 px y columna de 40 caracteres (Requisitos 6.1, 6.9 y 6.10)', () => {
  it('body mantiene 320 px como mínimo y 3840 px como máximo, centrado', () => {
    expect(valor('body', 'min-width')).toBe('320px');
    expect(valor('body', 'max-width')).toBe('3840px');
    expect(valor('body', 'margin')).toBe('0 auto');
  });

  it('el fondo negro lo pone body y no un contenedor de ancho limitado: se extiende por toda la ventana, también más allá de 3840 px', () => {
    expect(nombreDeColor(valor('body', 'background'))).toBe('negro');
    expect(valor('html', 'background')).toBeUndefined();
    expect(valor('html', 'background-color')).toBeUndefined();
  });

  it('una URL o una referencia larga se parte: overflow-wrap anywhere, y nada fuerza un ancho mayor', () => {
    expect(valor('body', 'overflow-wrap')).toBe('anywhere');
    for (const r of reglas) {
      for (const propiedad of ['width', 'min-width']) {
        const v = r.declaraciones.get(propiedad);
        if (v === undefined || r.selectores.includes('body')) continue;
        // Solo se admite 100 %, `auto`, 1px (texto solo para lectores) o el lado mínimo de un control.
        expect(v, `${r.selectores.join(', ')} ${propiedad}`).toMatch(/^(100%|auto|1px|var\(--toque\))$/);
      }
    }
  });

  it('la columna de teletexto mide 40ch como máximo, se encoge con la ventana (width 100 %) y va centrada', () => {
    expect(valor('.pantalla', 'max-width')).toBe('40ch');
    expect(valor('.pantalla', 'width')).toBe('100%');
    expect(valor('.pantalla', 'margin')).toBe('0 auto');
  });

  it('la altura mínima usa 100vh con 100dvh después, para las barras de los navegadores móviles', () => {
    const r = reglasDe('.pantalla')[0];
    expect(r?.declaraciones.get('min-height')).toBe('100dvh');
    expect(css).toMatch(/min-height:\s*100vh;\s*min-height:\s*100dvh;/);
  });

  it('el teclado numérico cabe en 320 px: tres columnas de 44 px y dos huecos de 8 px suman 148 px, menos que los 304 px útiles', () => {
    expect(valor('.teclado', 'grid-template-columns')).toBe('repeat(3, minmax(var(--toque), 1fr))');
    expect(valor('.teclado', 'max-width')).toBe('20rem');
    expect(3 * 44 + 2 * 8).toBeLessThanOrEqual(320 - 2 * 8);
    expect(variablesRaiz.get('--espacio')).toBe('0.5rem');
  });

  it('el 0 va solo en la columna central y las tres columnas son las del teclado', () => {
    expect(valor('.tecla--cero', 'grid-column')).toBe('2');
  });

  it('la cabecera y los mensajes pasan a otra línea en vez de desbordar', () => {
    expect(valor('.cabecera', 'flex-wrap')).toBe('wrap');
    expect(valor('.mensaje__acciones', 'flex-wrap')).toBe('wrap');
  });

  it('las barras que se salen del relleno (etiqueta y cabecera) lo hacen con el mismo margen negativo que el relleno de la columna: sin desbordar', () => {
    expect(variablesRaiz.get('--espacio')).toBe('0.5rem');
    expect(valor('.etiqueta-prueba', 'margin')).toBe('0 calc(-1 * var(--espacio))');
    expect(valor('.cabecera', 'margin')).toBe('0 calc(-1 * var(--espacio))');
    expect(valor('.pantalla', 'padding')).toBe('0 var(--espacio) 1rem');
  });
});

describe('Objetivos táctiles de 44 x 44 px o más (Requisito 6.4)', () => {
  it('--toque vale max(44px, 2.75rem): 44 px como mínimo aunque el texto del usuario sea menor', () => {
    expect(variablesRaiz.get('--toque')).toBe('max(44px, 2.75rem)');
    // Con el texto del navegador en 12 px, 2.75rem serían 33 px; con el suelo de 44 px sigue siendo 44 px.
    expect(Math.max(44, 2.75 * 12)).toBe(44);
    expect(Math.max(44, 2.75 * 16)).toBe(44);
    expect(Math.max(44, 2.75 * 24)).toBe(66);
  });

  it.each(['.control', '.tecla', '.enlace-original'])('%s tiene de ancho y de alto mínimo el lado de --toque', (selector) => {
    expect(valor(selector, 'min-width'), `${selector} min-width`).toBe('var(--toque)');
    expect(valor(selector, 'min-height'), `${selector} min-height`).toBe('var(--toque)');
  });

  it('las columnas del teclado no bajan de --toque', () => {
    expect(valor('.teclado', 'grid-template-columns')).toContain('minmax(var(--toque), 1fr)');
  });

  it('ninguna regla fija una altura o un ancho máximo de un control por debajo de 44 px', () => {
    for (const r of reglas) {
      if (!r.selectores.some((s) => ['.control', '.tecla', '.enlace-original'].includes(s))) continue;
      for (const propiedad of ['height', 'max-height', 'width', 'max-width']) expect(r.declaraciones.get(propiedad), `${r.selectores.join(', ')} ${propiedad}`).toBeUndefined();
    }
  });

  it('el espacio entre teclas y controles (8 px) es mayor que el anillo de foco de 4 px: los anillos de dos controles vecinos no se tapan', () => {
    expect(valor('.teclado', 'gap')).toBe('var(--espacio)');
    expect(valor('.mensaje__acciones', 'gap')).toBe('var(--espacio)');
    expect(0.5 * 16).toBeGreaterThan(FOCO.grosorLineaPx + FOCO.grosorContornoPx);
  });
});

// ------------------------------------------------------------------------------------------------
// Contraste
// ------------------------------------------------------------------------------------------------

describe('Contraste de texto de 7:1 con la paleta existente (Requisitos 6.5 y 18.1)', () => {
  /** Texto y fondo que debe tener cada selector. El fondo de un selector sin `background` es el del contenedor, que se indica. Escrita a mano. */
  const ESPERADOS: ReadonlyArray<readonly [selector: string, texto: string, fondo: string]> = [
    ['body', 'blanco', 'negro'],
    ['.etiqueta-prueba', 'negro', 'amarillo'],
    ['.cabecera', 'blanco', 'azul'],
    ['.cabecera__numero', 'amarillo', 'azul'],
    ['.titulo', 'amarillo', 'negro'],
    ['.metadatos__etiqueta', 'cian', 'negro'],
    ['.enlace-original', 'cian', 'negro'],
    ['.control', 'negro', 'cian'],
    ['.control:hover', 'negro', 'amarillo'],
    ['.control:active', 'negro', 'verde'],
    ['.tecla', 'negro', 'blanco'],
    ['.tecla:hover', 'negro', 'amarillo'],
    ['.tecla:active', 'negro', 'verde'],
    ['.mensaje__titulo', 'amarillo', 'negro'],
    ['.mensaje', 'blanco', 'negro'],
  ];
  const HOVER = '(hover: hover)';
  /** Texto y fondo que la hoja declara para un selector, con los de su versión sin `:hover` ni `:active` como base. */
  function declarados(selector: string): { texto: string | undefined; fondo: string | undefined } {
    const base = selector.replace(/:(hover|active)$/, '');
    const propios = selector === base ? [] : reglasDe(selector, selector.endsWith(':hover') ? HOVER : undefined);
    const lista = [...reglasDe(base), ...propios];
    let texto: string | undefined;
    let fondo: string | undefined;
    for (const r of lista) {
      texto = r.declaraciones.get('color') ?? texto;
      fondo = r.declaraciones.get('background') ?? r.declaraciones.get('background-color') ?? fondo;
    }
    return { texto: nombreDeColor(texto), fondo: nombreDeColor(fondo) };
  }

  it.each(ESPERADOS)('%s: texto %s sobre fondo %s llega a 7:1', (_selector, texto, fondo) => {
    expect(contrastRatio(hexDe(texto), hexDe(fondo))).toBeGreaterThanOrEqual(7);
  });

  it.each(ESPERADOS)('%s declara el texto y el fondo esperados (lo que no declara lo hereda del contenedor)', (selector, texto, fondo) => {
    const d = declarados(selector);
    if (d.texto !== undefined) expect(d.texto, `${selector} color`).toBe(texto);
    if (d.fondo !== undefined) expect(d.fondo, `${selector} fondo`).toBe(fondo);
    // Lo que no declara lo hereda: el texto del cuerpo (blanco) o el fondo del contenedor; el cuerpo es negro.
    if (d.texto === undefined) expect(['body', '.mensaje']).toContain(selector);
    if (d.fondo === undefined) expect(['.cabecera__numero', '.titulo', '.metadatos__etiqueta', '.enlace-original', '.mensaje__titulo', '.mensaje', 'body']).toContain(selector);
  });

  it('el texto sobre el fondo heredado se mide contra el contenedor correcto: la cabecera es azul y los demás van sobre el negro del cuerpo', () => {
    expect(nombreDeColor(valor('.cabecera', 'background'))).toBe('azul');
    expect(nombreDeColor(valor('body', 'background'))).toBe('negro');
    for (const selector of ['.titulo', '.metadatos__etiqueta', '.enlace-original', '.mensaje__titulo', '.mensaje']) expect(valor(selector, 'background')).toBeUndefined();
  });

  it('toda regla que declara un color de texto o de fondo está en la tabla: un estilo nuevo obliga a añadir su par y a medirlo', () => {
    const enTabla = new Set(ESPERADOS.map(([s]) => s));
    for (const r of reglas) {
      if (r.selectores.includes(':root')) continue;
      const colorea = ['color', 'background', 'background-color'].some((p) => r.declaraciones.has(p));
      if (!colorea) continue;
      // Las reglas con varios selectores (".control, .tecla") valen si todos sus selectores están en la tabla.
      for (const s of r.selectores) expect(enTabla.has(s), `${s} declara color o fondo y no está en la tabla`).toBe(true);
    }
  });

  it('ningún texto usa rojo, magenta ni azul (no llegan a 7:1 sobre el negro)', () => {
    for (const r of reglas) {
      const texto = nombreDeColor(r.declaraciones.get('color'));
      if (texto !== undefined) expect(['rojo', 'magenta', 'azul'], `${r.selectores.join(', ')}`).not.toContain(texto);
    }
    for (const nombre of ['rojo', 'magenta', 'azul']) expect(contrastRatio(hexDe(nombre), hexDe('negro')), nombre).toBeLessThan(7);
  });

  it('el texto de ninguna combinación usa cian ni verde sobre azul, que quedan por debajo de 7:1', () => {
    for (const [selector, texto, fondo] of ESPERADOS) {
      if (fondo === 'azul') expect(['blanco', 'amarillo'], selector).toContain(texto);
    }
    expect(contrastRatio(hexDe('cian'), hexDe('azul'))).toBeLessThan(7);
    expect(contrastRatio(hexDe('verde'), hexDe('azul'))).toBeLessThan(7);
  });

  it('los controles y las teclas son cian o blancos con texto negro (el hover es amarillo y el pulsado, verde)', () => {
    for (const selector of ['.control', '.tecla']) expect(nombreDeColor(valor(selector, 'color')), selector).toBe('negro');
    expect(nombreDeColor(valor('.control', 'background'))).toBe('cian');
    expect(nombreDeColor(valor('.tecla', 'background'))).toBe('blanco');
  });

  it('el hover solo existe donde hay puntero (consulta hover: hover) y no es la única señal de nada', () => {
    expect(reglasDe('.control:hover', HOVER)).toHaveLength(1);
    expect(reglasDe('.tecla:hover', HOVER)).toHaveLength(1);
    expect(reglas.filter((r) => r.selectores.some((s) => s.includes(':hover')) && r.media !== HOVER)).toEqual([]);
  });

  it('el rótulo de prueba es negro sobre amarillo: el par que la paleta reserva para la Etiqueta_de_Prueba', () => {
    expect(nombreDeColor(valor('.etiqueta-prueba', 'color'))).toBe('negro');
    expect(nombreDeColor(valor('.etiqueta-prueba', 'background'))).toBe('amarillo');
  });
});

describe('Mensajes: se distinguen por el borde, sin texto rojo', () => {
  it('el borde del mensaje es cian y el del error es rojo y doble, con 3:1 o más frente al fondo negro', () => {
    expect(nombreDeColor(valor('.mensaje', 'border'))).toBeUndefined(); // el atajo `border` lleva ancho y estilo, no un color suelto
    expect(valor('.mensaje', 'border')).toBe('0.25rem solid var(--cian)');
    expect(nombreDeColor(valor('.mensaje--error', 'border-color'))).toBe('rojo');
    expect(valor('.mensaje--error', 'border-style')).toBe('double');
    expect(contrastRatio(hexDe('cian'), hexDe('negro'))).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(hexDe('rojo'), hexDe('negro'))).toBeGreaterThanOrEqual(3);
  });

  it('el error se distingue también sin el color: su borde es doble y el del mensaje informativo es simple', () => {
    expect(valor('.mensaje', 'border')).toContain('solid');
    expect(valor('.mensaje--error', 'border-style')).not.toBe('solid');
  });

  it('el título y las acciones del mensaje usan texto de la paleta de 7:1', () => {
    expect(nombreDeColor(valor('.mensaje__titulo', 'color'))).toBe('amarillo');
    expect(valor('.mensaje--error', 'color')).toBeUndefined();
    expect(valor('.mensaje--error', 'background')).toBeUndefined();
    expect(valor('.mensaje--error', 'background-color')).toBeUndefined();
  });
});

describe('El anillo de foco solo cae junto a fondos con 3:1 (Requisito 18.3)', () => {
  const FONDOS_DE_CONTENEDOR = ['negro', 'azul']; // la página, la cabecera y los mensajes
  const FONDOS_DE_CONTROL = ['cian', 'blanco', 'amarillo', 'verde']; // los controles, también en hover y pulsados

  it('los únicos fondos de color que no son negros ni azules son los de la etiqueta (no interactiva) y los de los controles', () => {
    const permitidos = new Set(['.etiqueta-prueba', '.control', '.tecla', '.control:hover', '.tecla:hover', '.control:active', '.tecla:active']);
    for (const r of reglas) {
      for (const propiedad of ['background', 'background-color']) {
        const nombre = nombreDeColor(r.declaraciones.get(propiedad));
        if (nombre === undefined || FONDOS_DE_CONTENEDOR.includes(nombre)) continue;
        for (const s of r.selectores) expect(permitidos.has(s), `${s} tiene fondo ${nombre}`).toBe(true);
      }
    }
  });

  it('los contenedores de controles tienen fondo negro o azul, y el anillo blanco los supera en 3:1', () => {
    for (const selector of ['body', '.cabecera']) {
      const nombre = nombreDeColor(valor(selector, 'background'));
      expect(FONDOS_DE_CONTENEDOR, selector).toContain(nombre);
      expect(contrastRatio(FOCO.linea, hexDe(nombre ?? '')), selector).toBeGreaterThanOrEqual(3);
    }
    for (const selector of ['.teclado', '.mensaje', '.mensaje__acciones', '.pantalla']) expect(valor(selector, 'background'), selector).toBeUndefined();
  });

  it('el contorno negro del foco supera 3:1 frente a todos los fondos de los controles', () => {
    for (const fondo of FONDOS_DE_CONTROL) expect(contrastRatio(FOCO.contorno, hexDe(fondo)), fondo).toBeGreaterThanOrEqual(3);
  });

  it('una prueba de cordura: el anillo blanco NO serviría junto a cian, amarillo ni verde', () => {
    for (const fondo of ['cian', 'amarillo', 'verde']) expect(contrastRatio(FOCO.linea, hexDe(fondo)), fondo).toBeLessThan(3);
  });
});

// ------------------------------------------------------------------------------------------------
// Foco (18.2 y 18.3)
// ------------------------------------------------------------------------------------------------

describe('Indicador de foco visible (Requisitos 18.2 y 18.3)', () => {
  const px = (texto: string | undefined): number => Number(/^(\d+)px/.exec(texto ?? '')?.[1]);

  it('FOCO y GROSOR_MINIMO_FOCO_PX de la paleta son los de la aprobación: blanco y negro de 2 px', () => {
    expect(GROSOR_MINIMO_FOCO_PX).toBe(2);
    expect(FOCO.linea).toBe('#ffffff');
    expect(FOCO.contorno).toBe('#000000');
    expect(FOCO.grosorLineaPx).toBe(2);
    expect(FOCO.grosorContornoPx).toBe(2);
  });

  it('la regla :focus pinta la línea de FOCO por fuera (outline) con el grosor de FOCO, y nunca menos de 2 px', () => {
    const outline = valor(':focus', 'outline');
    expect(outline).toBe('2px solid var(--foco-linea)');
    expect(px(outline)).toBe(FOCO.grosorLineaPx);
    expect(px(outline)).toBeGreaterThanOrEqual(GROSOR_MINIMO_FOCO_PX);
    expect(resolver(outline ?? '')).toBe(`2px solid ${FOCO.linea}`);
  });

  it('el contorno de FOCO va junto al elemento (box-shadow sin desenfoque) con el grosor de FOCO', () => {
    const sombra = valor(':focus', 'box-shadow');
    expect(sombra).toBe('0 0 0 2px var(--foco-contorno)');
    expect(resolver(sombra ?? '')).toBe(`0 0 0 ${FOCO.grosorContornoPx}px ${FOCO.contorno}`);
    expect(Number(/^0 0 0 (\d+)px/.exec(sombra ?? '')?.[1])).toBeGreaterThanOrEqual(GROSOR_MINIMO_FOCO_PX);
  });

  it('la línea queda justo fuera del contorno: outline-offset es igual al grosor del contorno', () => {
    expect(px(valor(':focus', 'outline-offset'))).toBe(FOCO.grosorContornoPx);
  });

  it('las variables del foco son los colores de FOCO', () => {
    expect(resolver('var(--foco-linea)')).toBe(FOCO.linea);
    expect(resolver('var(--foco-contorno)')).toBe(FOCO.contorno);
  });

  it('el anillo no se muestra para el clic del ratón y se muestra con el teclado, el mando y el foco puesto por código (:focus-visible)', () => {
    const r = reglasDe(':focus:not(:focus-visible)');
    expect(r).toHaveLength(1);
    expect(r[0]?.declaraciones.get('outline')).toBe('none');
    expect(r[0]?.declaraciones.get('box-shadow')).toBe('none');
  });

  it('el foco puesto por código en un elemento con tabindex="-1" (el contenido principal tras navegar) NO se oculta', () => {
    // Se mira el CSS sin comentarios: el comentario de la hoja explica justamente este caso.
    expect(sinComentarios(css)).not.toMatch(/tabindex/i);
    for (const r of reglas) for (const s of r.selectores) expect(s, 'ningún selector toca tabindex').not.toContain('tabindex');
    // Y se comprueba que la comprobación no es vacua: un selector como ese sí sería detectado.
    expect(sinComentarios('[tabindex="-1"]:focus { outline: none }')).toMatch(/tabindex/i);
    expect(parsear('[tabindex="-1"]:focus { outline: none }')[0]?.selectores[0]).toContain('tabindex');
  });

  it('solo una regla quita el contorno, y es la del ratón: nada más usa outline none, 0 o transparente', () => {
    for (const r of reglas) {
      for (const propiedad of ['outline', 'outline-width', 'outline-style', 'outline-color']) {
        const v = r.declaraciones.get(propiedad);
        if (v === undefined) continue;
        if (r.selectores.includes(':focus:not(:focus-visible)')) continue;
        expect(v, `${r.selectores.join(', ')} ${propiedad}`).not.toMatch(/^(none|0|0px|hidden|transparent)\b/);
      }
    }
    expect(reglas.filter((r) => r.declaraciones.get('outline') === 'none').map((r) => r.selectores)).toEqual([[':focus:not(:focus-visible)']]);
  });

  it('el foco no depende de que el elemento tenga un borde o un fondo propios: se aplica a cualquier elemento enfocable', () => {
    expect(reglasDe(':focus')).toHaveLength(1);
  });

  it('la regla del foco se declara sin :focus-visible primero: un navegador sin esa función sigue mostrando el anillo', () => {
    // :focus va como regla propia; la que usa :focus-visible solo lo quita. Si el navegador no entiende :focus-visible, descarta esa regla y el anillo queda.
    expect(reglasDe(':focus')[0]?.selectores).toEqual([':focus']);
  });
});

// ------------------------------------------------------------------------------------------------
// Contrato de clases
// ------------------------------------------------------------------------------------------------

describe('Contrato de clases con los bloques 5 y 6', () => {
  const CONTRATO = [
    'cabecera',
    'cabecera__numero',
    'control',
    'enlace-original',
    'etiqueta-prueba',
    'mensaje',
    'mensaje--error',
    'mensaje__acciones',
    'mensaje__titulo',
    'metadatos',
    'metadatos__etiqueta',
    'metadatos__valor',
    'pantalla',
    'solo-lectores',
    'tecla',
    'tecla--cero',
    'teclado',
    'titulo',
  ];

  it('la hoja define exactamente las clases del contrato aprobado, ni una más ni una menos', () => {
    const usadas = new Set<string>();
    for (const r of reglas) for (const s of r.selectores) for (const m of s.matchAll(/\.([A-Za-z][\w-]*)/g)) usadas.add(m[1] as string);
    expect([...usadas].sort()).toEqual([...CONTRATO].sort());
    expect(CONTRATO).toHaveLength(18);
  });

  it('cada clase del contrato tiene al menos una regla propia', () => {
    for (const clase of CONTRATO) expect(reglasDe(`.${clase}`).length + reglas.filter((r) => r.selectores.includes(`.${clase}`) && r.media !== undefined).length, clase).toBeGreaterThan(0);
  });

  it('los selectores son clases, pseudoclases y unos pocos elementos (html, body, p, *): no se estila por identificadores ni por atributos', () => {
    for (const r of reglas) {
      for (const s of r.selectores) {
        expect(s, s).not.toMatch(/#|\[/);
        expect(s, s).toMatch(/^(:root|\*|html|body|p|:focus|:focus:not\(:focus-visible\)|\.[a-z][\w-]*(:hover|:active)?)$/);
      }
    }
  });

  it('el elemento `p` conserva su margen de siempre y no cambia de color ni de tamaño', () => {
    expect(valor('p', 'margin')).toBe('0 0 0.5rem');
    expect([...(reglasDe('p')[0]?.declaraciones.keys() ?? [])]).toEqual(['margin']);
  });

  it('.solo-lectores sigue en el árbol de accesibilidad: se recorta, pero no usa display none, visibility hidden, opacity ni height 0', () => {
    expect(valor('.solo-lectores', 'position')).toBe('absolute');
    expect(valor('.solo-lectores', 'width')).toBe('1px');
    expect(valor('.solo-lectores', 'height')).toBe('1px');
    expect(valor('.solo-lectores', 'overflow')).toBe('hidden');
    expect(valor('.solo-lectores', 'clip-path')).toBe('inset(50%)');
    expect(valor('.solo-lectores', 'white-space')).toBe('nowrap');
    for (const prohibido of ['display', 'visibility', 'opacity']) expect(valor('.solo-lectores', prohibido), prohibido).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------------------
// Lo prohibido: CSP, orden de lectura, atrás y alcance
// ------------------------------------------------------------------------------------------------

describe('Nada de lo prohibido (CSP, orden de lectura, estados que no existen)', () => {
  const sinCom = sinComentarios(css);

  it('compatible con la CSP: sin url(), @import, @font-face ni recursos externos', () => {
    expect(sinCom).not.toMatch(/url\(|@import|@font-face|@charset|@namespace|expression\(|behavior\s*:|-moz-binding|https?:|\/\/\w/i);
    expect(reglas.filter((r) => r.arroba !== undefined).map((r) => r.arroba)).toEqual([]);
  });

  it('sin !important', () => {
    expect(sinCom).not.toMatch(/!\s*important/i);
  });

  it('el orden visual es el del DOM: sin order, row-reverse, column-reverse, grid-area, grid-row ni grid-template-areas', () => {
    expect(sinCom).not.toMatch(/\border\s*:/);
    expect(sinCom).not.toMatch(/row-reverse|column-reverse/);
    expect(sinCom).not.toMatch(/grid-template-areas|grid-area|grid-row|grid-auto-flow\s*:\s*dense/);
    // Un grid-column solo para colocar el 0 en la columna central: no reordena nada.
    const conColumna = reglas.filter((r) => r.declaraciones.has('grid-column')).map((r) => r.selectores);
    expect(conColumna).toEqual([['.tecla--cero']]);
  });

  it('sin animaciones ni transiciones (así no hace falta prefers-reduced-motion)', () => {
    expect(sinCom).not.toMatch(/\btransition|\banimation|@keyframes|scroll-behavior|prefers-reduced-motion/);
  });

  it('solo hay dos consultas de medios: el ancho de 1280 px y la capacidad de pasar el puntero (sin otros puntos de corte)', () => {
    const consultas = [...new Set(reglas.map((r) => r.media).filter((m): m is string => m !== undefined))].sort();
    expect(consultas).toEqual(['(hover: hover)', '(min-width: 1280px)']);
    expect(sinCom).not.toMatch(/max-width\s*:\s*\d+px\s*\)|min-width\s*:\s*(?!1280px)\d+px\s*\)|\(width\s*[<>]|@container|@supports|@layer|@scope/);
  });

  it('Atrás conserva su comportamiento normal sin historial: ningún estilo de desactivado, ni cursor o puntero que lo bloqueen', () => {
    expect(sinCom).not.toMatch(/:disabled|\[disabled|aria-disabled|pointer-events|not-allowed|\bopacity\b|\bfilter\b/);
    expect(sinCom).not.toMatch(/visibility\s*:\s*hidden|display\s*:\s*none/);
  });

  it('solo usa funciones de CSS que el navegador de destino de Vite entiende: sin :has, nesting, text-wrap, subgrid ni funciones nuevas', () => {
    expect(sinCom).not.toMatch(/:has\(|:is\(|:where\(|text-wrap|subgrid|@property|color-mix|light-dark|anchor\(|view-transition|field-sizing|&\s*[.:#]/);
    expect(reglas.filter((r) => r.anidada)).toEqual([]);
  });

  it('el CSS no sobrepasa el presupuesto de la carga inicial: menos de 10 KB sin comprimir y menos de 3 KB comprimido (el diseño reserva 10 KB comprimidos)', () => {
    expect(Buffer.byteLength(css, 'utf8')).toBeLessThan(10 * 1024);
    expect(gzipSync(Buffer.from(css, 'utf8'), { level: 9 }).length).toBeLessThan(3 * 1024);
  });

  it('no estiliza nada de otras tareas: sin reglas del mapa, la Portada, las alertas ni el Indicador_de_Datos', () => {
    expect(sinCom).not.toMatch(/\.(mapa|portada|alerta|nivel|leyenda|departamento|indicador|menu|reloj|sync|pie)\b/i);
  });

  it('el archivo es texto limpio: UTF-8, sin retornos de carro ni caracteres de control', () => {
    expect(css).not.toMatch(/\r|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
  });
});
