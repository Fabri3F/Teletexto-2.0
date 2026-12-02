import type { Manifiesto } from '@teletexto/modelo';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { isValidPageNumber, pageToUrl, resolverPagina, resolverRuta, urlToPage } from './router.ts';

// Cada propiedad ejecuta cientos de secuencias en un solo it: con toda la suite en paralelo puede acercarse al límite por defecto de 5 s, así que se declara uno propio.
vi.setConfig({ testTimeout: 60_000 });

// Tareas 4.7 y 4.8. Property 6 (ida y vuelta entre número de página y URL; Requisitos 5.11, 5.12, 5.13 y 1.6) y Property 7 (resolución de
// número de página; Requisitos 5.2, 5.3, 5.4, 5.6, 6.7 y 6.8), sobre `pageToUrl`, `urlToPage`, `resolverPagina` y `resolverRuta`.
//
// ALCANCE
//   - Son funciones puras. Lo que hace el shell con el resultado (tarea 7.4) NO se prueba aquí: mostrar "Página no encontrada" con la
//     opción de volver a la Portada, conservar visible la página anterior, los tiempos de 1 s y 3 s de los Requisitos 5.2 y 5.3, y la
//     tecla de confirmación del Requisito 6.7. De esos requisitos se prueba la parte que decide el router: qué página es, y cuándo no existe.
//   - La Property 6 dice que "toda ruta que no corresponda a un número de página del manifiesto" da "no encontrada". El código y el Requisito
//     1.1 fijan tres excepciones, que esta prueba respeta: '' y '/' son la Portada, y '/100' es la Portada esté o no en el manifiesto.
//   - Se mantienen SEPARADOS el reconocimiento de la forma de una URL (¿es `/NNN`?) y la existencia de la página en el manifiesto.
//
// ORÁCULOS INDEPENDIENTES (nada de lo esperado se calcula con las funciones de producción)
//   - Formato de la URL: se arma con los dígitos del número (centenas, decenas y unidades), sin plantillas con el número ni regex.
//   - Lectura de la URL: un lector por código de carácter, escrito aquí, comparado con `urlToPage` sobre cadenas aleatorias densas en casi-URL.
//   - Rutas sin forma de página: se construyen por mutación de una URL válida, de modo que se sabe que son inválidas sin ejecutar `urlToPage`.
//   - Manifiesto: lo que existe se conoce por CONSTRUCCIÓN. El generador crea entradas completas y entradas con una sola falla conocida; la
//     primera entrada completa de cada número es la esperada, y se compara por identidad de objeto.

// ------------------------------------------------------------------------------------------------
// Oráculo de formato y lectura de URL (escrito aquí)
// ------------------------------------------------------------------------------------------------

const digito = (n: number): string => String.fromCharCode(48 + n);

/** Los tres dígitos de un número de 100 a 999, uno por uno: centenas, decenas y unidades. */
const tresDigitos = (n: number): string => digito(Math.floor(n / 100)) + digito(Math.floor(n / 10) % 10) + digito(n % 10);

/** URL canónica esperada: `/` y los tres dígitos. */
const urlEsperada = (n: number): string => `/${tresDigitos(n)}`;

/**
 * Lector de rutas por código de carácter. Reglas del Requisito 5.11 y de 1.1: `''` y `/` son la Portada; `/` seguido de exactamente tres
 * dígitos ASCII, con una sola barra final opcional, es la página de esos tres dígitos si el valor está entre 100 y 999; todo lo demás no es una página.
 */
function leerRuta(ruta: string): number | undefined {
  if (ruta === '' || ruta === '/') return 100;
  if (ruta.charAt(0) !== '/') return undefined;
  let resto = ruta.slice(1);
  if (resto.length === 4 && resto.charAt(3) === '/') resto = resto.slice(0, 3);
  if (resto.length !== 3) return undefined;
  let valor = 0;
  for (let i = 0; i < 3; i++) {
    const codigo = resto.charCodeAt(i);
    if (codigo < 48 || codigo > 57) return undefined;
    valor = valor * 10 + (codigo - 48);
  }
  return valor >= 100 ? valor : undefined;
}

