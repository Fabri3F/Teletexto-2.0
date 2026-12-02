import type { DatasetAlertas, Page } from '@teletexto/modelo';
import { esquemaAlertas, esquemaPage } from '@teletexto/modelo/esquemas';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbConjuntoValido, arbDataset, arbDatasetConAlertas, arbPage } from './generadores.ts';
import { loadAll, parseAlertas, parsePage, printAlertas, printPage } from './index.ts';
import { validarAlertas, validarPage } from './validacion.ts';

// Tarea 2.5. Prueba de propiedad de la regla "esDatoDePrueba ausente o inválido se trata como true" (Requisitos 10.2 y 10.3), con
// fast-check. Complementa, sin sustituir, los controles de archivosInvalidos.test.ts.
//
// Qué se prueba, para cada portador del atributo:
//   - ausente o con un valor que no es booleano  => el contenido cargado lo trae como `true`;
//   - un booleano explícito (`true` o `false`)   => se conserva tal cual;
//   - ningún objeto que no es portador recibe el atributo;
//   - al reimprimir con printPage o printAlertas el valor booleano se conserva, y el texto impreso ya es válido sin normalizar.
//
// Portadores (definidos aquí, a partir de la especificación y de los esquemas, no del código del Parser):
//   - una página: la raíz y cada elemento de `registros`;
//   - un conjunto de alertas: la raíz y cada elemento de `alertas`.
// `aviso` y `metadatos` no son portadores.
//
// Oráculo: el objeto válido original, clonado, con `true` en los portadores que se dañaron y su booleano original en los demás.
// Se construye sin llamar al Parser. Además, un contra-control comprueba con el validador sin normalizar que el texto dañado
// es realmente inválido (si no, la prueba no probaría nada).
//
// Límites que NO se prueban ni se corrigen: listas con huecos y valores que lanzan al leerse no pueden venir de un archivo JSON.

type Objeto = Record<string, unknown>;

const esObjeto = (valor: unknown): valor is Objeto => typeof valor === 'object' && valor !== null && !Array.isArray(valor);
const clonar = <T>(valor: T): T => JSON.parse(JSON.stringify(valor)) as T;

// ------------------------------------------------------------------------------------------------
// Daños sobre el atributo
// ------------------------------------------------------------------------------------------------

type Corte = { tipo: 'conservar' } | { tipo: 'ausente' } | { tipo: 'valor'; valor: unknown };

/** Valores que no son booleanos. Incluye los que se parecen a uno ("true", 1, [true]). */
const NO_BOOLEANOS: readonly unknown[] = [null, 0, 1, -1, 1.5, '', 'true', 'false', 'TRUE', 'si', 'verdadero', [], [true], [false], {}, { valor: true }];

const arbNoBooleano: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(...NO_BOOLEANOS) },
  { weight: 1, arbitrary: fc.jsonValue().filter((valor) => typeof valor !== 'boolean') },
);

const arbCorte: fc.Arbitrary<Corte> = fc.oneof(
  { weight: 3, arbitrary: fc.constant<Corte>({ tipo: 'conservar' }) },
  { weight: 3, arbitrary: fc.constant<Corte>({ tipo: 'ausente' }) },
  { weight: 4, arbitrary: arbNoBooleano.map((valor): Corte => ({ tipo: 'valor', valor })) },
);

const arbCortes = fc.array(arbCorte, { minLength: 1, maxLength: 12 });

// ------------------------------------------------------------------------------------------------
// Portadores y caso de prueba
// ------------------------------------------------------------------------------------------------

interface Portador {
  ruta: string;
  objeto: Objeto;
}

/** La raíz y cada elemento objeto de la lista `propiedad`. */
function portadoresDe(raiz: Objeto, propiedad: 'registros' | 'alertas'): Portador[] {
  const lista: Portador[] = [{ ruta: '(raíz)', objeto: raiz }];
  const elementos = raiz[propiedad];
  if (Array.isArray(elementos)) {
    elementos.forEach((elemento, i) => {
      if (esObjeto(elemento)) lista.push({ ruta: `${propiedad}[${i}]`, objeto: elemento });
    });
  }
  return lista;
}

