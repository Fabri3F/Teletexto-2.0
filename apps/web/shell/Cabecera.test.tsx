import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { cancel, entradaVacia, push, type EstadoEntrada } from '../nav/entryBuffer.ts';
import { historialVacio, visit } from '../nav/history.ts';
import { aplicarAccion } from '../teclas.ts';
import { ACCION_DE_ATRAS_EN_PANTALLA, Cabecera, ControlesDeNavegacion, NumeroDePagina } from './Cabecera.tsx';
import { aNodos, buscar, buscarUno, clasesDe, conClase, conEtiqueta, elementos, manejador, problemasDelArbol, textoDe, type Nodo, type NodoDeElemento } from './vnodes.ts';

// Tarea 7.4, bloque 5: cabecera, número de página y controles Inicio y Atrás (Requisitos 5.6 a 5.10, 6.5 y 18.4). Los textos esperados se escriben a mano.
const NO_DISPONIBLE = 'No disponible';

/** Un búfer con los dígitos dados (0, 1 o 2), construido con la misma máquina de estados que usa la aplicación. */
function entradaCon(digitos: string): EstadoEntrada {
  let estado = entradaVacia;
  for (const digito of digitos) estado = push(estado, digito, 1000).estado;
  return estado;
}

const numeroDe = (arbol: readonly Nodo[]): NodoDeElemento => buscarUno(arbol, conClase('cabecera__numero'));
const botones = (arbol: readonly Nodo[]): NodoDeElemento[] => buscar(arbol, conEtiqueta('button'));
const sinManejadores = { onInicio: () => undefined, onAtras: () => undefined };

describe('NumeroDePagina', () => {
  const dibujar = (numero: number | undefined, entrada: EstadoEntrada = entradaVacia) => aNodos(<NumeroDePagina numero={numero} entrada={entrada} />);

  it('con el búfer vacío muestra el número de la página actual (Requisito 5.10)', () => {
    const p = numeroDe(dibujar(101));
    expect(p.etiqueta).toBe('p');
    expect(clasesDe(p)).toEqual(['cabecera__numero']);
    expect(textoDe(p)).toBe('Número de página 101');
  });

  it('el prefijo para lectores de pantalla va en un span solo-lectores y el valor visible va aparte', () => {
    const p = numeroDe(dibujar(250));
    expect(p.hijos.map((h) => (h.tipo === 'texto' ? h.texto : `#${h.etiqueta}.${clasesDe(h).join(' ')}:${textoDe(h)}`))).toEqual([
      '#span.solo-lectores:Número de página',
      ' ',
      '250',
    ]);
  });

  it('es una región en vivo cortés y atómica: anuncia el prefijo junto con el valor', () => {
    const p = numeroDe(dibujar(101));
    expect(p.props['aria-live']).toBe('polite');
    expect(p.props['aria-atomic']).toBe('true');
  });

  it.each([
    ['1', '1 _ _'],
    ['12', '1 2 _'],
    ['01', '0 1 _'],
    ['00', '0 0 _'],
  ])('con los dígitos %s muestra %s con marcadores (Requisito 5.9) y el prefijo de lo que se ingresa', (digitos, esperado) => {
    const p = numeroDe(dibujar(101, entradaCon(digitos)));
    expect(textoDe(p)).toBe(`Número que se está ingresando ${esperado}`);
    expect(textoDe(buscarUno([p], conClase('solo-lectores')))).toBe('Número que se está ingresando');
  });

  it('al cancelar la entrada o vencer el plazo vuelve a mostrar el número de la página actual (Requisito 5.10)', () => {
    expect(textoDe(numeroDe(dibujar(101, cancel(entradaCon('12')))))).toBe('Número de página 101');
  });

  it.each([
    ['undefined', undefined],
    ['99', 99],
    ['1000', 1000],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['un decimal', 100.5],
    ['negativo', -101],
  ])('sin un número de página válido (%s) muestra "No disponible"', (_nombre, numero) => {
    expect(textoDe(numeroDe(dibujar(numero)))).toBe(`Número de página ${NO_DISPONIBLE}`);
  });

  it('con dígitos pendientes se muestran los dígitos aunque no haya número de página', () => {
    expect(textoDe(numeroDe(dibujar(undefined, entradaCon('7'))))).toBe('Número que se está ingresando 7 _ _');
  });

  it('el número de la página puede ser cualquiera de 100 a 999 (propiedad)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 999 }), (numero) => {
        expect(textoDe(numeroDe(dibujar(numero)))).toBe(`Número de página ${numero}`);
      }),
    );
  });

  // Oráculo independiente de entryBuffer.display: los dígitos separados por espacios y completados con `_` hasta tres.
  it('con 1 o 2 dígitos cualesquiera muestra los dígitos y los marcadores que faltan (propiedad)', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[0-9]{1,2}$/), fc.integer({ min: 100, max: 999 }), (digitos, numero) => {
        const esperado = [...digitos, ...'_'.repeat(3 - digitos.length)].join(' ');
        expect(textoDe(numeroDe(dibujar(numero, entradaCon(digitos))))).toBe(`Número que se está ingresando ${esperado}`);
      }),
    );
  });
});