/** Formas de una ruta que NO tiene forma de página, construidas a partir de una URL válida: cada una rompe una regla. */
function rutasSinForma(n: number): Record<string, string> {
  const s = tresDigitos(n);
  const [a, b, c] = [s.charAt(0), s.charAt(1), s.charAt(2)];
  const anchoCompleto = (texto: string): string => [...texto].map((d) => String.fromCharCode(0xff10 + d.charCodeAt(0) - 48)).join('');
  const arabeIndico = (texto: string): string => [...texto].map((d) => String.fromCharCode(0x0660 + d.charCodeAt(0) - 48)).join('');
  return {
    cuatroDigitosPorLaIzquierda: `/0${s}`,
    cuatroDigitosPorLaDerecha: `/${s}${c}`,
    dosDigitos: `/${a}${b}`,
    unDigito: `/${a}`,
    menorQue100: `/0${b}${c}`,
    ceroCero: '/000',
    extension: `/${s}.json`,
    prefijo: `/p/${s}`,
    prefijoYExtension: `/p/${s}.json`,
    consulta: `/${s}?x=1`,
    hash: `/${s}#a`,
    hashAntes: `/#/${s}`,
    hashSinBarra: `#/${s}`,
    sinBarraInicial: s,
    barraDoble: `//${s}`,
    dosBarrasFinales: `/${s}//`,
    segmentoExtra: `/${s}/x`,
    espacioAlInicio: ` /${s}`,
    espacioAlFinal: `/${s} `,
    espacioTrasLaBarra: `/ ${s}`,
    saltoDeLinea: `/${s}\n`,
    retornoYSalto: `/${s}\r\n`,
    saltoAlInicio: `\n/${s}`,
    signoMenos: `/-${s}`,
    signoMas: `/+${s}`,
    notacionCientifica: `/${a}e${c}`,
    hexadecimal: `/0x${a}`,
    porcentajes: `/%${a}${b}%${c}`,
    anchoCompleto: `/${anchoCompleto(s)}`,
    arabeIndico: `/${arabeIndico(s)}`,
    conEsquema: `https://ejemplo.pe/${s}`,
    barraInvertida: `\\${s}`,
    letraAlFinal: `/${a}${b}x`,
    letraAlInicio: `/x${b}${c}`,
    puntoDecimal: `/${a}.${b}`,
  };
}

// ------------------------------------------------------------------------------------------------
// Generadores del manifiesto (la verdad se conoce por construcción)
// ------------------------------------------------------------------------------------------------

/** Título de 1 a 40 caracteres Unicode (un punto de código cada uno, también emojis): con 40 es el límite. */
const arbTitulo = fc.oneof(
  { weight: 4, arbitrary: fc.array(fc.constantFrom('a', 'Z', 'Á', 'ñ', '1', ' ', '-', '🌧', '😀'), { minLength: 1, maxLength: 40 }).map((partes) => partes.join('')) },
  // Muchos emojis: más de 40 unidades UTF-16 pero 40 caracteres o menos. El límite se cuenta en caracteres Unicode, no en unidades UTF-16.
  { weight: 2, arbitrary: fc.integer({ min: 21, max: 40 }).map((cantidad) => '🌧'.repeat(cantidad)) },
  { weight: 1, arbitrary: fc.constantFrom('x'.repeat(40), '🌧'.repeat(40), 'Á'.repeat(40), 'a') },
);

/** Pocos números frecuentes (para que haya repetidos) y números de cualquier parte del rango. */
const arbNumeroDeManifiesto = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom(100, 101, 200, 400, 555, 999) },
  { weight: 4, arbitrary: fc.integer({ min: 100, max: 999 }) },
);

interface Ranura {
  numero: number;
  /** Verdadero: entrada completa. Falso: una entrada con una falla conocida, la que elige `variante`. */
  completa: boolean;
  variante: number;
  titulo: string;
  bytes: number;
  umbral: number;
  /** Una entrada completa puede traer campos de más. */
  extra: boolean;
}

const arbRanura: fc.Arbitrary<Ranura> = fc.record({
  numero: arbNumeroDeManifiesto,
  completa: fc.boolean(),
  variante: fc.nat({ max: 1000 }),
  titulo: arbTitulo,
  bytes: fc.nat({ max: 1_000_000 }),
  umbral: fc.integer({ min: 1, max: 10_000 }),
  extra: fc.boolean(),
});

