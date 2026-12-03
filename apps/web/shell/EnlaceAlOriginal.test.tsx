import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { enlaceOriginal } from '../enlaceOriginal.ts';
import { EnlaceAlOriginal } from './EnlaceAlOriginal.tsx';
import { aNodos, buscar, buscarUno, clasesDe, conClase, conEtiqueta, elementos, forma, problemasDelArbol, textoDe, type Nodo } from './vnodes.ts';

// Tarea 7.4, bloque 5: enlace al documento original (Requisitos 9.4 y 9.5). Los textos esperados se escriben aquí a mano.
const NO_DISPONIBLE = 'No disponible';

const dibujar = (aviso: unknown): Nodo[] => aNodos(<EnlaceAlOriginal aviso={aviso} />);
const hayEnlaces = (arbol: readonly Nodo[]): boolean => buscar(arbol, conEtiqueta('a')).length > 0;
/** Todos los atributos de todos los elementos, para comprobar que ningún `href` ni `target` aparece cuando no hay enlace. */
const atributos = (arbol: readonly Nodo[]): string[] => elementos(arbol).flatMap((e) => Object.keys(e.props));

describe('EnlaceAlOriginal: con una URL válida', () => {
  const aviso = { urlOriginal: 'https://www.senamhi.gob.pe/aviso?id=7#parte', referencia: 'Aviso 7' };

  it('es un único enlace con la clase aprobada que se abre en una pestaña nueva y sin dar acceso a la página de origen', () => {
    const arbol = dibujar(aviso);
    expect(arbol).toHaveLength(1);
    const a = buscarUno(arbol, conEtiqueta('a'));
    expect(arbol[0]).toBe(a);
    expect(clasesDe(a)).toEqual(['enlace-original']);
    expect(a.props['href']).toBe('https://www.senamhi.gob.pe/aviso?id=7#parte');
    expect(a.props['target']).toBe('_blank');
    expect(a.props['rel']).toBe('noopener noreferrer');
    expect(Object.keys(a.props).sort()).toEqual(['class', 'href', 'rel', 'target']);
  });

  it('el texto visible es "Ver documento original" y el aviso para lectores de pantalla va en un span solo-lectores', () => {
    const a = buscarUno(dibujar(aviso), conEtiqueta('a'));
    const avisoLector = buscarUno([a], conClase('solo-lectores'));
    expect(avisoLector.etiqueta).toBe('span');
    expect(textoDe(avisoLector)).toBe('Se abre en una pestaña nueva');
    expect(textoDe(a)).toBe('Ver documento original Se abre en una pestaña nueva');
    // El texto visible y el aviso están separados por un espacio, fuera del span, para que el nombre accesible no los pegue.
    expect(a.hijos.map((h) => (h.tipo === 'texto' ? h.texto : '#span'))).toEqual(['Ver documento original', ' ', '#span']);
  });

  it('el href, el target y el rel son exactamente los que devuelve enlaceOriginal()', () => {
    const decision = enlaceOriginal(aviso);
    const a = buscarUno(dibujar(aviso), conEtiqueta('a'));
    expect(decision.tipo).toBe('enlace');
    if (decision.tipo !== 'enlace') return;
    expect(a.props['href']).toBe(decision.href);
    expect(a.props['target']).toBe(decision.target);
    expect(a.props['rel']).toBe(decision.rel);
  });

  it('el href es el que el navegador abriría (URL normalizada), no el texto original', () => {
    const a = buscarUno(dibujar({ urlOriginal: 'HTTPS://Ejemplo.PE:443/a/../c' }), conEtiqueta('a'));
    expect(a.props['href']).toBe('https://ejemplo.pe/c');
  });

  it('no muestra la referencia cuando hay una URL válida', () => {
    expect(textoDe(dibujar(aviso))).not.toContain('Aviso 7');
  });

  it('no produce nada prohibido', () => {
    expect(problemasDelArbol(dibujar(aviso))).toEqual([]);
  });
});

describe('EnlaceAlOriginal: sin una URL válida se muestra la referencia (Requisito 9.4)', () => {
  it.each([
    ['sin URL', { referencia: 'INDECI, Boletín 22' }],
    ['URL javascript:', { urlOriginal: 'javascript:alert(1)', referencia: 'INDECI, Boletín 22' }],
    ['URL data:', { urlOriginal: 'data:text/html,<script>alert(1)</script>', referencia: 'INDECI, Boletín 22' }],
    ['URL file:', { urlOriginal: 'file:///etc/passwd', referencia: 'INDECI, Boletín 22' }],
    ['URL relativa', { urlOriginal: '/aviso/7', referencia: 'INDECI, Boletín 22' }],
    ['URL con credenciales', { urlOriginal: 'https://senamhi.gob.pe@otro-sitio.com/a', referencia: 'INDECI, Boletín 22' }],
    ['URL con espacios', { urlOriginal: 'https://ejemplo.pe/a b', referencia: 'INDECI, Boletín 22' }],
    ['URL que no es texto', { urlOriginal: 42, referencia: 'INDECI, Boletín 22' }],
  ])('%s', (_nombre, aviso) => {
    const arbol = dibujar(aviso);
    expect(arbol).toHaveLength(1);
    const p = buscarUno(arbol, conEtiqueta('p'));
    expect(p.hijos).toEqual([{ tipo: 'texto', texto: 'INDECI, Boletín 22' }]);
    expect(Object.keys(p.props)).toEqual([]);
    expect(hayEnlaces(arbol)).toBe(false);
    expect(atributos(arbol).filter((a) => ['href', 'target', 'rel'].includes(a))).toEqual([]);
  });

  it('una referencia de exactamente 200 caracteres se muestra completa', () => {
    const referencia = 'r'.repeat(200);
    expect(textoDe(dibujar({ referencia }))).toBe(referencia);
  });

  it('una referencia de 200 caracteres Unicode (emojis) se muestra completa', () => {
    const referencia = '😀'.repeat(200);
    expect(textoDe(dibujar({ referencia }))).toBe(referencia);
  });

  it('un texto hostil como referencia queda como un único nodo de texto, sin escapar, y no cambia la estructura', () => {
    const benigno = forma(dibujar({ referencia: 'Boletín 22' }));
    for (const hostil of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '"><a href="javascript:alert(1)">x</a>', '&lt;b&gt; &amp; <b>']) {
      const arbol = dibujar({ referencia: hostil });
      const p = buscarUno(arbol, conEtiqueta('p'));
      expect(p.hijos).toEqual([{ tipo: 'texto', texto: hostil }]);
      expect(forma(arbol)).toEqual(benigno);
      expect(problemasDelArbol(arbol)).toEqual([]);
      expect(elementos(arbol)).toHaveLength(1);
    }
  });
});

