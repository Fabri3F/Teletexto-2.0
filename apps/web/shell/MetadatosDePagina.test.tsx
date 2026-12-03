import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MetadatosDePagina } from './MetadatosDePagina.tsx';
import { aNodos, buscar, buscarUno, clasesDe, conClase, conEtiqueta, elementos, forma, problemasDelArbol, textoDe, type Nodo } from './vnodes.ts';

// Tarea 7.4, bloque 5: Metadatos_de_Página (Requisitos 9.1, 9.3 y 18.4). Los textos esperados se escriben aquí a mano, no se importan de textos.ts.
const NO_DISPONIBLE = 'No disponible';
const ETIQUETAS = ['Fuente oficial', 'Fecha de publicación', 'Fecha de última actualización'];

const dibujar = (metadatos: unknown): Nodo[] => aNodos(<MetadatosDePagina metadatos={metadatos} />);

/** Los tres pares (etiqueta, valor) del bloque, en orden de documento. */
function pares(arbol: readonly Nodo[]): Array<[string, string]> {
  const dt = buscar(arbol, conEtiqueta('dt')).map((n) => textoDe(n));
  const dd = buscar(arbol, conEtiqueta('dd')).map((n) => textoDe(n));
  return dt.map((etiqueta, i) => [etiqueta, dd[i] ?? '#falta']);
}

describe('MetadatosDePagina: estructura', () => {
  const metadatos = { fuente: 'SENAMHI', publicadoEn: '2026-11-15T14:00:00Z', actualizadoEn: '2026-11-16T13:00:00Z' };

  it('es una región con nombre accesible que contiene una lista de definiciones con la clase aprobada', () => {
    const arbol = dibujar(metadatos);
    expect(arbol).toHaveLength(1);
    const seccion = buscarUno(arbol, conEtiqueta('section'));
    expect(seccion.props['aria-label']).toBe('Metadatos de la página');
    expect(arbol[0]).toBe(seccion);
    const lista = buscarUno(arbol, conEtiqueta('dl'));
    expect(clasesDe(lista)).toEqual(['metadatos']);
    expect(seccion.hijos).toEqual([lista]);
    expect(seccion.props['role']).toBeUndefined();
    expect(lista.props['aria-label']).toBeUndefined();
  });

  it('muestra la fuente, la fecha de publicación y la de última actualización, en ese orden (Requisito 9.1)', () => {
    expect(pares(dibujar(metadatos))).toEqual([
      ['Fuente oficial', 'SENAMHI'],
      ['Fecha de publicación', '15/11/2026 09:00'],
      ['Fecha de última actualización', '16/11/2026 08:00'],
    ]);
  });

  it('las etiquetas son dt con metadatos__etiqueta y los valores son dd con metadatos__valor, alternados', () => {
    const lista = buscarUno(dibujar(metadatos), conEtiqueta('dl'));
    expect(lista.hijos.map((h) => (h.tipo === 'elemento' ? `${h.etiqueta}.${clasesDe(h).join(' ')}` : '#texto'))).toEqual([
      'dt.metadatos__etiqueta',
      'dd.metadatos__valor',
      'dt.metadatos__etiqueta',
      'dd.metadatos__valor',
      'dt.metadatos__etiqueta',
      'dd.metadatos__valor',
    ]);
    expect(buscar(dibujar(metadatos), conClase('metadatos__etiqueta'))).toHaveLength(3);
    expect(buscar(dibujar(metadatos), conClase('metadatos__valor'))).toHaveLength(3);
  });

  it('usa solo las clases metadatos, metadatos__etiqueta y metadatos__valor, y las etiquetas section, dl, dt y dd', () => {
    const arbol = dibujar(metadatos);
    expect([...new Set(elementos(arbol).flatMap(clasesDe))].sort()).toEqual(['metadatos', 'metadatos__etiqueta', 'metadatos__valor']);
    expect([...new Set(elementos(arbol).map((e) => e.etiqueta))].sort()).toEqual(['dd', 'dl', 'dt', 'section']);
    expect(problemasDelArbol(arbol)).toEqual([]);
  });

  it('cada par lleva una clave estable por campo', () => {
    // Los pares están dentro de fragmentos con clave: el árbol expandido los aplana, así que se comprueba en el VNode.
    const seccion = MetadatosDePagina({ metadatos });
    const lista = (seccion.props as { children: { props: { children: Array<{ key: unknown }> } } }).children;
    expect(lista.props.children.map((fragmento) => fragmento.key)).toEqual(['fuente', 'publicadoEn', 'actualizadoEn']);
  });
});