type Registro = Record<string, unknown>;

const sin = (entrada: Registro, campo: string): Registro => {
  const copia = { ...entrada };
  delete copia[campo];
  return copia;
};

/** Cada una rompe UNA regla de entrada completa del manifiesto (título, ruta, hash, bytes, umbral, número o la forma misma de la entrada). */
const RUIDOS: readonly ((entrada: Registro) => unknown)[] = [
  (e) => ({ numero: e['numero'] }),
  (e) => sin(e, 'titulo'),
  (e) => sin(e, 'ruta'),
  (e) => sin(e, 'hash'),
  (e) => sin(e, 'bytes'),
  (e) => sin(e, 'umbralHoras'),
  (e) => ({ ...e, titulo: '' }),
  (e) => ({ ...e, titulo: 'x'.repeat(41) }),
  (e) => ({ ...e, titulo: '🌧'.repeat(41) }), // 41 caracteres Unicode, aunque 82 unidades UTF-16
  (e) => ({ ...e, titulo: 5 }),
  (e) => ({ ...e, ruta: '' }),
  (e) => ({ ...e, ruta: null }),
  (e) => ({ ...e, hash: '' }),
  (e) => ({ ...e, hash: undefined }),
  (e) => ({ ...e, bytes: -1 }),
  (e) => ({ ...e, bytes: 1.5 }),
  (e) => ({ ...e, bytes: Number.NaN }),
  (e) => ({ ...e, bytes: 2 ** 53 }),
  (e) => ({ ...e, bytes: '10' }),
  (e) => ({ ...e, umbralHoras: 0 }),
  (e) => ({ ...e, umbralHoras: 0.5 }),
  (e) => ({ ...e, umbralHoras: '24' }),
  (e) => ({ ...e, numero: String(e['numero']) }),
  (e) => ({ ...e, numero: (e['numero'] as number) + 0.5 }),
  () => null,
  () => 5,
  () => 'texto',
  (e) => [e['numero'], e['titulo']],
];

function entradaCompleta(r: Ranura): Registro {
  const base: Registro = { numero: r.numero, titulo: r.titulo, ruta: `/p/${r.numero}.json`, hash: `hash-${r.numero}-${r.bytes}`, bytes: r.bytes, umbralHoras: r.umbral };
  return r.extra ? { ...base, extra: 'campo de más', otro: [1, 2] } : base;
}

interface ManifiestoGenerado {
  manifiesto: Manifiesto;
  /** Primera entrada COMPLETA de cada número, por construcción. */
  primeras: Map<number, Registro>;
}

/** El manifiesto con las entradas de las ranuras, en ese orden, y la verdad de qué existe: las `version`, `generadoEn` y `recursos` son cualquier cosa. */
function armarManifiesto(ranuras: readonly Ranura[], restoDelManifiesto: Registro): ManifiestoGenerado {
  const primeras = new Map<number, Registro>();
  const paginas = ranuras.map((r) => {
    const completa = entradaCompleta(r);
    if (r.completa) {
      if (!primeras.has(r.numero)) primeras.set(r.numero, completa);
      return completa;
    }
    return (RUIDOS[r.variante % RUIDOS.length] as (e: Registro) => unknown)(completa);
  });
  return { manifiesto: { ...restoDelManifiesto, paginas } as unknown as Manifiesto, primeras };
}

const arbRestoDelManifiesto: fc.Arbitrary<Registro> = fc.record({ version: fc.anything(), generadoEn: fc.anything(), recursos: fc.anything() });

const arbManifiesto: fc.Arbitrary<ManifiestoGenerado> = fc
  .tuple(fc.array(arbRanura, { maxLength: 25 }), arbRestoDelManifiesto)
  .map(([ranuras, resto]) => armarManifiesto(ranuras, resto));

/** Un manifiesto y un número de página pedido: casi siempre de los que hay en el manifiesto o de sus vecinos, y también cualquiera. */
const arbManifiestoYNumero: fc.Arbitrary<[ManifiestoGenerado, number]> = arbManifiesto.chain((generado) => {
  const presentes = [...generado.primeras.keys()];
  const vecinos = presentes.flatMap((n) => [n - 1, n + 1]).filter((n) => n >= 100 && n <= 999);
  const candidatos = [100, 101, 999, ...presentes, ...vecinos];
  return fc.tuple(
    fc.constant(generado),
    fc.oneof({ weight: 5, arbitrary: fc.constantFrom(...candidatos) }, { weight: 3, arbitrary: fc.integer({ min: 100, max: 999 }) }),
  );
});

