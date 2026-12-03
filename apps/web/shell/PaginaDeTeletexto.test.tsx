import fc from 'fast-check';
import type { ComponentChildren } from 'preact';
import { describe, expect, it } from 'vitest';
import { PaginaDeTeletexto } from './PaginaDeTeletexto.tsx';
import { aNodos, buscar, buscarUno, clasesDe, conClase, conEtiqueta, elementos, forma, paginaDeEjemplo, problemasDelArbol, textoDe, type Nodo } from './vnodes.ts';

// Tarea 7.4, bloque 5: título, metadatos y contenido de una página (Requisitos 9.1, 9.3 y 18.4). Los textos esperados se escriben aquí a mano.
const NO_DISPONIBLE = 'No disponible';

const dibujar = (pagina: ReturnType<typeof paginaDeEjemplo>, contenido?: ComponentChildren): Nodo[] => aNodos(<PaginaDeTeletexto pagina={pagina}>{contenido}</PaginaDeTeletexto>);
const h1 = (arbol: readonly Nodo[]) => buscarUno(arbol, conEtiqueta('h1'));

describe('PaginaDeTeletexto: estructura y orden', () => {
  it('pinta, en este orden: el título (h1), los metadatos y el contenido de la página', () => {
    const arbol = dibujar(paginaDeEjemplo(), <p class="contenido-de-prueba">Contenido propio</p>);
    expect(arbol.map((n) => (n.tipo === 'elemento' ? n.etiqueta : '#texto'))).toEqual(['h1', 'section', 'p']);
    expect(textoDe(arbol[0] as Nodo)).toBe('Alertas y emergencias');
    expect(textoDe(arbol[2] as Nodo)).toBe('Contenido propio');
  });

  it('el título es el único h1 y lleva la clase titulo', () => {
    const arbol = dibujar(paginaDeEjemplo());
    expect(buscar(arbol, (e) => /^h[1-6]$/.test(e.etiqueta))).toHaveLength(1);
    expect(clasesDe(h1(arbol))).toEqual(['titulo']);
    expect(Object.keys(h1(arbol).props)).toEqual(['class']);
  });

  it('los metadatos son el bloque "Metadatos de la página" con los tres campos de la página', () => {
    const arbol = dibujar(paginaDeEjemplo());
    const seccion = buscarUno(arbol, conEtiqueta('section'));
    expect(seccion.props['aria-label']).toBe('Metadatos de la página');
    expect(buscar(arbol, conEtiqueta('dd')).map((d) => textoDe(d))).toEqual(['VARIAS', '15/11/2026 09:00', '16/11/2026 08:00']);
  });

  it('los metadatos aparecen aunque la página no tenga contenido propio, y entonces no se pinta nada más', () => {
    const arbol = dibujar(paginaDeEjemplo());
    expect(arbol.map((n) => (n.tipo === 'elemento' ? n.etiqueta : '#texto'))).toEqual(['h1', 'section']);
  });

  it('el contenido propio va después de los metadatos aunque sea un fragmento con varios elementos', () => {
    const arbol = dibujar(
      paginaDeEjemplo(),
      <>
        <p>Uno</p>
        <p>Dos</p>
      </>,
    );
    expect(arbol.map((n) => (n.tipo === 'elemento' ? n.etiqueta : '#texto'))).toEqual(['h1', 'section', 'p', 'p']);
  });

  it('solo usa las clases titulo, metadatos, metadatos__etiqueta y metadatos__valor', () => {
    expect([...new Set(elementos(dibujar(paginaDeEjemplo())).flatMap(clasesDe))].sort()).toEqual(['metadatos', 'metadatos__etiqueta', 'metadatos__valor', 'titulo']);
    expect(problemasDelArbol(dibujar(paginaDeEjemplo()))).toEqual([]);
  });

  it('un metadato que falta se muestra como "No disponible" y los demás no cambian (Requisito 9.3)', () => {
    const pagina = paginaDeEjemplo({ metadatos: { fuente: 'MIDAGRI', publicadoEn: 'no es una fecha', actualizadoEn: '2026-11-16T13:00:00Z' } });
    expect(buscar(dibujar(pagina), conEtiqueta('dd')).map((d) => textoDe(d))).toEqual(['MIDAGRI', NO_DISPONIBLE, '16/11/2026 08:00']);
    expect(buscar(dibujar(paginaDeEjemplo({ metadatos: undefined })), conEtiqueta('dd')).map((d) => textoDe(d))).toEqual([NO_DISPONIBLE, NO_DISPONIBLE, NO_DISPONIBLE]);
  });
});