describe('MetadatosDePagina: un campo ausente o inválido muestra "No disponible" sin afectar a los demás (Requisito 9.3)', () => {
  const completo = { fuente: 'INDECI', publicadoEn: '2026-03-01T14:30:00Z', actualizadoEn: '2026-03-02T00:00:00Z' };
  const valores = ['INDECI', '01/03/2026 09:30', '01/03/2026 19:00'];

  it.each([
    ['fuente', 0],
    ['publicadoEn', 1],
    ['actualizadoEn', 2],
  ] as const)('sin %s', (campo, indice) => {
    const parcial: Record<string, unknown> = { ...completo };
    delete parcial[campo];
    const esperado = [...valores];
    esperado[indice] = NO_DISPONIBLE;
    expect(pares(dibujar(parcial)).map(([, v]) => v)).toEqual(esperado);
  });

  it.each([
    ['fuente vacía', { ...completo, fuente: '' }, 0],
    ['fuente en minúsculas', { ...completo, fuente: 'indeci' }, 0],
    ['fuente con espacios', { ...completo, fuente: ' INDECI ' }, 0],
    ['fuente desconocida', { ...completo, fuente: 'SUNAT' }, 0],
    ['fuente que no es texto', { ...completo, fuente: 7 }, 0],
    ['fecha de publicación vacía', { ...completo, publicadoEn: '' }, 1],
    ['fecha de publicación que no es fecha', { ...completo, publicadoEn: 'ayer' }, 1],
    ['fecha de publicación con desfase', { ...completo, publicadoEn: '2026-03-01T14:30:00-05:00' }, 1],
    ['fecha de actualización inexistente', { ...completo, actualizadoEn: '2026-02-30T10:00:00Z' }, 2],
    ['fecha de actualización numérica', { ...completo, actualizadoEn: 1_700_000_000_000 }, 2],
  ] as const)('%s', (_nombre, metadatos, indice) => {
    const esperado = [...valores];
    esperado[indice] = NO_DISPONIBLE;
    expect(pares(dibujar(metadatos)).map(([, v]) => v)).toEqual(esperado);
  });

  it.each([undefined, null, 'SENAMHI', 5, true, [], [completo], () => completo])('metadatos que no es un objeto de datos (%#): los tres campos son "No disponible"', (metadatos) => {
    expect(pares(dibujar(metadatos))).toEqual(ETIQUETAS.map((e) => [e, NO_DISPONIBLE]));
  });

  it('los tres campos de metadatos heredados (no propios) se tratan como ausentes', () => {
    const heredado = Object.create(completo) as unknown;
    expect(pares(dibujar(heredado)).map(([, v]) => v)).toEqual([NO_DISPONIBLE, NO_DISPONIBLE, NO_DISPONIBLE]);
  });
});

describe('MetadatosDePagina: propiedades', () => {
  const FUENTES = ['SENAMHI', 'INDECI', 'MIDAGRI', 'VARIAS'];
  const dos = (n: number): string => String(n).padStart(2, '0');
  // Oráculo independiente de format/dates.ts: la hora de Perú es la UTC menos 5 horas, calculada con `Date`.
  const aPeru = (iso: string): string => {
    const d = new Date(Date.parse(iso) - 5 * 3600 * 1000);
    return `${dos(d.getUTCDate())}/${dos(d.getUTCMonth() + 1)}/${String(d.getUTCFullYear()).padStart(4, '0')} ${dos(d.getUTCHours())}:${dos(d.getUTCMinutes())}`;
  };

  const arbIsoValido = fc.date({ min: new Date('2000-01-01T00:00:00Z'), max: new Date('2099-12-31T23:59:59Z'), noInvalidDate: true }).map((d) => d.toISOString());
  const arbInvalido = fc.oneof(fc.constant(undefined), fc.constant(null), fc.constant(''), fc.integer(), fc.string(), fc.constant('2026-13-01T00:00:00Z'), fc.constant('<b>x</b>'));

  const arbCampo = <T,>(valido: fc.Arbitrary<T>) => fc.oneof(valido.map((v) => ({ v, ok: true as const })), arbInvalido.map((v) => ({ v, ok: false as const })));

  it('para cualquier combinación de campos válidos e inválidos: tres pares en orden fijo, cada campo según su propia validez', () => {
    fc.assert(
      fc.property(arbCampo(fc.constantFrom(...FUENTES)), arbCampo(arbIsoValido), arbCampo(arbIsoValido), (f, p, a) => {
        // `fc.string()` podría producir por azar una fuente válida: el oráculo decide la validez con su propia lista.
        const fuenteOk = typeof f.v === 'string' && FUENTES.includes(f.v);
        const metadatos = { fuente: f.v, publicadoEn: p.v, actualizadoEn: a.v };
        const esperado = [
          fuenteOk ? (f.v as string) : NO_DISPONIBLE,
          p.ok ? aPeru(p.v as string) : NO_DISPONIBLE,
          a.ok ? aPeru(a.v as string) : NO_DISPONIBLE,
        ];
        const resultado = pares(dibujar(metadatos));
        expect(resultado.map(([e]) => e)).toEqual(ETIQUETAS);
        expect(resultado.map(([, v]) => v)).toEqual(esperado);
      }),
    );
  });

  it('la estructura es la misma sea cual sea el contenido: lo que llega de fuera solo cambia textos', () => {
    const referencia = forma(dibujar({ fuente: 'SENAMHI', publicadoEn: '2026-11-15T14:00:00Z', actualizadoEn: '2026-11-16T13:00:00Z' }));
    fc.assert(
      fc.property(fc.anything(), (metadatos) => {
        expect(forma(dibujar(metadatos))).toEqual(referencia);
        expect(problemasDelArbol(dibujar(metadatos))).toEqual([]);
      }),
    );
  });

  it('un texto hostil en los campos no llega al árbol como HTML: se descarta por inválido o queda como texto', () => {
    const hostiles = ['<script>alert(1)</script>', '"><img src=x onerror=alert(1)>', "';DROP TABLE x;--", '</dd><dd class="x">'];
    for (const hostil of hostiles) {
      const arbol = dibujar({ fuente: hostil, publicadoEn: hostil, actualizadoEn: hostil });
      expect(pares(arbol).map(([, v]) => v)).toEqual([NO_DISPONIBLE, NO_DISPONIBLE, NO_DISPONIBLE]);
      expect(textoDe(arbol)).not.toContain('<');
    }
  });
});
