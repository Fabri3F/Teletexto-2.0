import type { DatasetAlertas, Manifiesto, Page } from '@teletexto/modelo';
import { describe, expect, it } from 'vitest';
import { CONTENIDO_REAL, GEO_REAL, T0, T1, generarReal, sha256 } from './ayudas-de-prueba.ts';
import { generarSalida, PROPIEDAD_DE_LA_INGESTA, validarGeometria } from './generarSalida.ts';
import { UMBRALES_MVP, validarManifiesto } from './manifiesto.ts';
import { parseAlertas, parsePage } from './parser.ts';
import type { ContentSet } from './tipos.ts';

// Tarea 2.8. Requisitos 2.8, 4.13, 9.6, 9.7, 14.3, 14.4 y 17.2. La generación en memoria: nada se escribe y todo sale de un solo conjunto.

const clonar = <T>(valor: T): T => structuredClone(valor);
const pagina = (contenido: ContentSet, numero: number): Page => {
  const p = contenido.paginas.find((x) => x.numero === numero);
  if (p === undefined) throw new Error(`No existe la página ${numero}`);
  return p;
};
const generar = (contenido: ContentSet = CONTENIDO_REAL, geo: Uint8Array = GEO_REAL, ahora = T1) => generarSalida({ contenido, geo, ahora });
const texto = (salida: ReturnType<typeof generarReal>, ruta: string): string => {
  const a = salida.archivos.find((x) => x.ruta === ruta);
  if (a === undefined) throw new Error(`No se generó ${ruta}`);
  return a.bytes.toString('utf8');
};
const errorDe = (r: ReturnType<typeof generar>) => {
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error('se esperaba un error');
  return r.error;
};

describe('generarSalida con los datos y la geometría reales', () => {
  const salida = generarReal(T1);

  it('genera exactamente las páginas, el conjunto de alertas, la geometría y el manifiesto, ordenados', () => {
    expect(salida.archivos.map((a) => a.ruta)).toEqual(['d/alertas.json', 'geo/departamentos.json', 'manifest.json', 'p/100.json', 'p/101.json', 'p/200.json', 'p/400.json']);
    expect(salida.archivos.every((a) => Buffer.isBuffer(a.bytes) && a.bytes.length > 0)).toBe(true);
  });

  it('todo lo que genera pertenece a lo que la ingesta posee en dist/', () => {
    for (const a of salida.archivos) expect(PROPIEDAD_DE_LA_INGESTA as readonly string[]).toContain(a.ruta.split('/')[0]);
    expect(PROPIEDAD_DE_LA_INGESTA).toEqual(['p', 'd', 'geo', 'manifest.json']);
  });

  it('el manifiesto es válido y su hash y sus bytes son los de cada archivo serializado', () => {
    const m = JSON.parse(texto(salida, 'manifest.json')) as Manifiesto;
    expect(validarManifiesto(m).ok).toBe(true);
    expect(m).toEqual(salida.manifiesto);
    for (const entrada of [...m.paginas, ...m.recursos]) {
      const bytes = salida.archivos.find((a) => a.ruta === entrada.ruta.slice(1))?.bytes;
      expect(bytes, entrada.ruta).toBeDefined();
      expect(entrada.bytes).toBe(bytes?.length);
      expect(entrada.hash).toBe(sha256(bytes ?? ''));
    }
    expect(m.paginas.map((p) => p.numero)).toEqual([100, 101, 200, 400]);
    expect(m.paginas.map((p) => p.umbralHoras)).toEqual([24, 6, 24, 6]);
    expect(m.recursos.map((r) => r.id)).toEqual(['alertas', 'geo']);
  });

  it('generadoEn sale del reloj inyectado, en UTC y sin milisegundos', () => {
    expect(salida.manifiesto.generadoEn).toBe('2026-11-21T12:00:00Z');
    expect(generar(CONTENIDO_REAL, GEO_REAL, Date.UTC(2027, 0, 5, 3, 4, 5, 678)).ok).toBe(true);
    const otra = generarReal(Date.UTC(2027, 0, 5, 3, 4, 5, 678));
    expect(otra.manifiesto.generadoEn).toBe('2027-01-05T03:04:05Z');
  });

  it('la geometría sale byte a byte igual y entra en el manifiesto como recurso independiente', () => {
    const geo = salida.archivos.find((a) => a.ruta === 'geo/departamentos.json');
    expect(geo?.bytes.equals(Buffer.from(GEO_REAL))).toBe(true);
    expect(salida.manifiesto.recursos[1]).toEqual({ id: 'geo', ruta: '/geo/departamentos.json', hash: sha256(GEO_REAL), bytes: GEO_REAL.length });
  });

  it('ninguna página ni el conjunto de alertas contiene geometría', () => {
    const geometria = JSON.parse(GEO_REAL.toString('utf8')) as { departamentos: { d: string }[] };
    for (const a of salida.archivos.filter((x) => x.ruta.startsWith('p/') || x.ruta === 'd/alertas.json')) {
      const contenido = a.bytes.toString('utf8');
      for (const { d } of geometria.departamentos) expect(contenido.includes(d), a.ruta).toBe(false);
      expect(contenido, a.ruta).not.toContain('viewBox');
    }
  });

  it('cada archivo generado vuelve a pasar el Parser', () => {
    for (const n of [100, 101, 200, 400]) expect(parsePage(texto(salida, `p/${n}.json`), `${n}.json`).ok, `${n}`).toBe(true);
    expect(parseAlertas(texto(salida, 'd/alertas.json'), 'alertas.json').ok).toBe(true);
  });

  it('es determinista: el mismo contenido y el mismo reloj dan los mismos bytes', () => {
    const otra = generarReal(T1);
    expect(otra.archivos.map((a) => [a.ruta, a.bytes.toString('hex')])).toEqual(salida.archivos.map((a) => [a.ruta, a.bytes.toString('hex')]));
  });

  it('con otro reloj solo cambia el manifiesto', () => {
    const anterior = generarReal(T0);
    const distintos = salida.archivos.filter((a, i) => !a.bytes.equals(anterior.archivos[i]?.bytes ?? Buffer.alloc(0))).map((a) => a.ruta);
    expect(distintos).toEqual(['manifest.json']);
  });

  it('no modifica el contenido que recibe (está congelado) ni la geometría', () => {
    const congelar = <T>(v: T): T => {
      if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
        Object.freeze(v);
        for (const hijo of Object.values(v)) congelar(hijo);
      }
      return v;
    };
    const contenido = congelar(clonar(CONTENIDO_REAL));
    const geo = new Uint8Array(GEO_REAL);
    const copia = new Uint8Array(geo);
    expect(generar(contenido, geo).ok).toBe(true);
    expect(geo).toEqual(copia);
    expect(contenido).toEqual(CONTENIDO_REAL);
  });
});

