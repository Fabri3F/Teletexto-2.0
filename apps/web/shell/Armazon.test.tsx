import { readdirSync, readFileSync } from 'node:fs';
import fc from 'fast-check';
import type { ComponentChildren } from 'preact';
import { describe, expect, it, vi } from 'vitest';
import { entradaVacia, push, type EstadoEntrada } from '../nav/entryBuffer.ts';
import { TEXTOS } from '../textos.ts';
import { Armazon, ID_DEL_CONTENIDO, type PropsDeArmazon } from './Armazon.tsx';
import { Cabecera } from './Cabecera.tsx';
import { EtiquetaDePrueba } from './EtiquetaDePrueba.tsx';
import { MensajeDeNavegacion, TEXTO_DE_CARGA_DEMORADA, type AvisoDeNavegacion } from './Mensajes.tsx';
import { TecladoNumerico } from './TecladoNumerico.tsx';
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
  type Nodo,
  type NodoDeElemento,
} from './vnodes.ts';

// Tarea 7.4, bloque 5: armazón de la aplicación (Requisitos 5.1, 5.4, 5.5, 6.5, 9.1, 10.1, 10.4, 18.2 y 18.4). Los textos esperados se escriben aquí a mano.
const ETIQUETA = 'DATOS DE PRUEBA - NO OFICIAL';
const NO_DISPONIBLE = 'No disponible';
/** Las 18 clases aprobadas del bloque 4 (estilos.test.ts). */
const CLASES_APROBADAS = [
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
];
const AVISOS: readonly AvisoDeNavegacion[] = [{ tipo: 'cargando' }, { tipo: 'demora' }, { tipo: 'no_encontrada' }, { tipo: 'error_de_carga' }];

function entradaCon(digitos: string): EstadoEntrada {
  let estado = entradaVacia;
  for (const digito of digitos) estado = push(estado, digito, 1000).estado;
  return estado;
}

function propsBase(): PropsDeArmazon {
  return { pagina: paginaDeEjemplo(), entrada: entradaVacia, onDigito: vi.fn(), onInicio: vi.fn(), onAtras: vi.fn(), onReintentar: vi.fn() };
}

const dibujar = (cambios: Partial<PropsDeArmazon> = {}, contenido?: ComponentChildren): Nodo[] =>
  aNodos(
    <Armazon {...propsBase()} {...cambios}>
      {contenido}
    </Armazon>,
  );

/** Posición (en orden de documento) del primer elemento que cumple el predicado, o -1. */
const posicion = (arbol: readonly Nodo[], predicado: (e: NodoDeElemento) => boolean): number => elementos(arbol).findIndex(predicado);
const hijosDeLaPantalla = (cambios: Partial<PropsDeArmazon> = {}): Array<{ type: unknown } | null> =>
  (Armazon({ ...propsBase(), ...cambios }).props as { children: Array<{ type: unknown } | null> }).children;

describe('Armazon: estructura', () => {
  it('es un div.pantalla (no un main) con cinco hijos fijos: etiqueta, cabecera, aviso, main y teclado', () => {
    const arbol = dibujar();
    expect(arbol).toHaveLength(1);
    const pantalla = arbol[0] as NodoDeElemento;
    expect(pantalla.etiqueta).toBe('div');
    expect(clasesDe(pantalla)).toEqual(['pantalla']);
    expect(Object.keys(pantalla.props)).toEqual(['class']);
    expect(pantalla.hijos.map((h) => (h.tipo === 'elemento' ? h.etiqueta : '#texto'))).toEqual(['p', 'header', 'main', 'div']);
  });

  it('el contenido principal es un main con id "contenido" y tabindex -1 (destino del foco programático, fuera del Tabulador)', () => {
    const principal = buscarUno(dibujar(), conEtiqueta('main'));
    expect(principal.props['id']).toBe('contenido');
    expect(ID_DEL_CONTENIDO).toBe('contenido');
    expect(principal.props['tabIndex']).toBe(-1);
    expect(Object.keys(principal.props).sort()).toEqual(['id', 'tabIndex']);
  });

  it('hay un solo main, un solo header, un solo h1 y un solo teclado', () => {
    const arbol = dibujar({}, <p>Contenido</p>);
    for (const etiqueta of ['main', 'header', 'h1']) expect(buscar(arbol, conEtiqueta(etiqueta))).toHaveLength(1);
    expect(buscar(arbol, conClase('teclado'))).toHaveLength(1);
    expect(buscar(arbol, conEtiqueta('fieldset'))).toEqual([]);
  });

  it('el contenido propio de la página va dentro del main, después de los metadatos', () => {
    const arbol = dibujar({}, <p class="mensaje__titulo">Contenido propio</p>);
    const principal = buscarUno(arbol, conEtiqueta('main'));
    expect(principal.hijos.map((h) => (h.tipo === 'elemento' ? h.etiqueta : '#texto'))).toEqual(['h1', 'section', 'p']);
    expect(textoDe(principal.hijos[2] as Nodo)).toBe('Contenido propio');
  });
});

