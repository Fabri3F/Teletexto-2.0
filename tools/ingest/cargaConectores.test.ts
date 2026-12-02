import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AlertaRiesgo, DatasetAlertas } from '@teletexto/modelo';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cargarContenido, type ErrorDeCarga, type FallaConector } from './cargaConectores.ts';
import { ErrorTiempoLimite, ErrorValorSinMapeo, IDS_CONECTOR, type ConectorFuente, type IdConector, type RegistroCrudo } from './conectores.ts';
import { DIRECTORIO_DATOS_PRUEBA, ConectorPrueba } from './conectorPrueba.ts';
import { loadAll, type ContentSet } from './index.ts';
import { cargarTablaMapeo, normalizarNivel, verificarNivelesDeAlertas } from './mapeoNiveles.ts';

// Tarea 2.6: carga desde conectores, registro de fallas y conservación del último contenido válido (Requisitos 13.6, 13.7 y 13.8).
// Los conectores son simulados o leen data/prueba/: sin red y sin esperas reales (el tiempo límite usa reloj simulado).

afterEach(() => {
  vi.useRealTimers();
});

const NOMBRES = ['100.json', '101.json', '200.json', '400.json', 'alertas.json'];
const real = (nombre: string): RegistroCrudo => ({ nombre, texto: readFileSync(new URL(nombre, DIRECTORIO_DATOS_PRUEBA), 'utf8') });
const TODOS = NOMBRES.map(real);
const archivosReales = (...nombres: string[]): RegistroCrudo[] => nombres.map(real);

function congelar<T>(valor: T): T {
  if (typeof valor === 'object' && valor !== null && !Object.isFrozen(valor)) {
    Object.freeze(valor);
    for (const hijo of Object.values(valor)) congelar(hijo);
  }
  return valor;
}

/** Contenido válido de partida, congelado: si la carga lo modifica, lanza un error. */
function contenidoPrevio(): ContentSet {
  const r = loadAll(TODOS);
  if (!r.ok) throw new Error('Los datos de prueba deben cargar');
  return congelar(r.valor);
}

const conectorDe = (id: IdConector, leer: ConectorFuente['leer']): ConectorFuente => ({ id, leer });
const entrega = (id: IdConector, registros: RegistroCrudo[]): ConectorFuente => conectorDe(id, vi.fn(() => Promise.resolve(registros)));
const rechaza = (id: IdConector, error: unknown): ConectorFuente => conectorDe(id, vi.fn(() => Promise.reject(error)));
const nuncaTermina = (id: IdConector): ConectorFuente => conectorDe(id, vi.fn(() => new Promise<RegistroCrudo[]>(() => undefined)));

/** Texto de `alertas.json` tras aplicar un cambio al conjunto. */
function alertasConCambio(cambio: (dataset: DatasetAlertas) => void): string {
  const dataset = JSON.parse(real('alertas.json').texto) as DatasetAlertas;
  cambio(dataset);
  return JSON.stringify(dataset);
}

describe('cargarContenido: carga correcta', () => {
  it('con ConectorPrueba carga todo data/prueba/ y no registra fallas', async () => {
    const registrarFalla = vi.fn();
    const r = await cargarContenido({ conectores: [new ConectorPrueba({ id: 'senamhi' })], registrarFalla });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.valor).toStrictEqual(contenidoPrevio());
    expect(registrarFalla).not.toHaveBeenCalled();
  });

  it('une los archivos de varios conectores, llama a cada uno con el límite de 10 s y no toca el último contenido válido', async () => {
    const senamhi = entrega('senamhi', archivosReales('101.json', '400.json', 'alertas.json'));
    const indeci = entrega('indeci', archivosReales('100.json'));
    const midagri = entrega('midagri', archivosReales('200.json'));
    const previo = contenidoPrevio();
    const registrarFalla = vi.fn();
    const r = await cargarContenido({ conectores: [senamhi, indeci, midagri], registrarFalla, ultimoValido: previo });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.valor).toStrictEqual(previo);
      expect(r.valor).not.toBe(previo);
    }
    for (const conector of [senamhi, indeci, midagri]) expect(conector.leer).toHaveBeenCalledExactlyOnceWith({ timeoutMs: 10_000 });
    expect(registrarFalla).not.toHaveBeenCalled();
  });

  it('usa el límite que se le indique', async () => {
    const conector = entrega('senamhi', TODOS);
    await cargarContenido({ conectores: [conector], registrarFalla: vi.fn(), timeoutMs: 2_500 });
    expect(conector.leer).toHaveBeenCalledExactlyOnceWith({ timeoutMs: 2_500 });
  });
});

