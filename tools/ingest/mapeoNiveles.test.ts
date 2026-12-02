import { readFileSync } from 'node:fs';
import { NIVELES_RIESGO, type AlertaRiesgo, type DatasetAlertas } from '@teletexto/modelo';
import { describe, expect, it } from 'vitest';
import { cargarTablaMapeo, normalizarNivel, parsearTablaMapeo, RUTA_TABLA_MAPEO, verificarNivelesDeAlertas, type TablaMapeo } from './mapeoNiveles.ts';

// Tarea 2.6: capa de mapeo de niveles (Requisitos 4.15, 13.6 y 13.8). Pruebas de ejemplos. La propiedad 31 está en
// mapeoNivelesPropiedad.test.ts.
//
// Las equivalencias esperadas con la tabla real salen de design.md (verde = Bajo, amarillo = Moderado, naranja = Alto, rojo = Muy alto).
// Son un supuesto por confirmar con las escalas de SENAMHI e INDECI: si el equipo confirma otra tabla, se actualizan aquí.

const TEXTO_TABLA_REAL = readFileSync(RUTA_TABLA_MAPEO, 'utf8');

const tablaReal = (): TablaMapeo => {
  const r = cargarTablaMapeo();
  if (!r.ok) throw new Error(`La tabla real no cargó: ${r.error.join('; ')}`);
  return r.valor;
};

/** Tabla mínima de prueba con valores que NO existen en la tabla real, para no depender de ella. */
const TABLA_DE_PRUEBA = {
  version: 'prueba',
  confirmadoPorEquipo: false,
  escalas: {
    SENAMHI: [
      { oficial: 'Celeste', nivel: 'Bajo', esMaximo: false },
      { oficial: 'Ocre', nivel: 'Bajo', esMaximo: false },
      { oficial: 'Carmesí', nivel: 'Muy alto', esMaximo: true },
    ],
    INDECI: [
      { oficial: 'Nivel 1', nivel: 'Moderado', esMaximo: false },
      { oficial: 'Nivel 2', nivel: 'Alto', esMaximo: true },
    ],
  },
};
const tablaDePrueba = (): TablaMapeo => {
  const r = parsearTablaMapeo(JSON.stringify(TABLA_DE_PRUEBA));
  if (!r.ok) throw new Error(r.error.join('; '));
  return r.valor;
};

/** Texto de la tabla de prueba tras aplicar un cambio. */
const conCambio = (cambio: (tabla: Record<string, unknown>) => void): string => {
  const copia = JSON.parse(JSON.stringify(TABLA_DE_PRUEBA)) as Record<string, unknown>;
  cambio(copia);
  return JSON.stringify(copia);
};

describe('normalizarNivel con la tabla real de data/mapeo-niveles.json', () => {
  const ESPERADO = [
    ['Verde', 'Bajo', false],
    ['Amarillo', 'Moderado', false],
    ['Naranja', 'Alto', false],
    ['Rojo', 'Muy alto', true],
  ] as const;

  it.each(['SENAMHI', 'INDECI'] as const)('convierte la escala de %s: nivel, texto oficial y esMaximo', (fuente) => {
    for (const [oficial, nivel, esMaximo] of ESPERADO) {
      expect(normalizarNivel(tablaReal(), fuente, oficial), `${fuente} ${oficial}`).toStrictEqual({
        ok: true,
        valor: { nivel, nivelOficial: { texto: oficial, esMaximo } },
      });
    }
  });

  it('solo el nivel máximo de la escala tiene esMaximo verdadero', () => {
    for (const fuente of ['SENAMHI', 'INDECI'] as const) {
      const maximos = ESPERADO.filter(([oficial]) => {
        const r = normalizarNivel(tablaReal(), fuente, oficial);
        return r.ok && r.valor.nivelOficial.esMaximo;
      }).map(([oficial]) => oficial);
      expect(maximos).toEqual(['Rojo']);
    }
  });

  it('cada alerta de prueba coincide con lo que normalizarNivel devuelve para su fuente y su texto oficial', () => {
    const dataset = JSON.parse(readFileSync(new URL('../../data/prueba/alertas.json', import.meta.url), 'utf8')) as DatasetAlertas;
    expect(dataset.alertas.length).toBeGreaterThan(0);
    for (const alerta of dataset.alertas) {
      const r = normalizarNivel(tablaReal(), alerta.fuente, alerta.nivelOficial.texto);
      expect(r, alerta.id).toStrictEqual({ ok: true, valor: { nivel: alerta.nivel, nivelOficial: alerta.nivelOficial } });
    }
  });

  it('leer la tabla y normalizar no modifican el archivo', () => {
    const antes = readFileSync(RUTA_TABLA_MAPEO);
    normalizarNivel(tablaReal(), 'SENAMHI', 'Rojo');
    normalizarNivel(tablaReal(), 'INDECI', 'Azul');
    expect(readFileSync(RUTA_TABLA_MAPEO).equals(antes)).toBe(true);
  });

  it('la tabla real sigue marcada como supuesto por confirmar, y el cargador no cambia ese dato', () => {
    const crudo = JSON.parse(TEXTO_TABLA_REAL) as { confirmadoPorEquipo: boolean };
    expect(tablaReal().confirmadoPorEquipo).toBe(crudo.confirmadoPorEquipo);
  });
});