describe('Armazon: orden del documento y de lectura (Requisitos 10.1 y 18.4)', () => {
  it('etiqueta, número de página, controles, título, metadatos, contenido y teclado, en ese orden', () => {
    const arbol = dibujar({}, <p class="contenido">Contenido propio</p>);
    const orden = [
      posicion(arbol, conClase('etiqueta-prueba')),
      posicion(arbol, conEtiqueta('header')),
      posicion(arbol, conClase('cabecera__numero')),
      posicion(arbol, (e) => e.etiqueta === 'button' && textoDe(e) === 'Inicio'),
      posicion(arbol, (e) => e.etiqueta === 'button' && textoDe(e) === 'Atrás'),
      posicion(arbol, conEtiqueta('main')),
      posicion(arbol, conEtiqueta('h1')),
      posicion(arbol, (e) => e.etiqueta === 'section' && e.props['aria-label'] === 'Metadatos de la página'),
      posicion(arbol, conClase('contenido')),
      posicion(arbol, conClase('teclado')),
    ];
    expect(orden.every((i) => i >= 0)).toBe(true);
    expect([...orden].sort((a, b) => a - b)).toEqual(orden);
    expect(new Set(orden).size).toBe(orden.length);
  });

  it('el primer elemento visible de la pantalla es la etiqueta de prueba, antes de la cabecera (Requisito 10.1)', () => {
    const arbol = dibujar();
    const dentro = elementos(arbol).slice(1);
    expect(clasesDe(dentro[0] as NodoDeElemento)).toEqual(['etiqueta-prueba']);
    expect(textoDe(dentro[0] as NodoDeElemento)).toBe(ETIQUETA);
    expect((dentro[1] as NodoDeElemento).etiqueta).toBe('header');
  });

  it('un mensaje de navegación va entre la cabecera y el contenido principal', () => {
    for (const aviso of AVISOS) {
      const arbol = dibujar({ aviso });
      const mensaje = posicion(arbol, conClase('mensaje'));
      expect(posicion(arbol, conEtiqueta('header'))).toBeLessThan(mensaje);
      expect(mensaje).toBeLessThan(posicion(arbol, conEtiqueta('main')));
    }
  });

  it('el título (h1) es el primer encabezado del documento: ningún mensaje ni otra pieza crea un encabezado antes', () => {
    for (const aviso of [undefined, ...AVISOS]) {
      const encabezados = buscar(dibujar({ aviso }), (e) => /^h[1-6]$/.test(e.etiqueta));
      expect(encabezados.map((e) => e.etiqueta)).toEqual(['h1']);
    }
  });
});

describe('Armazon: la etiqueta de prueba (Requisitos 10.1, 10.3, 10.4 y 10.6)', () => {
  const etiquetas = (arbol: readonly Nodo[]) => buscar(arbol, conClase('etiqueta-prueba'));

  it.each([
    ['true', true],
    ['ausente', undefined],
    ['"false" (texto)', 'false'],
    ['0', 0],
    ['null', null],
  ])('una página con esDatoDePrueba %s lleva la etiqueta', (_nombre, valor) => {
    const pagina = paginaDeEjemplo({ esDatoDePrueba: valor });
    if (valor === undefined) delete (pagina as unknown as Record<string, unknown>)['esDatoDePrueba'];
    expect(etiquetas(dibujar({ pagina })).map((e) => textoDe(e))).toEqual([ETIQUETA]);
  });

  it('una página con el booleano false no lleva etiqueta', () => {
    expect(etiquetas(dibujar({ pagina: paginaDeEjemplo({ esDatoDePrueba: false }) }))).toEqual([]);
  });

  it('sin página no hay etiqueta: no hay contenido que etiquetar (G11)', () => {
    expect(etiquetas(dibujar({ pagina: undefined }))).toEqual([]);
    for (const aviso of AVISOS) expect(etiquetas(dibujar({ pagina: undefined, aviso }))).toEqual([]);
  });

  it('la etiqueta es la misma sea cual sea el origen del dato, la entrada o el aviso (Requisito 10.4)', () => {
    const referencia = etiquetas(dibujar());
    expect(etiquetas(dibujar({ entrada: entradaCon('1') }))).toEqual(referencia);
    for (const aviso of AVISOS) expect(etiquetas(dibujar({ aviso }))).toEqual(referencia);
  });
});