describe('cargarContenido: fallas del conector', () => {
  it('propaga la falla con su fuente, la registra con { fuente, error } y devuelve el último contenido válido sin cambios', async () => {
    const previo = contenidoPrevio();
    const copia = structuredClone(previo);
    const registrarFalla = vi.fn<(falla: FallaConector) => void>();
    const r = await cargarContenido({ conectores: [rechaza('senamhi', new Error('la fuente respondió 503'))], registrarFalla, ultimoValido: previo });

    const esperada: FallaConector = { fuente: 'senamhi', error: { tipo: 'falla_conector', mensaje: 'la fuente respondió 503' } };
    expect(r).toStrictEqual({ ok: false, error: { fallas: [esperada], conservado: previo } });
    if (!r.ok) expect(r.error.conservado).toBe(previo);
    expect(previo).toStrictEqual(copia);
    expect(registrarFalla).toHaveBeenCalledExactlyOnceWith(esperada);
    expect(Object.keys(registrarFalla.mock.calls[0]?.[0] ?? {})).toEqual(['fuente', 'error']);
  });

  it('si otra fuente sí responde, no se usa nada de lo leído: la carga es de todo o nada', async () => {
    const previo = contenidoPrevio();
    const r = await cargarContenido({
      conectores: [entrega('senamhi', TODOS), rechaza('indeci', new Error('sin conexión'))],
      registrarFalla: vi.fn(),
      ultimoValido: previo,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.fallas.map((f) => f.fuente)).toEqual(['indeci']);
    expect(r.error.conservado).toBe(previo);
    expect('valor' in r).toBe(false);
  });

  it('sin contenido previo, el error indica que no hay nada que conservar', async () => {
    const r = await cargarContenido({ conectores: [rechaza('midagri', new Error('x'))], registrarFalla: vi.fn() });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.conservado).toBeUndefined();
  });

  it('una falla que no es un Error se registra con su texto', async () => {
    const r = await cargarContenido({ conectores: [rechaza('midagri', 'texto suelto')], registrarFalla: vi.fn() });
    if (!r.ok) expect(r.error.fallas[0]?.error).toStrictEqual({ tipo: 'falla_conector', mensaje: 'texto suelto' });
    expect(r.ok).toBe(false);
  });

  it('un conector que devuelve algo que no son registros se trata como falla del conector', async () => {
    for (const malo of [undefined, null, 'x', {}, [{ nombre: 'a.json' }], [{ nombre: 1, texto: '{}' }], [null], [{ nombre: 'a.json', texto: 5 }]]) {
      const registrarFalla = vi.fn();
      const conector = conectorDe('indeci', () => Promise.resolve(malo as unknown as RegistroCrudo[]));
      const r = await cargarContenido({ conectores: [conector], registrarFalla });
      expect(r.ok, JSON.stringify(malo)).toBe(false);
      if (!r.ok) expect(r.error.fallas[0]).toMatchObject({ fuente: 'indeci', error: { tipo: 'falla_conector' } });
      expect(registrarFalla).toHaveBeenCalledTimes(1);
    }
  });

  it('un conector que lanza de forma síncrona también se registra como falla', async () => {
    const conector = conectorDe('senamhi', () => {
      throw new Error('falla inmediata');
    });
    const r = await cargarContenido({ conectores: [conector], registrarFalla: vi.fn() });
    if (!r.ok) expect(r.error.fallas[0]).toStrictEqual({ fuente: 'senamhi', error: { tipo: 'falla_conector', mensaje: 'falla inmediata' } });
    expect(r.ok).toBe(false);
  });

  it('un ConectorPrueba apuntado a una carpeta que no existe falla como falla del conector', async () => {
    const conector = new ConectorPrueba({ id: 'midagri', directorio: new URL('./no-existe-ninguna-carpeta/', import.meta.url) });
    const r = await cargarContenido({ conectores: [conector], registrarFalla: vi.fn() });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.fallas[0]).toMatchObject({ fuente: 'midagri', error: { tipo: 'falla_conector' } });
  });
});