describe('PaginaDeTeletexto: título inválido o vacío (G9)', () => {
  it.each([
    ['vacío', ''],
    ['solo espacios', '   \t\n'],
    ['ausente', undefined],
    ['null', null],
    ['un número', 101],
    ['un objeto', { texto: 'Alertas' }],
    ['un arreglo', ['Alertas']],
  ])('%s: se muestra "No disponible" y nunca queda un h1 vacío', (_nombre, titulo) => {
    const elemento = h1(dibujar(paginaDeEjemplo({ titulo })));
    expect(textoDe(elemento)).toBe(NO_DISPONIBLE);
    expect(elemento.hijos).toEqual([{ tipo: 'texto', texto: NO_DISPONIBLE }]);
  });

  it('una página sin la propiedad titulo también muestra "No disponible"', () => {
    const pagina = paginaDeEjemplo();
    delete (pagina as unknown as Record<string, unknown>)['titulo'];
    expect(textoDe(h1(dibujar(pagina)))).toBe(NO_DISPONIBLE);
  });
});

describe('PaginaDeTeletexto: texto externo hostil (Requisito 15.6)', () => {
  const hostiles = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '"><svg onload=alert(1)>',
    '</h1><h1>otro</h1>',
    '&lt;b&gt;&amp;',
    "javascript:alert('x')",
    '<a href="javascript:alert(1)">x</a>',
  ];

  it.each(hostiles)('el título %j queda como un único nodo de texto, sin escapar ni interpretar, y la estructura no cambia', (hostil) => {
    const arbol = dibujar(paginaDeEjemplo({ titulo: hostil }));
    expect(h1(arbol).hijos).toEqual([{ tipo: 'texto', texto: hostil }]);
    expect(forma(arbol)).toEqual(forma(dibujar(paginaDeEjemplo())));
    expect(buscar(arbol, conEtiqueta('h1'))).toHaveLength(1);
    expect(problemasDelArbol(arbol)).toEqual([]);
  });

  it('un título hostil con metadatos hostiles no añade elementos ni atributos', () => {
    const pagina = paginaDeEjemplo({ titulo: hostiles.join(' '), metadatos: { fuente: hostiles[0], publicadoEn: hostiles[1], actualizadoEn: hostiles[2] } });
    expect(forma(dibujar(pagina))).toEqual(forma(dibujar(paginaDeEjemplo())));
    expect(buscar(dibujar(pagina), conEtiqueta('dd')).map((d) => textoDe(d))).toEqual([NO_DISPONIBLE, NO_DISPONIBLE, NO_DISPONIBLE]);
  });
});

describe('PaginaDeTeletexto: propiedades', () => {
  it('para cualquier título y metadatos: el h1 tiene el título o "No disponible", siempre con contenido, y la estructura es la misma', () => {
    const referencia = forma(dibujar(paginaDeEjemplo()));
    fc.assert(
      fc.property(fc.anything(), fc.anything(), (titulo, metadatos) => {
        const arbol = dibujar(paginaDeEjemplo({ titulo, metadatos }));
        const texto = textoDe(h1(arbol));
        // Oráculo propio: un texto con algún carácter que no sea un espacio se muestra tal cual; todo lo demás, "No disponible".
        expect(texto).toBe(typeof titulo === 'string' && /\S/.test(titulo) ? titulo : NO_DISPONIBLE);
        expect(forma(arbol)).toEqual(referencia);
        expect(buscar(arbol, conClase('metadatos__valor'))).toHaveLength(3);
      }),
    );
  });

  it('el orden título, metadatos, contenido no depende de los datos', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (titulo, texto) => {
        const arbol = dibujar(paginaDeEjemplo({ titulo }), <p>{texto}</p>);
        expect(arbol.map((n) => (n.tipo === 'elemento' ? n.etiqueta : '#texto'))).toEqual(['h1', 'section', 'p']);
      }),
    );
  });
});
