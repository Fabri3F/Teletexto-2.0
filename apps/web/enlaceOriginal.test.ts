import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_REFERENCIA } from '@teletexto/modelo';
import { NO_DISPONIBLE } from './format/dates.ts';
import { enlaceOriginal } from './enlaceOriginal.ts';

// Tarea 7.4, bloque 2. Requisitos 9.4 y 9.5. Pruebas de `enlaceOriginal.ts`.
//
// Pruebas de apoyo del bloque 2. La Propiedad 15 completa (el render del enlace, que se abre en pestaña nueva, y los metadatos en el DOM) es de la tarea 7.9 y necesita los
// componentes del bloque 5.
//
// ORÁCULOS INDEPENDIENTES.
//   - URL válida: el `href` esperado se arma aquí con concatenación de texto a partir de las partes que se generan (esquema, servidor en minúsculas, puerto, ruta, consulta y
//     fragmento, todos con caracteres seguros), sin usar `URL` ni la función probada.
//   - URL inválida: se genera solo con textos que no empiezan por `http://` o `https://`, o con una URL válida a la que se inserta un espacio o un carácter de control.
//   - Referencia: su longitud en caracteres Unicode se fija al generarla, a partir de un arreglo de caracteres sueltos (un emoji es un elemento), no con `Array.from`.
//   - Prioridad (URL válida, luego referencia, luego "No disponible"): sale de las etiquetas con que se genera cada caso.

const NO_DISP = 'No disponible';
const RUTA_DATOS = new URL('../../data/prueba/', import.meta.url);
const URL_BUENA = 'https://example.com/aviso-1';

const congelar = <T>(valor: T): T => {
  if (typeof valor === 'object' && valor !== null && !Object.isFrozen(valor)) {
    Object.freeze(valor);
    for (const hijo of Object.values(valor)) congelar(hijo);
  }
  return valor;
};
const sinComentarios = (fuente: string): string => fuente.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '');
const noDisponible = { tipo: 'no_disponible', texto: NO_DISP } as const;

// ------------------------------------------------------------------------------------------------
// Generadores
// ------------------------------------------------------------------------------------------------

const arbEtiquetaDns = fc.stringMatching(/^[a-z][a-z0-9]{0,9}$/);
/** Servidor en minúsculas: de una a tres etiquetas y un dominio de nivel superior de letras. */
const arbServidor = fc
  .tuple(fc.array(arbEtiquetaDns, { minLength: 1, maxLength: 3 }), fc.stringMatching(/^[a-z]{2,6}$/))
  .map(([etiquetas, tld]) => `${etiquetas.join('.')}.${tld}`);
const arbSegmento = fc.stringMatching(/^[A-Za-z0-9_~-]{1,8}$/);
/** Mayúsculas y minúsculas mezcladas en un texto, sin cambiar sus letras. */
const mezclar = (texto: string, mascara: readonly boolean[]): string => [...texto].map((c, i) => (mascara[i % mascara.length] ? c.toUpperCase() : c)).join('');

interface UrlGenerada {
  readonly texto: string;
  /** El `href` esperado: esquema y servidor en minúsculas, ruta con al menos "/". */
  readonly esperado: string;
}
const arbUrlValida: fc.Arbitrary<UrlGenerada> = fc
  .record({
    esquema: fc.constantFrom('http', 'https'),
    mascaraEsquema: fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }),
    servidor: arbServidor,
    mascaraServidor: fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }),
    puerto: fc.option(fc.integer({ min: 1024, max: 65535 }), { nil: undefined }),
    segmentos: fc.array(arbSegmento, { maxLength: 4 }),
    consulta: fc.option(fc.stringMatching(/^[a-z0-9=&]{1,12}$/), { nil: undefined }),
    fragmento: fc.option(fc.stringMatching(/^[a-z0-9]{1,8}$/), { nil: undefined }),
  })
  .map((p) => {
    const puerto = p.puerto === undefined ? '' : `:${p.puerto}`;
    const ruta = `/${p.segmentos.join('/')}`;
    const consulta = p.consulta === undefined ? '' : `?${p.consulta}`;
    const fragmento = p.fragmento === undefined ? '' : `#${p.fragmento}`;
    return {
      texto: `${mezclar(p.esquema, p.mascaraEsquema)}://${mezclar(p.servidor, p.mascaraServidor)}${puerto}${ruta}${consulta}${fragmento}`,
      esperado: `${p.esquema}://${p.servidor}${puerto}${ruta}${consulta}${fragmento}`,
    };
  });

