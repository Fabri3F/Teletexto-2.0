import { Fragment } from 'preact';
import { describe, expect, it } from 'vitest';
import {
  aNodos,
  buscar,
  buscarUno,
  clasesDe,
  clasesDeLaHoja,
  clasesUsadas,
  conClase,
  conEtiqueta,
  elementos,
  forma,
  manejador,
  paginaDeEjemplo,
  problemasDelArbol,
  textoDe,
  textos,
  type NodoDeElemento,
} from './vnodes.ts';

// Autopruebas de la utilidad de pruebas del bloque 5 (G1). Las demás pruebas confían en ella: si dejara de ver un problema, todas dejarían de verlo.
const Saludo = ({ nombre }: { nombre: string }) => <p class="saludo">Hola {nombre}</p>;
const Envoltorio = ({ children }: { children?: unknown }) => <div class="caja">{children as never}</div>;

describe('aNodos', () => {
  it('textos, números y arreglos se aplanan; null, undefined y booleanos no producen nada', () => {
    expect(aNodos(['a', 1, null, undefined, true, false, ['b', [2]]])).toEqual([
      { tipo: 'texto', texto: 'a' },
      { tipo: 'texto', texto: '1' },
      { tipo: 'texto', texto: 'b' },
      { tipo: 'texto', texto: '2' },
    ]);
    expect(aNodos(null)).toEqual([]);
    expect(aNodos(undefined)).toEqual([]);
    expect(aNodos(false)).toEqual([]);
  });

  it('un objeto que no es un VNode no produce nada (Preact tampoco lo pinta)', () => {
    expect(aNodos({ a: 1 } as never)).toEqual([]);
  });

  it('un elemento separa sus props de sus hijos y conserva la clave', () => {
    const [nodo] = aNodos(
      <ul class="lista" id="x">
        <li key="uno">Uno</li>
      </ul>,
    ) as NodoDeElemento[];
    expect(nodo?.etiqueta).toBe('ul');
    expect(nodo?.props).toEqual({ class: 'lista', id: 'x' });
    expect(nodo?.hijos).toHaveLength(1);
    expect((nodo?.hijos[0] as NodoDeElemento).clave).toBe('uno');
  });

  it('los componentes de función se llaman con sus props y sus hijos, y los fragmentos se aplanan', () => {
    const arbol = aNodos(
      <Envoltorio>
        <Saludo nombre="Ana" />
        <>
          <b>x</b>
          y
        </>
      </Envoltorio>,
    );
    expect(arbol).toHaveLength(1);
    const caja = arbol[0] as NodoDeElemento;
    expect(caja.etiqueta).toBe('div');
    expect(caja.hijos.map((h) => (h.tipo === 'elemento' ? h.etiqueta : h.texto))).toEqual(['p', 'b', 'y']);
    expect(textoDe(caja)).toBe('Hola Anaxy');
  });

  it('un Fragment explícito también se aplana', () => {
    expect(aNodos(<Fragment>{['a', 'b']}</Fragment>)).toEqual([
      { tipo: 'texto', texto: 'a' },
      { tipo: 'texto', texto: 'b' },
    ]);
  });
});

describe('consultas', () => {
  const arbol = aNodos(
    <main id="m">
      <h1 class="titulo destacado">T</h1>
      <p class="titulo">Uno</p>
      <button class="control" className="otra">
        Ir
      </button>
    </main>,
  );

  it('elementos devuelve el padre antes que sus hijos, en orden de documento', () => {
    expect(elementos(arbol).map((e) => e.etiqueta)).toEqual(['main', 'h1', 'p', 'button']);
  });

  it('textos y textoDe siguen el orden del documento', () => {
    expect(textos(arbol)).toEqual(['T', 'Uno', 'Ir']);
    expect(textoDe(arbol)).toBe('TUnoIr');
    expect(textoDe(arbol[0] as NodoDeElemento)).toBe('TUnoIr');
  });

  it('clasesDe separa las clases y cuenta class y className', () => {
    expect(clasesDe(buscarUno(arbol, conEtiqueta('h1')))).toEqual(['titulo', 'destacado']);
    expect(clasesDe(buscarUno(arbol, conEtiqueta('button'))).sort()).toEqual(['control', 'otra']);
    expect(clasesDe(buscarUno(arbol, conEtiqueta('main')))).toEqual([]);
    expect(clasesUsadas(arbol).sort()).toEqual(['control', 'destacado', 'otra', 'titulo']);
  });

  it('buscar y buscarUno filtran, y buscarUno falla si no hay exactamente uno', () => {
    expect(buscar(arbol, conClase('titulo'))).toHaveLength(2);
    expect(() => buscarUno(arbol, conClase('titulo'))).toThrow();
    expect(() => buscarUno(arbol, conClase('no-existe'))).toThrow();
    expect(buscarUno(arbol, conClase('control')).etiqueta).toBe('button');
  });

  it('manejador devuelve la función o falla', () => {
    const [boton] = aNodos(<button onClick={() => 7}>x</button>) as NodoDeElemento[];
    expect(manejador(boton as NodoDeElemento, 'onClick')()).toBe(7);
    expect(() => manejador(boton as NodoDeElemento, 'onKeyDown')).toThrow();
  });

  it('forma ignora los textos pero no la estructura, las clases, las claves ni los nombres de los atributos', () => {
    const a = aNodos(
      <p class="x" id="a">
        uno
      </p>,
    );
    const b = aNodos(
      <p class="x" id="b">
        dos
      </p>,
    );
    expect(forma(a)).toEqual(forma(b));
    expect(forma(a)).not.toEqual(forma(aNodos(<p class="y" id="a">uno</p>)));
    expect(forma(a)).not.toEqual(forma(aNodos(<p class="x">uno</p>)));
    expect(forma(a)).not.toEqual(forma(aNodos(<span class="x" id="a">uno</span>)));
    expect(forma(a)).not.toEqual(forma(aNodos(<p class="x" id="a" key="k">uno</p>)));
    expect(forma(a)).not.toEqual(forma(aNodos(<p class="x" id="a"><b>uno</b></p>)));
  });
});

