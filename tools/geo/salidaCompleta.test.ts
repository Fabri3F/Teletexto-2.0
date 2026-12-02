import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { CODIGOS_DEPARTAMENTO, type Geometria } from '@teletexto/modelo';
import { describe, expect, it, vi } from 'vitest';
import { DEPARTAMENTOS } from '../../apps/web/risk/departamentos/index.ts';
import { KB, LIMITE_COMPRIMIDO_BYTES, NIVEL_GZIP, OBJETIVO_COMPRIMIDO_BYTES } from './constantes.ts';
import { construirGeometria, verificarCodigos } from './construir.ts';
import { PARAMETROS_PRUEBA, comoFeatureCollection, rectangulo } from './datos-prueba.ts';
import fuenteReal from './fuente.config.json' with { type: 'json' };
import { finalizar, generarGeometria, serializar, type Dependencias, type Entradas } from './generar.ts';
import type { UnidadCruda } from './geojson.ts';
import type { ParametrosMapa } from './parametros.ts';
import { ok, type Resultado } from './result.ts';
import { tamanoComprimido } from './tamano.ts';

// Tarea 3.3. Pruebas de tools/geo sobre la salida de 25 Departamentos y el límite de 80 KB comprimidos (Requisitos 4.1, 4.17 y 14.4).
// Complementan, sin sustituir, las de generar.test.ts, construir.test.ts, simplificacion.test.ts y geometria.real.test.ts.
//
//   G1. 24 y 26 unidades contra la tabla REAL de 25 Departamentos (las pruebas anteriores usan una tabla de 3 o una sintética).
//   G2. La salida de `generarGeometria` tiene exactamente los 25 códigos y nombres, comparados con listas completas.
//   G3. El límite de 81 920 bytes con el mecanismo real (gzip de zlib, nivel 6): geometrías que caben y que no caben, y el tamaño exacto del límite.
//
// Todo es en memoria. No se usa el ZIP del IGN ni Mapshaper (las dependencias son simuladas), y ninguna prueba escribe un
// archivo ni lee la geometría versionada, salvo para comprobar al final que los archivos reales no cambiaron.

// Algunas pruebas construyen geometrías de decenas de miles de vértices.
vi.setConfig({ testTimeout: 60_000 });

// ------------------------------------------------------------------------------------------------
// Archivos reales que estas pruebas no deben tocar
// ------------------------------------------------------------------------------------------------

const ARCHIVOS_REALES = ['public/geo/departamentos.json', 'tools/geo/fuente.config.json', 'tools/geo/mapa.config.json', 'data/mapeo-niveles.json'];
const huellaDe = (ruta: string): string => createHash('sha256').update(readFileSync(new URL(`../../${ruta}`, import.meta.url))).digest('hex');
const HUELLAS_ANTES = ARCHIVOS_REALES.map(huellaDe);

// ------------------------------------------------------------------------------------------------
// Datos de prueba: 25 unidades sintéticas con la tabla real de Departamentos
// ------------------------------------------------------------------------------------------------

/** Mismo criterio que `verificarNombres`: la fuente escribe los nombres en mayúsculas y sin tildes. */
const comoEnLaFuente = (nombre: string): string => nombre.normalize('NFD').replace(/\p{Diacritic}/gu, '').toUpperCase();

/**
 * Parámetros de PRUEBA: los de `PARAMETROS_PRUEBA` (plate carrée a 10 unidades por grado) con un viewBox de 50 × 70, que es lo que hace falta
 * para una cuadrícula de 5 × 5. No son los parámetros del proyecto ni se usan con la geometría real.
 */
const PARAMETROS_25: ParametrosMapa = { ...PARAMETROS_PRUEBA, viewBox: [0, 0, 50, 70] };

/** Un cuadrado por Departamento, en una cuadrícula de 5 × 5 (de 0 a 4,8 grados), con el código y el nombre que escribe la fuente. */
function veinticincoUnidades(): UnidadCruda[] {
  return DEPARTAMENTOS.map((departamento, i) => {
    const columna = i % 5;
    const fila = Math.floor(i / 5);
    return { codigo: departamento.codigo, nombre: comoEnLaFuente(departamento.nombre), poligonos: [[rectangulo(columna, fila, columna + 0.8, fila + 0.8)]] };
  });
}