describe('normalizarNivel: valores que no están en la tabla', () => {
  it.each([
    ['otro color', 'Azul'],
    ['minúsculas', 'verde'],
    ['mayúsculas', 'VERDE'],
    ['espacio al inicio', ' Verde'],
    ['espacio al final', 'Verde '],
    ['tilde distinta', 'Rójo'],
    ['vacío', ''],
    ['un nivel normalizado, no un valor oficial', 'Bajo'],
    ['nombre de una propiedad de objetos', 'constructor'],
    ['__proto__', '__proto__'],
  ])('rechaza %s (%j) en las dos fuentes y no devuelve ningún nivel', (_descripcion, valor) => {
    for (const fuente of ['SENAMHI', 'INDECI'] as const) {
      const r = normalizarNivel(tablaReal(), fuente, valor);
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.error).toMatchObject({ tipo: 'valor_sin_mapeo', fuente, valorOficial: valor });
      expect(r.error.regla.length).toBeGreaterThan(0);
      expect(Object.keys(r)).toEqual(['ok', 'error']);
    }
  });

  it.each([[null], [undefined], [0], [1], [true], [{}], [['Verde']], [{ texto: 'Verde' }]])('rechaza el valor que no es un texto: %j', (valor) => {
    const r = normalizarNivel(tablaReal(), 'SENAMHI', valor);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.tipo).toBe('valor_sin_mapeo');
  });

  it('un valor que existe solo en la escala de la otra fuente no sirve: cada fuente usa únicamente la suya', () => {
    const tabla = tablaDePrueba();
    expect(normalizarNivel(tabla, 'SENAMHI', 'Celeste').ok).toBe(true);
    expect(normalizarNivel(tabla, 'INDECI', 'Celeste').ok).toBe(false);
    expect(normalizarNivel(tabla, 'INDECI', 'Nivel 1').ok).toBe(true);
    expect(normalizarNivel(tabla, 'SENAMHI', 'Nivel 1').ok).toBe(false);
  });

  it('las fuentes sin escala de riesgo (MIDAGRI, otra, minúsculas) se rechazan sin consultar ninguna escala', () => {
    for (const fuente of ['MIDAGRI', 'senamhi', 'constructor', '__proto__', 'toString', ''] as const) {
      const r = normalizarNivel(tablaReal(), fuente as never, 'Rojo');
      expect(r.ok, fuente).toBe(false);
      if (!r.ok) expect(r.error).toMatchObject({ tipo: 'fuente_no_admitida', fuente, valorOficial: 'Rojo' });
    }
  });

  it('nunca devuelve un nivel por defecto: la respuesta a un valor desconocido no trae nivel ni valor', () => {
    const r = normalizarNivel(tablaDePrueba(), 'SENAMHI', 'Desconocido');
    expect(r).toEqual({ ok: false, error: expect.anything() });
    expect(JSON.stringify(r)).not.toMatch(new RegExp(NIVELES_RIESGO.join('|')));
  });
});