interface Caso {
  /** Texto del archivo, con los portadores dañados. */
  texto: string;
  /** Lo que se debe cargar. */
  esperado: Objeto;
  /** Cuántos portadores se dañaron. */
  danados: number;
  /** Rutas de todos los portadores. */
  rutas: string[];
}

/** Daña los portadores de un objeto VÁLIDO según `cortes` (se reutilizan en ciclo) y calcula el contenido esperado. */
function prepararCaso(valido: unknown, propiedad: 'registros' | 'alertas', cortes: readonly Corte[]): Caso {
  const dañado = clonar(valido) as Objeto;
  const esperado = clonar(valido) as Objeto;
  const origen = portadoresDe(dañado, propiedad);
  const destino = portadoresDe(esperado, propiedad);
  let danados = 0;
  origen.forEach((portador, i) => {
    expect(typeof portador.objeto['esDatoDePrueba'], `el generador debe producir un booleano en ${portador.ruta}`).toBe('boolean');
    const corte = cortes[i % cortes.length] ?? { tipo: 'conservar' };
    const objetivo = destino[i]?.objeto;
    if (objetivo === undefined) throw new Error('Los portadores del original y del clon deben coincidir.');
    if (corte.tipo === 'ausente') {
      delete portador.objeto['esDatoDePrueba'];
      objetivo['esDatoDePrueba'] = true;
      danados += 1;
    } else if (corte.tipo === 'valor') {
      portador.objeto['esDatoDePrueba'] = corte.valor;
      objetivo['esDatoDePrueba'] = true;
      danados += 1;
    }
  });
  return { texto: JSON.stringify(dañado), esperado, danados, rutas: origen.map((portador) => portador.ruta) };
}

/** Rutas, en todo el objeto, donde existe la propiedad `esDatoDePrueba`. */
function rutasConAtributo(valor: unknown, ruta = '', salida: string[] = []): string[] {
  if (Array.isArray(valor)) {
    valor.forEach((elemento, i) => rutasConAtributo(elemento, `${ruta}[${i}]`, salida));
  } else if (esObjeto(valor)) {
    for (const [clave, hijo] of Object.entries(valor)) {
      if (clave === 'esDatoDePrueba') salida.push(ruta === '' ? '(raíz)' : ruta);
      else rutasConAtributo(hijo, ruta === '' ? clave : `${ruta}.${clave}`, salida);
    }
  }
  return salida;
}

const ordenadas = (rutas: readonly string[]): string[] => [...rutas].sort();

// ------------------------------------------------------------------------------------------------
// Comprobaciones por archivo
// ------------------------------------------------------------------------------------------------

function comprobarPagina(page: Page, cortes: readonly Corte[]): void {
  const caso = prepararCaso(page, 'registros', cortes);
  const nombre = `${page.numero}.json`;

  const r = parsePage(caso.texto, nombre);
  expect(r.ok, 'una página con el atributo dañado debe cargarse').toBe(true);
  if (!r.ok) return;
  expect(r.valor).toStrictEqual(caso.esperado);
  expect(ordenadas(rutasConAtributo(r.valor)), 'el atributo solo existe en los portadores').toEqual(ordenadas(caso.rutas));

  const c = loadAll([{ nombre, texto: caso.texto }]);
  expect(c.ok).toBe(true);
  if (c.ok) expect(c.valor).toStrictEqual({ paginas: [caso.esperado] });

  // Reimpresión: el booleano se conserva y el texto impreso es válido sin normalizar (Requisito 10.2).
  const impreso = printPage(r.valor);
  expect(JSON.parse(impreso)).toStrictEqual(caso.esperado);
  expect(validarPage(JSON.parse(impreso))).toBe(true);
  const vuelta = parsePage(impreso, nombre);
  expect(vuelta.ok).toBe(true);
  if (vuelta.ok) expect(vuelta.valor).toStrictEqual(caso.esperado);

  // Contra-control: sin normalizar, el texto dañado es inválido; si no hay daños, es válido.
  expect(validarPage(JSON.parse(caso.texto)), 'el daño debe ser real para que la prueba tenga sentido').toBe(caso.danados === 0);
}