describe('EnlaceAlOriginal: sin URL ni referencia válidas se muestra "No disponible" (Requisito 9.5)', () => {
  it.each([
    ['aviso vacío', {}],
    ['undefined', undefined],
    ['null', null],
    ['un texto', 'https://ejemplo.pe'],
    ['referencia vacía', { referencia: '' }],
    ['referencia de solo espacios', { referencia: '   ' }],
    ['referencia de 201 caracteres', { referencia: 'r'.repeat(201) }],
    ['referencia que no es texto', { referencia: 12 }],
    ['URL inválida y sin referencia', { urlOriginal: 'javascript:alert(1)' }],
    ['URL y referencia inválidas', { urlOriginal: 'ftp://ejemplo.pe/a', referencia: ' ' }],
    ['propiedades heredadas', Object.create({ urlOriginal: 'https://ejemplo.pe', referencia: 'x' })],
  ])('%s', (_nombre, aviso) => {
    const arbol = dibujar(aviso);
    const p = buscarUno(arbol, conEtiqueta('p'));
    expect(p.hijos).toEqual([{ tipo: 'texto', texto: NO_DISPONIBLE }]);
    expect(hayEnlaces(arbol)).toBe(false);
  });
});

describe('EnlaceAlOriginal: propiedades', () => {
  const arbTexto = fc.oneof(fc.string(), fc.webUrl(), fc.constantFrom('javascript:alert(1)', 'data:text/plain,x', 'https://a@b.com', 'http://', '   ', ''));
  const arbAviso = fc.oneof(
    fc.record({ urlOriginal: arbTexto, referencia: arbTexto }, { requiredKeys: [] }),
    fc.record({ urlOriginal: fc.anything(), referencia: fc.anything() }, { requiredKeys: [] }),
    fc.anything(),
  );

  it('hay un enlace si y solo si enlaceOriginal() devuelve un enlace, y entonces sus atributos son los de esa decisión', () => {
    fc.assert(
      fc.property(arbAviso, (aviso) => {
        const decision = enlaceOriginal(aviso);
        const arbol = dibujar(aviso);
        const enlaces = buscar(arbol, conEtiqueta('a'));
        if (decision.tipo === 'enlace') {
          expect(enlaces).toHaveLength(1);
          expect(enlaces[0]?.props['href']).toBe(decision.href);
          expect(enlaces[0]?.props['target']).toBe(decision.target);
          expect(enlaces[0]?.props['rel']).toBe(decision.rel);
        } else {
          expect(enlaces).toEqual([]);
          expect(atributos(arbol).filter((a) => ['href', 'target', 'rel'].includes(a))).toEqual([]);
          expect(textoDe(arbol)).toBe(decision.tipo === 'referencia' ? decision.texto : NO_DISPONIBLE);
        }
      }),
    );
  });

  // Invariantes de seguridad con un oráculo propio, sin mirar la decisión del módulo.
  it('un href, si existe, empieza por http:// o https://, y siempre va con target _blank y rel noopener noreferrer', () => {
    fc.assert(
      fc.property(arbAviso, (aviso) => {
        const arbol = dibujar(aviso);
        for (const a of buscar(arbol, conEtiqueta('a'))) {
          expect(String(a.props['href'])).toMatch(/^https?:\/\/[^\s]+$/i);
          expect(a.props['target']).toBe('_blank');
          expect(a.props['rel']).toBe('noopener noreferrer');
        }
        expect(problemasDelArbol(arbol)).toEqual([]);
      }),
    );
  });

  it('una URL web válida generada siempre produce un enlace', () => {
    fc.assert(
      fc.property(fc.webUrl(), fc.option(fc.string(), { nil: undefined }), (urlOriginal, referencia) => {
        const arbol = dibujar({ urlOriginal, referencia });
        expect(buscar(arbol, conEtiqueta('a'))).toHaveLength(1);
      }),
    );
  });

  it('la estructura no depende del texto que llega de fuera', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 200 }), (referencia) => {
        fc.pre(referencia.trim() !== '');
        expect(forma(dibujar({ referencia }))).toEqual(forma(dibujar({ referencia: 'x' })));
        expect(textoDe(dibujar({ referencia }))).toBe(referencia);
      }),
    );
  });
});