describe('normalizarNivel: valores de la tabla', () => {
  it('varios valores oficiales pueden compartir un nivel normalizado, y cada uno conserva su texto y su esMaximo', () => {
    const tabla = tablaDePrueba();
    expect(normalizarNivel(tabla, 'SENAMHI', 'Celeste')).toStrictEqual({ ok: true, valor: { nivel: 'Bajo', nivelOficial: { texto: 'Celeste', esMaximo: false } } });
    expect(normalizarNivel(tabla, 'SENAMHI', 'Ocre')).toStrictEqual({ ok: true, valor: { nivel: 'Bajo', nivelOficial: { texto: 'Ocre', esMaximo: false } } });
    expect(normalizarNivel(tabla, 'SENAMHI', 'Carmesí')).toStrictEqual({ ok: true, valor: { nivel: 'Muy alto', nivelOficial: { texto: 'Carmesí', esMaximo: true } } });
    expect(normalizarNivel(tabla, 'INDECI', 'Nivel 2')).toStrictEqual({ ok: true, valor: { nivel: 'Alto', nivelOficial: { texto: 'Nivel 2', esMaximo: true } } });
  });

  it('el resultado no comparte objetos con la tabla: cambiarlo no altera la tabla ni los resultados siguientes', () => {
    const tabla = tablaDePrueba();
    const primero = normalizarNivel(tabla, 'SENAMHI', 'Celeste');
    if (!primero.ok) throw new Error('debe estar en la tabla');
    primero.valor.nivel = 'Muy alto';
    primero.valor.nivelOficial.texto = 'otro';
    primero.valor.nivelOficial.esMaximo = true;
    expect(normalizarNivel(tabla, 'SENAMHI', 'Celeste')).toStrictEqual({ ok: true, valor: { nivel: 'Bajo', nivelOficial: { texto: 'Celeste', esMaximo: false } } });
  });
});

describe('parsearTablaMapeo', () => {
  it('acepta la tabla de prueba y la devuelve congelada, sin la nota', () => {
    const tabla = tablaDePrueba();
    expect(tabla.version).toBe('prueba');
    expect(Object.isFrozen(tabla)).toBe(true);
    expect(Object.isFrozen(tabla.escalas)).toBe(true);
    expect(Object.isFrozen(tabla.escalas.SENAMHI)).toBe(true);
    expect(Object.isFrozen(tabla.escalas.SENAMHI[0])).toBe(true);
    expect(Object.keys(tabla.escalas)).toEqual(['SENAMHI', 'INDECI']);
  });

  it.each([
    ['JSON roto', () => '{', 'JSON'],
    ['raíz que no es un objeto', () => '[]', 'objeto'],
    ['sin versión', () => conCambio((t) => delete t['version']), 'version'],
    ['versión que no es un texto', () => conCambio((t) => (t['version'] = 1)), 'version'],
    ['confirmadoPorEquipo que no es booleano', () => conCambio((t) => (t['confirmadoPorEquipo'] = 'no')), 'confirmadoPorEquipo'],
    ['un nivel por defecto en la raíz', () => conCambio((t) => (t['porDefecto'] = 'Bajo')), 'porDefecto'],
    ['otra propiedad en la raíz', () => conCambio((t) => (t['default'] = 'Bajo')), 'default'],
    ['sin escalas', () => conCambio((t) => delete t['escalas']), 'escalas'],
    ['sin la escala de INDECI', () => conCambio((t) => delete (t['escalas'] as Record<string, unknown>)['INDECI']), 'escalas.INDECI'],
    ['MIDAGRI como fuente de alertas', () => conCambio((t) => ((t['escalas'] as Record<string, unknown>)['MIDAGRI'] = [{ oficial: 'x', nivel: 'Bajo', esMaximo: true }])), 'escalas.MIDAGRI'],
    ['una escala vacía', () => conCambio((t) => ((t['escalas'] as Record<string, unknown>)['INDECI'] = [])), 'escalas.INDECI'],
    ['una escala que no es una lista', () => conCambio((t) => ((t['escalas'] as Record<string, unknown>)['INDECI'] = {})), 'escalas.INDECI'],
    ['una entrada que no es un objeto', () => conCambio((t) => ((t['escalas'] as { INDECI: unknown[] }).INDECI[0] = 'Nivel 1')), 'escalas.INDECI[0]'],
    ['un nivel que no es uno de los cuatro', () => conCambio((t) => ((t['escalas'] as { INDECI: { nivel: string }[] }).INDECI[0]!.nivel = 'Medio')), 'escalas.INDECI[0].nivel'],
    ['una entrada sin nivel', () => conCambio((t) => delete (t['escalas'] as { INDECI: Record<string, unknown>[] }).INDECI[0]!['nivel']), 'escalas.INDECI[0].nivel'],
    ['un valor oficial vacío', () => conCambio((t) => ((t['escalas'] as { INDECI: { oficial: string }[] }).INDECI[0]!.oficial = '')), 'escalas.INDECI[0].oficial'],
    ['un valor oficial repetido', () => conCambio((t) => ((t['escalas'] as { INDECI: { oficial: string }[] }).INDECI[1]!.oficial = 'Nivel 1')), 'escalas.INDECI[1].oficial'],
    ['un esMaximo que no es booleano', () => conCambio((t) => ((t['escalas'] as { INDECI: { esMaximo: unknown }[] }).INDECI[1]!.esMaximo = 'sí')), 'escalas.INDECI[1].esMaximo'],
    ['una propiedad desconocida en una entrada', () => conCambio((t) => ((t['escalas'] as { INDECI: Record<string, unknown>[] }).INDECI[0]!['porDefecto'] = true)), 'escalas.INDECI[0].porDefecto'],
    ['una escala que baja de severidad', () => conCambio((t) => ((t['escalas'] as { SENAMHI: { nivel: string }[] }).SENAMHI[0]!.nivel = 'Alto')), 'escalas.SENAMHI'],
  ])('rechaza %s', (_descripcion, texto, rutaEsperada) => {
    const r = parsearTablaMapeo(texto());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.some((problema) => problema.includes(rutaEsperada)), r.error.join(' | ')).toBe(true);
  });

  it('informa todos los problemas a la vez, no solo el primero', () => {
    const r = parsearTablaMapeo(
      conCambio((t) => {
        t['version'] = 5;
        t['porDefecto'] = 'Bajo';
        (t['escalas'] as { INDECI: { nivel: string }[] }).INDECI[0]!.nivel = 'Medio';
      }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.length).toBe(3);
  });
});