describe('problemasDelArbol: detecta cada cosa prohibida (si no, las pruebas de "sin problemas" no dirían nada)', () => {
  const problemas = (vnode: Parameters<typeof aNodos>[0]) => problemasDelArbol(aNodos(vnode));

  it('un árbol correcto no tiene problemas', () => {
    expect(problemas(<a href="https://ejemplo.pe/x" target="_blank" rel="noopener noreferrer" onClick={() => undefined}>x</a>)).toEqual([]);
    expect(problemas(<p class="a">x</p>)).toEqual([]);
  });

  it.each([
    ['un estilo en línea', <p style="color:red">x</p>],
    ['dangerouslySetInnerHTML', <p dangerouslySetInnerHTML={{ __html: '<b>x</b>' }} />],
    ['innerHTML', <p {...({ innerHTML: 'x' } as object)} />],
    ['un manejador como texto', <button {...({ onClick: 'alert(1)' } as object)}>x</button>],
    ['un manejador onclick como texto', <button {...({ onclick: 'alert(1)' } as object)}>x</button>],
    ['onKeyDown', <button onKeyDown={() => undefined}>x</button>],
    ['onKeyUp', <button onKeyUp={() => undefined}>x</button>],
    ['onKeyPress', <button onKeyPress={() => undefined}>x</button>],
    ['una etiqueta script', <script>x</script>],
    ['una etiqueta style', <style>x</style>],
    ['una imagen', <img />],
    ['un iframe', <iframe />],
    ['un enlace javascript:', <a href="javascript:alert(1)">x</a>],
    ['un enlace data:', <a href="data:text/html,x">x</a>],
    ['un enlace relativo', <a href="/x">x</a>],
    ['un enlace sin href de texto', <a {...({ href: 5 } as object)}>x</a>],
    ['target distinto de _blank', <a href="https://a.pe" target="_self" rel="noopener noreferrer">x</a>],
    ['target _blank sin rel', <a href="https://a.pe" target="_blank">x</a>],
    ['target _blank con rel incompleto', <a href="https://a.pe" target="_blank" rel="noopener">x</a>],
    ['javascript: en otro atributo', <p title="javascript:alert(1)">x</p>],
  ])('%s', (_nombre, vnode) => {
    expect(problemas(vnode).length).toBeGreaterThan(0);
  });
});

describe('paginaDeEjemplo y clasesDeLaHoja', () => {
  it('la página de ejemplo es una página de la 101 con metadatos y se puede cambiar campo a campo', () => {
    expect(paginaDeEjemplo().numero).toBe(101);
    expect(paginaDeEjemplo({ titulo: 'X' }).titulo).toBe('X');
    expect(paginaDeEjemplo({ titulo: 5 }).titulo).toBe(5 as never);
    expect(paginaDeEjemplo().metadatos.fuente).toBe('VARIAS');
  });

  it('las clases declaradas en styles.css son exactamente las 18 aprobadas', () => {
    expect(clasesDeLaHoja().sort()).toEqual([
      'cabecera',
      'cabecera__numero',
      'control',
      'enlace-original',
      'etiqueta-prueba',
      'mensaje',
      'mensaje--error',
      'mensaje__acciones',
      'mensaje__titulo',
      'metadatos',
      'metadatos__etiqueta',
      'metadatos__valor',
      'pantalla',
      'solo-lectores',
      'tecla',
      'tecla--cero',
      'teclado',
      'titulo',
    ]);
  });
});