describe('Armazon: sin página', () => {
  it('muestra el número como "No disponible", un main vacío y el teclado, y no inventa un título ni metadatos', () => {
    const arbol = dibujar({ pagina: undefined });
    expect(textoDe(buscarUno(arbol, conClase('cabecera__numero')))).toBe(`Número de página ${NO_DISPONIBLE}`);
    const principal = buscarUno(arbol, conEtiqueta('main'));
    expect(principal.hijos).toEqual([]);
    expect(buscar(arbol, conEtiqueta('h1'))).toEqual([]);
    expect(buscar(arbol, conEtiqueta('dl'))).toEqual([]);
    expect(buscar(arbol, conEtiqueta('button'))).toHaveLength(12);
  });

  it('el contenido propio no se pinta sin página', () => {
    expect(textoDe(dibujar({ pagina: undefined }, <p>Contenido propio</p>))).not.toContain('Contenido propio');
  });

  it('con un mensaje de carga y sin página: el mensaje, la cabecera y el teclado', () => {
    const arbol = dibujar({ pagina: undefined, aviso: { tipo: 'cargando' } });
    expect(buscar(arbol, (e) => e.props['role'] === 'status').map((e) => textoDe(e))).toEqual(['Cargando la página']);
  });
});

describe('Armazon: la página anterior se conserva al mostrar un mensaje (Requisitos 5.4 y 5.5)', () => {
  it.each(AVISOS.map((a) => [a.tipo, a] as const))('con el aviso %s la página sigue completa: número, título, metadatos y contenido', (_tipo, aviso) => {
    const sin = dibujar({}, <p class="contenido">Contenido propio</p>);
    const con = dibujar({ aviso }, <p class="contenido">Contenido propio</p>);
    const principalSin = buscarUno(sin, conEtiqueta('main'));
    const principalCon = buscarUno(con, conEtiqueta('main'));
    expect(principalCon).toEqual(principalSin);
    expect(textoDe(buscarUno(con, conEtiqueta('h1')))).toBe('Alertas y emergencias');
    expect(textoDe(buscarUno(con, conClase('cabecera__numero')))).toBe('Número de página 101');
    expect(buscar(con, conClase('contenido'))).toHaveLength(1);
    expect(buscar(con, conClase('etiqueta-prueba'))).toHaveLength(1);
    expect(buscar(con, conClase('metadatos__valor'))).toHaveLength(3);
  });

  it('el mensaje se pinta aparte: no está dentro del main', () => {
    for (const aviso of AVISOS) {
      const arbol = dibujar({ aviso });
      expect(buscar([buscarUno(arbol, conEtiqueta('main'))], conClase('mensaje'))).toEqual([]);
      expect(buscar(arbol, conClase('mensaje'))).toHaveLength(1);
    }
  });

  it('sin aviso no hay ningún mensaje', () => {
    expect(buscar(dibujar(), conClase('mensaje'))).toEqual([]);
  });
});