describe('las Páginas 101 y 400 salen del mismo conjunto de alertas (Requisitos 2.8 y 4.13)', () => {
  const metadatosDe = (salida: ReturnType<typeof generarReal>, n: number) => (JSON.parse(texto(salida, `p/${n}.json`)) as Page).metadatos;

  it('sus metadatos son idénticos entre sí y a los del conjunto', () => {
    const salida = generarReal(T1);
    const conjunto = (JSON.parse(texto(salida, 'd/alertas.json')) as DatasetAlertas).metadatos;
    expect(metadatosDe(salida, 101)).toEqual(conjunto);
    expect(metadatosDe(salida, 400)).toEqual(conjunto);
    expect(metadatosDe(salida, 101)).toEqual(metadatosDe(salida, 400));
  });

  it('se sobrescriben aunque el archivo de cada página traiga otros metadatos', () => {
    const contenido = clonar(CONTENIDO_REAL);
    pagina(contenido, 101).metadatos = { fuente: 'SENAMHI', publicadoEn: '2020-01-01T00:00:00Z', actualizadoEn: '2020-01-02T00:00:00Z' };
    pagina(contenido, 400).metadatos = { fuente: 'INDECI', publicadoEn: '2021-05-05T05:05:05Z', actualizadoEn: '2021-05-06T06:06:06Z' };
    const r = generar(contenido);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const conjunto = contenido.alertas?.metadatos;
    expect(metadatosDe(r.valor, 101)).toEqual(conjunto);
    expect(metadatosDe(r.valor, 400)).toEqual(conjunto);
  });

  it('al cambiar los metadatos del conjunto cambian igual en las dos páginas y en el archivo de alertas', () => {
    const contenido = clonar(CONTENIDO_REAL);
    const nuevo = { fuente: 'INDECI' as const, publicadoEn: '2026-12-01T01:02:03Z', actualizadoEn: '2026-12-02T04:05:06Z' };
    if (contenido.alertas !== undefined) contenido.alertas.metadatos = nuevo;
    const r = generar(contenido);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(metadatosDe(r.valor, 101)).toEqual(nuevo);
    expect(metadatosDe(r.valor, 400)).toEqual(nuevo);
    expect((JSON.parse(texto(r.valor, 'd/alertas.json')) as DatasetAlertas).metadatos).toEqual(nuevo);
  });

  it('el conjunto se lee una sola vez para las páginas: un conjunto que cambia en cada lectura da el mismo resultado a las dos', () => {
    const contenido = clonar(CONTENIDO_REAL);
    const original = contenido.alertas as DatasetAlertas;
    let lecturas = 0;
    // Cada lectura de `metadatos` devuelve un valor distinto. Si 101 y 400 consultaran por separado, sus metadatos diferirían.
    const inestable = new Proxy(original, {
      get(objetivo, propiedad, receptor) {
        if (propiedad === 'metadatos') {
          lecturas += 1;
          return { ...objetivo.metadatos, actualizadoEn: `2026-11-16T13:00:${String(lecturas % 60).padStart(2, '0')}Z` };
        }
        return Reflect.get(objetivo, propiedad, receptor) as unknown;
      },
    });
    contenido.alertas = inestable;
    const r = generar(contenido);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(metadatosDe(r.valor, 101)).toEqual(metadatosDe(r.valor, 400));
    expect(lecturas).toBeGreaterThan(0);
  });

  it('las páginas se reconocen por `datos: "alertas"`, no por su número (Requisito 17.2)', () => {
    const contenido = clonar(CONTENIDO_REAL);
    contenido.paginas.push({ ...clonar(pagina(contenido, 101)), numero: 777, titulo: 'Otra vista de alertas', metadatos: { fuente: 'SENAMHI', publicadoEn: '2020-01-01T00:00:00Z', actualizadoEn: '2020-01-01T00:00:00Z' } });
    contenido.paginas.sort((a, b) => a.numero - b.numero);
    const r = generar(contenido);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(metadatosDe(r.valor, 777)).toEqual(contenido.alertas?.metadatos);
    expect(r.valor.manifiesto.paginas.map((p) => p.numero)).toEqual([100, 101, 200, 400, 777]);
    expect(r.valor.manifiesto.paginas.find((p) => p.numero === 777)?.umbralHoras).toBe(6);
  });

  it('las páginas con registros (100 y 200) no se tocan', () => {
    const salida = generarReal(T1);
    for (const n of [100, 200]) expect(JSON.parse(texto(salida, `p/${n}.json`))).toEqual(JSON.parse(JSON.stringify(pagina(CONTENIDO_REAL, n))));
  });

  it('una página de alertas con `registros` se rechaza: serían una copia', () => {
    const contenido = clonar(CONTENIDO_REAL);
    pagina(contenido, 400).registros = [{ id: 'x', esDatoDePrueba: true, numero: 101, nombre: 'copia' }];
    expect(errorDe(generar(contenido)).mensajes.join(' ')).toContain('no puede traer «registros»');
  });
});

