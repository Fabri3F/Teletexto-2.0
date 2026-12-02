import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AlertaRiesgo, DatasetAlertas } from '@teletexto/modelo';
import { afterEach, describe, expect, it } from 'vitest';
import { ErrorValorSinMapeo, IDS_CONECTOR, TIEMPO_LIMITE_CONECTOR_MS, type ConectorFuente } from './conectores.ts';
import { ConectorPrueba, DIRECTORIO_DATOS_PRUEBA } from './conectorPrueba.ts';
import { loadAll } from './index.ts';
import { parsearTablaMapeo, type TablaMapeo } from './mapeoNiveles.ts';

// Tarea 2.6: ConectorPrueba (Requisitos 4.15 y 13.6). Lee la carpeta real data/prueba/ y carpetas temporales controladas. Sin red.
// El tiempo límite se prueba en conectorPruebaTiempo.test.ts, que simula el sistema de archivos.

const OPCIONES = { timeoutMs: TIEMPO_LIMITE_CONECTOR_MS };
const NOMBRES_REALES = ['100.json', '101.json', '200.json', '400.json', 'alertas.json'];

const carpetasTemporales: string[] = [];
function carpetaTemporal(): string {
  const carpeta = mkdtempSync(join(tmpdir(), 'teletexto-conector-'));
  carpetasTemporales.push(carpeta);
  return carpeta;
}
afterEach(() => {
  for (const carpeta of carpetasTemporales.splice(0)) rmSync(carpeta, { recursive: true, force: true });
});

/** Todos los valores de la propiedad `esDatoDePrueba` que hay en un objeto, a cualquier profundidad. */
function valoresDeDatoDePrueba(valor: unknown, salida: unknown[] = []): unknown[] {
  if (Array.isArray(valor)) {
    for (const elemento of valor) valoresDeDatoDePrueba(elemento, salida);
  } else if (typeof valor === 'object' && valor !== null) {
    for (const [clave, hijo] of Object.entries(valor)) {
      if (clave === 'esDatoDePrueba') salida.push(hijo);
      else valoresDeDatoDePrueba(hijo, salida);
    }
  }
  return salida;
}

describe('ConectorPrueba con data/prueba/', () => {
  it('cumple la interfaz ConectorFuente y conserva el id que se le indica', () => {
    for (const id of IDS_CONECTOR) {
      const conector: ConectorFuente = new ConectorPrueba({ id });
      expect(conector.id).toBe(id);
      expect(typeof conector.leer).toBe('function');
    }
  });

  it('lee las cinco páginas y el conjunto de alertas, ordenados por nombre, con el texto exacto de cada archivo', async () => {
    const registros = await new ConectorPrueba({ id: 'senamhi' }).leer(OPCIONES);
    expect(registros.map((r) => r.nombre)).toEqual(NOMBRES_REALES);
    for (const registro of registros) {
      expect(registro.texto, registro.nombre).toBe(readFileSync(new URL(registro.nombre, DIRECTORIO_DATOS_PRUEBA), 'utf8'));
    }
  });

  it('entrega los registros sin interpretar: el Parser los acepta y el contenido conserva los datos de prueba', async () => {
    const registros = await new ConectorPrueba({ id: 'senamhi' }).leer(OPCIONES);
    const cargado = loadAll(registros);
    expect(cargado.ok).toBe(true);
    if (!cargado.ok) return;
    expect(cargado.valor.paginas.map((p) => p.numero)).toEqual([100, 101, 200, 400]);
    expect(cargado.valor.alertas?.alertas.length).toBeGreaterThan(0);
    // Los datos de prueba siguen siendo de prueba: ningún registro pasó a ser oficial.
    const marcas = valoresDeDatoDePrueba(cargado.valor);
    expect(marcas.length).toBeGreaterThan(0);
    expect(marcas.every((marca) => marca === true)).toBe(true);
  });

  it('leer dos veces da el mismo resultado y no modifica la carpeta', async () => {
    const antes = NOMBRES_REALES.map((nombre) => readFileSync(new URL(nombre, DIRECTORIO_DATOS_PRUEBA)));
    const conector = new ConectorPrueba({ id: 'midagri' });
    const primero = await conector.leer(OPCIONES);
    const segundo = await conector.leer(OPCIONES);
    expect(segundo).toEqual(primero);
    expect(readdirSync(DIRECTORIO_DATOS_PRUEBA).sort()).toEqual(NOMBRES_REALES);
    NOMBRES_REALES.forEach((nombre, i) => expect(readFileSync(new URL(nombre, DIRECTORIO_DATOS_PRUEBA)).equals(antes[i] as Buffer)).toBe(true));
  });
});