/** `fuente.config.json` real, con el registro de partes de 25 cuadrados de 5 vértices y sin la excepción de Puno (que no existe en estos datos). */
function fuenteDe(vertices = 5): unknown {
  const copia = JSON.parse(JSON.stringify(fuenteReal)) as Record<string, any>;
  copia['verificacion'].esperadoPorDepartamento = DEPARTAMENTOS.map((d) => ({ codigo: d.codigo, partes: 1, vertices, anillosExteriores: 1, huecos: 0 }));
  delete copia['partesNoRepresentables'];
  return copia;
}

const mapaDe = (): unknown => ({
  aprobadoPorEquipo: true,
  version: PARAMETROS_25.version,
  proyeccion: { ...PARAMETROS_25.proyeccion },
  viewBox: [...PARAMETROS_25.viewBox],
});

const entradasDe = (fuente: unknown = fuenteDe(), parametros: ParametrosMapa = PARAMETROS_25): Entradas => ({
  fuente,
  mapa: parametros === PARAMETROS_25 ? mapaDe() : { aprobadoPorEquipo: true, version: parametros.version, proyeccion: { ...parametros.proyeccion }, viewBox: [...parametros.viewBox] },
  tabla: DEPARTAMENTOS,
  aprobados: parametros,
  excepcionesAutorizadas: [],
});

/** Dependencias simuladas: ni el ZIP ni Mapshaper. Cada llamada a `simplificar` devuelve las mismas unidades y deja su porcentaje en `porcentajes`. */
function simulado(unidades: readonly UnidadCruda[], porcentajes: number[] = []): Dependencias & { rutasLeidas: string[] } {
  const rutasLeidas: string[] = [];
  return {
    rutasLeidas,
    leerZip: (ruta) => {
      rutasLeidas.push(ruta);
      return new Uint8Array([0]);
    },
    simplificar: async (_zip, porcentaje): Promise<Resultado<unknown>> => {
      porcentajes.push(porcentaje);
      return ok(comoFeatureCollection(unidades));
    },
  };
}

const erroresDe = (r: { ok: boolean; errores?: string[] }): string[] => (r.ok ? [] : (r.errores ?? []));
const cuantos = (lineas: readonly string[], patron: RegExp): number => lineas.filter((linea) => patron.test(linea)).length;

/** Los 25 códigos UBIGEO escritos aparte del modelo y de la tabla: del "01" al "25". */
const CODIGOS_01_A_25 = Array.from({ length: 25 }, (_, i) => String(i + 1).padStart(2, '0'));

// ------------------------------------------------------------------------------------------------
// G2. La salida tiene exactamente los 25 códigos y nombres
// ------------------------------------------------------------------------------------------------