describe('esDatoDePrueba nunca se convierte en dato oficial (Requisito 10)', () => {
  const marcar = (pagina101: boolean, pagina400: boolean, conjunto: boolean, alerta: boolean): boolean[] => {
    const contenido = clonar(CONTENIDO_REAL);
    pagina(contenido, 101).esDatoDePrueba = pagina101;
    pagina(contenido, 400).esDatoDePrueba = pagina400;
    if (contenido.alertas !== undefined) {
      contenido.alertas.esDatoDePrueba = conjunto;
      for (const a of contenido.alertas.alertas) a.esDatoDePrueba = alerta;
    }
    const r = generar(contenido);
    if (!r.ok) throw new Error(r.error.mensajes.join('; '));
    return [101, 400].map((n) => (JSON.parse(texto(r.valor, `p/${n}.json`)) as Page).esDatoDePrueba);
  };

  it.each([true, false])('con todo en %s, el resultado es el mismo', (valor) => {
    expect(marcar(valor, valor, valor, valor)).toEqual([valor, valor]);
  });

  it.each([
    [false, false, true, false],
    [false, false, false, true],
    [true, false, false, false],
    [false, true, false, false],
  ] as const)('con la página 101=%s, la 400=%s, el conjunto=%s y alguna alerta=%s, nunca baja a oficial', (a, b, c, d) => {
    const [p101, p400] = marcar(a, b, c, d);
    expect(p101).toBe(a || c || d);
    expect(p400).toBe(b || c || d);
  });

  it('las páginas de 100 y 200 conservan su propio valor', () => {
    const contenido = clonar(CONTENIDO_REAL);
    pagina(contenido, 100).esDatoDePrueba = false;
    const r = generar(contenido);
    expect(r.ok && (JSON.parse(texto(r.valor, 'p/100.json')) as Page).esDatoDePrueba).toBe(false);
  });
});