function comprobarAlertas(dataset: DatasetAlertas, cortes: readonly Corte[]): void {
  const caso = prepararCaso(dataset, 'alertas', cortes);
  const nombre = 'alertas.json';

  const r = parseAlertas(caso.texto, nombre);
  expect(r.ok, 'un conjunto de alertas con el atributo dañado debe cargarse').toBe(true);
  if (!r.ok) return;
  expect(r.valor).toStrictEqual(caso.esperado);
  expect(ordenadas(rutasConAtributo(r.valor)), 'el atributo solo existe en los portadores').toEqual(ordenadas(caso.rutas));

  const c = loadAll([{ nombre, texto: caso.texto }]);
  expect(c.ok).toBe(true);
  if (c.ok) expect(c.valor).toStrictEqual({ paginas: [], alertas: caso.esperado });

  const impreso = printAlertas(r.valor);
  expect(JSON.parse(impreso)).toStrictEqual(caso.esperado);
  expect(validarAlertas(JSON.parse(impreso))).toBe(true);
  const vuelta = parseAlertas(impreso, nombre);
  expect(vuelta.ok).toBe(true);
  if (vuelta.ok) expect(vuelta.valor).toStrictEqual(caso.esperado);

  expect(validarAlertas(JSON.parse(caso.texto)), 'el daño debe ser real para que la prueba tenga sentido').toBe(caso.danados === 0);
}

/** Los cortes de un grupo de archivos: la misma reserva, rotada para que cada archivo reciba una mezcla distinta. */
const rotar = <T>(lista: readonly T[], posiciones: number): T[] => {
  const desde = posiciones % lista.length;
  return [...lista.slice(desde), ...lista.slice(0, desde)];
};

// ------------------------------------------------------------------------------------------------
// Property 4
// ------------------------------------------------------------------------------------------------