describe('Armazon: la cabecera, el teclado y el main mantienen su posición (el foco sobrevive a los cambios)', () => {
  const arbPagina = fc.oneof(
    fc.constant(undefined),
    fc.record({ esDatoDePrueba: fc.anything(), titulo: fc.anything() }).map((p) => paginaDeEjemplo(p)),
    fc.constant(paginaDeEjemplo({ esDatoDePrueba: false })),
  );
  const arbAviso = fc.option(fc.constantFrom(...AVISOS), { nil: undefined });
  const arbEntrada = fc.constantFrom('', '1', '12').map(entradaCon);

  it('siempre hay cinco hijos y la cabecera, el main y el teclado ocupan las posiciones 1, 3 y 4 (propiedad)', () => {
    fc.assert(
      fc.property(arbPagina, arbAviso, arbEntrada, (pagina, aviso, entrada) => {
        const hijos = hijosDeLaPantalla({ pagina, aviso, entrada });
        expect(hijos).toHaveLength(5);
        expect(hijos[1]?.type).toBe(Cabecera);
        expect(hijos[3]?.type).toBe('main');
        expect(hijos[4]?.type).toBe(TecladoNumerico);
        // Los lugares opcionales quedan ocupados por null para que Preact no desplace a los demás.
        expect(hijos[0] === null || hijos[0]?.type === EtiquetaDePrueba).toBe(true);
        expect(hijos[2] === null || hijos[2]?.type === MensajeDeNavegacion).toBe(true);
        expect(hijos[0] === null).toBe(pagina === undefined);
        expect(hijos[2] === null).toBe(aviso === undefined);
      }),
    );
  });

  it('con página y aviso a la vez, la etiqueta y el aviso ocupan sus lugares y no se pierden', () => {
    const hijos = hijosDeLaPantalla({ aviso: { tipo: 'no_encontrada' } });
    expect(hijos[0]?.type).toBe(EtiquetaDePrueba);
    expect(hijos[2]?.type).toBe(MensajeDeNavegacion);
  });
});

describe('Armazon: la entrada de dígitos se muestra en la cabecera (Requisitos 5.9 y 5.10)', () => {
  it('con dígitos pendientes, el número pasa a mostrar los dígitos con marcadores; sin ellos, el de la página', () => {
    expect(textoDe(buscarUno(dibujar({ entrada: entradaCon('4') }), conClase('cabecera__numero')))).toBe('Número que se está ingresando 4 _ _');
    expect(textoDe(buscarUno(dibujar({ entrada: entradaCon('45') }), conClase('cabecera__numero')))).toBe('Número que se está ingresando 4 5 _');
    expect(textoDe(buscarUno(dibujar({ entrada: entradaVacia }), conClase('cabecera__numero')))).toBe('Número de página 101');
  });

  it('la página mostrada no cambia mientras se escriben dígitos', () => {
    expect(buscarUno(dibujar({ entrada: entradaCon('4') }), conEtiqueta('main'))).toEqual(buscarUno(dibujar(), conEtiqueta('main')));
  });
});

describe('Armazon: los manejadores llegan a los botones', () => {
  const pulsar = (arbol: readonly Nodo[], texto: string, argumentos: unknown[] = [{ tipo: 'evento de clic' }]) => {
    const boton = buscar(arbol, (e) => e.etiqueta === 'button' && textoDe(e) === texto);
    expect(boton).toHaveLength(1);
    manejador(boton[0] as NodoDeElemento, 'onClick')(...argumentos);
  };

  it('las diez teclas llaman a onDigito con su dígito', () => {
    const props = propsBase();
    const arbol = aNodos(<Armazon {...props} />);
    for (const digito of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']) pulsar(arbol, digito);
    expect((props.onDigito as ReturnType<typeof vi.fn>).mock.calls).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].map((d) => [d]));
  });

  it('"Inicio" llama a onInicio y "Atrás" a onAtras con la acción de BrowserBack', () => {
    const props = propsBase();
    const arbol = aNodos(<Armazon {...props} />);
    pulsar(arbol, 'Inicio');
    pulsar(arbol, 'Atrás');
    expect(props.onInicio).toHaveBeenCalledTimes(1);
    expect(props.onInicio).toHaveBeenCalledWith();
    expect(props.onAtras).toHaveBeenCalledTimes(1);
    expect(props.onAtras).toHaveBeenCalledWith({ tipo: 'atras', tecla: 'BrowserBack' });
    expect(props.onDigito).not.toHaveBeenCalled();
    expect(props.onReintentar).not.toHaveBeenCalled();
  });

  it('"Volver a Portada" llama a onInicio y "Reintentar" a onReintentar', () => {
    const props = propsBase();
    pulsar(aNodos(<Armazon {...props} aviso={{ tipo: 'no_encontrada' }} />), 'Volver a Portada');
    expect(props.onInicio).toHaveBeenCalledTimes(1);
    expect(props.onReintentar).not.toHaveBeenCalled();
    pulsar(aNodos(<Armazon {...props} aviso={{ tipo: 'error_de_carga' }} />), 'Reintentar');
    expect(props.onReintentar).toHaveBeenCalledTimes(1);
    pulsar(aNodos(<Armazon {...props} aviso={{ tipo: 'demora' }} />), 'Reintentar');
    expect(props.onReintentar).toHaveBeenCalledTimes(2);
    expect(props.onInicio).toHaveBeenCalledTimes(1);
  });
});