/** Congela un valor y todo lo que contiene, para comprobar que nada lo modifica. */
function congelar<T>(valor: T): T {
  if (typeof valor === 'object' && valor !== null && !Object.isFrozen(valor)) {
    Object.freeze(valor);
    for (const hijo of Object.values(valor)) congelar(hijo);
  }
  return valor;
}

/** Lo que debe decir `resolverPagina` de un número válido, según la verdad del manifiesto. */
function resolucionEsperada(numero: number, primeras: ReadonlyMap<number, Registro>): { tipo: string; numero: number; entrada?: Registro | undefined } {
  if (numero === 100) return { tipo: 'portada', numero, entrada: primeras.get(100) };
  const entrada = primeras.get(numero);
  return entrada === undefined ? { tipo: 'no_encontrada', numero } : { tipo: 'pagina', numero, entrada };
}

// ------------------------------------------------------------------------------------------------
// Property 6
// ------------------------------------------------------------------------------------------------

describe('Property 6: ida y vuelta entre número de página y URL (pageToUrl, urlToPage)', () => {
  // Feature: teletexto-2-0
  // Property 6: Ida y vuelta entre número de página y URL
  // Validates: Requirements 5.11, 5.12, 5.13, 1.6
  it('Feature: teletexto-2-0, Property 6: Ida y vuelta entre número de página y URL. Validates: Requirements 5.11, 5.12, 5.13, 1.6', () => {
    // 1. Para todo número de 100 a 999: la URL es `/NNN` con sus tres dígitos, y al leerla se recupera el número. Cada página tiene una URL propia.
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 999 }), fc.integer({ min: 100, max: 999 }), (n, otro) => {
        const url = pageToUrl(n);
        expect(url, String(n)).toBe(urlEsperada(n));
        expect(urlToPage(url as string), String(n)).toBe(n);
        expect(leerRuta(url as string), String(n)).toBe(n);
        // La barra final es la misma página, y su URL canónica es la misma.
        expect(urlToPage(`${url}/`), String(n)).toBe(n);
        expect(pageToUrl(urlToPage(`${url}/`) as number), String(n)).toBe(url);
        // Cada página tiene una URL propia (Requisito 5.11).
        if (otro !== n) expect(pageToUrl(otro), `${n} y ${otro}`).not.toBe(url);
      }),
      { numRuns: 100 },
    );

    // 2. Un número que no es un Número_de_Página no tiene URL, sea cual sea su tipo.
    fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: -100_000, max: 99 }),
          fc.integer({ min: 1000, max: 100_000 }),
          fc.double({ noInteger: true, min: 100, max: 999 }),
          fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2 ** 53, -0.5),
          fc.constantFrom<unknown>('101', null, undefined, {}, [], true, 101n),
        ),
        (valor) => {
          expect(pageToUrl(valor as number), String(valor)).toBeUndefined();
          expect(isValidPageNumber(valor), String(valor)).toBe(false);
        },
      ),
      { numRuns: 100 },
    );

    // 3. FORMA de la URL, sin mirar el manifiesto. Toda ruta construida rompiendo una regla de `/NNN` no es una página (para cualquier número, con todas las formas a la vez).
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 999 }), (n) => {
        for (const [nombre, ruta] of Object.entries(rutasSinForma(n))) {
          expect(urlToPage(ruta), `${nombre}: ${JSON.stringify(ruta)}`).toBeUndefined();
          expect(leerRuta(ruta), `${nombre}: ${JSON.stringify(ruta)} (lector independiente)`).toBeUndefined();
        }
      }),
      { numRuns: 100 },
    );

    // 3b. Comparación con el lector independiente sobre cadenas cortas hechas con casi-URL (barras, dígitos, letras, espacios, puntos, # y ?).
    fc.assert(
      fc.property(fc.array(fc.constantFrom('/', '0', '1', '9', 'a', ' ', '.', '?', '#', '\n', '-'), { maxLength: 8 }).map((partes) => partes.join('')), (ruta) => {
        expect(urlToPage(ruta), JSON.stringify(ruta)).toBe(leerRuta(ruta));
      }),
      { numRuns: 100 },
    );

    // 3c. Lo que no es un texto no es una ruta.
    fc.assert(
      fc.property(fc.oneof(fc.integer(), fc.constant(null), fc.constant(undefined), fc.boolean(), fc.array(fc.string(), { maxLength: 2 })), (valor) => {
        expect(urlToPage(valor as unknown as string)).toBeUndefined();
      }),
      { numRuns: 100 },
    );

    // 4. EXISTENCIA de la página, con el manifiesto (Requisitos 5.12, 5.13 y 1.6). Una ruta con forma de página existe si su número está en el manifiesto:
    //    entonces se muestra esa página, y si no, "no encontrada" con el número pedido. Excepciones de la Portada: '', '/' y '/100' (con o sin
    //    barra final) son la Portada aunque el manifiesto no la tenga. Una ruta sin forma de página es "no encontrada" sin número.
    fc.assert(
      fc.property(arbManifiestoYNumero, fc.boolean(), ([generado, n], conBarraFinal) => {
        const ruta = conBarraFinal ? `${urlEsperada(n)}/` : urlEsperada(n);
        const esperada = resolucionEsperada(n, generado.primeras);
        const r = resolverRuta(generado.manifiesto, ruta);
        expect(r, ruta).toStrictEqual(esperada);
        if (esperada.entrada !== undefined) expect((r as { entrada?: unknown }).entrada, ruta).toBe(esperada.entrada);

        for (const portada of ['', '/']) {
          const p = resolverRuta(generado.manifiesto, portada);
          expect(p, JSON.stringify(portada)).toStrictEqual(resolucionEsperada(100, generado.primeras));
        }
        for (const [nombre, sinForma] of Object.entries(rutasSinForma(n))) {
          expect(resolverRuta(generado.manifiesto, sinForma), `${nombre}: ${JSON.stringify(sinForma)}`).toStrictEqual({ tipo: 'no_encontrada', numero: undefined });
        }
      }),
      { numRuns: 100 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// Property 7
// ------------------------------------------------------------------------------------------------

describe('Property 7: resolución de número de página (resolverPagina, resolverRuta)', () => {
  // Feature: teletexto-2-0
  // Property 7: Resolución de número de página
  // Validates: Requirements 5.2, 5.3, 5.4, 5.6, 6.7, 6.8
  it('Feature: teletexto-2-0, Property 7: Resolución de número de página. Validates: Requirements 5.2, 5.3, 5.4, 5.6, 6.7, 6.8', () => {
    // 1. Todo número de página (000 a 999 tecleado, ya convertido a número): si hay una entrada completa en el manifiesto, se muestra esa página
    //    con la PRIMERA entrada completa (la misma referencia); si no, "no encontrada" con el número pedido. El 100 es siempre la Portada.
    fc.assert(
      fc.property(arbManifiestoYNumero, ([generado, n]) => {
        const esperada = resolucionEsperada(n, generado.primeras);
        const r = resolverPagina(generado.manifiesto, n);
        expect(r, String(n)).toStrictEqual(esperada);
        if (esperada.entrada !== undefined) expect((r as { entrada?: unknown }).entrada, String(n)).toBe(esperada.entrada);
        if (n === 100) expect(r.tipo, 'el 100 siempre es la Portada').toBe('portada');
      }),
      { numRuns: 100 },
    );

    // 2. Los números de tres dígitos con ceros iniciales (000 a 099, que llegan como 0 a 99), los que se pasan de 999, los decimales, los no finitos y lo que
    //    no es un número no existen: "no encontrada", con el número pedido si es un número finito, y sin él en otro caso. Nunca es la Portada.
    fc.assert(
      fc.property(
        arbManifiesto,
        fc.oneof(
          fc.integer({ min: 0, max: 99 }),
          fc.integer({ min: 1000, max: 100_000 }),
          fc.integer({ min: -100_000, max: -1 }),
          fc.double({ noInteger: true, min: 100, max: 999 }),
          fc.constantFrom<unknown>(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '101', null, undefined, {}, [], true),
        ),
        (generado, n) => {
          const r = resolverPagina(generado.manifiesto, n as number);
          const numeroPedido = typeof n === 'number' && Number.isFinite(n) ? n : undefined;
          expect(r, String(n)).toStrictEqual({ tipo: 'no_encontrada', numero: numeroPedido });
        },
      ),
      { numRuns: 100 },
    );

    // 3. Por ruta (la URL que abrió o compartió el usuario): dice lo mismo que por número para las rutas con forma de página, con o sin barra final.
    fc.assert(
      fc.property(arbManifiestoYNumero, fc.boolean(), ([generado, n], conBarraFinal) => {
        const ruta = conBarraFinal ? `${urlEsperada(n)}/` : urlEsperada(n);
        expect(resolverRuta(generado.manifiesto, ruta), ruta).toStrictEqual(resolucionEsperada(n, generado.primeras));
        expect(resolverRuta(generado.manifiesto, ruta), ruta).toStrictEqual(resolverPagina(generado.manifiesto, n));
      }),
      { numRuns: 100 },
    );

    // 4. Ingresar 100 siempre lleva a la Portada, con cualquier manifiesto, también con uno ausente o mal formado. Y ningún otro número es la Portada.
    //    La resolución nunca lanza una excepción, venga lo que venga como manifiesto.
    fc.assert(
      fc.property(fc.anything(), fc.oneof(fc.constant(100), fc.integer({ min: 101, max: 999 })), (cualquiera, n) => {
        const r = resolverPagina(cualquiera as Manifiesto, n);
        if (n === 100) {
          expect(r.tipo).toBe('portada');
          expect(r.numero).toBe(100);
        } else {
          expect(['pagina', 'no_encontrada']).toContain(r.tipo);
        }
      }),
      { numRuns: 100 },
    );
    for (const ausente of [null, undefined, {}, { paginas: null }, { paginas: 'x' }, { paginas: {} }, { paginas: [] }]) {
      expect(resolverPagina(ausente as unknown as Manifiesto, 100)).toStrictEqual({ tipo: 'portada', numero: 100, entrada: undefined });
      expect(resolverPagina(ausente as unknown as Manifiesto, 101)).toStrictEqual({ tipo: 'no_encontrada', numero: 101 });
    }

    // 4b. TODAS las formas de entrada incompleta, con cada ranura generada (así ninguna depende de que el azar la elija): una entrada incompleta sola no
    //     hace que la página exista (la Portada sigue siendo la Portada, sin entrada); y una entrada incompleta antes de la completa del mismo número no la tapa.
    fc.assert(
      fc.property(arbRanura, (ranura) => {
        const completa = entradaCompleta(ranura);
        for (const [i, hacerRuido] of RUIDOS.entries()) {
          const ruido = hacerRuido(completa);
          const solo = { paginas: [ruido] } as unknown as Manifiesto;
          const esperadaSola = ranura.numero === 100 ? { tipo: 'portada', numero: 100, entrada: undefined } : { tipo: 'no_encontrada', numero: ranura.numero };
          expect(resolverPagina(solo, ranura.numero), `ruido ${i}, sola: ${JSON.stringify(ruido)}`).toStrictEqual(esperadaSola);

          const conCompleta = { paginas: [ruido, completa] } as unknown as Manifiesto;
          const r = resolverPagina(conCompleta, ranura.numero);
          expect(r.tipo, `ruido ${i} antes de la completa`).toBe(ranura.numero === 100 ? 'portada' : 'pagina');
          expect((r as { entrada?: unknown }).entrada, `ruido ${i} antes de la completa: vale la completa`).toBe(completa);
        }
      }),
      { numRuns: 100 },
    );

    // 5. No modifica el manifiesto (congelado a fondo: cualquier escritura lanzaría un error) y es determinista.
    fc.assert(
      fc.property(arbManifiestoYNumero, ([generado, n]) => {
        const manifiesto = congelar(generado.manifiesto);
        const antes = JSON.stringify(manifiesto);
        const primero = resolverPagina(manifiesto, n);
        const segundo = resolverPagina(manifiesto, n);
        expect(segundo).toStrictEqual(primero);
        expect(JSON.stringify(manifiesto)).toBe(antes);
        expect(resolverRuta(manifiesto, urlEsperada(n))).toStrictEqual(primero);
      }),
      { numRuns: 100 },
    );
  });
});
