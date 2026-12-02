import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  arbConjuntoValido,
  arbEscenario,
  arbEscenarioDe,
  archivosDe,
  CATEGORIAS,
  coincide,
  construirEscenario,
  contenidoEsperado,
  type ConjuntoValido,
  type EscenarioConstruido,
} from './generadores.ts';
import { loadAll, type ParseError, type Result, type ContentSet } from './index.ts';
import type { FileInput } from './tipos.ts';

// Tarea 2.3. Prueba de propiedad de `loadAll` ante archivos inválidos, con fast-check. Complementa, sin sustituir, los ejemplos
// de parser.test.ts.
//
// Alcance: `loadAll` es una función pura que recibe textos y devuelve un resultado. Aquí se prueba que un rechazo es completo, que
// señala al archivo culpable y no a los válidos, que no deja estado entre cargas y que el contenido nuevo no hereda nada del anterior.
// NO se prueba la atomicidad en disco (escribir `dist.tmp/` y renombrarlo a `dist/`): es la tarea 2.8 y todavía no existe.
//
// Las fallas son inválidas por construcción (ver generadores.ts). No se generan como inválidos `esDatoDePrueba` ausente o no booleano
// (se normaliza a `true`) ni una vigencia con fin igual a inicio. Un archivo de más de 1 MiB se arma dentro de `construirEscenario`:
// los contraejemplos de fast-check llevan solo un descriptor pequeño.

type Resultado = Result<ContentSet, ParseError[]>;

const copiar = (archivos: readonly FileInput[]): FileInput[] => archivos.map((archivo) => ({ nombre: archivo.nombre, texto: archivo.texto }));
const sinCambios = (antes: readonly FileInput[], despues: readonly FileInput[]): boolean =>
  antes.length === despues.length && antes.every((archivo, i) => archivo.nombre === despues[i]?.nombre && archivo.texto === despues[i]?.texto);

/** Comprueba que `loadAll` rechazó el conjunto completo y señaló a cada archivo culpable, y solo a ellos. */
function verificarRechazo(r: Resultado, escenario: EscenarioConstruido): void {
  expect(r.ok, 'loadAll debe rechazar el conjunto').toBe(false);
  if (r.ok) return;
  // Sin contenido parcial: el resultado de un rechazo no lleva ningún valor.
  expect(Object.keys(r)).toEqual(['ok', 'error']);
  expect(r.error.length).toBeGreaterThan(0);

  const culpables = new Set(escenario.culpables.map((culpable) => culpable.archivo));
  for (const error of r.error) {
    expect(error.archivo.length, 'el error debe indicar el archivo').toBeGreaterThan(0);
    expect(error.regla.length, `el error de ${error.archivo} debe indicar la regla`).toBeGreaterThan(0);
    const tieneCampo = typeof error.campo === 'string' && error.campo.length > 0;
    const tieneCausa = typeof error.causa === 'string' && error.causa.length > 0;
    expect(tieneCampo || tieneCausa, `el error de ${error.archivo} debe indicar el campo o la causa`).toBe(true);
    expect(culpables.has(error.archivo), `un archivo válido aparece como culpable: ${error.archivo}`).toBe(true);
  }
  for (const culpable of escenario.culpables) {
    expect(
      r.error.some((error) => coincide(error, culpable)),
      `falta el error esperado de ${culpable.archivo} (${culpable.modo} ${culpable.campo})`,
    ).toBe(true);
  }
}

describe('Property 2: archivos inválidos se rechazan completos y no alteran el contenido anterior', () => {
  // Feature: teletexto-2-0
  // Property 2: Archivos inválidos se rechazan completos y no alteran el contenido anterior
  // Validates: Requirements 13.1, 13.2, 13.3, 13.8, 9.6
  it(
    'Feature: teletexto-2-0, Property 2: Archivos inválidos se rechazan completos y no alteran el contenido anterior. ' +
      'Validates: Requirements 13.1, 13.2, 13.3, 13.8, 9.6',
    () => {
      fc.assert(
        fc.property(arbEscenario, arbEscenario, arbConjuntoValido({ conAlertas: 'opcional' }), (primero, segundo, siguiente) => {
          // 1. El contenido anterior: un conjunto válido, cargado antes de cualquier rechazo.
          const e1 = construirEscenario(primero);
          const previo = loadAll(e1.validos);
          expect(previo.ok).toBe(true);
          if (!previo.ok) return;
          expect(previo.valor).toStrictEqual(contenidoEsperado(primero.conjunto));
          const previoEnTexto = JSON.stringify(previo);

          // 2. Un conjunto inválido: se rechaza completo, se señala a cada archivo culpable y las entradas no se tocan.
          const entradas1 = e1.archivos;
          const respaldo1 = copiar(entradas1);
          const rechazo1 = loadAll(entradas1);
          verificarRechazo(rechazo1, e1);
          expect(sinCambios(respaldo1, entradas1), 'loadAll no debe modificar los archivos de entrada').toBe(true);

          // 3. Otro conjunto inválido, distinto del primero.
          const e2 = construirEscenario(segundo);
          const respaldo2 = copiar(e2.archivos);
          verificarRechazo(loadAll(e2.archivos), e2);
          expect(sinCambios(respaldo2, e2.archivos)).toBe(true);

          // 4. Repetir un rechazo da exactamente el mismo resultado: no hay estado oculto.
          expect(JSON.stringify(loadAll(entradas1))).toBe(JSON.stringify(rechazo1));

          // 5. Volver a cargar el conjunto original produce exactamente el mismo resultado que antes de los rechazos.
          const otraVez = loadAll(e1.validos);
          expect(JSON.stringify(otraVez)).toBe(previoEnTexto);
          expect(otraVez).toStrictEqual(previo);

          // 6. El conjunto nuevo reemplaza al anterior por completo: no hereda páginas ni alertas de cargas anteriores.
          const nuevo = loadAll(archivosDe(siguiente));
          expect(nuevo.ok).toBe(true);
          if (!nuevo.ok) return;
          expect(nuevo.valor).toStrictEqual(contenidoEsperado(siguiente));
          if (siguiente.alertas === undefined) expect(Object.keys(nuevo.valor)).toEqual(['paginas']);

          // 7. Ningún nivel por defecto: los niveles de las alertas son los de la entrada, en la carga válida y nunca en un rechazo.
          const niveles = (c: ConjuntoValido) => (c.alertas?.alertas ?? []).map((alerta) => alerta.nivel);
          expect((nuevo.valor.alertas?.alertas ?? []).map((alerta) => alerta.nivel)).toEqual(niveles(siguiente));
          expect(rechazo1.ok).toBe(false);
        }),
        { numRuns: 100 },
      );
    },
  );

  // Cada categoría se ejercita por separado para garantizar que ninguna queda sin probar por azar. No son propiedades distintas:
  // son la misma comprobación de rechazo completo, con 25 iteraciones por categoría.
  describe('cobertura por categoría de falla', () => {
    it.each(CATEGORIAS)('categoría %s: el conjunto se rechaza completo y se señala solo al archivo culpable', (categoria) => {
      fc.assert(
        fc.property(arbEscenarioDe(categoria), (escenario) => {
          expect(JSON.stringify(escenario).length, 'el contraejemplo debe llevar solo descriptores pequeños').toBeLessThan(300_000);
          const construido = construirEscenario(escenario);
          const entradas = construido.archivos;
          const respaldo = copiar(entradas);
          verificarRechazo(loadAll(entradas), construido);
          expect(sinCambios(respaldo, entradas)).toBe(true);
          expect(loadAll(construido.validos).ok).toBe(true);
        }),
        { numRuns: 25 },
      );
    });
  });
});

