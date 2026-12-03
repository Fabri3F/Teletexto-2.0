import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { entradaVacia, push, type EstadoEntrada } from '../nav/entryBuffer.ts';
import { DIGITOS_DEL_TECLADO, TecladoNumerico } from './TecladoNumerico.tsx';
import { aNodos, buscar, buscarUno, clasesDe, conClase, conEtiqueta, elementos, manejador, problemasDelArbol, textoDe, type NodoDeElemento } from './vnodes.ts';

// Tarea 7.4, bloque 5: teclado numérico en pantalla (Requisitos 5.1, 6.2, 6.4 y 18.2). Los textos esperados se escriben a mano.
const dibujar = (onDigito: (digito: string) => void = () => undefined) => aNodos(<TecladoNumerico onDigito={onDigito} />);
const teclas = (onDigito?: (digito: string) => void): NodoDeElemento[] => buscar(dibujar(onDigito), conEtiqueta('button'));

describe('TecladoNumerico: estructura', () => {
  it('es un grupo con nombre accesible y la clase teclado, y no un fieldset', () => {
    const arbol = dibujar();
    expect(arbol).toHaveLength(1);
    const grupo = buscarUno(arbol, conClase('teclado'));
    expect(grupo.etiqueta).toBe('div');
    expect(grupo.props['role']).toBe('group');
    expect(grupo.props['aria-label']).toBe('Teclado numérico');
    expect(clasesDe(grupo)).toEqual(['teclado']);
    expect(buscar(arbol, conEtiqueta('fieldset'))).toEqual([]);
  });

  it('tiene exactamente diez botones nativos, del 1 al 9 y luego el 0 (Requisito 5.1)', () => {
    const lista = teclas();
    expect(lista).toHaveLength(10);
    expect(lista.map((b) => textoDe(b))).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']);
    expect(DIGITOS_DEL_TECLADO).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']);
    expect(new Set(lista.map((b) => textoDe(b))).size).toBe(10);
  });

  it('todos los botones son type="button" con la clase tecla, y solo el 0 lleva tecla--cero', () => {
    for (const boton of teclas()) {
      expect(boton.props['type']).toBe('button');
      const esCero = textoDe(boton) === '0';
      expect(clasesDe(boton)).toEqual(esCero ? ['tecla', 'tecla--cero'] : ['tecla']);
      expect(Object.keys(boton.props).sort()).toEqual(['class', 'onClick', 'type']);
    }
    expect(buscar(dibujar(), conClase('tecla--cero'))).toHaveLength(1);
  });

  it('no hay botones de cancelar ni de confirmar: el grupo solo contiene los diez botones con un dígito', () => {
    const grupo = buscarUno(dibujar(), conClase('teclado'));
    expect(grupo.hijos).toHaveLength(10);
    expect(grupo.hijos.every((h) => h.tipo === 'elemento' && h.etiqueta === 'button' && /^[0-9]$/.test(textoDe(h)))).toBe(true);
  });

  it('cada botón tiene una clave propia (el dígito) para que Preact los conserve', () => {
    const grupo = (TecladoNumerico({ onDigito: () => undefined }).props as { children: Array<{ key: unknown }> }).children;
    expect(grupo.map((b) => b.key)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']);
  });

  it('solo usa las clases teclado, tecla y tecla--cero y no produce nada prohibido ni manejadores de teclado', () => {
    const arbol = dibujar();
    expect([...new Set(elementos(arbol).flatMap(clasesDe))].sort()).toEqual(['tecla', 'tecla--cero', 'teclado']);
    expect(problemasDelArbol(arbol)).toEqual([]);
    for (const e of elementos(arbol)) expect(Object.keys(e.props).filter((k) => /^onKey/i.test(k))).toEqual([]);
  });
});

describe('TecladoNumerico: manejadores', () => {
  it.each(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'])('el botón %s llama a onDigito con ese dígito y nada más', (digito) => {
    const onDigito = vi.fn();
    const boton = teclas(onDigito).find((b) => textoDe(b) === digito) as NodoDeElemento;
    manejador(boton, 'onClick')({ tipo: 'evento de clic', currentTarget: boton });
    expect(onDigito).toHaveBeenCalledTimes(1);
    expect(onDigito).toHaveBeenCalledWith(digito);
  });

  it('un clic en un botón no llama a onDigito con otros dígitos (propiedad: una secuencia de clics llega en el mismo orden)', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 9 }), { maxLength: 30 }), (secuencia) => {
        const recibidos: string[] = [];
        const lista = teclas((d) => recibidos.push(d));
        for (const n of secuencia) manejador(lista.find((b) => textoDe(b) === String(n)) as NodoDeElemento, 'onClick')({});
        expect(recibidos).toEqual(secuencia.map(String));
      }),
    );
  });

  it('el texto del botón es el dígito que envía (lo que se ve es lo que se escribe)', () => {
    const recibidos: string[] = [];
    const lista = teclas((d) => recibidos.push(d));
    for (const boton of lista) manejador(boton, 'onClick')({});
    expect(recibidos).toEqual(lista.map((b) => textoDe(b)));
  });

  it('tres clics forman el número de página con la misma máquina de dígitos que el teclado físico (Requisito 5.1)', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 3, maxLength: 3 }), (digitos) => {
        let estado: EstadoEntrada = entradaVacia;
        let solicitud: number | undefined;
        const lista = teclas((d) => {
          const resultado = push(estado, d, 1000);
          estado = resultado.estado;
          solicitud = resultado.solicitud;
        });
        for (const n of digitos) manejador(lista.find((b) => textoDe(b) === String(n)) as NodoDeElemento, 'onClick')({});
        expect(solicitud).toBe(Number(digitos.join('')));
        expect(estado.digitos).toBe('');
      }),
    );
  });
});