describe('cargarContenido: tiempo límite de 10 s', () => {
  it('un conector que no responde se registra como tiempo excedido a los 10 s, no antes, y se conserva el contenido previo', async () => {
    vi.useFakeTimers();
    const previo = contenidoPrevio();
    const registrarFalla = vi.fn();
    let terminada = false;
    const carga = cargarContenido({ conectores: [nuncaTermina('senamhi')], registrarFalla, ultimoValido: previo });
    void carga.then(() => (terminada = true));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(terminada).toBe(false);
    expect(registrarFalla).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const r = await carga;

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.conservado).toBe(previo);
    expect(r.error.fallas).toStrictEqual([{ fuente: 'senamhi', error: { tipo: 'tiempo_excedido', timeoutMs: 10_000, mensaje: expect.stringContaining('10000') } }]);
    expect(registrarFalla).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cada fuente tiene su propio límite: una lenta no impide registrar a las demás', async () => {
    vi.useFakeTimers();
    const registrarFalla = vi.fn<(falla: FallaConector) => void>();
    const carga = cargarContenido({ conectores: [nuncaTermina('senamhi'), rechaza('indeci', new Error('x')), entrega('midagri', TODOS)], registrarFalla });
    await vi.advanceTimersByTimeAsync(10_000);
    const r = await carga;
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.fallas.map((f) => [f.fuente, f.error.tipo])).toEqual([['senamhi', 'tiempo_excedido'], ['indeci', 'falla_conector']]);
    expect(registrarFalla.mock.calls.map(([f]) => f.fuente)).toEqual(['senamhi', 'indeci']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('respeta un límite menor indicado en las opciones', async () => {
    vi.useFakeTimers();
    const carga = cargarContenido({ conectores: [nuncaTermina('midagri')], registrarFalla: vi.fn(), timeoutMs: 300 });
    await vi.advanceTimersByTimeAsync(300);
    const r = await carga;
    if (!r.ok) expect(r.error.fallas[0]?.error).toMatchObject({ tipo: 'tiempo_excedido', timeoutMs: 300 });
    expect(r.ok).toBe(false);
  });

  it('un conector que ya controla su propio límite y lanza ErrorTiempoLimite también se registra como tiempo excedido', async () => {
    const r = await cargarContenido({ conectores: [rechaza('indeci', new ErrorTiempoLimite(10_000))], registrarFalla: vi.fn() });
    if (!r.ok) expect(r.error.fallas[0]).toMatchObject({ fuente: 'indeci', error: { tipo: 'tiempo_excedido', timeoutMs: 10_000 } });
    expect(r.ok).toBe(false);
  });

  it('una lectura que termina a tiempo no deja temporizadores activos', async () => {
    vi.useFakeTimers();
    const r = await cargarContenido({ conectores: [entrega('senamhi', TODOS)], registrarFalla: vi.fn() });
    expect(r.ok).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('cargarContenido: valor oficial sin mapeo', () => {
  it('se distingue de una falla de la fuente: lleva el detalle de normalizarNivel y no se asigna ningún nivel', async () => {
    const tabla = cargarTablaMapeo();
    if (!tabla.ok) throw new Error('La tabla real debe cargar');
    const sinMapeo = normalizarNivel(tabla.valor, 'SENAMHI', 'Azul');
    if (sinMapeo.ok) throw new Error('"Azul" no debe estar en la tabla');
    const previo = contenidoPrevio();
    const registrarFalla = vi.fn<(falla: FallaConector) => void>();

    const r = await cargarContenido({ conectores: [rechaza('senamhi', new ErrorValorSinMapeo(sinMapeo.error))], registrarFalla, ultimoValido: previo });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.fallas).toStrictEqual([{ fuente: 'senamhi', error: { tipo: 'valor_sin_mapeo', detalle: sinMapeo.error, mensaje: sinMapeo.error.regla } }]);
    expect(r.error.conservado).toBe(previo);
    expect(registrarFalla).toHaveBeenCalledTimes(1);
  });
  /** Primer error que devuelve `verificarNivelesDeAlertas` cuando se cambia la primera alerta de prueba (SENAMHI, "Naranja", Alto). */
  function errorDeNivelInconsistente(cambio: (alerta: AlertaRiesgo) => void) {
    const tabla = cargarTablaMapeo();
    if (!tabla.ok) throw new Error('La tabla real debe cargar');
    const dataset = JSON.parse(real('alertas.json').texto) as DatasetAlertas;
    cambio(dataset.alertas[0] as AlertaRiesgo);
    const r = verificarNivelesDeAlertas(tabla.valor, dataset.alertas);
    if (r.ok) throw new Error('El cambio debe producir un error');
    return r.error;
  }

  it('un nivel inconsistente se registra como nivel_inconsistente, con su fuente, y conserva el último contenido válido', async () => {
    const inconsistente = errorDeNivelInconsistente((a) => (a.nivel = 'Bajo'));
    expect(inconsistente.tipo).toBe('nivel_inconsistente');
    const previo = contenidoPrevio();
    const copia = structuredClone(previo);
    const registrarFalla = vi.fn<(falla: FallaConector) => void>();

    const r = await cargarContenido({ conectores: [rechaza('indeci', new ErrorValorSinMapeo(inconsistente))], registrarFalla, ultimoValido: previo });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const esperada: FallaConector = { fuente: 'indeci', error: { tipo: 'nivel_inconsistente', detalle: inconsistente, mensaje: inconsistente.regla } };
    expect(r.error.fallas).toStrictEqual([esperada]);
    expect(r.error.conservado).toBe(previo);
    expect(previo).toStrictEqual(copia);
    expect(registrarFalla).toHaveBeenCalledExactlyOnceWith(esperada);
  });

  it('las dos clases de error de nivel se registran con tipos distintos y la fuente de cada conector, junto con una falla común', async () => {
    const tabla = cargarTablaMapeo();
    if (!tabla.ok) throw new Error('La tabla real debe cargar');
    const sinMapeo = normalizarNivel(tabla.valor, 'SENAMHI', 'Azul');
    if (sinMapeo.ok) throw new Error('"Azul" no debe estar en la tabla');
    const inconsistente = errorDeNivelInconsistente((a) => (a.nivelOficial.esMaximo = !a.nivelOficial.esMaximo));
    const previo = contenidoPrevio();
    const registrarFalla = vi.fn<(falla: FallaConector) => void>();

    const r = await cargarContenido({
      conectores: [rechaza('senamhi', new ErrorValorSinMapeo(sinMapeo.error)), rechaza('indeci', new ErrorValorSinMapeo(inconsistente)), rechaza('midagri', new Error('caída'))],
      registrarFalla,
      ultimoValido: previo,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.fallas.map((f) => [f.fuente, f.error.tipo])).toEqual([
      ['senamhi', 'valor_sin_mapeo'],
      ['indeci', 'nivel_inconsistente'],
      ['midagri', 'falla_conector'],
    ]);
    expect(registrarFalla.mock.calls.map(([f]) => f)).toStrictEqual(r.error.fallas);
    expect(r.error.conservado).toBe(previo);
  });

  it('una fuente sin escala de riesgo sigue registrándose como valor_sin_mapeo', async () => {
    const tabla = cargarTablaMapeo();
    if (!tabla.ok) throw new Error('La tabla real debe cargar');
    const sinEscala = normalizarNivel(tabla.valor, 'MIDAGRI' as never, 'Rojo');
    if (sinEscala.ok) throw new Error('MIDAGRI no debe tener escala');
    expect(sinEscala.error.tipo).toBe('fuente_no_admitida');
    const r = await cargarContenido({ conectores: [rechaza('midagri', new ErrorValorSinMapeo(sinEscala.error))], registrarFalla: vi.fn() });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.fallas[0]).toMatchObject({ fuente: 'midagri', error: { tipo: 'valor_sin_mapeo', detalle: { tipo: 'fuente_no_admitida' } } });
  });});

describe('cargarContenido: archivo o conjunto de alertas inválido', () => {
  it('rechaza el archivo de alertas completo aunque casi todas las alertas sean válidas, y no entrega nada parcial', async () => {
    const previo = contenidoPrevio();
    const total = (JSON.parse(real('alertas.json').texto) as DatasetAlertas).alertas.length;
    expect(total).toBeGreaterThan(1);
    const alertas = { nombre: 'alertas.json', texto: alertasConCambio((d) => ((d.alertas[total - 1] as { nivel: string }).nivel = 'Medio')) };
    const registrarFalla = vi.fn<(falla: FallaConector) => void>();

    const r = await cargarContenido({ conectores: [entrega('indeci', [...archivosReales('100.json', '101.json', '200.json', '400.json'), alertas])], registrarFalla, ultimoValido: previo });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect('valor' in r).toBe(false);
    expect(r.error.conservado).toBe(previo);
    expect(r.error.fallas).toHaveLength(1);
    const falla = r.error.fallas[0] as FallaConector;
    expect(falla.fuente).toBe('indeci');
    expect(falla.error.tipo).toBe('contenido_invalido');
    if (falla.error.tipo !== 'contenido_invalido') return;
    expect(falla.error.errores.length).toBeGreaterThan(0);
    expect(falla.error.errores.every((e) => e.archivo === 'alertas.json')).toBe(true);
    expect(falla.error.errores.some((e) => e.campo === `alertas[${total - 1}].nivel`)).toBe(true);
    expect(registrarFalla).toHaveBeenCalledExactlyOnceWith(falla);
  });

  it.each([
    ['una fecha de fin anterior al inicio', (d: DatasetAlertas) => ((d.alertas[0] as { vigencia: { fin: string } }).vigencia.fin = '2000-01-01T00:00:00Z')],
    ['un departamento que no existe', (d: DatasetAlertas) => ((d.alertas[0] as { departamentos: string[] }).departamentos = ['ZZ'])],
    ['una alerta sin nivel', (d: DatasetAlertas) => delete (d.alertas[0] as unknown as Record<string, unknown>)['nivel']],
    ['un nivel por defecto implícito: nivel vacío', (d: DatasetAlertas) => ((d.alertas[0] as { nivel: string }).nivel = '')],
  ])('rechaza el conjunto de alertas con %s, sin conservar parte de él', async (_descripcion, cambio) => {
    const archivos = [...archivosReales('100.json', '101.json', '200.json', '400.json'), { nombre: 'alertas.json', texto: alertasConCambio(cambio) }];
    const r = await cargarContenido({ conectores: [entrega('senamhi', archivos)], registrarFalla: vi.fn() });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.fallas[0]?.error.tipo).toBe('contenido_invalido');
  });

  it('un archivo que no es JSON se rechaza, y las páginas válidas que lo acompañan tampoco se publican', async () => {
    const r = await cargarContenido({ conectores: [entrega('midagri', [...archivosReales('100.json', '200.json'), { nombre: '999.json', texto: '{ roto' }])], registrarFalla: vi.fn() });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const error = r.error.fallas[0]?.error;
    expect(error?.tipo).toBe('contenido_invalido');
    if (error?.tipo === 'contenido_invalido') expect(error.errores.map((e) => e.archivo)).toEqual(['999.json']);
  });

  it('la falla se atribuye solo a la fuente que entregó el archivo inválido', async () => {
    const malo = { nombre: 'alertas.json', texto: alertasConCambio((d) => ((d.alertas[0] as { nivel: string }).nivel = 'Medio')) };
    const registrarFalla = vi.fn<(falla: FallaConector) => void>();
    const r = await cargarContenido({
      conectores: [entrega('senamhi', archivosReales('100.json', '101.json', '400.json')), entrega('indeci', [malo]), entrega('midagri', archivosReales('200.json'))],
      registrarFalla,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.fallas.map((f) => f.fuente)).toEqual(['indeci']);
    expect(registrarFalla.mock.calls.map(([f]) => f.fuente)).toEqual(['indeci']);
  });

  it('si dos fuentes entregan un archivo con el mismo nombre y eso lo hace inválido, la falla se registra para las dos', async () => {
    const alertas = real('alertas.json');
    const r = await cargarContenido({ conectores: [entrega('senamhi', [alertas]), entrega('indeci', [alertas])], registrarFalla: vi.fn() });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.fallas.map((f) => [f.fuente, f.error.tipo])).toEqual([['senamhi', 'contenido_invalido'], ['indeci', 'contenido_invalido']]);
  });

  it('si un mismo conector entrega dos veces el archivo de alertas, registra una falla de esa fuente con un solo error, no uno por copia', async () => {
    const alertas = real('alertas.json');
    const r = await cargarContenido({ conectores: [entrega('senamhi', [alertas, alertas])], registrarFalla: vi.fn() });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.fallas).toHaveLength(1);
    const error = r.error.fallas[0]?.error;
    expect(error?.tipo).toBe('contenido_invalido');
    if (error?.tipo === 'contenido_invalido') expect(error.errores).toHaveLength(1);
  });

  it('un contenido inválido no reemplaza al anterior ni lo modifica', async () => {
    const previo = contenidoPrevio();
    const copia = structuredClone(previo);
    await cargarContenido({ conectores: [entrega('senamhi', [{ nombre: 'alertas.json', texto: '' }])], registrarFalla: vi.fn(), ultimoValido: previo });
    expect(previo).toStrictEqual(copia);
  });
});

describe('cargarContenido con ConectorPrueba: niveles que no coinciden con la tabla', () => {
  const carpetas: string[] = [];
  afterEach(() => {
    for (const carpeta of carpetas.splice(0)) rmSync(carpeta, { recursive: true, force: true });
  });

  /** Copia de data/prueba/ en una carpeta temporal, con la primera alerta (SENAMHI, "Naranja", Alto) modificada. */
  function carpetaConPrimeraAlertaModificada(cambio: (alerta: AlertaRiesgo) => void): URL {
    const carpeta = mkdtempSync(join(tmpdir(), 'teletexto-carga-'));
    carpetas.push(carpeta);
    for (const nombre of NOMBRES) {
      let texto = real(nombre).texto;
      if (nombre === 'alertas.json') {
        const dataset = JSON.parse(texto) as DatasetAlertas;
        cambio(dataset.alertas[0] as AlertaRiesgo);
        texto = JSON.stringify(dataset);
      }
      writeFileSync(join(carpeta, nombre), texto);
    }
    return pathToFileURL(carpeta);
  }

  it.each([
    ['un texto oficial que no está en la tabla', (a: AlertaRiesgo) => (a.nivelOficial.texto = 'Azul'), 'valor_sin_mapeo'],
    ['un nivel distinto del de la tabla', (a: AlertaRiesgo) => (a.nivel = 'Bajo'), 'nivel_inconsistente'],
    ['un esMaximo distinto del de la tabla', (a: AlertaRiesgo) => (a.nivelOficial.esMaximo = !a.nivelOficial.esMaximo), 'nivel_inconsistente'],
  ])('con %s registra la falla con la fuente del conector, devuelve el error y conserva el último contenido válido', async (_descripcion, cambio, tipoDetalle) => {
    const directorio = carpetaConPrimeraAlertaModificada(cambio);
    const previo = contenidoPrevio();
    const copia = structuredClone(previo);
    const registrarFalla = vi.fn<(falla: FallaConector) => void>();

    const r = await cargarContenido({ conectores: [new ConectorPrueba({ id: 'indeci', directorio })], registrarFalla, ultimoValido: previo });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect('valor' in r).toBe(false);
    expect(r.error.conservado).toBe(previo);
    expect(previo).toStrictEqual(copia);
    expect(r.error.fallas).toHaveLength(1);
    const falla = r.error.fallas[0] as FallaConector;
    expect(falla.fuente).toBe('indeci');
    expect(falla.error.tipo).toBe(tipoDetalle);
    if (falla.error.tipo === 'valor_sin_mapeo' || falla.error.tipo === 'nivel_inconsistente') {
      expect(falla.error.detalle.tipo).toBe(tipoDetalle);
      expect(falla.error.mensaje).toBe(falla.error.detalle.regla);
      expect(falla.error.mensaje).toContain('alertas[0]');
    }
    expect(registrarFalla).toHaveBeenCalledExactlyOnceWith(falla);
  });

  it('un contenido que el Parser rechaza sigue siendo contenido_invalido, no un error de nivel', async () => {
    const directorio = carpetaConPrimeraAlertaModificada((a) => ((a as { nivel: string }).nivel = 'Medio'));
    const r = await cargarContenido({ conectores: [new ConectorPrueba({ id: 'senamhi', directorio })], registrarFalla: vi.fn() });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.fallas[0]).toMatchObject({ fuente: 'senamhi', error: { tipo: 'contenido_invalido' } });
  });

  it('con los datos reales y la tabla real la carga sigue siendo correcta', async () => {
    const r = await cargarContenido({ conectores: [new ConectorPrueba({ id: 'senamhi' })], registrarFalla: vi.fn() });
    expect(r.ok).toBe(true);
  });
});
describe('cargarContenido: errores de programación', () => {
  it('sin conectores se lanza RangeError, sin registrar fallas', async () => {
    const registrarFalla = vi.fn();
    await expect(cargarContenido({ conectores: [], registrarFalla })).rejects.toBeInstanceOf(RangeError);
    expect(registrarFalla).not.toHaveBeenCalled();
  });

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])('un límite inválido (%s) se lanza como RangeError antes de llamar a los conectores', async (timeoutMs) => {
    const conector = entrega('senamhi', TODOS);
    const registrarFalla = vi.fn();
    await expect(cargarContenido({ conectores: [conector], registrarFalla, timeoutMs })).rejects.toBeInstanceOf(RangeError);
    expect(conector.leer).not.toHaveBeenCalled();
    expect(registrarFalla).not.toHaveBeenCalled();
  });
});