describe('Armazon: clases, estilos y texto', () => {
  const escenarios = (): Nodo[][] => {
    const salida: Nodo[][] = [dibujar({ pagina: undefined })];
    for (const aviso of [undefined, ...AVISOS]) {
      for (const entrada of [entradaVacia, entradaCon('1')]) salida.push(dibujar({ aviso, entrada }, <p>Contenido</p>));
    }
    return salida;
  };

  it('todas las clases que usa son de las 18 aprobadas y están declaradas en styles.css', () => {
    const usadas = [...new Set(escenarios().flatMap(clasesUsadas))];
    const declaradas = clasesDeLaHoja();
    for (const clase of usadas) {
      expect(CLASES_APROBADAS, clase).toContain(clase);
      expect(declaradas, clase).toContain(clase);
    }
  });

  it('entre todos los escenarios se usan 16 de las 18 clases (enlace-original y nada más queda para las páginas con avisos)', () => {
    const usadas = new Set(escenarios().flatMap(clasesUsadas));
    expect(CLASES_APROBADAS.filter((c) => !usadas.has(c))).toEqual(['enlace-original']);
  });

  it('no produce estilos en línea, HTML crudo, etiquetas de recursos, manejadores de teclado ni enlaces inseguros', () => {
    for (const arbol of escenarios()) expect(problemasDelArbol(arbol)).toEqual([]);
  });

  it('ningún elemento tiene atributos style, innerHTML ni manejadores como texto (comprobación directa)', () => {
    for (const arbol of escenarios()) {
      for (const e of elementos(arbol)) {
        expect(Object.keys(e.props).filter((k) => ['style', 'dangerouslySetInnerHTML', 'innerHTML'].includes(k))).toEqual([]);
        for (const [k, v] of Object.entries(e.props)) if (/^on/.test(k)) expect(typeof v).toBe('function');
      }
    }
  });

  it('todo botón es un button nativo con type="button" y ninguno está desactivado', () => {
    for (const arbol of escenarios()) {
      for (const boton of buscar(arbol, conEtiqueta('button'))) {
        expect(boton.props['type']).toBe('button');
        expect(boton.props['disabled']).toBeUndefined();
        expect(boton.props['aria-disabled']).toBeUndefined();
        expect(boton.props['tabIndex']).toBeUndefined();
        expect(boton.props['role']).toBeUndefined();
      }
      // Ningún div ni span hace de botón o enlace.
      expect(buscar(arbol, (e) => ['button', 'link'].includes(String(e.props['role'])))).toEqual([]);
    }
  });

  it('el texto fijo de la interfaz sale del catálogo TEXTOS: con datos centinela no queda ningún otro literal', () => {
    const permitidos = new Set<string>([
      ...Object.values(TEXTOS).flatMap((grupo) => Object.values(grupo)),
      ETIQUETA,
      NO_DISPONIBLE,
      TEXTO_DE_CARGA_DEMORADA,
      ' ',
      '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
      '101',
      '1 _ _',
      'VARIAS',
      '15/11/2026 09:00',
      '16/11/2026 08:00',
      'TITULO-CENTINELA',
      'CONTENIDO-CENTINELA',
    ]);
    for (const aviso of [undefined, ...AVISOS]) {
      for (const entrada of [entradaVacia, entradaCon('1')]) {
        const arbol = dibujar({ aviso, entrada, pagina: paginaDeEjemplo({ titulo: 'TITULO-CENTINELA' }) }, <p>CONTENIDO-CENTINELA</p>);
        expect(textos(arbol).filter((t) => !permitidos.has(t))).toEqual([]);
      }
    }
  });

  it('un título, unos metadatos y un contenido hostiles no cambian la estructura ni añaden elementos (Requisito 15.6)', () => {
    const hostil = '<img src=x onerror=alert(1)><script>alert(1)</script>"\'&';
    const normal = dibujar({}, <p>Contenido</p>);
    const hostiles = dibujar(
      { pagina: paginaDeEjemplo({ titulo: hostil, metadatos: { fuente: hostil, publicadoEn: hostil, actualizadoEn: hostil } }) },
      <p>{hostil}</p>,
    );
    expect(forma(hostiles)).toEqual(forma(normal));
    expect(textoDe(buscarUno(hostiles, conEtiqueta('h1')))).toBe(hostil);
    expect(problemasDelArbol(hostiles)).toEqual([]);
  });
});