describe('ConectorPrueba con una carpeta controlada', () => {
  it('lee solo los archivos .json de la carpeta, en orden de nombre, y deja el texto tal cual (incluido el BOM)', async () => {
    const carpeta = carpetaTemporal();
    writeFileSync(join(carpeta, 'b.json'), '{"b":1}\n');
    writeFileSync(join(carpeta, 'a.json'), '\uFEFF{"a":"ñandú"}\n');
    writeFileSync(join(carpeta, 'nota.txt'), 'no es json');
    writeFileSync(join(carpeta, 'mayusculas.JSON'), '{}');
    mkdirSync(join(carpeta, 'carpeta.json'));
    writeFileSync(join(carpeta, 'carpeta.json', 'x.json'), '{}');

    const registros = await new ConectorPrueba({ id: 'midagri', directorio: pathToFileURL(carpeta) }).leer(OPCIONES);
    expect(registros).toEqual([
      { nombre: 'a.json', texto: '\uFEFF{"a":"ñandú"}\n' },
      { nombre: 'b.json', texto: '{"b":1}\n' },
    ]);
  });

  it('lee nombres con espacios y con caracteres especiales de las URL', async () => {
    const carpeta = carpetaTemporal();
    const nombres = ['con espacio.json', 'almohadilla #1.json', 'porcentaje %41.json'];
    for (const nombre of nombres) writeFileSync(join(carpeta, nombre), JSON.stringify({ nombre }));
    const registros = await new ConectorPrueba({ id: 'midagri', directorio: pathToFileURL(carpeta) }).leer(OPCIONES);
    expect(registros.map((r) => r.nombre)).toEqual([...nombres].sort());
    for (const registro of registros) expect(JSON.parse(registro.texto)).toEqual({ nombre: registro.nombre });
  });

  it('una carpeta sin archivos .json da una lista vacía', async () => {
    const carpeta = carpetaTemporal();
    await expect(new ConectorPrueba({ id: 'senamhi', directorio: pathToFileURL(carpeta) }).leer(OPCIONES)).resolves.toEqual([]);
  });

  it('acepta la carpeta con o sin "/" final', async () => {
    const carpeta = carpetaTemporal();
    writeFileSync(join(carpeta, 'a.json'), '{}');
    const sinBarra = pathToFileURL(carpeta);
    const conBarra = new URL(`${sinBarra.href}/`);
    expect(sinBarra.href.endsWith('/')).toBe(false);
    for (const directorio of [sinBarra, conBarra]) {
      await expect(new ConectorPrueba({ id: 'senamhi', directorio }).leer(OPCIONES)).resolves.toEqual([{ nombre: 'a.json', texto: '{}' }]);
    }
  });

  it('si la carpeta no existe, rechaza con el error del sistema de archivos', async () => {
    const carpeta = join(carpetaTemporal(), 'no-existe');
    await expect(new ConectorPrueba({ id: 'senamhi', directorio: pathToFileURL(carpeta) }).leer(OPCIONES)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('un archivo con JSON roto se entrega tal cual: validar es tarea del Parser, que lo rechaza', async () => {
    const carpeta = carpetaTemporal();
    writeFileSync(join(carpeta, 'alertas.json'), '{ roto');
    const registros = await new ConectorPrueba({ id: 'senamhi', directorio: pathToFileURL(carpeta) }).leer(OPCIONES);
    expect(registros).toEqual([{ nombre: 'alertas.json', texto: '{ roto' }]);
    expect(loadAll(registros).ok).toBe(false);
  });

  it('un límite de tiempo inválido se rechaza sin leer nada', async () => {
    const conector = new ConectorPrueba({ id: 'senamhi' });
    await expect(conector.leer({ timeoutMs: 0 })).rejects.toBeInstanceOf(RangeError);
    await expect(conector.leer({ timeoutMs: Number.NaN })).rejects.toBeInstanceOf(RangeError);
  });
});

describe('ConectorPrueba: verificación de niveles contra la tabla de mapeo', () => {
  const textoReal = (nombre: string): string => readFileSync(new URL(nombre, DIRECTORIO_DATOS_PRUEBA), 'utf8');

  /** Copia de data/prueba/ en una carpeta temporal, con `alertas.json` reemplazado por `alertas`. */
  function carpetaConAlertas(alertas: string): URL {
    const carpeta = carpetaTemporal();
    for (const nombre of NOMBRES_REALES) writeFileSync(join(carpeta, nombre), nombre === 'alertas.json' ? alertas : textoReal(nombre));
    return pathToFileURL(carpeta);
  }

  /** Texto de `alertas.json` tras aplicar un cambio a una alerta (por omisión, la primera: SENAMHI, "Naranja", Alto). */
  function alertasCon(cambio: (alerta: AlertaRiesgo) => void, posicion = 0): string {
    const dataset = JSON.parse(textoReal('alertas.json')) as DatasetAlertas;
    cambio(dataset.alertas[posicion] as AlertaRiesgo);
    return JSON.stringify(dataset);
  }

  const tablaDe = (senamhi: unknown[], indeci: unknown[]): TablaMapeo => {
    const r = parsearTablaMapeo(JSON.stringify({ version: 'prueba', confirmadoPorEquipo: false, escalas: { SENAMHI: senamhi, INDECI: indeci } }));
    if (!r.ok) throw new Error(r.error.join('; '));
    return r.valor;
  };

  /** El error con que rechaza `leer`, o `undefined` si no rechazó. */
  async function errorDeLectura(conector: ConectorPrueba): Promise<unknown> {
    try {
      await conector.leer(OPCIONES);
      return undefined;
    } catch (error) {
      return error;
    }
  }

  it.each([
    ['un texto oficial que no está en la tabla', (a: AlertaRiesgo) => (a.nivelOficial.texto = 'Azul'), 'valor_sin_mapeo'],
    [
      '"Verde" con nivel Muy alto',
      (a: AlertaRiesgo) => {
        a.nivelOficial = { texto: 'Verde', esMaximo: false };
        a.nivel = 'Muy alto';
      },
      'nivel_inconsistente',
    ],
    ['un esMaximo que no es el de la tabla', (a: AlertaRiesgo) => (a.nivelOficial.esMaximo = !a.nivelOficial.esMaximo), 'nivel_inconsistente'],
    ['un nivel distinto del de la tabla', (a: AlertaRiesgo) => (a.nivel = 'Bajo'), 'nivel_inconsistente'],
  ])('rechaza la lectura si una alerta tiene %s', async (_descripcion, cambio, tipo) => {
    const directorio = carpetaConAlertas(alertasCon(cambio));
    const error = await errorDeLectura(new ConectorPrueba({ id: 'senamhi', directorio }));
    expect(error).toBeInstanceOf(ErrorValorSinMapeo);
    expect((error as ErrorValorSinMapeo).detalle).toMatchObject({ tipo, fuente: 'SENAMHI' });
    expect((error as ErrorValorSinMapeo).detalle.regla).toContain('alertas[0]');
  });

  it('también revisa las alertas que no son la primera', async () => {
    const ultima = (JSON.parse(textoReal('alertas.json')) as DatasetAlertas).alertas.length - 1;
    const directorio = carpetaConAlertas(alertasCon((a) => (a.nivel = a.nivel === 'Bajo' ? 'Alto' : 'Bajo'), ultima));
    const error = await errorDeLectura(new ConectorPrueba({ id: 'indeci', directorio }));
    expect(error).toBeInstanceOf(ErrorValorSinMapeo);
    expect((error as ErrorValorSinMapeo).detalle.regla).toContain(`alertas[${ultima}]`);
  });

  it('una fuente cruzada se rechaza: un texto que solo existe en la escala de la otra fuente no sirve', async () => {
    // La primera alerta es de SENAMHI con "Naranja". Esta tabla solo define "Naranja" para INDECI.
    const tabla = tablaDe(
      [{ oficial: 'Verde', nivel: 'Bajo', esMaximo: false }],
      [
        { oficial: 'Verde', nivel: 'Bajo', esMaximo: false },
        { oficial: 'Naranja', nivel: 'Alto', esMaximo: true },
      ],
    );
    const error = await errorDeLectura(new ConectorPrueba({ id: 'senamhi', tabla }));
    expect(error).toBeInstanceOf(ErrorValorSinMapeo);
    expect((error as ErrorValorSinMapeo).detalle).toMatchObject({ tipo: 'valor_sin_mapeo', fuente: 'SENAMHI', valorOficial: 'Naranja' });
  });

  it('usa la tabla que se le inyecta y no la de data/mapeo-niveles.json', async () => {
    const real = JSON.parse(readFileSync(new URL('../../data/mapeo-niveles.json', import.meta.url), 'utf8')) as { escalas: { SENAMHI: unknown[]; INDECI: unknown[] } };
    // Tabla idéntica a la real: las alertas pasan.
    const igual = tablaDe(real.escalas.SENAMHI, real.escalas.INDECI);
    await expect(new ConectorPrueba({ id: 'senamhi', tabla: igual }).leer(OPCIONES)).resolves.toHaveLength(NOMBRES_REALES.length);
    // Tabla que asigna otro nivel a "Naranja": el mismo archivo ahora es inconsistente.
    const otra = tablaDe(
      [
        { oficial: 'Naranja', nivel: 'Moderado', esMaximo: false },
        { oficial: 'Rojo', nivel: 'Muy alto', esMaximo: true },
      ],
      real.escalas.INDECI,
    );
    const error = await errorDeLectura(new ConectorPrueba({ id: 'senamhi', tabla: otra }));
    expect((error as ErrorValorSinMapeo).detalle).toMatchObject({ tipo: 'nivel_inconsistente', valorOficial: 'Naranja' });
  });

  it('los datos reales de data/prueba/ pasan y los registros son los archivos originales, sin cambios', async () => {
    const registros = await new ConectorPrueba({ id: 'senamhi' }).leer(OPCIONES);
    expect(registros.map((r) => r.nombre)).toEqual(NOMBRES_REALES);
    for (const registro of registros) expect(registro.texto, registro.nombre).toBe(textoReal(registro.nombre));
  });

  it('un alertas.json válido y consistente se entrega con el texto exacto, aunque no esté en el formato canónico', async () => {
    const compacto = alertasCon(() => undefined);
    expect(compacto).not.toBe(textoReal('alertas.json'));
    const registros = await new ConectorPrueba({ id: 'senamhi', directorio: carpetaConAlertas(compacto) }).leer(OPCIONES);
    expect(registros.find((r) => r.nombre === 'alertas.json')?.texto).toBe(compacto);
  });

  it('un alertas.json con JSON roto no lo rechaza el conector: lo rechaza el Parser, que sigue siendo quien valida', async () => {
    const registros = await new ConectorPrueba({ id: 'senamhi', directorio: carpetaConAlertas('{ roto') }).leer(OPCIONES);
    expect(registros.find((r) => r.nombre === 'alertas.json')?.texto).toBe('{ roto');
    const cargado = loadAll(registros);
    expect(cargado.ok).toBe(false);
    if (!cargado.ok) expect(cargado.error.some((e) => e.archivo === 'alertas.json')).toBe(true);
  });

  it.each([
    ['un nivel que no es uno de los cuatro', (a: AlertaRiesgo) => ((a as { nivel: string }).nivel = 'Medio')],
    ['una vigencia con el fin anterior al inicio', (a: AlertaRiesgo) => (a.vigencia.fin = '2000-01-01T00:00:00Z')],
    ['un departamento que no existe', (a: AlertaRiesgo) => ((a as { departamentos: string[] }).departamentos = ['ZZ'])],
  ])('si el Parser rechaza el archivo por %s, el conector lo entrega igual y el rechazo lo informa loadAll', async (_descripcion, cambio) => {
    const registros = await new ConectorPrueba({ id: 'senamhi', directorio: carpetaConAlertas(alertasCon(cambio)) }).leer(OPCIONES);
    expect(loadAll(registros).ok).toBe(false);
  });

  it('sin alertas.json en la carpeta no hay nada que verificar y se entregan las páginas', async () => {
    const carpeta = carpetaTemporal();
    writeFileSync(join(carpeta, '100.json'), textoReal('100.json'));
    const registros = await new ConectorPrueba({ id: 'midagri', directorio: pathToFileURL(carpeta) }).leer(OPCIONES);
    expect(registros.map((r) => r.nombre)).toEqual(['100.json']);
  });
});