describe('G2. La salida de generarGeometria tiene exactamente los 25 Departamentos', () => {
  it('las tres listas de referencia coinciden entre sí: el modelo, la tabla y el rango 01 a 25', () => {
    expect([...CODIGOS_DEPARTAMENTO]).toEqual(CODIGOS_01_A_25);
    expect(DEPARTAMENTOS.map((d) => d.codigo)).toEqual(CODIGOS_01_A_25);
    expect(DEPARTAMENTOS).toHaveLength(25);
  });

  it('genera los 25 códigos exactos, en el orden de la tabla, y no uno más ni uno menos', async () => {
    const dep = simulado(veinticincoUnidades());
    const r = await generarGeometria(entradasDe(), dep);
    expect(r.ok, erroresDe(r).join('\n')).toBe(true);
    if (!r.ok) return;

    const codigos = r.valor.geometria.departamentos.map((d) => d.codigo);
    expect(codigos).toEqual([...CODIGOS_DEPARTAMENTO]);
    expect(codigos).toEqual(CODIGOS_01_A_25);
    expect(new Set(codigos).size).toBe(25);
    expect(r.valor.registro.resumen).toMatchObject({ departamentos: 25, partes: 25, partesOmitidas: 0 });
    // Nunca se usó el ZIP real: solo la dependencia simulada recibió la ruta de la configuración.
    expect(dep.rutasLeidas.length).toBeGreaterThan(0);
    expect(new Set(dep.rutasLeidas)).toEqual(new Set([(fuenteReal as { archivoLocal: { ruta: string } }).archivoLocal.ruta]));
  });

  it('cada código sale con el nombre de la tabla (con tildes), no con el de la fuente (sin tildes ni minúsculas)', async () => {
    const r = await generarGeometria(entradasDe(), simulado(veinticincoUnidades()));
    if (!r.ok) throw new Error(erroresDe(r).join('\n'));
    const salida = r.valor.geometria.departamentos.map((d) => [d.codigo, d.nombre]);
    expect(salida).toEqual(DEPARTAMENTOS.map((d) => [d.codigo, d.nombre]));
    const nombres = new Map(salida as [string, string][]);
    expect(nombres.get('02')).toBe('Áncash');
    expect(nombres.get('07')).toBe('Callao');
    expect(nombres.get('10')).toBe('Huánuco');
    expect(nombres.get('15')).toBe('Lima');
    expect(nombres.get('22')).toBe('San Martín');
    // La fuente de prueba escribía "ANCASH", "HUANUCO" y "SAN MARTIN": eso no llegó a la salida.
    expect(salida.map(([, nombre]) => nombre)).not.toContain('ANCASH');
  });

  it('el texto que se escribiría es JSON válido y trae los mismos 25 códigos y nombres', async () => {
    const r = await generarGeometria(entradasDe(), simulado(veinticincoUnidades()));
    if (!r.ok) throw new Error(erroresDe(r).join('\n'));
    const leida = JSON.parse(r.valor.texto) as Geometria;
    expect(leida.departamentos.map((d) => d.codigo)).toEqual(CODIGOS_01_A_25);
    expect(leida.departamentos.map((d) => d.nombre)).toEqual(DEPARTAMENTOS.map((d) => d.nombre));
    expect(Object.keys(leida)).toEqual(['version', 'fuente', 'licencia', 'viewBox', 'departamentos']);
  });

  it('cada Departamento trae una ruta dibujable y un centroide dentro del viewBox', async () => {
    const r = await generarGeometria(entradasDe(), simulado(veinticincoUnidades()));
    if (!r.ok) throw new Error(erroresDe(r).join('\n'));
    const [minX, minY, ancho, alto] = r.valor.geometria.viewBox;
    for (const d of r.valor.geometria.departamentos) {
      expect(d.d, d.codigo).toMatch(/^(?:m[-\d. ]+z)+$/);
      const [cx, cy] = d.centroide;
      expect(cx, d.codigo).toBeGreaterThanOrEqual(minX);
      expect(cx, d.codigo).toBeLessThanOrEqual(minX + ancho);
      expect(cy, d.codigo).toBeGreaterThanOrEqual(minY);
      expect(cy, d.codigo).toBeLessThanOrEqual(minY + alto);
    }
  });

  it('el orden de las unidades de la fuente no cambia la salida: siempre sale en el orden de la tabla', async () => {
    const normal = await generarGeometria(entradasDe(), simulado(veinticincoUnidades()));
    const alReves = await generarGeometria(entradasDe(), simulado([...veinticincoUnidades()].reverse()));
    const rotada = await generarGeometria(entradasDe(), simulado([...veinticincoUnidades().slice(9), ...veinticincoUnidades().slice(0, 9)]));
    for (const r of [normal, alReves, rotada]) {
      expect(r.ok, erroresDe(r).join('\n')).toBe(true);
      if (r.ok) expect(r.valor.geometria.departamentos.map((d) => d.codigo)).toEqual(CODIGOS_01_A_25);
    }
    if (normal.ok && alReves.ok) expect(alReves.valor.geometria.departamentos.map((d) => d.codigo)).toEqual(normal.valor.geometria.departamentos.map((d) => d.codigo));
  });
});

// ------------------------------------------------------------------------------------------------
// G1. 24 y 26 unidades contra la tabla real
// ------------------------------------------------------------------------------------------------