const PREFIJO_HTTP = /^https?:\/\//i;
const ESQUEMAS_PELIGROSOS = ['javascript:', 'JAVASCRIPT:', 'JavaScript:', 'data:', 'vbscript:', 'file:', 'file://', 'ftp://', 'ftps://', 'blob:', 'about:', 'mailto:', 'tel:', 'ws://', 'wss://', 'chrome://', 'intent://', 'view-source:'];
/** Texto que no empieza por http:// ni https://: nunca puede ser una URL válida. */
const arbNoHttp: fc.Arbitrary<string> = fc.oneof(
  fc.tuple(fc.constantFrom(...ESQUEMAS_PELIGROSOS), fc.string({ maxLength: 30 })).map(([e, resto]) => `${e}${resto}`),
  fc.string({ maxLength: 40 }).filter((s) => !PREFIJO_HTTP.test(s)),
  fc.tuple(fc.constantFrom('/', '//', '', ' ', '\t', '\n', '.', './', '../', '#', '?'), fc.stringMatching(/^[a-z0-9./]{0,20}$/)).map(([p, r]) => `${p}${r}`),
  arbServidor, // un servidor sin esquema
);
/** Una URL válida con un espacio o un carácter de control insertado después del esquema. */
const CARACTERES_MALOS = [' ', '\t', '\n', '\r', '\u000b', '\u000c', '\u0000', '\u0001', '\u001f', '\u007f', '\u0085', '\u009f', '\u00a0', '\u2028', '\u2029', '\u3000', '\ufeff'];
const arbUrlConCaracterMalo: fc.Arbitrary<string> = fc
  .tuple(arbUrlValida, fc.constantFrom(...CARACTERES_MALOS), fc.nat(40))
  .map(([u, malo, posicion]) => {
    const minimo = u.texto.indexOf('://') + 3;
    const en = minimo + (posicion % (u.texto.length - minimo + 1));
    return `${u.texto.slice(0, en)}${malo}${u.texto.slice(en)}`;
  });

/** Referencia de `n` caracteres Unicode, contados al generarla: cada elemento del arreglo es un carácter (un emoji es uno). El primero nunca es un espacio. */
const POOL = ['a', 'Z', 'ñ', 'é', '中', '😀', '🇵', '1', '.', ',', ' '] as const;
const arbReferenciaDeLongitud = (n: number): fc.Arbitrary<string> =>
  fc.tuple(fc.constantFrom('a', 'Z', 'ñ', '中', '😀', '1'), fc.array(fc.constantFrom(...POOL), { minLength: n - 1, maxLength: n - 1 })).map(([primero, resto]) => `${primero}${resto.join('')}`);
const arbReferenciaValida: fc.Arbitrary<string> = fc.integer({ min: 1, max: 200 }).chain(arbReferenciaDeLongitud);
const arbReferenciaLarga: fc.Arbitrary<string> = fc.integer({ min: 201, max: 280 }).chain(arbReferenciaDeLongitud);
const arbReferenciaVacia: fc.Arbitrary<string> = fc.array(fc.constantFrom(' ', '\t', '\n', '\u00a0', '\u3000'), { maxLength: 8 }).map((c) => c.join(''));
const arbNoTexto: fc.Arbitrary<unknown> = fc.constantFrom<unknown>(null, 0, 1, 5, true, false, {}, [], ['Aviso'], { toString: () => 'Aviso' }, Number.NaN);

// ------------------------------------------------------------------------------------------------
// URL válida (Requisito 9.4)
// ------------------------------------------------------------------------------------------------