describe('Armazon: arquitectura (los componentes son presentacionales)', () => {
  const carpeta = new URL('./', import.meta.url);
  // Los componentes presentacionales del bloque 5. Los módulos del bloque 6 (reductor, controlador, adaptadores y Aplicacion) tienen su propia regla: ver Aplicacion.test.tsx.
  const COMPONENTES = ['Armazon.tsx', 'Cabecera.tsx', 'EnlaceAlOriginal.tsx', 'EtiquetaDePrueba.tsx', 'Mensajes.tsx', 'MetadatosDePagina.tsx', 'PaginaDeTeletexto.tsx', 'TecladoNumerico.tsx'];
  const fuentes = COMPONENTES.map((nombre) => ({
      nombre,
      // Sin comentarios: los comentarios explican lo que NO se hace y nombran las palabras prohibidas.
      codigo: readFileSync(new URL(nombre, carpeta), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1'),
    }));

  it('hay un archivo por componente de la arquitectura aprobada', () => {
    expect(readdirSync(carpeta).filter((n) => COMPONENTES.includes(n)).sort()).toEqual([
      'Armazon.tsx',
      'Cabecera.tsx',
      'EnlaceAlOriginal.tsx',
      'EtiquetaDePrueba.tsx',
      'Mensajes.tsx',
      'MetadatosDePagina.tsx',
      'PaginaDeTeletexto.tsx',
      'TecladoNumerico.tsx',
    ]);
  });

  it.each([
    ['hooks, estado o efectos', /preact\/hooks|preact\/compat|\buse[A-Z]\w*\(|\bcreateContext\b|\bComponent\b|\bcreateRef\b|\bref=/],
    ['DOM, foco o listeners', /\bdocument\b|\bwindow\b|\blocation\b|\bhistory\b|\.focus\(|addEventListener|querySelector|getElementById|innerHTML|dangerouslySetInnerHTML/],
    ['red, caché o almacenamiento', /\bfetch\(|XMLHttpRequest|\bcaches\b|serviceWorker|indexedDB|localStorage|sessionStorage|navigator\b/],
    ['temporizadores o reloj', /setTimeout|setInterval|requestAnimationFrame|Date\.now|new Date\(|performance\./],
    ['estilos en línea', /\bstyle\s*=|\bstyle:|<style|<script/],
    ['manejadores de teclado', /onKey(Down|Up|Press)|onkey(down|up|press)|\.key\b|keyCode|Escape|Backspace|BrowserBack\b(?!')/],
  ])('ninguna fuente usa %s', (_nombre, patron) => {
    for (const { nombre, codigo } of fuentes) expect(codigo, nombre).not.toMatch(patron);
  });

  it('ninguna fuente importa módulos de ingesta, trabajadores, el cargador de páginas ni la utilidad de pruebas', () => {
    for (const { nombre, codigo } of fuentes) {
      const importaciones = [...codigo.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1] as string);
      for (const origen of importaciones) {
        expect(origen, nombre).not.toMatch(/tools\/|workers\/|pageLoader|retry|vnodes|sanitize|verifier/);
      }
    }
  });

  it('solo las pruebas importan la utilidad de pruebas: ningún módulo de la aplicación la usa', () => {
    const raiz = new URL('../', import.meta.url);
    const todos = [...readdirSync(raiz), ...readdirSync(carpeta).map((n) => `shell/${n}`)].filter((n) => /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n) && n !== 'shell/vnodes.ts');
    for (const nombre of todos) expect(readFileSync(new URL(nombre, raiz), 'utf8'), nombre).not.toMatch(/vnodes/);
  });

  it('el texto de interfaz no se escribe en los componentes: todo literal de texto de una fuente es un nombre de clase, un atributo o un dígito', () => {
    for (const { nombre, codigo } of fuentes) {
      // Texto escrito directamente entre etiquetas JSX (`>Texto<`) o como hijo literal: solo el espacio entre hijos está permitido.
      const textoEnJsx = [...codigo.matchAll(/>([^<>{}\n]*[A-Za-zÁÉÍÓÚáéíóúñÑ][^<>{}\n]*)</g)].map((m) => m[1]);
      expect(textoEnJsx, nombre).toEqual([]);
    }
  });
});