describe('G1. Con 24 o 26 unidades la herramienta falla, con la tabla real de 25 Departamentos', () => {
  const sinElCodigo = (codigo: string): UnidadCruda[] => veinticincoUnidades().filter((u) => u.codigo !== codigo);

  describe('verificarCodigos', () => {
    it('acepta las 25 unidades de la tabla real', () => {
      expect(verificarCodigos(veinticincoUnidades(), DEPARTAMENTOS).ok).toBe(true);
    });

    it('con 24 unidades (falta uno cualquiera de los 25) falla con el recuento y nombra exactamente el código y el nombre que faltan', () => {
      for (const { codigo, nombre } of DEPARTAMENTOS) {
        const r = verificarCodigos(sinElCodigo(codigo), DEPARTAMENTOS);
        expect(r.ok, codigo).toBe(false);
        expect(erroresDe(r), codigo).toEqual([
          'Hay 24 unidades en la fuente y la tabla de Departamentos tiene 25.',
          `Falta el código ${codigo} (${nombre}) de la tabla de Departamentos (tarea 1.4).`,
        ]);
      }
    });

    it('con 26 unidades por un código que no existe, falla con el recuento y dice cuál sobra', () => {
      const extra: UnidadCruda = { codigo: '26', nombre: 'EXTRA', poligonos: [[rectangulo(0, 0, 1, 1)]] };
      const r = verificarCodigos([...veinticincoUnidades(), extra], DEPARTAMENTOS);
      expect(r.ok).toBe(false);
      expect(erroresDe(r)).toEqual([
        'Hay 26 unidades en la fuente y la tabla de Departamentos tiene 25.',
        'El código 26 de la fuente no está en la tabla de Departamentos (tarea 1.4): sobra.',
      ]);
    });

    it('con 26 unidades por un código repetido (cualquiera de los 25), falla con el recuento y dice cuál se repite', () => {
      for (const unidad of veinticincoUnidades()) {
        const r = verificarCodigos([...veinticincoUnidades(), unidad], DEPARTAMENTOS);
        expect(r.ok, unidad.codigo).toBe(false);
        expect(erroresDe(r), unidad.codigo).toEqual([
          'Hay 26 unidades en la fuente y la tabla de Departamentos tiene 25.',
          `El código ${unidad.codigo} está repetido: aparece en 2 registros.`,
        ]);
      }
    });

    it('con 25 unidades que no son las 25 (cambia un código por otro) también falla, aunque la cantidad sea 25', () => {
      const cambiadas = veinticincoUnidades().map((u) => (u.codigo === '25' ? { ...u, codigo: '26' } : u));
      expect(cambiadas).toHaveLength(25);
      const r = verificarCodigos(cambiadas, DEPARTAMENTOS);
      expect(r.ok).toBe(false);
      expect(erroresDe(r)).toEqual([
        'El código 26 de la fuente no está en la tabla de Departamentos (tarea 1.4): sobra.',
        'Falta el código 25 (Ucayali) de la tabla de Departamentos (tarea 1.4).',
      ]);
    });
  });

  describe('generarGeometria', () => {
    it('con 24 unidades falla para cada uno de los 25 Departamentos que puede faltar, sin simplificar ni devolver geometría', async () => {
      for (const { codigo, nombre } of DEPARTAMENTOS) {
        const porcentajes: number[] = [];
        const r = await generarGeometria(entradasDe(), simulado(sinElCodigo(codigo), porcentajes));
        expect(r.ok, codigo).toBe(false);
        if (r.ok) continue;
        const errores = r.errores;
        expect(errores, codigo).toContain('Hay 24 unidades en la fuente y la tabla de Departamentos tiene 25.');
        expect(errores, codigo).toContain(`Falta el código ${codigo} (${nombre}) de la tabla de Departamentos (tarea 1.4).`);
        expect(cuantos(errores, /^Falta el código /), codigo).toBe(1);
        expect(cuantos(errores, /sobra\.$|está repetido/), codigo).toBe(0);
        expect('valor' in r, codigo).toBe(false);
        // Solo se leyó la fuente original (100 %): la búsqueda de simplificación no llegó a empezar.
        expect(new Set(porcentajes), codigo).toEqual(new Set([100]));
      }
    });

    it('con 26 unidades por un código que no existe falla y dice cuál sobra', async () => {
      const porcentajes: number[] = [];
      const extra: UnidadCruda = { codigo: '26', nombre: 'EXTRA', poligonos: [[rectangulo(0, 0, 1, 1)]] };
      const r = await generarGeometria(entradasDe(), simulado([...veinticincoUnidades(), extra], porcentajes));
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.errores).toContain('Hay 26 unidades en la fuente y la tabla de Departamentos tiene 25.');
      expect(r.errores).toContain('El código 26 de la fuente no está en la tabla de Departamentos (tarea 1.4): sobra.');
      expect(cuantos(r.errores, /^Falta el código /)).toBe(0);
      expect('valor' in r).toBe(false);
      expect(new Set(porcentajes)).toEqual(new Set([100]));
    });

    it('con 26 unidades por un código repetido falla, para cada uno de los 25 códigos', async () => {
      for (const unidad of veinticincoUnidades()) {
        const porcentajes: number[] = [];
        const r = await generarGeometria(entradasDe(), simulado([...veinticincoUnidades(), unidad], porcentajes));
        expect(r.ok, unidad.codigo).toBe(false);
        if (r.ok) continue;
        expect(r.errores, unidad.codigo).toContain('Hay 26 unidades en la fuente y la tabla de Departamentos tiene 25.');
        expect(r.errores, unidad.codigo).toContain(`El código ${unidad.codigo} está repetido: aparece en 2 registros.`);
        expect(new Set(porcentajes), unidad.codigo).toEqual(new Set([100]));
      }
    });

    it('con exactamente 25 unidades válidas sí genera: la diferencia con los casos anteriores es solo el conjunto de códigos', async () => {
      const r = await generarGeometria(entradasDe(), simulado(veinticincoUnidades()));
      expect(r.ok, erroresDe(r).join('\n')).toBe(true);
    });
  });
});