describe('enlaceOriginal: URL http o https válida', () => {
  it.each([
    ['http://example.com', 'http://example.com/'],
    ['https://example.com', 'https://example.com/'],
    ['https://example.com/', 'https://example.com/'],
    ['https://example.com/teletexto/prueba/aviso-003', 'https://example.com/teletexto/prueba/aviso-003'],
    ['https://example.com/a?b=c&d=e#f', 'https://example.com/a?b=c&d=e#f'],
    ['https://example.com:8443/ruta', 'https://example.com:8443/ruta'],
    ['http://localhost:3000/x', 'http://localhost:3000/x'],
    ['http://192.168.0.1/aviso', 'http://192.168.0.1/aviso'],
    ['https://[::1]/aviso', 'https://[::1]/aviso'],
    ['HTTPS://EXAMPLE.COM/Ruta', 'https://example.com/Ruta'],
    ['HtTp://Example.Com/x', 'http://example.com/x'],
    ['https://münchen.de/', 'https://xn--mnchen-3ya.de/'],
    ['https://www.senamhi.gob.pe/?p=aviso&id=12', 'https://www.senamhi.gob.pe/?p=aviso&id=12'],
  ])('%s se acepta como enlace', (entrada, href) => {
    expect(enlaceOriginal({ urlOriginal: entrada })).toEqual({ tipo: 'enlace', href, target: '_blank', rel: 'noopener noreferrer' });
  });

  it('el enlace se abre en una pestaña nueva y con protección noopener noreferrer (Requisito 9.4)', () => {
    const r = enlaceOriginal({ urlOriginal: URL_BUENA });
    expect(r.tipo).toBe('enlace');
    if (r.tipo !== 'enlace') return;
    expect(r.target).toBe('_blank');
    expect(r.rel).toBe('noopener noreferrer');
    expect(Object.keys(r).sort()).toEqual(['href', 'rel', 'target', 'tipo']);
  });

  it('propiedad: toda URL http o https bien formada es un enlace y su href es el esperado (esquema y servidor en minúsculas)', () => {
    fc.assert(
      fc.property(arbUrlValida, (u) => {
        expect(enlaceOriginal({ urlOriginal: u.texto })).toEqual({ tipo: 'enlace', href: u.esperado, target: '_blank', rel: 'noopener noreferrer' });
      }),
      { numRuns: 500 },
    );
  });

  it('propiedad: el href es siempre una URL http o https y es seguro para un atributo (sin <, >, comillas dobles ni espacios), sea cual sea la ruta', () => {
    const arbRutaLibre = fc.stringMatching(/^[^\s\u0000-\u001f\u007f-\u009f#?]{0,30}$/);
    fc.assert(
      fc.property(arbRutaLibre, fc.constantFrom('http', 'https'), (ruta, esquema) => {
        const r = enlaceOriginal({ urlOriginal: `${esquema}://example.com/${ruta}` });
        expect(r.tipo).toBe('enlace');
        if (r.tipo !== 'enlace') return;
        expect(r.href.startsWith(`${esquema}://example.com/`)).toBe(true);
        expect(r.href).not.toMatch(/[<>"\s]/);
      }),
      { numRuns: 300 },
    );
  });

  it('un servidor con caracteres no permitidos en un nombre de servidor no es una URL válida', () => {
    // Son los caracteres que el analizador de URL del navegador prohíbe en un servidor. Lo que ese analizador acepta (por ejemplo una comilla doble) no se rechaza
    // aquí: la regla de validez es la del esquema de datos y la del navegador, no una lista propia.
    for (const mala of ['https://exa<mple.com/', 'https://exa>mple.com/', 'https://exa^mple.com/', 'https://exa|mple.com/', 'https://exa%mple.com/', 'https://exa[mple.com/']) {
      expect(enlaceOriginal({ urlOriginal: mala }), mala).toEqual(noDisponible);
    }
  });
});

// ------------------------------------------------------------------------------------------------
// URL rechazada
// ------------------------------------------------------------------------------------------------

describe('enlaceOriginal: esquemas peligrosos, URL malformadas y valores inesperados', () => {
  it.each<[string, unknown]>([
    ['javascript:alert(1)', 'javascript:alert(1)'],
    ['JAVASCRIPT:alert(1)', 'JAVASCRIPT:alert(1)'],
    ['javascript con tabulación dentro', 'java\tscript:alert(1)'],
    ['javascript con salto de línea', 'java\nscript:alert(1)'],
    ['javascript disfrazado de http', 'javascript://example.com/%0Aalert(1)'],
    ['data: html', 'data:text/html,<script>alert(1)</script>'],
    ['data: base64', 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=='],
    ['vbscript:', 'vbscript:msgbox(1)'],
    ['file:', 'file:///etc/passwd'],
    ['ftp:', 'ftp://example.com/aviso'],
    ['blob:', 'blob:https://example.com/uuid'],
    ['about:', 'about:blank'],
    ['mailto:', 'mailto:aviso@example.com'],
    ['esquema relativo al protocolo', '//example.com/aviso'],
    ['ruta relativa', '/aviso/1'],
    ['ruta relativa con puntos', '../aviso'],
    ['sin esquema', 'example.com/aviso'],
    ['solo el esquema', 'https://'],
    ['solo el esquema http', 'http://'],
    ['esquema con una sola barra', 'https:/example.com'],
    ['esquema sin barras', 'https:example.com'],
    ['esquema con tres barras y nada más', 'https:///'],
    ['sin servidor y con puerto', 'https://:80/'],
    ['sin servidor y con consulta', 'http://?x=1'],
    ['arroba sin servidor', 'https://@/'],
    ['puerto fuera de rango', 'https://example.com:99999/'],
    ['puerto que no es un número', 'https://example.com:abc/'],
    ['IPv6 sin cerrar', 'http://[::1/'],
    ['espacio al principio', ' https://example.com/'],
    ['espacio al final', 'https://example.com/ '],
    ['salto de línea al final', 'https://example.com/\n'],
    ['espacio dentro de la ruta', 'https://example.com/a b'],
    ['espacio dentro del servidor', 'https://exa mple.com/'],
    ['tabulación dentro', 'https://exa\tmple.com/'],
    ['carácter de control en la ruta', 'https://example.com/a\u0001b'],
    ['DEL en la ruta', 'https://example.com/a\u007fb'],
    ['carácter de control C1 en la ruta', 'https://example.com/a\u0085b'],
    ['espacio de no separación', 'https://example.com/a\u00a0b'],
    ['texto vacío', ''],
    ['solo espacios', '   '],
    ['un nombre', 'Aviso oficial de SENAMHI'],
    ['un número', 123],
    ['null', null],
    ['undefined', undefined],
    ['true', true],
    ['un objeto vacío', {}],
    ['un arreglo con una URL', ['https://example.com/']],
    ['un objeto URL', new URL('https://example.com/')],
    ['un objeto con toString', { toString: () => 'https://example.com/' }],
  ])('%s no es una URL válida y, sin referencia, da "No disponible"', (_etiqueta, urlOriginal) => {
    expect(enlaceOriginal({ urlOriginal })).toEqual(noDisponible);
  });

  it('propiedad: un texto que no empieza por http:// o https:// (incluidos los esquemas peligrosos) nunca es un enlace', () => {
    fc.assert(
      fc.property(arbNoHttp, (texto) => {
        expect(enlaceOriginal({ urlOriginal: texto }).tipo).not.toBe('enlace');
        // Con una referencia válida al lado, se usa la referencia.
        expect(enlaceOriginal({ urlOriginal: texto, referencia: 'Aviso 12' })).toEqual({ tipo: 'referencia', texto: 'Aviso 12' });
      }),
      { numRuns: 500 },
    );
  });

  it('propiedad: una URL válida con un espacio o un carácter de control dentro deja de ser válida', () => {
    fc.assert(
      fc.property(arbUrlConCaracterMalo, (texto) => {
        expect(enlaceOriginal({ urlOriginal: texto }).tipo, JSON.stringify(texto)).not.toBe('enlace');
      }),
      { numRuns: 500 },
    );
  });

  it('propiedad: lo que no es un texto nunca es un enlace, sea lo que sea', () => {
    fc.assert(
      fc.property(fc.anything().filter((v) => typeof v !== 'string'), (valor) => {
        expect(enlaceOriginal({ urlOriginal: valor }).tipo).not.toBe('enlace');
      }),
      { numRuns: 200 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// URL con usuario o contraseña (credenciales en la autoridad)
// ------------------------------------------------------------------------------------------------

describe('enlaceOriginal: URL con usuario o contraseña en la autoridad', () => {
  it.each([
    ['https://senamhi.gob.pe@otro-sitio.com', 'el servidor real es otro-sitio.com, aunque el texto parezca senamhi.gob.pe'],
    ['https://usuario:clave@ejemplo.com', 'usuario y contraseña'],
  ])('%s se rechaza (%s)', (urlOriginal) => {
    expect(enlaceOriginal({ urlOriginal })).toEqual(noDisponible);
  });

  it.each([
    ['solo usuario', 'https://usuario@ejemplo.com'],
    ['solo contraseña', 'https://:clave@ejemplo.com'],
    ['usuario con los dos puntos y sin contraseña', 'https://usuario:@ejemplo.com'],
    ['con http', 'http://usuario:clave@ejemplo.com'],
    ['con puerto y ruta', 'http://usuario:clave@ejemplo.com:8080/ruta?x=1#f'],
    ['esquema en mayúsculas', 'HTTPS://usuario:clave@EJEMPLO.COM/'],
    ['dos arrobas: el usuario es "a@b"', 'https://a@b@ejemplo.com'],
    ['usuario con la arroba codificada', 'https://senamhi.gob.pe%40x:pw@ejemplo.com'],
    ['dominio oficial como usuario y otro servidor', 'https://www.senamhi.gob.pe@192.168.0.1/aviso'],
    ['usuario con IPv6', 'https://usuario@[::1]/'],
  ])('credenciales: %s (%s) se rechaza', (_etiqueta, urlOriginal) => {
    expect(enlaceOriginal({ urlOriginal })).toEqual(noDisponible);
  });

  it('con credenciales no hay enlace, pero se usa la referencia si es válida', () => {
    expect(enlaceOriginal({ urlOriginal: 'https://senamhi.gob.pe@otro-sitio.com', referencia: 'Aviso 12' })).toEqual({ tipo: 'referencia', texto: 'Aviso 12' });
    expect(enlaceOriginal({ urlOriginal: 'https://usuario:clave@ejemplo.com', referencia: 'Aviso 12' })).toEqual({ tipo: 'referencia', texto: 'Aviso 12' });
  });

  it('con credenciales y una referencia demasiado larga: "No disponible"', () => {
    expect(enlaceOriginal({ urlOriginal: 'https://usuario:clave@ejemplo.com', referencia: 'a'.repeat(201) })).toEqual(noDisponible);
  });

  it('una URL válida sin credenciales sigue teniendo prioridad sobre la referencia', () => {
    expect(enlaceOriginal({ urlOriginal: 'https://ejemplo.com/aviso', referencia: 'Aviso 12' })).toEqual({ tipo: 'enlace', href: 'https://ejemplo.com/aviso', target: '_blank', rel: 'noopener noreferrer' });
  });

  it.each([
    ['https://ejemplo.com/a@b', 'https://ejemplo.com/a@b'],
    ['https://ejemplo.com/a/b@c/d', 'https://ejemplo.com/a/b@c/d'],
    ['https://ejemplo.com/?correo=a@b.pe', 'https://ejemplo.com/?correo=a@b.pe'],
    ['https://ejemplo.com/#a@b', 'https://ejemplo.com/#a@b'],
    ['https://ejemplo.com:8443/x?u=a:b@c#d@e', 'https://ejemplo.com:8443/x?u=a:b@c#d@e'],
    ['https://ejemplo.com/ruta:con:dos:puntos', 'https://ejemplo.com/ruta:con:dos:puntos'],
    // Una arroba vacía no lleva usuario ni contraseña: el navegador la elimina y el enlace devuelto no la tiene.
    ['https://@ejemplo.com', 'https://ejemplo.com/'],
    ['https://:@ejemplo.com', 'https://ejemplo.com/'],
  ])('una arroba que no es una credencial no cambia nada: %s es un enlace', (entrada, href) => {
    expect(enlaceOriginal({ urlOriginal: entrada })).toEqual({ tipo: 'enlace', href, target: '_blank', rel: 'noopener noreferrer' });
  });

  it('la barra invertida que termina la autoridad no esconde un servidor: el enlace devuelto apunta al servidor que el navegador abriría', () => {
    const r = enlaceOriginal({ urlOriginal: 'https://senamhi.gob.pe\\@otro-sitio.com' });
    expect(r.tipo).toBe('enlace');
    if (r.tipo !== 'enlace') return;
    expect(new URL(r.href).hostname).toBe('senamhi.gob.pe');
    expect(new URL(r.href).username).toBe('');
    expect(r.href).not.toContain('otro-sitio.com@');
  });

  it('propiedad: a cualquier URL válida se le puede añadir un usuario, con o sin contraseña, y deja de ser un enlace', () => {
    const arbUsuario = fc.stringMatching(/^[a-z0-9.]{1,12}$/);
    const arbContrasena = fc.option(fc.stringMatching(/^[a-z0-9]{0,8}$/), { nil: undefined });
    fc.assert(
      fc.property(arbUrlValida, arbUsuario, arbContrasena, (u, usuario, contrasena) => {
        const inicio = u.texto.indexOf('://') + 3;
        const credenciales = contrasena === undefined ? `${usuario}@` : `${usuario}:${contrasena}@`;
        const conCredenciales = `${u.texto.slice(0, inicio)}${credenciales}${u.texto.slice(inicio)}`;
        expect(enlaceOriginal({ urlOriginal: conCredenciales }), conCredenciales).toEqual(noDisponible);
        expect(enlaceOriginal({ urlOriginal: conCredenciales, referencia: 'Aviso 12' }), conCredenciales).toEqual({ tipo: 'referencia', texto: 'Aviso 12' });
        // La misma URL sin credenciales sigue siendo un enlace.
        expect(enlaceOriginal({ urlOriginal: u.texto })).toEqual({ tipo: 'enlace', href: u.esperado, target: '_blank', rel: 'noopener noreferrer' });
      }),
      { numRuns: 300 },
    );
  });

  it('propiedad: una arroba en la ruta, la consulta o el fragmento no es una credencial y el enlace se conserva', () => {
    fc.assert(
      fc.property(fc.constantFrom('http', 'https'), arbServidor, arbSegmento, arbSegmento, (esquema, servidor, a, b) => {
        const url = `${esquema}://${servidor}/${a}@${b}?q=${a}@${b}#${a}@${b}`;
        expect(enlaceOriginal({ urlOriginal: url })).toEqual({ tipo: 'enlace', href: url, target: '_blank', rel: 'noopener noreferrer' });
      }),
      { numRuns: 300 },
    );
  });

  it('el href de un enlace aceptado nunca lleva usuario ni contraseña', () => {
    fc.assert(
      fc.property(fc.oneof(arbUrlValida.map((u) => u.texto), fc.constant('https://usuario:clave@ejemplo.com'), fc.constant('https://@ejemplo.com'), fc.constant('http://:@ejemplo.com')), (texto) => {
        const r = enlaceOriginal({ urlOriginal: texto });
        if (r.tipo !== 'enlace') return;
        const url = new URL(r.href);
        expect(url.username).toBe('');
        expect(url.password).toBe('');
      }),
      { numRuns: 200 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// Referencia textual (límite de 200 caracteres)
// ------------------------------------------------------------------------------------------------

describe('enlaceOriginal: referencia textual de 200 caracteres como máximo (Requisito 9.4)', () => {
  it('el límite del modelo es 200', () => {
    expect(MAX_REFERENCIA).toBe(200);
  });

  it('una referencia de 200 caracteres se muestra completa', () => {
    const texto = 'a'.repeat(200);
    expect(enlaceOriginal({ referencia: texto })).toEqual({ tipo: 'referencia', texto });
  });

  it('una referencia de 201 caracteres NO se trunca: da "No disponible"', () => {
    expect(enlaceOriginal({ referencia: 'a'.repeat(201) })).toEqual(noDisponible);
  });

  it('los caracteres se cuentan como caracteres Unicode, no como unidades UTF-16: 200 emojis valen, 201 no', () => {
    const doscientos = '😀'.repeat(200); // 400 unidades UTF-16
    expect(doscientos.length).toBe(400);
    expect(enlaceOriginal({ referencia: doscientos })).toEqual({ tipo: 'referencia', texto: doscientos });
    expect(enlaceOriginal({ referencia: '😀'.repeat(201) })).toEqual(noDisponible);
  });

  it('una letra con acento combinado cuenta dos caracteres: 100 valen (200), 101 no (202)', () => {
    const cien = 'e\u0301'.repeat(100);
    expect(enlaceOriginal({ referencia: cien })).toEqual({ tipo: 'referencia', texto: cien });
    expect(enlaceOriginal({ referencia: 'e\u0301'.repeat(101) })).toEqual(noDisponible);
  });

  it('el texto se devuelve tal como llegó: sin recortar espacios ni cambiar nada', () => {
    const texto = '  Aviso de prueba PRUEBA-SENAMHI-001.  Documento ficticio.  ';
    expect(enlaceOriginal({ referencia: texto })).toEqual({ tipo: 'referencia', texto });
  });

  it('una referencia vacía o de solo espacios no es una referencia', () => {
    for (const vacia of ['', ' ', '   ', '\t', '\n', '\u00a0', '\u3000', ' \n\t ']) expect(enlaceOriginal({ referencia: vacia }), JSON.stringify(vacia)).toEqual(noDisponible);
  });

  it('una referencia que no es un texto no es una referencia', () => {
    for (const valor of [null, undefined, 0, 12, true, {}, [], ['Aviso'], { toString: () => 'Aviso' }]) expect(enlaceOriginal({ referencia: valor })).toEqual(noDisponible);
  });

  it('propiedad: de 1 a 200 caracteres Unicode se muestra tal cual; de 201 en adelante da "No disponible", sin truncar', () => {
    fc.assert(
      fc.property(arbReferenciaValida, (texto) => {
        expect(enlaceOriginal({ referencia: texto })).toEqual({ tipo: 'referencia', texto });
      }),
      { numRuns: 300 },
    );
    fc.assert(
      fc.property(arbReferenciaLarga, (texto) => {
        expect(enlaceOriginal({ referencia: texto })).toEqual(noDisponible);
      }),
      { numRuns: 300 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// Prioridad
// ------------------------------------------------------------------------------------------------

describe('enlaceOriginal: prioridad de la URL, luego la referencia, luego "No disponible" (Requisitos 9.4 y 9.5)', () => {
  it('una URL válida tiene prioridad sobre la referencia', () => {
    expect(enlaceOriginal({ urlOriginal: URL_BUENA, referencia: 'Aviso 12' })).toEqual({ tipo: 'enlace', href: URL_BUENA, target: '_blank', rel: 'noopener noreferrer' });
  });

  it('una URL válida tiene prioridad aunque la referencia sea demasiado larga', () => {
    expect(enlaceOriginal({ urlOriginal: URL_BUENA, referencia: 'a'.repeat(201) }).tipo).toBe('enlace');
  });

  it('una URL inválida no impide usar la referencia', () => {
    expect(enlaceOriginal({ urlOriginal: 'javascript:alert(1)', referencia: 'Aviso 12' })).toEqual({ tipo: 'referencia', texto: 'Aviso 12' });
  });

  it('sin URL válida y con una referencia demasiado larga: "No disponible"', () => {
    expect(enlaceOriginal({ urlOriginal: 'ftp://example.com', referencia: 'a'.repeat(201) })).toEqual(noDisponible);
  });

  it('ni URL ni referencia: "No disponible", con el texto exacto de format/dates.ts (Requisito 9.5)', () => {
    expect(enlaceOriginal({})).toEqual(noDisponible);
    expect(enlaceOriginal({ urlOriginal: undefined, referencia: undefined })).toEqual(noDisponible);
    const vacio = enlaceOriginal({});
    expect(vacio.tipo).toBe('no_disponible');
    expect(vacio.tipo === 'no_disponible' ? vacio.texto : undefined).toBe(NO_DISPONIBLE);
    expect(NO_DISPONIBLE).toBe(NO_DISP);
  });

  it('propiedad: la decisión sigue la prioridad según la validez de cada campo, que se fija al generar el caso', () => {
    type EstadoUrl = 'valida' | 'invalida' | 'ausente';
    type EstadoReferencia = 'valida' | 'larga' | 'vacia' | 'ausente' | 'noTexto';
    const arbUrlSegunEstado = (estado: EstadoUrl): fc.Arbitrary<{ valor: unknown; href?: string }> =>
      estado === 'valida'
        ? arbUrlValida.map((u) => ({ valor: u.texto, href: u.esperado }))
        : estado === 'invalida'
          ? fc.oneof(arbNoHttp, arbUrlConCaracterMalo, arbNoTexto).map((valor) => ({ valor }))
          : fc.constant({ valor: undefined });
    const arbReferenciaSegunEstado = (estado: EstadoReferencia): fc.Arbitrary<unknown> =>
      estado === 'valida' ? arbReferenciaValida : estado === 'larga' ? arbReferenciaLarga : estado === 'vacia' ? arbReferenciaVacia : estado === 'noTexto' ? arbNoTexto : fc.constant(undefined);
    const arbCaso = fc
      .tuple(fc.constantFrom<EstadoUrl>('valida', 'invalida', 'ausente'), fc.constantFrom<EstadoReferencia>('valida', 'larga', 'vacia', 'ausente', 'noTexto'))
      .chain(([urlEstado, refEstado]) => fc.tuple(fc.constant(urlEstado), fc.constant(refEstado), arbUrlSegunEstado(urlEstado), arbReferenciaSegunEstado(refEstado)));
    fc.assert(
      fc.property(arbCaso, ([urlEstado, refEstado, url, referencia]) => {
        const aviso: Record<string, unknown> = {};
        if (urlEstado !== 'ausente') aviso['urlOriginal'] = url.valor;
        if (refEstado !== 'ausente') aviso['referencia'] = referencia;
        const r = enlaceOriginal(aviso);
        if (urlEstado === 'valida') {
          expect(r).toEqual({ tipo: 'enlace', href: url.href, target: '_blank', rel: 'noopener noreferrer' });
        } else if (refEstado === 'valida') {
          expect(r).toEqual({ tipo: 'referencia', texto: referencia });
        } else {
          expect(r).toEqual(noDisponible);
        }
      }),
      { numRuns: 500 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// Avisos que no son objetos, datos reales y caché
// ------------------------------------------------------------------------------------------------

describe('enlaceOriginal: avisos inesperados, datos reales y caché', () => {
  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['un texto con una URL', 'https://example.com/'],
    ['un número', 5],
    ['true', true],
    ['un arreglo', []],
    ['una función', () => undefined],
  ])('si el aviso no es un objeto (%s), da "No disponible" y no lanza errores', (_etiqueta, aviso) => {
    expect(enlaceOriginal(aviso)).toEqual(noDisponible);
  });

  it('solo cuentan las propiedades propias del aviso: las heredadas se ignoran', () => {
    const heredado = Object.create({ urlOriginal: URL_BUENA, referencia: 'Aviso 12' }) as unknown;
    expect(enlaceOriginal(heredado)).toEqual(noDisponible);
  });

  it('los campos de más del aviso no cambian el resultado', () => {
    const base = { urlOriginal: URL_BUENA, referencia: 'Aviso 12' };
    expect(enlaceOriginal({ ...base, id: 'x', textoOriginal: 'y', recomendaciones: [], resumen: { texto: 'z' } })).toEqual(enlaceOriginal(base));
  });

  it('con los avisos reales de los datos de prueba: la URL del aviso 003 es un enlace y los otros tres usan su referencia', () => {
    const conjunto = JSON.parse(readFileSync(new URL('alertas.json', RUTA_DATOS), 'utf8')) as { alertas: Array<{ id: string; aviso: { urlOriginal?: string; referencia?: string } }> };
    expect(conjunto.alertas).toHaveLength(4);
    for (const alerta of conjunto.alertas) {
      const r = enlaceOriginal(alerta.aviso);
      if (alerta.aviso.urlOriginal !== undefined) {
        expect(r, alerta.id).toEqual({ tipo: 'enlace', href: alerta.aviso.urlOriginal, target: '_blank', rel: 'noopener noreferrer' });
      } else {
        expect(r, alerta.id).toEqual({ tipo: 'referencia', texto: alerta.aviso.referencia });
      }
    }
    expect(conjunto.alertas.filter((a) => enlaceOriginal(a.aviso).tipo === 'enlace').map((a) => a.id)).toEqual(['prueba-alerta-003']);
  });

  it('el mismo aviso da el mismo resultado tal como llega de la red y guardado en la caché (JSON)', () => {
    fc.assert(
      fc.property(fc.option(arbUrlValida.map((u) => u.texto), { nil: undefined }), fc.option(fc.oneof(arbReferenciaValida, arbReferenciaLarga), { nil: undefined }), (urlOriginal, referencia) => {
        const deRed: Record<string, unknown> = {};
        if (urlOriginal !== undefined) deRed['urlOriginal'] = urlOriginal;
        if (referencia !== undefined) deRed['referencia'] = referencia;
        expect(enlaceOriginal(JSON.parse(JSON.stringify(deRed)))).toEqual(enlaceOriginal(deRed));
      }),
      { numRuns: 200 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// Inmutabilidad, pureza y reutilización
// ------------------------------------------------------------------------------------------------

describe('Inmutabilidad, pureza y sin constantes duplicadas', () => {
  it('no modifica el aviso (congelado en profundidad), es determinista y devuelve resultados nuevos y congelados', () => {
    fc.assert(
      fc.property(fc.oneof(arbUrlValida.map((u) => u.texto), arbNoHttp), fc.oneof(arbReferenciaValida, arbReferenciaLarga, arbNoTexto), (urlOriginal, referencia) => {
        const aviso = congelar({ id: 'a', urlOriginal, referencia, recomendaciones: [{ clave: 'c', frases: ['f'] }] });
        const antes = JSON.stringify(aviso);
        const a = enlaceOriginal(aviso);
        const b = enlaceOriginal(aviso);
        expect(a).toEqual(b);
        expect(a).not.toBe(b);
        expect(Object.isFrozen(a)).toBe(true);
        expect(JSON.stringify(aviso)).toBe(antes);
      }),
      { numRuns: 200 },
    );
  });

  const codigo = sinComentarios(readFileSync(new URL('./enlaceOriginal.ts', import.meta.url), 'utf8'));

  it('el límite viene de MAX_REFERENCIA del modelo (no se escribe 200 a mano) y "No disponible" de format/dates.ts', () => {
    expect(codigo).toContain('MAX_REFERENCIA');
    expect(codigo).not.toMatch(/\b200\b/);
    expect(codigo).not.toContain('No disponible');
    expect([...codigo.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1])).toEqual(['@teletexto/modelo', './format/dates.ts']);
  });

  it('no trunca la referencia ni inserta HTML: no usa slice, substring, substr, innerHTML ni insertAdjacentHTML', () => {
    for (const prohibido of ['.slice(', '.substring(', '.substr(', 'innerHTML', 'insertAdjacentHTML', 'document.write', 'eval(']) expect(codigo, prohibido).not.toContain(prohibido);
  });

  it('no usa red, almacenamiento, reloj, azar ni el DOM', () => {
    for (const prohibido of ['window', 'document', 'navigator', 'fetch', 'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'Date', 'performance', 'setTimeout', 'Math.random', 'console']) {
      expect(codigo, prohibido).not.toContain(prohibido);
    }
  });
});