describe('cargarTablaMapeo', () => {
  it('lee la tabla del proyecto: dos fuentes, cuatro valores cada una, sin nivel por defecto', () => {
    const tabla = tablaReal();
    expect(Object.keys(tabla.escalas)).toEqual(['SENAMHI', 'INDECI']);
    expect(tabla.escalas.SENAMHI.map((e) => e.oficial)).toEqual(['Verde', 'Amarillo', 'Naranja', 'Rojo']);
    expect(tabla.escalas.INDECI.map((e) => e.oficial)).toEqual(['Verde', 'Amarillo', 'Naranja', 'Rojo']);
    expect(tabla).not.toHaveProperty('porDefecto');
  });

  it('si el archivo no existe, devuelve un error en lugar de lanzar una excepción', () => {
    const r = cargarTablaMapeo(new URL('./no-existe/mapeo-niveles.json', import.meta.url));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error[0]).toMatch(/No se pudo leer la tabla de mapeo de niveles/);
  });
});

describe('verificarNivelesDeAlertas', () => {
  const alertasReales = (): AlertaRiesgo[] =>
    (JSON.parse(readFileSync(new URL('../../data/prueba/alertas.json', import.meta.url), 'utf8')) as DatasetAlertas).alertas;

  /** Las alertas de prueba, con un cambio en la primera (SENAMHI, "Naranja", Alto, esMaximo falso). */
  const conCambioEnLaPrimera = (cambio: (alerta: AlertaRiesgo) => void): AlertaRiesgo[] => {
    const alertas = alertasReales();
    cambio(alertas[0] as AlertaRiesgo);
    return alertas;
  };

  /** Alerta mínima para la tabla de prueba: solo los campos que lee la verificación. */
  const alerta = (id: string, fuente: 'SENAMHI' | 'INDECI', texto: string, nivel: AlertaRiesgo['nivel'], esMaximo: boolean): AlertaRiesgo =>
    ({ id, fuente, nivel, nivelOficial: { texto, esMaximo } }) as AlertaRiesgo;

  it('acepta las alertas de prueba con la tabla real y una lista vacía, sin devolver ningún dato', () => {
    const alertas = alertasReales();
    expect(alertas.length).toBeGreaterThan(0);
    expect(verificarNivelesDeAlertas(tablaReal(), alertas)).toStrictEqual({ ok: true, valor: undefined });
    expect(verificarNivelesDeAlertas(tablaReal(), [])).toStrictEqual({ ok: true, valor: undefined });
  });

  it.each([
    ['un texto oficial que no está en la tabla', (a: AlertaRiesgo) => (a.nivelOficial.texto = 'Azul'), 'valor_sin_mapeo', 'Azul'],
    [
      '"Verde" con nivel Muy alto',
      (a: AlertaRiesgo) => {
        a.nivelOficial = { texto: 'Verde', esMaximo: false };
        a.nivel = 'Muy alto';
      },
      'nivel_inconsistente',
      'Verde',
    ],
    ['esMaximo invertido', (a: AlertaRiesgo) => (a.nivelOficial.esMaximo = !a.nivelOficial.esMaximo), 'nivel_inconsistente', 'Naranja'],
    ['un nivel distinto del de la tabla', (a: AlertaRiesgo) => (a.nivel = 'Bajo'), 'nivel_inconsistente', 'Naranja'],
  ])('rechaza %s, con el tipo de error, la posición y el id de la alerta', (_descripcion, cambio, tipo, texto) => {
    const alertas = conCambioEnLaPrimera(cambio);
    const r = verificarNivelesDeAlertas(tablaReal(), alertas);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatchObject({ tipo, fuente: 'SENAMHI', valorOficial: texto });
    expect(r.error.regla).toContain('alertas[0]');
    expect(r.error.regla).toContain(JSON.stringify(alertas[0]?.id));
    expect(Object.keys(r)).toEqual(['ok', 'error']);
  });

  it('un nivel y un esMaximo que no coinciden se informan en un solo error', () => {
    const r = verificarNivelesDeAlertas(
      tablaReal(),
      conCambioEnLaPrimera((a) => {
        a.nivel = 'Bajo';
        a.nivelOficial.esMaximo = true;
      }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.tipo).toBe('nivel_inconsistente');
      expect(r.error.regla).toContain('el nivel es "Bajo"');
      expect(r.error.regla).toContain('esMaximo es true');
    }
  });

  it('cada fuente se verifica con su propia escala: un valor de la otra fuente no sirve', () => {
    const tabla = tablaDePrueba();
    expect(verificarNivelesDeAlertas(tabla, [alerta('a', 'SENAMHI', 'Celeste', 'Bajo', false), alerta('b', 'INDECI', 'Nivel 2', 'Alto', true)]).ok).toBe(true);

    const deSenamhi = verificarNivelesDeAlertas(tabla, [alerta('a', 'SENAMHI', 'Nivel 1', 'Moderado', false)]);
    expect(deSenamhi.ok).toBe(false);
    if (!deSenamhi.ok) expect(deSenamhi.error).toMatchObject({ tipo: 'valor_sin_mapeo', fuente: 'SENAMHI', valorOficial: 'Nivel 1' });

    const deIndeci = verificarNivelesDeAlertas(tabla, [alerta('b', 'INDECI', 'Celeste', 'Bajo', false)]);
    expect(deIndeci.ok).toBe(false);
    if (!deIndeci.ok) expect(deIndeci.error).toMatchObject({ tipo: 'valor_sin_mapeo', fuente: 'INDECI', valorOficial: 'Celeste' });
  });

  it('informa la primera alerta con problema, por orden, aunque haya otras después', () => {
    const tabla = tablaDePrueba();
    const r = verificarNivelesDeAlertas(tabla, [
      alerta('uno', 'SENAMHI', 'Celeste', 'Bajo', false),
      alerta('dos', 'SENAMHI', 'Ocre', 'Alto', false),
      alerta('tres', 'INDECI', 'Desconocido', 'Bajo', false),
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.tipo).toBe('nivel_inconsistente');
      expect(r.error.regla).toContain('alertas[1] ("dos")');
    }
  });

  it('una fuente sin escala de riesgo se rechaza como fuente no admitida, con la posición de la alerta', () => {
    const r = verificarNivelesDeAlertas(tablaReal(), [{ ...alertasReales()[0], fuente: 'MIDAGRI' } as unknown as AlertaRiesgo]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.tipo).toBe('fuente_no_admitida');
      expect(r.error.regla).toContain('alertas[0]');
    }
  });

  it('no modifica las alertas ni la tabla, y no asigna ningún nivel', () => {
    const congelar = <T>(valor: T): T => {
      if (typeof valor === 'object' && valor !== null && !Object.isFrozen(valor)) {
        Object.freeze(valor);
        for (const hijo of Object.values(valor)) congelar(hijo);
      }
      return valor;
    };
    const buenas = congelar(alertasReales());
    const malas = congelar(conCambioEnLaPrimera((a) => (a.nivel = 'Bajo')));
    const antes = JSON.stringify(malas);
    expect(verificarNivelesDeAlertas(tablaReal(), buenas).ok).toBe(true);
    expect(verificarNivelesDeAlertas(tablaReal(), malas).ok).toBe(false);
    expect(JSON.stringify(malas)).toBe(antes);
  });
});