describe('contenido incompleto o incoherente', () => {
  it.each([100, 101, 200, 400])('falla si falta la página %d, que es obligatoria', (numero) => {
    const contenido = clonar(CONTENIDO_REAL);
    contenido.paginas = contenido.paginas.filter((p) => p.numero !== numero);
    const e = errorDe(generar(contenido));
    expect(e.tipo).toBe('contenido');
    expect(e.mensajes.join(' ')).toContain(`Falta la página ${numero}`);
  });

  it('falla si falta el conjunto de alertas', () => {
    const contenido = clonar(CONTENIDO_REAL);
    delete contenido.alertas;
    const e = errorDe(generar(contenido));
    expect(e.tipo).toBe('contenido');
    expect(e.mensajes.join(' ')).toContain('Falta el conjunto de alertas');
  });

  it('informa todos los problemas a la vez', () => {
    const contenido = clonar(CONTENIDO_REAL);
    contenido.paginas = contenido.paginas.filter((p) => p.numero !== 100 && p.numero !== 200);
    delete contenido.alertas;
    expect(errorDe(generar(contenido)).mensajes.length).toBeGreaterThanOrEqual(3);
  });

  it.each([100, 101, 200, 400])('rechaza un umbralHoras distinto del que fija el MVP en la página %d', (numero) => {
    const contenido = clonar(CONTENIDO_REAL);
    pagina(contenido, numero).umbralHoras = (UMBRALES_MVP[numero] ?? 1) + 1;
    expect(errorDe(generar(contenido)).mensajes.join(' ')).toContain(`la página ${numero} declara umbralHoras`);
  });

  it('un reloj que no da una fecha válida falla', () => {
    expect(errorDe(generar(CONTENIDO_REAL, GEO_REAL, Number.NaN)).mensajes.join(' ')).toContain('reloj');
  });

  it('una geometría dentro de una página se detecta', () => {
    const contenido = clonar(CONTENIDO_REAL);
    pagina(contenido, 100).titulo = 'Portada';
    const geo = Buffer.from(JSON.stringify({ ...(JSON.parse(GEO_REAL.toString('utf8')) as object), departamentos: (JSON.parse(GEO_REAL.toString('utf8')) as { departamentos: Record<string, unknown>[] }).departamentos.map((d, i) => (i === 0 ? { ...d, d: 'Portada' } : d)) }));
    const e = errorDe(generar(contenido, geo));
    expect(e.tipo).toBe('contenido');
    expect(e.mensajes.join(' ')).toContain('contiene geometría del mapa');
  });
});

describe('validarGeometria', () => {
  const real = JSON.parse(GEO_REAL.toString('utf8')) as { departamentos: Record<string, unknown>[]; [k: string]: unknown };
  const con = (cambio: (g: typeof real) => void): Buffer => {
    const copia = clonar(real);
    cambio(copia);
    return Buffer.from(JSON.stringify(copia));
  };

  it('acepta la geometría real: 25 departamentos y 25 rutas', () => {
    const r = validarGeometria(GEO_REAL);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.valor.rutas).toHaveLength(25);
  });

  it.each([
    ['vacía', Buffer.alloc(0)],
    ['no JSON', Buffer.from('{ roto')],
    ['una lista', Buffer.from('[]')],
    ['sin departamentos', con((g) => delete (g as Record<string, unknown>)['departamentos'])],
    ['con 24 departamentos', con((g) => g.departamentos.pop())],
    ['con 26 departamentos', con((g) => g.departamentos.push({ ...(g.departamentos[0] as object) }))],
    ['con un código repetido', con((g) => ((g.departamentos[1] as Record<string, unknown>)['codigo'] = (g.departamentos[0] as Record<string, unknown>)['codigo']))],
    ['con un código inválido', con((g) => ((g.departamentos[0] as Record<string, unknown>)['codigo'] = '99'))],
    ['sin ruta d', con((g) => delete (g.departamentos[0] as Record<string, unknown>)['d'])],
    ['con centroide inválido', con((g) => ((g.departamentos[0] as Record<string, unknown>)['centroide'] = [1]))],
    ['sin viewBox', con((g) => delete g['viewBox'])],
    ['con viewBox de 3 números', con((g) => (g['viewBox'] = [0, 0, 1]))],
    ['sin licencia', con((g) => delete g['licencia'])],
  ])('rechaza una geometría %s', (_nombre, bytes) => {
    expect(validarGeometria(bytes).ok).toBe(false);
  });

  it('en la generación, una geometría inválida es un problema del entorno (tipo geometria)', () => {
    expect(errorDe(generar(CONTENIDO_REAL, Buffer.from('{ roto'))).tipo).toBe('geometria');
  });
});