describe('ControlesDeNavegacion', () => {
  it('son dos botones nativos, "Inicio" y luego "Atrás", con la clase aprobada y type="button"', () => {
    const arbol = aNodos(<ControlesDeNavegacion {...sinManejadores} />);
    const lista = botones(arbol);
    expect(elementos(arbol)).toHaveLength(2);
    expect(lista.map((b) => textoDe(b))).toEqual(['Inicio', 'Atrás']);
    for (const boton of lista) {
      expect(clasesDe(boton)).toEqual(['control']);
      expect(boton.props['type']).toBe('button');
      expect(Object.keys(boton.props).sort()).toEqual(['class', 'onClick', 'type']);
    }
  });

  it('"Atrás" nunca está desactivado: sin página anterior se pulsa igual y no cambia nada (Requisito 5.8)', () => {
    const [, atras] = botones(aNodos(<ControlesDeNavegacion {...sinManejadores} />));
    expect(atras?.props['disabled']).toBeUndefined();
    expect(atras?.props['aria-disabled']).toBeUndefined();
  });

  it('"Inicio" avisa sin argumentos', () => {
    const onInicio = vi.fn();
    const onAtras = vi.fn();
    const [inicio] = botones(aNodos(<ControlesDeNavegacion onInicio={onInicio} onAtras={onAtras} />));
    manejador(inicio as NodoDeElemento, 'onClick')({ tipo: 'evento de clic' });
    expect(onInicio).toHaveBeenCalledTimes(1);
    expect(onInicio).toHaveBeenCalledWith();
    expect(onAtras).not.toHaveBeenCalled();
  });

  it('"Atrás" avisa con la acción de BrowserBack y solo con ella', () => {
    const onInicio = vi.fn();
    const onAtras = vi.fn();
    const [, atras] = botones(aNodos(<ControlesDeNavegacion onInicio={onInicio} onAtras={onAtras} />));
    manejador(atras as NodoDeElemento, 'onClick')({ tipo: 'evento de clic' });
    expect(onAtras).toHaveBeenCalledTimes(1);
    expect(onAtras).toHaveBeenCalledWith({ tipo: 'atras', tecla: 'BrowserBack' });
    expect(onInicio).not.toHaveBeenCalled();
  });

  it('la acción de "Atrás" es la de BrowserBack: con dígitos pendientes descarta la entrada y retrocede (a diferencia de Backspace)', () => {
    const historial = visit(visit(historialVacio, 100), 101);
    const estado = { entrada: entradaCon('12'), historial };
    const pantalla = aplicarAccion(ACCION_DE_ATRAS_EN_PANTALLA, estado, 1000);
    expect(pantalla.efecto).toEqual({ tipo: 'navegar', numero: 100, motivo: 'atras' });
    expect(pantalla.entrada.digitos).toBe('');
    expect(pantalla.impedirPorDefecto).toBe(true);
    // La variante Backspace con los mismos dígitos no navega: por eso el botón no puede usarla.
    expect(aplicarAccion({ tipo: 'atras', tecla: 'Backspace' }, estado, 1000).efecto).toEqual({ tipo: 'ninguno' });
  });

  it('sin página anterior, la acción de "Atrás" no navega (Requisito 5.8) y la entrada pendiente se descarta', () => {
    const estado = { entrada: entradaCon('1'), historial: visit(historialVacio, 100) };
    const resultado = aplicarAccion(ACCION_DE_ATRAS_EN_PANTALLA, estado, 1000);
    expect(resultado.efecto).toEqual({ tipo: 'ninguno' });
    expect(resultado.entrada.digitos).toBe('');
  });

  it('la acción es un valor congelado: ningún manejador puede alterarla para los demás', () => {
    expect(Object.isFrozen(ACCION_DE_ATRAS_EN_PANTALLA)).toBe(true);
  });
});

describe('Cabecera', () => {
  const dibujar = (numero: number | undefined, entrada: EstadoEntrada = entradaVacia) =>
    aNodos(<Cabecera numero={numero} entrada={entrada} {...sinManejadores} />);

  it('es un header con la clase cabecera que contiene, en este orden, el número, "Inicio" y "Atrás"', () => {
    const arbol = dibujar(101);
    expect(arbol).toHaveLength(1);
    const header = buscarUno(arbol, conEtiqueta('header'));
    expect(clasesDe(header)).toEqual(['cabecera']);
    expect(Object.keys(header.props)).toEqual(['class']);
    expect(header.hijos.map((h) => (h.tipo === 'elemento' ? `${h.etiqueta}:${textoDe(h)}` : '#texto'))).toEqual([
      'p:Número de página 101',
      'button:Inicio',
      'button:Atrás',
    ]);
  });

  it('muestra el Número_de_Página en todas las páginas, también con la entrada en curso (Requisito 6.5)', () => {
    for (const numero of [100, 101, 200, 400, 999]) expect(textoDe(numeroDe(dibujar(numero)))).toBe(`Número de página ${numero}`);
    expect(textoDe(numeroDe(dibujar(101, entradaCon('4'))))).toBe('Número que se está ingresando 4 _ _');
  });

  it('solo usa las clases cabecera, cabecera__numero, control y solo-lectores', () => {
    const clases = [...new Set(elementos(dibujar(101)).flatMap(clasesDe))].sort();
    expect(clases).toEqual(['cabecera', 'cabecera__numero', 'control', 'solo-lectores']);
  });

  it('no produce nada prohibido ni tiene manejadores de teclado', () => {
    expect(problemasDelArbol(dibujar(101))).toEqual([]);
    for (const e of elementos(dibujar(101, entradaCon('12')))) {
      expect(Object.keys(e.props).filter((k) => /^onKey/i.test(k))).toEqual([]);
    }
  });

  it('los manejadores llegan a los botones', () => {
    const onInicio = vi.fn();
    const onAtras = vi.fn();
    const [inicio, atras] = botones(aNodos(<Cabecera numero={101} entrada={entradaVacia} onInicio={onInicio} onAtras={onAtras} />));
    manejador(inicio as NodoDeElemento, 'onClick')();
    manejador(atras as NodoDeElemento, 'onClick')();
    expect(onInicio).toHaveBeenCalledTimes(1);
    expect(onAtras).toHaveBeenCalledTimes(1);
  });
});