describe('Property 4: dato de prueba por defecto (esDatoDePrueba)', () => {
  // Feature: teletexto-2-0
  // Property 4: Dato de prueba por defecto
  // Validates: Requirements 10.2, 10.3
  it('Feature: teletexto-2-0, Property 4: Dato de prueba por defecto. Validates: Requirements 10.2, 10.3', () => {
    // 1. Una página, con su raíz y cada uno de sus registros ausentes, inválidos o booleanos.
    fc.assert(
      fc.property(arbPage, arbCortes, (page, cortes) => {
        comprobarPagina(page, cortes);
      }),
      { numRuns: 100 },
    );

    // 2. Un conjunto de alertas, con su raíz y cada una de sus alertas.
    fc.assert(
      fc.property(arbDatasetConAlertas, arbCortes, (dataset, cortes) => {
        comprobarAlertas(dataset, cortes);
      }),
      { numRuns: 100 },
    );

    // 3. Un conjunto de alertas puede no tener alertas: solo queda la raíz como portador.
    fc.assert(
      fc.property(arbDataset, arbCortes, (dataset, cortes) => {
        comprobarAlertas(dataset, cortes);
      }),
      { numRuns: 100 },
    );

    // 4. Varios archivos a la vez: cada uno se normaliza por separado y `loadAll` entrega todo el contenido, en cualquier orden.
    fc.assert(
      fc.property(
        arbConjuntoValido({ conAlertas: 'opcional' }),
        fc.array(arbCorte, { minLength: 60, maxLength: 60 }),
        fc.boolean(),
        (conjunto, reserva, invertir) => {
          const archivos: { nombre: string; texto: string }[] = [];
          const esperadas: Objeto[] = [];
          conjunto.paginas.forEach((page, k) => {
            const caso = prepararCaso(page, 'registros', rotar(reserva, k * 7));
            archivos.push({ nombre: `${page.numero}.json`, texto: caso.texto });
            esperadas.push(caso.esperado);
          });
          esperadas.sort((a, b) => Number(a['numero']) - Number(b['numero']));
          let alertasEsperadas: Objeto | undefined;
          if (conjunto.alertas !== undefined) {
            const caso = prepararCaso(conjunto.alertas, 'alertas', rotar(reserva, conjunto.paginas.length * 7));
            archivos.push({ nombre: 'alertas.json', texto: caso.texto });
            alertasEsperadas = caso.esperado;
          }
          if (invertir) archivos.reverse();

          const r = loadAll(archivos);
          expect(r.ok, 'todos los archivos son válidos tras normalizar').toBe(true);
          if (!r.ok) return;
          expect(r.valor).toStrictEqual(alertasEsperadas === undefined ? { paginas: esperadas } : { paginas: esperadas, alertas: alertasEsperadas });
        },
      ),
      { numRuns: 100 },
    );
  });

  describe('casos complementarios', () => {
    /**
     * Literales JSON para un valor repetido. El segundo elemento es lo que se debe cargar si ese literal es el ÚLTIMO de la clave
     * repetida: `JSON.parse` conserva el último valor, y el Parser trata como `true` todo lo que no sea un booleano.
     */
    const LITERALES: readonly (readonly [string, boolean])[] = [
      ['true', true],
      ['false', false],
      ['null', true],
      ['0', true],
      ['1', true],
      ['"false"', true],
      ['"x"', true],
      ['{}', true],
      ['[]', true],
      ['[false]', true],
    ];
    const arbLiteral = fc.constantFrom(...LITERALES);

    /** Texto de un objeto con la clave `esDatoDePrueba` escrita dos veces, `a` y luego `b`, al inicio. */
    function conClaveRepetida(objeto: Objeto, a: string, b: string): string {
      const resto = { ...objeto };
      delete resto['esDatoDePrueba'];
      const cuerpo = JSON.stringify(resto);
      expect(cuerpo.startsWith('{"'), 'el objeto debe tener otras claves').toBe(true);
      return `{"esDatoDePrueba":${a},"esDatoDePrueba":${b},${cuerpo.slice(1)}`;
    }

    const arbPageConRegistros = arbPage.filter((page) => Array.isArray(page.registros) && page.registros.length > 0);
    const MARCA = '__REGISTRO_REPETIDO__';

    it('una clave repetida en la raíz de una página: gana el último valor, y si no es booleano se trata como true', () => {
      fc.assert(
        fc.property(arbPage, arbLiteral, arbLiteral, (page, [a], [b, esperadoSiEsUltimo]) => {
          const esperado = { ...clonar(page), esDatoDePrueba: esperadoSiEsUltimo };
          const r = parsePage(conClaveRepetida(page as unknown as Objeto, a, b), `${page.numero}.json`);
          expect(r.ok).toBe(true);
          if (r.ok) expect(r.valor).toStrictEqual(esperado);
        }),
        { numRuns: 100 },
      );
    });

    it('una clave repetida en un registro de una página: gana el último valor, y si no es booleano se trata como true', () => {
      fc.assert(
        fc.property(arbPageConRegistros, arbLiteral, arbLiteral, (page, [a], [b, esperadoSiEsUltimo]) => {
          const registros = page.registros as unknown as Objeto[];
          const primero = registros[0];
          if (primero === undefined) return;
          const conMarca = clonar(page) as unknown as Objeto;
          (conMarca['registros'] as unknown[])[0] = MARCA;
          const texto = JSON.stringify(conMarca).replace(`"${MARCA}"`, () => conClaveRepetida(primero, a, b));

          const esperado = clonar(page) as unknown as Objeto;
          ((esperado['registros'] as Objeto[])[0] as Objeto)['esDatoDePrueba'] = esperadoSiEsUltimo;
          const r = parsePage(texto, `${page.numero}.json`);
          expect(r.ok).toBe(true);
          if (r.ok) expect(r.valor).toStrictEqual(esperado);
        }),
        { numRuns: 100 },
      );
    });

    it('una clave repetida en la raíz o en una alerta de un conjunto de alertas: gana el último valor', () => {
      fc.assert(
        fc.property(arbDatasetConAlertas, arbLiteral, arbLiteral, fc.boolean(), (dataset, [a], [b, esperadoSiEsUltimo], enRaiz) => {
          const original = dataset as unknown as Objeto;
          const esperado = clonar(original);
          let texto: string;
          if (enRaiz) {
            esperado['esDatoDePrueba'] = esperadoSiEsUltimo;
            texto = conClaveRepetida(original, a, b);
          } else {
            const primera = (original['alertas'] as Objeto[])[0];
            if (primera === undefined) return;
            const conMarca = clonar(original);
            (conMarca['alertas'] as unknown[])[0] = MARCA;
            texto = JSON.stringify(conMarca).replace(`"${MARCA}"`, () => conClaveRepetida(primera, a, b));
            ((esperado['alertas'] as Objeto[])[0] as Objeto)['esDatoDePrueba'] = esperadoSiEsUltimo;
          }
          const r = parseAlertas(texto, 'alertas.json');
          expect(r.ok).toBe(true);
          if (r.ok) expect(r.valor).toStrictEqual(esperado);
        }),
        { numRuns: 100 },
      );
    });

    it('los esquemas declaran esDatoDePrueba solo donde el Parser lo normaliza: si aparece otro lugar, esta prueba avisa', () => {
      /** Rutas de los subesquemas que declaran la propiedad `esDatoDePrueba`. */
      const declaran = (nodo: unknown, ruta = '(raíz)', salida: string[] = []): string[] => {
        if (Array.isArray(nodo)) {
          nodo.forEach((hijo, i) => declaran(hijo, `${ruta}[${i}]`, salida));
        } else if (esObjeto(nodo)) {
          const propiedades = nodo['properties'];
          if (esObjeto(propiedades) && 'esDatoDePrueba' in propiedades) salida.push(ruta);
          for (const [clave, hijo] of Object.entries(nodo)) declaran(hijo, ruta === '(raíz)' ? clave : `${ruta}.${clave}`, salida);
        }
        return salida;
      };
      // Página: la raíz, cada entrada del menú (registros de la Portada) y cada precio (registros de la Página 200).
      expect(declaran(esquemaPage)).toEqual(['(raíz)', '$defs.entradaMenu', '$defs.precio']);
      // Alertas: la raíz y cada alerta de riesgo.
      expect(declaran(esquemaAlertas)).toEqual(['(raíz)', '$defs.alertaRiesgo']);
    });

    it('un elemento que no es un objeto en la lista de registros o de alertas se rechaza, con la posición, sin lanzar excepciones', () => {
      fc.assert(
        fc.property(arbPageConRegistros, arbDatasetConAlertas, fc.constantFrom<unknown>(5, 'x', null, true, []), (page, dataset, intruso) => {
          const pagina = clonar(page) as unknown as Objeto;
          const registros = pagina['registros'] as unknown[];
          registros.push(intruso);
          const rp = loadAll([{ nombre: `${page.numero}.json`, texto: JSON.stringify(pagina) }]);
          expect(rp.ok).toBe(false);
          if (!rp.ok) {
            expect(rp.error.some((e) => e.campo === `registros[${registros.length - 1}]`)).toBe(true);
          }

          const conjunto = clonar(dataset) as unknown as Objeto;
          const alertas = conjunto['alertas'] as unknown[];
          alertas.push(intruso);
          const ra = loadAll([{ nombre: 'alertas.json', texto: JSON.stringify(conjunto) }]);
          expect(ra.ok).toBe(false);
          if (!ra.ok) {
            expect(ra.error.some((e) => e.campo === `alertas[${alertas.length - 1}]`)).toBe(true);
          }
        }),
        { numRuns: 100 },
      );
    });

    it.each(['[]', '5', 'null', '"true"', 'true'])('una raíz que no es un objeto (%s) se rechaza sin lanzar excepciones', (texto) => {
      expect(parsePage(texto, '100.json').ok).toBe(false);
      expect(parseAlertas(texto, 'alertas.json').ok).toBe(false);
    });
  });
});