describe('cargarContenido: propiedad de conservación', () => {
  // Para cualquier combinación de fuentes correctas y fallidas, la carga solo tiene éxito si todas responden bien. Si no, devuelve
  // una falla por cada fuente fallida, en orden, la registra y deja el último contenido válido exactamente como estaba.
  it('con cualquier combinación de fuentes que fallan, el contenido previo se conserva y cada falla se registra con su fuente', async () => {
    const REPARTO: Record<IdConector, string[]> = { senamhi: ['101.json', '400.json', 'alertas.json'], indeci: ['100.json'], midagri: ['200.json'] };
    const CLASES = ['ok', 'falla', 'sinMapeo', 'inconsistente', 'malformado'] as const;
    const tipoEsperado = { falla: 'falla_conector', sinMapeo: 'valor_sin_mapeo', inconsistente: 'nivel_inconsistente', malformado: 'falla_conector' } as const;
    const detalle = { tipo: 'valor_sin_mapeo' as const, fuente: 'SENAMHI', valorOficial: 'Azul', regla: 'El valor oficial "Azul" no está en la escala de SENAMHI' };
    const detalleInconsistente = { tipo: 'nivel_inconsistente' as const, fuente: 'SENAMHI', valorOficial: 'Naranja', regla: 'alertas[0] ("x"): el nivel es "Bajo" y la tabla indica "Alto"' };

    await fc.assert(
      fc.asyncProperty(fc.tuple(fc.constantFrom(...CLASES), fc.constantFrom(...CLASES), fc.constantFrom(...CLASES)), async (clases) => {
        const previo = contenidoPrevio();
        const copia = structuredClone(previo);
        const conectores = IDS_CONECTOR.map((id, i) => {
          switch (clases[i]) {
            case 'falla':
              return rechaza(id, new Error(`falla de ${id}`));
            case 'sinMapeo':
              return rechaza(id, new ErrorValorSinMapeo(detalle));
            case 'inconsistente':
              return rechaza(id, new ErrorValorSinMapeo(detalleInconsistente));
            case 'malformado':
              return conectorDe(id, () => Promise.resolve('no son registros' as unknown as RegistroCrudo[]));
            default:
              return entrega(id, archivosReales(...REPARTO[id]));
          }
        });
        const registradas: FallaConector[] = [];
        const r = await cargarContenido({ conectores, registrarFalla: (f) => registradas.push(f), ultimoValido: previo });

        const fallidas = IDS_CONECTOR.filter((_id, i) => clases[i] !== 'ok');
        expect(r.ok).toBe(fallidas.length === 0);
        expect(previo).toStrictEqual(copia);
        if (r.ok) {
          expect(r.valor).toStrictEqual(previo);
          expect(registradas).toEqual([]);
          return;
        }
        const error: ErrorDeCarga = r.error;
        expect(error.conservado).toBe(previo);
        expect(error.fallas.map((f) => f.fuente)).toEqual(fallidas);
        expect(registradas).toStrictEqual(error.fallas);
        error.fallas.forEach((f) => {
          const clase = clases[IDS_CONECTOR.indexOf(f.fuente)] as 'falla' | 'sinMapeo' | 'inconsistente' | 'malformado';
          expect(f.error.tipo).toBe(tipoEsperado[clase]);
        });
      }),
      { numRuns: 100 },
    );
  });
});