describe('Controles: lo que NO es una falla', () => {
  const conjuntos = fc.sample(arbConjuntoValido({ minPaginas: 1, conAlertas: 'siempre' }), { numRuns: 25, seed: 20260303 });

  /** Copia profunda reemplazando o quitando `esDatoDePrueba` en todos los objetos. `undefined` lo quita. */
  function cambiarMarca(valor: unknown, nuevo: unknown): unknown {
    if (Array.isArray(valor)) return valor.map((elemento) => cambiarMarca(elemento, nuevo));
    if (typeof valor !== 'object' || valor === null) return valor;
    const copia: Record<string, unknown> = {};
    for (const [clave, hijo] of Object.entries(valor)) {
      if (clave === 'esDatoDePrueba') {
        if (nuevo !== undefined) copia[clave] = nuevo;
      } else {
        copia[clave] = cambiarMarca(hijo, nuevo);
      }
    }
    return copia;
  }

  function comprobarTodoPrueba(valor: unknown): void {
    if (Array.isArray(valor)) valor.forEach(comprobarTodoPrueba);
    else if (typeof valor === 'object' && valor !== null) {
      for (const [clave, hijo] of Object.entries(valor)) {
        if (clave === 'esDatoDePrueba') expect(hijo).toBe(true);
        else comprobarTodoPrueba(hijo);
      }
    }
  }

  it.each([['ausente', undefined], ['una cadena', 'si'], ['el número 1', 1], ['nulo', null], ['una lista', []]])(
    'esDatoDePrueba %s se normaliza como verdadero y no se rechaza el archivo',
    (_nombre, valor) => {
      for (const conjunto of conjuntos) {
        const archivos = archivosDe(conjunto).map((archivo) => {
          const sinBom = archivo.texto.replace(/^\uFEFF/, '');
          return { nombre: archivo.nombre, texto: JSON.stringify(cambiarMarca(JSON.parse(sinBom), valor)) };
        });
        const r = loadAll(archivos);
        expect(r.ok, `se rechazó un archivo con esDatoDePrueba ${_nombre}`).toBe(true);
        if (r.ok) comprobarTodoPrueba(r.valor);
      }
    },
  );

  it('una vigencia con fin igual a inicio no se rechaza', () => {
    for (const conjunto of conjuntos) {
      const alertas = {
        ...conjunto.alertas,
        alertas: (conjunto.alertas?.alertas ?? []).map((alerta) => ({ ...alerta, vigencia: { inicio: alerta.vigencia.inicio, fin: alerta.vigencia.inicio } })),
      };
      const archivos = [...archivosDe({ ...conjunto, alertas: undefined }), { nombre: 'alertas.json', texto: JSON.stringify(alertas) }];
      const r = loadAll(archivos);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.valor.alertas).toStrictEqual(alertas);
    }
  });

  it('el límite de tamaño es de 1 MiB: un archivo válido relleno de espacios hasta ese tamaño exacto se acepta', () => {
    const conjunto = conjuntos[0] as ConjuntoValido;
    const [archivo] = archivosDe({ ...conjunto, alertas: undefined, paginas: conjunto.paginas.slice(0, 1), estilo: 'compacto' });
    if (archivo === undefined) throw new Error('el conjunto debe tener una página');
    const bytes = Buffer.byteLength(archivo.texto, 'utf8');
    expect(loadAll([{ nombre: archivo.nombre, texto: archivo.texto + ' '.repeat(1_048_576 - bytes) }]).ok).toBe(true);
    expect(loadAll([{ nombre: archivo.nombre, texto: archivo.texto + ' '.repeat(1_048_576 - bytes + 1) }]).ok).toBe(false);
  });
});