// ------------------------------------------------------------------------------------------------
// G3. El límite de 80 KB comprimidos, con el mecanismo real
// ------------------------------------------------------------------------------------------------

describe('G3. El límite de 81 920 bytes comprimidos, medido con gzip de zlib nivel 6', () => {
  /** Un Departamento con muchos vértices casi aleatorios (no comprimibles): su tamaño crece con el número de vértices. */
  const pesada = (codigo: string, nombre: string, vertices: number): UnidadCruda => {
    const anillo: [number, number][] = [];
    let semilla = Number(codigo) * 7919;
    const azar = () => ((semilla = (semilla * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let i = 0; i < vertices; i++) anillo.push([azar() * 2.9, azar() * 5.9]);
    return { codigo, nombre, poligonos: [[[...anillo, anillo[0] as [number, number]]]] };
  };

  const CAMPOS = { fuente: 'fuente de prueba', licencia: 'licencia de prueba' };

  /** `largo` caracteres alfanuméricos casi aleatorios (con semilla fija): cada uno añade cerca de un byte al archivo comprimido. */
  const relleno = (largo: number): string => {
    const alfabeto = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let semilla = 4242;
    let texto = '';
    for (let i = 0; i < largo; i++) {
      semilla = (semilla * 1103515245 + 12345) % 2147483648;
      texto += alfabeto[Math.floor((semilla / 2147483648) * alfabeto.length)];
    }
    return texto;
  };

  /**
   * Geometría construida con el código real (`construirGeometria`) con un solo Departamento de `vertices` vértices. `extra` añade
   * caracteres al campo `licencia` para ajustar el tamaño comprimido de byte en byte.
   */
  function geometriaCon(vertices: number, extra = 0): Geometria {
    const campos = { fuente: CAMPOS.fuente, licencia: `${CAMPOS.licencia}${relleno(extra)}` };
    const r = construirGeometria([pesada('01', 'ALFA', vertices)], [{ codigo: '01', nombre: 'Alfa' }], PARAMETROS_PRUEBA, campos);
    if (!r.ok) throw new Error(r.errores.join('\n'));
    return r.valor.geometria;
  }

  /** Bytes del texto UTF-8 comprimido con gzip nivel 6, calculados con zlib directamente (sin pasar por `tamanoComprimido`). */
  const gzipNivel6 = (texto: string): number => gzipSync(Buffer.from(texto, 'utf8'), { level: 6 }).length;
  const bytesDe = (vertices: number): number => gzipNivel6(serializar(geometriaCon(vertices)));

  interface Medida {
    vertices: number;
    /** Bytes del archivo comprimido con gzip nivel 6, medidos para esa geometría. */
    bytes: number;
  }

  /**
   * Busca DOS geometrías medidas con gzip real: una que cabe en el límite (`bytes <= 81 920`) y otra que no (`bytes > 81 920`), la
   * primera con menos vértices que la segunda. No supone que el tamaño comprimido crezca de forma monótona con los vértices ni busca
   * un mínimo global: cada geometría se acepta solo por su propio tamaño medido. Duplica los vértices hasta pasarse del límite y después
   * acerca las dos por bisección; cada punto medio se clasifica por su tamaño real, así que los extremos que se conservan siempre son
   * medidas y no suposiciones. El acercamiento solo sirve para que las pruebas que siguen trabajen cerca del límite.
   */
  function buscarPar(): { cabe: Medida; excede: Medida } {
    const medir = (vertices: number): Medida => ({ vertices, bytes: bytesDe(vertices) });
    let cabe = medir(1_000);
    if (cabe.bytes > LIMITE_COMPRIMIDO_BYTES) throw new Error('La geometría de partida ya supera el límite: la prueba no puede continuar.');
    let excede = medir(2_000);
    while (excede.bytes <= LIMITE_COMPRIMIDO_BYTES) {
      cabe = excede;
      excede = medir(excede.vertices * 2);
      if (excede.vertices > 2_000_000) throw new Error('No se encontró una geometría que supere el límite: la prueba no puede continuar.');
    }
    while (excede.vertices - cabe.vertices > 1) {
      const medio = medir(Math.floor((cabe.vertices + excede.vertices) / 2));
      if (medio.bytes <= LIMITE_COMPRIMIDO_BYTES) cabe = medio;
      else excede = medio;
    }
    return { cabe, excede };
  }

  let calculado: { cabe: Medida; excede: Medida } | undefined;
  /** El par se calcula la primera vez que una prueba lo necesita (y una sola vez), dentro del tiempo límite de esa prueba. */
  const laFrontera = (): { cabe: Medida; excede: Medida } => (calculado ??= buscarPar());
  it('las constantes son las del Equipo: 80 KB = 81 920 bytes con 1 KB = 1 024, gzip nivel 6 y objetivo de 76 800', () => {
    expect(KB).toBe(1024);
    expect(LIMITE_COMPRIMIDO_BYTES).toBe(81_920);
    expect(LIMITE_COMPRIMIDO_BYTES).toBe(80 * 1024);
    expect(NIVEL_GZIP).toBe(6);
    expect(OBJETIVO_COMPRIMIDO_BYTES).toBe(76_800);
  });

  it('tamanoComprimido da lo mismo que gzip de zlib con nivel 6 sobre el texto serializado de la geometría', () => {
    const texto = serializar(geometriaCon(laFrontera().cabe.vertices));
    expect(tamanoComprimido(texto)).toBe(gzipNivel6(texto));
    expect(tamanoComprimido(texto)).toBe(gzipSync(Buffer.from(texto, 'utf8')).length); // el nivel 6 es el que usa zlib por defecto
  });

  it('tamanoComprimido usa el nivel 6 y no otro: con un texto en el que los niveles 1, 6 y 9 dan tamaños distintos, mide el del nivel 6', () => {
    const texto = JSON.stringify(Array.from({ length: 4000 }, (_, i) => ({ i, d: `m${(i * 37) % 1000} ${(i * 91) % 777} ${(i * 13) % 50}z`, n: `Departamento ${i % 25}` })));
    const niveles = [1, 6, 9].map((level) => gzipSync(Buffer.from(texto, 'utf8'), { level }).length);
    expect(new Set(niveles).size, 'el texto de prueba debe distinguir los tres niveles').toBe(3);
    expect(tamanoComprimido(texto)).toBe(niveles[1]);
  });

  it('hay una geometría que cabe y otra que supera el límite, las dos medidas de nuevo con gzip real nivel 6', () => {
    const { cabe, excede } = laFrontera();
    expect(cabe.vertices).toBeLessThan(excede.vertices);
    // Se vuelven a construir y a medir desde cero, sin fiarse de lo que guardó la búsqueda.
    const bytesCabe = gzipNivel6(serializar(geometriaCon(cabe.vertices)));
    const bytesExcede = gzipNivel6(serializar(geometriaCon(excede.vertices)));
    expect(bytesCabe).toBe(cabe.bytes);
    expect(bytesExcede).toBe(excede.bytes);
    expect(bytesCabe).toBeLessThanOrEqual(81_920);
    expect(bytesExcede).toBeGreaterThan(81_920);
  });

  it('el límite es inclusivo con gzip real: una geometría de exactamente 81 920 bytes se acepta y una de más de 81 920 se rechaza', () => {
    // Cada vértice y cada carácter añadido a `licencia` cambian el archivo comprimido en pocos bytes, a veces saltándose un valor.
    // Se prueban combinaciones cerca de la geometría que cabe hasta que el archivo comprimido mide justo 81 920 bytes.
    let exacta: Geometria | undefined;
    for (let menos = 0; menos <= 6 && exacta === undefined; menos++) {
      for (let extra = 0; extra <= 60 && exacta === undefined; extra++) {
        const geometria = geometriaCon(laFrontera().cabe.vertices - menos, extra);
        if (gzipNivel6(serializar(geometria)) === 81_920) exacta = geometria;
      }
    }
    expect(exacta, 'no se encontró una geometría de exactamente 81 920 bytes comprimidos').toBeDefined();
    if (exacta === undefined) return;

    const aceptada = finalizar(exacta);
    expect(aceptada.ok).toBe(true);
    if (aceptada.ok) expect(aceptada.valor.comprimidoBytes).toBe(81_920);

    const excede = geometriaCon(laFrontera().excede.vertices);
    expect(gzipNivel6(serializar(excede))).toBeGreaterThan(81_920);
    expect(finalizar(excede).ok).toBe(false);
  });
  it('finalizar acepta la geometría que cabe, con su texto y su tamaño comprimido real', () => {
    const geometria = geometriaCon(laFrontera().cabe.vertices);
    const r = finalizar(geometria);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.valor.texto).toBe(serializar(geometria));
    expect(r.valor.comprimidoBytes).toBe(gzipNivel6(r.valor.texto));
    expect(r.valor.comprimidoBytes).toBeLessThanOrEqual(81_920);
  });

  it('finalizar rechaza la geometría que supera el límite, sin devolver texto, y el mensaje cita el requisito 4.17', () => {
    const geometria = geometriaCon(laFrontera().excede.vertices);
    const real = gzipNivel6(serializar(geometria));
    const r = finalizar(geometria);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect('valor' in r).toBe(false);
    expect(r.errores).toEqual([`El archivo comprimido pesa ${(real / 1024).toFixed(1)} KB y el límite es 80.0 KB (requisito 4.17).`]);
  });

  it('el objetivo operativo de 75 KB no es un límite: una geometría entre 76 800 y 81 920 bytes se acepta', () => {
    const real = bytesDe(laFrontera().cabe.vertices);
    expect(real).toBeGreaterThan(OBJETIVO_COMPRIMIDO_BYTES);
    expect(real).toBeLessThanOrEqual(LIMITE_COMPRIMIDO_BYTES);
    expect(finalizar(geometriaCon(laFrontera().cabe.vertices)).ok).toBe(true);
  });

  it('una geometría muy por encima del límite informa su tamaño real', () => {
    const geometria = geometriaCon(laFrontera().excede.vertices * 2);
    const real = gzipNivel6(serializar(geometria));
    expect(real).toBeGreaterThan(LIMITE_COMPRIMIDO_BYTES * 1.5);
    const r = finalizar(geometria);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errores[0]).toBe(`El archivo comprimido pesa ${(real / 1024).toFixed(1)} KB y el límite es 80.0 KB (requisito 4.17).`);
  });

  it('con los 25 Departamentos de la tabla real, si la fuente no se puede reducir por debajo del límite, generarGeometria falla y no devuelve geometría', async () => {
    // El doble de vértices de la frontera repartido entre los 25 Departamentos: el archivo supera el límite con cualquier simplificación,
    // porque el Mapshaper simulado siempre devuelve la misma geometría.
    const vertices = Math.ceil((laFrontera().excede.vertices * 2) / 25);
    const unidades = DEPARTAMENTOS.map((d) => pesada(d.codigo, comoEnLaFuente(d.nombre), vertices));
    const porcentajes: number[] = [];
    const r = await generarGeometria(entradasDe(fuenteDe(vertices + 1), PARAMETROS_PRUEBA), simulado(unidades, porcentajes));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errores).toHaveLength(1);
    expect(r.errores[0]).toMatch(/^Ni con la mayor simplificación probada \(0\.1% de los vértices\) el archivo comprimido baja de 81920 bytes: pesa \d+ bytes\.$/);
    const pesa = Number(/pesa (\d+) bytes/.exec(r.errores[0] ?? '')?.[1]);
    expect(pesa).toBeGreaterThan(LIMITE_COMPRIMIDO_BYTES);
    expect('valor' in r).toBe(false);
    expect(porcentajes.length).toBeGreaterThan(1); // lo intentó antes de rendirse
  });
});

// ------------------------------------------------------------------------------------------------
// Los archivos reales no cambiaron
// ------------------------------------------------------------------------------------------------

describe('Archivos reales', () => {
  it('estas pruebas no modificaron la geometría versionada, las configuraciones ni la tabla de mapeo', () => {
    expect(ARCHIVOS_REALES.map(huellaDe)).toEqual(HUELLAS_ANTES);
  });
});
