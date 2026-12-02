import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { escapeText } from './sanitize.ts';

// Tarea 4.5. Property 20 (design.md): sanitización de contenido externo. Requisito 15.6.
//
// Para toda cadena de texto recibida de una fuente, incluidas las que contienen `<script>`, atributos de evento (`onerror=`),
// comillas y entidades, el contenido mostrado no crea elementos `script` ni atributos `on*`, y el texto aparece como texto.
//
// LO QUE ESTA PRUEBA ES Y LO QUE NO ES
//   - Prueba `escapeText` con cadenas hostiles generadas, de dos maneras: (1) la cadena escapada no contiene ningún carácter con
//     significado en HTML y se vuelve a leer igual; (2) la cadena escapada, metida en tres plantillas de marcado, produce exactamente los
//     elementos y atributos de la plantilla y nada más.
//   - Para (2) se usa un TOKENIZADOR HTML PROPIO, escrito en esta prueba (no se agregó ninguna biblioteca de DOM). Es un subconjunto del
//     tokenizador de HTML5: etiquetas de inicio y de fin, atributos entre comillas dobles, simples o sin comillas, comentarios y
//     entidades. NO SUSTITUYE UNA PRUEBA DE DOM REAL: no aplica las reglas de un navegador sobre el árbol, ni sus normalizaciones del
//     flujo de entrada (los retornos de carro y los NUL se quitan de las cadenas antes de usarlas en las plantillas). La comprobación en
//     un DOM real, con las vistas ya hechas, corresponde a las pruebas de extremo a extremo con Playwright.
//   - Para que el tokenizador sea creíble, un `describe` aparte comprueba que detecta lo que debe detectar: cadenas hostiles SIN escapar y
//     tres escapes incompletos escritos aquí (solo `<`, sin comillas, solo la primera aparición).
//
// LIMITACIÓN CONOCIDA: `escapeText` es seguro en el texto de un elemento y en atributos ENTRE COMILLAS (dobles o simples). NO lo es en un
// atributo SIN comillas: no escapa el espacio, el signo igual ni el acento grave, así que `x onmouseover=alert(1)` crea un atributo
// `onmouseover` en `<a title=${x}>`. Tampoco sanea URL (`javascript:`): eso lo evita el esquema, que exige http(s) en `urlOriginal`.
// Ninguna de las dos cosas es un caso de la Property 20; la propiedad se limita a texto y atributos entre comillas, y el segundo
// `describe` deja constancia del primer límite con una prueba para que no pase inadvertido.
//
// En las vistas con Preact no se usa `escapeText` (Preact ya escapa el texto y los atributos): sirve para las cadenas de marcado
// construidas a mano y para lo que se entrega a otra API que interprete HTML (ver sanitize.ts).

// ------------------------------------------------------------------------------------------------
// Decodificación y tokenizador (escritos aquí)
// ------------------------------------------------------------------------------------------------

const ENTIDADES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };

/** Decodifica en UNA sola pasada las cinco entidades que escribe `escapeText`. Una entidad escrita dos veces (`&amp;lt;`) da `&lt;`. */
const decodificar = (texto: string): string => texto.replace(/&(amp|lt|gt|quot|#39);/g, (_, nombre: string) => ENTIDADES[nombre] as string);

type Token =
  | { tipo: 'inicio'; nombre: string; atributos: [string, string][] }
  | { tipo: 'fin'; nombre: string }
  | { tipo: 'texto'; texto: string }
  | { tipo: 'comentario' }
  | { tipo: 'incompleta' };

const esLetra = (c: string | undefined): boolean => c !== undefined && /[A-Za-z]/.test(c);
const esEspacio = (c: string | undefined): boolean => c !== undefined && /[\t\n\f\r ]/.test(c);

/**
 * Tokeniza `html` como lo haría un navegador en lo que importa aquí: un `<` solo abre una etiqueta si lo sigue una letra (o `/` y una
 * letra), `<!` y `<?` abren un comentario, y los nombres de etiqueta y de atributo no distinguen mayúsculas. El texto y los valores de
 * atributo se decodifican. Una etiqueta que llega al final sin cerrarse da un token `incompleta` (un navegador la descartaría).
 */
function tokenizar(html: string): Token[] {
  const tokens: Token[] = [];
  let texto = '';
  const volcarTexto = (): void => {
    if (texto !== '') tokens.push({ tipo: 'texto', texto: decodificar(texto) });
    texto = '';
  };
  let i = 0;
  while (i < html.length) {
    const c = html[i] as string;
    if (c !== '<') {
      texto += c;
      i++;
      continue;
    }
    const siguiente = html[i + 1];
    if (siguiente === '!' || siguiente === '?') {
      volcarTexto();
      const esComentario = html.startsWith('<!--', i);
      const fin = esComentario ? html.indexOf('-->', i + 4) : html.indexOf('>', i + 2);
      tokens.push({ tipo: 'comentario' });
      i = fin === -1 ? html.length : fin + (esComentario ? 3 : 1);
      continue;
    }
    const esFin = siguiente === '/';
    if (!esLetra(esFin ? html[i + 2] : siguiente)) {
      texto += '<'; // un "<" que no abre una etiqueta es texto
      i++;
      continue;
    }
    volcarTexto();
    let j = i + (esFin ? 2 : 1);
    let nombre = '';
    while (j < html.length && !esEspacio(html[j]) && html[j] !== '/' && html[j] !== '>') nombre += html[j++];
    const atributos: [string, string][] = [];
    let cerrada = false;
    while (j < html.length) {
      while (j < html.length && (esEspacio(html[j]) || html[j] === '/')) j++;
      if (html[j] === '>') {
        j++;
        cerrada = true;
        break;
      }
      if (j >= html.length) break;
      let nombreAtributo = '';
      while (j < html.length && !esEspacio(html[j]) && html[j] !== '/' && html[j] !== '>' && (html[j] !== '=' || nombreAtributo === '')) nombreAtributo += html[j++];
      while (esEspacio(html[j])) j++;
      let valor = '';
      if (html[j] === '=') {
        j++;
        while (esEspacio(html[j])) j++;
        const comilla = html[j];
        if (comilla === '"' || comilla === "'") {
          const cierre = html.indexOf(comilla, j + 1);
          if (cierre === -1) {
            j = html.length; // comilla sin cerrar: el final del texto llega dentro de la etiqueta
            break;
          }
          valor = html.slice(j + 1, cierre);
          j = cierre + 1;
        } else {
          while (j < html.length && !esEspacio(html[j]) && html[j] !== '>') valor += html[j++];
        }
      }
      const clave = nombreAtributo.toLowerCase();
      if (!atributos.some(([existente]) => existente === clave)) atributos.push([clave, decodificar(valor)]); // el primero que aparece gana
    }
    i = j;
    if (!cerrada) {
      tokens.push({ tipo: 'incompleta' });
    } else if (esFin) {
      tokens.push({ tipo: 'fin', nombre: nombre.toLowerCase() });
    } else {
      tokens.push({ tipo: 'inicio', nombre: nombre.toLowerCase(), atributos });
    }
  }
  volcarTexto();
  return tokens;
}

/** Lo que la Property 20 prohíbe: un elemento `script` o un atributo `on*`. */
const hayRiesgo = (tokens: readonly Token[]): boolean =>
  tokens.some((t) => t.tipo === 'inicio' && (t.nombre === 'script' || t.atributos.some(([nombre]) => nombre.startsWith('on'))));

// ------------------------------------------------------------------------------------------------
// Plantillas de marcado
// ------------------------------------------------------------------------------------------------

interface Plantilla {
  nombre: string;
  /** El HTML con `contenido` metido donde va el texto externo. */
  armar: (contenido: string) => string;
  /** Los tokens que debe producir ese HTML si `contenido` es el escape de `original`: la plantilla y nada más. */
  esperados: (original: string) => Token[];
}

const PLANTILLAS: readonly Plantilla[] = [
  {
    nombre: 'texto de un elemento',
    armar: (c) => `<p>${c}</p>`,
    esperados: (o) => [{ tipo: 'inicio', nombre: 'p', atributos: [] }, ...(o === '' ? [] : [{ tipo: 'texto', texto: o } as Token]), { tipo: 'fin', nombre: 'p' }],
  },
  {
    nombre: 'atributo entre comillas dobles',
    armar: (c) => `<a title="${c}">enlace</a>`,
    esperados: (o) => [{ tipo: 'inicio', nombre: 'a', atributos: [['title', o]] }, { tipo: 'texto', texto: 'enlace' }, { tipo: 'fin', nombre: 'a' }],
  },
  {
    nombre: 'atributo entre comillas simples',
    armar: (c) => `<a title='${c}'>enlace</a>`,
    esperados: (o) => [{ tipo: 'inicio', nombre: 'a', atributos: [['title', o]] }, { tipo: 'texto', texto: 'enlace' }, { tipo: 'fin', nombre: 'a' }],
  },
];

// ------------------------------------------------------------------------------------------------
// Generador: texto externo hostil
// ------------------------------------------------------------------------------------------------

const FRAGMENTOS_HOSTILES = [
  '<script>',
  '</script>',
  '<script>alert(1)</script>',
  '<ScRiPt SRC=//evil.example/x.js></ScRiPt>',
  '<scr<script>ipt>',
  '<img src=x onerror=alert(1)>',
  '<img src="x" onerror="alert(1)">',
  '<svg/onload=alert(1)>',
  '<body onload=alert(1)>',
  '<iframe srcdoc="<script>alert(1)</script>">',
  '</p><script>alert(1)</script><p>',
  '</a><script>alert(1)</script>',
  '" onfocus="alert(1)" autofocus="',
  "' onclick='alert(1)' x='",
  '"><script>alert(1)</script>',
  "'><script>alert(1)</script>",
  '" onmouseover=alert(1) x="',
  '<!--',
  '-->',
  '<![CDATA[',
  '<?php',
  '<',
  '>',
  '"',
  "'",
  '`',
  '=',
  '&',
  '&amp;',
  '&lt;script&gt;',
  '&#60;script&#62;',
  '&#x3c;script&#x3e;',
  '&quot;',
  '&#39;',
  'javascript:alert(1)',
  '%3Cscript%3E',
  '＜script＞', // ancho completo: no es "<" para HTML, se queda como texto
  '\n',
  '\t',
  'Áncash ñandú 🌧',
  '\u200b',
] as const;

/** Texto externo hostil: mezcla de fragmentos peligrosos, de caracteres sueltos con significado en HTML y de texto libre. */
const arbHtmlHostil: fc.Arbitrary<string> = fc
  .array(fc.oneof({ weight: 5, arbitrary: fc.constantFrom(...FRAGMENTOS_HOSTILES) }, { weight: 2, arbitrary: fc.string({ unit: 'binary', maxLength: 6 }) }), { maxLength: 10 })
  .map((partes) => partes.join(''));

/** Lo que el navegador normaliza en el flujo de entrada (retornos de carro y NUL): el tokenizador de esta prueba no lo hace, así que se quita. */
const sinNormalizacionDelNavegador = (texto: string): string => texto.replace(/[\r\u0000]/g, '');

// ------------------------------------------------------------------------------------------------
// Property 20
// ------------------------------------------------------------------------------------------------

describe('Property 20: sanitización de contenido externo (escapeText)', () => {
  // Feature: teletexto-2-0
  // Property 20: Sanitización de contenido externo
  // Validates: Requirements 15.6
  it('Feature: teletexto-2-0, Property 20: Sanitización de contenido externo. Validates: Requirements 15.6', () => {
    // 1. El texto escapado no tiene ningún carácter con significado en HTML y el texto original se recupera tal cual.
    fc.assert(
      fc.property(arbHtmlHostil, (original) => {
        const escapado = escapeText(original);
        expect(escapado, JSON.stringify(original)).not.toMatch(/[<>"']/);
        // Todo "&" abre una de las cinco entidades que escribe `escapeText`: no queda ninguna entidad que el navegador pueda interpretar de otra forma.
        expect(escapado.replace(/&(?:amp|lt|gt|quot|#39);/g, ''), JSON.stringify(original)).not.toContain('&');
        expect(decodificar(escapado), JSON.stringify(original)).toBe(original);
      }),
      { numRuns: 100 },
    );

    // 2. El texto escapado, en el texto de un elemento y en atributos con comillas dobles o simples, no crea elementos ni atributos
    //    nuevos (ni `script` ni `on*`), y el texto aparece como texto: se recupera exacto en la posición que le corresponde.
    fc.assert(
      fc.property(arbHtmlHostil, fc.constantFrom(...PLANTILLAS), (hostil, plantilla) => {
        const original = sinNormalizacionDelNavegador(hostil);
        const tokens = tokenizar(plantilla.armar(escapeText(original)));
        expect(hayRiesgo(tokens), `${plantilla.nombre}: ${JSON.stringify(original)}`).toBe(false);
        expect(tokens, `${plantilla.nombre}: ${JSON.stringify(original)}`).toEqual(plantilla.esperados(original));
      }),
      { numRuns: 100 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// El tokenizador detecta lo que debe detectar
// ------------------------------------------------------------------------------------------------

describe('Property 20: el tokenizador de la prueba detecta el riesgo (control del oráculo)', () => {
  /** Cadenas peligrosas SIN escapar, con la plantilla donde dejan de ser texto. */
  const SIN_ESCAPAR: readonly (readonly [string, Plantilla, string])[] = [
    ['una etiqueta script en el texto', PLANTILLAS[0] as Plantilla, '<script>alert(1)</script>'],
    ['una etiqueta script en mayúsculas', PLANTILLAS[0] as Plantilla, '<SCRIPT SRC=//evil.example/x.js></SCRIPT>'],
    ['un atributo onerror', PLANTILLAS[0] as Plantilla, '<img src=x onerror=alert(1)>'],
    ['un cierre que abre un script', PLANTILLAS[0] as Plantilla, '</p><script>alert(1)</script><p>'],
    ['una comilla doble que abre un atributo onfocus', PLANTILLAS[1] as Plantilla, '" onfocus="alert(1)" autofocus="'],
    ['una comilla simple que abre un atributo onclick', PLANTILLAS[2] as Plantilla, "' onclick='alert(1)' x='"],
    ['una comilla que cierra el atributo y abre un script', PLANTILLAS[1] as Plantilla, '"><script>alert(1)</script>'],
  ];

  it.each(SIN_ESCAPAR)('sin escapar, %s se detecta como riesgo; con escapeText, no', (_descripcion, plantilla, hostil) => {
    expect(hayRiesgo(tokenizar(plantilla.armar(hostil)))).toBe(true);
    expect(hayRiesgo(tokenizar(plantilla.armar(escapeText(hostil))))).toBe(false);
    expect(tokenizar(plantilla.armar(escapeText(hostil)))).toEqual(plantilla.esperados(hostil));
  });

  // Tres formas habituales de escapar mal. El oráculo debe encontrar riesgo con cada una, en alguna plantilla.
  const ESCAPES_INCOMPLETOS: readonly (readonly [string, (texto: string) => string])[] = [
    ['solo "<" y ">"', (t) => t.replace(/</g, '&lt;').replace(/>/g, '&gt;')],
    ['sin las comillas', (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')],
    ['solo la primera aparición de cada carácter', (t) => t.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;').replace("'", '&#39;')],
  ];

  it.each(ESCAPES_INCOMPLETOS)('un escape incompleto (%s) deja pasar riesgo en alguna plantilla', (_nombre, escapar) => {
    const hostiles = [...FRAGMENTOS_HOSTILES.filter((f) => /script|on[a-z]+=/i.test(f)), '<<script>', '"" onfocus="x" b="', "'' onclick='x' b='"];
    const conRiesgo = hostiles.some((hostil) => PLANTILLAS.some((p) => hayRiesgo(tokenizar(p.armar(escapar(hostil))))));
    expect(conRiesgo).toBe(true);
    // Y el escape real no deja pasar ninguno de esos mismos casos.
    for (const hostil of hostiles) for (const p of PLANTILLAS) expect(hayRiesgo(tokenizar(p.armar(escapeText(hostil)))), `${p.nombre}: ${hostil}`).toBe(false);
  });

  it('el tokenizador entiende lo básico: etiquetas, atributos con los tres tipos de comillas, mayúsculas, comentarios y entidades', () => {
    expect(tokenizar('<P Title="a&amp;b" data-x=\'c\' hidden onClick=f()>hola &lt;b&gt;</P>')).toEqual([
      { tipo: 'inicio', nombre: 'p', atributos: [['title', 'a&b'], ['data-x', 'c'], ['hidden', ''], ['onclick', 'f()']] },
      { tipo: 'texto', texto: 'hola <b>' },
      { tipo: 'fin', nombre: 'p' },
    ]);
    expect(tokenizar('a < b <3 <!-- c --> d')).toEqual([{ tipo: 'texto', texto: 'a < b <3 ' }, { tipo: 'comentario' }, { tipo: 'texto', texto: ' d' }]);
    expect(tokenizar('<p title="sin cerrar')).toEqual([{ tipo: 'incompleta' }]);
  });
});

// ------------------------------------------------------------------------------------------------
// Limitación conocida
// ------------------------------------------------------------------------------------------------

describe('Property 20: límite conocido de escapeText (no es una garantía, es una constancia)', () => {
  it('en un atributo SIN comillas, el texto escapado puede crear un atributo on*: escapeText no es para ese contexto', () => {
    const tokens = tokenizar(`<a title=${escapeText('x onmouseover=alert(1)')}>enlace</a>`);
    expect(hayRiesgo(tokens)).toBe(true);
    // Con comillas, el mismo texto queda dentro del valor del atributo.
    expect(hayRiesgo(tokenizar(`<a title="${escapeText('x onmouseover=alert(1)')}">enlace</a>`))).toBe(false);
  });
});
