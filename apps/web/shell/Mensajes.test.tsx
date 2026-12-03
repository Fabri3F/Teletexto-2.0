import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  MensajeDeCarga,
  MensajeDeDemora,
  MensajeDeErrorDeCarga,
  MensajeDeEstado,
  MensajeDeNavegacion,
  MensajeDePaginaNoEncontrada,
  TEXTO_DE_CARGA_DEMORADA,
  type AvisoDeNavegacion,
} from './Mensajes.tsx';
import { aNodos, buscar, buscarUno, clasesDe, conClase, conEtiqueta, elementos, manejador, problemasDelArbol, textoDe, type Nodo, type NodoDeElemento } from './vnodes.ts';

// Tarea 7.4, bloque 5: mensajes de estado (Requisitos 5.4, 5.5, 5.13, 6.8 y 14.9). Los textos esperados se escriben aquí a mano, no se importan de textos.ts.
const sinManejadores = { onInicio: () => undefined, onReintentar: () => undefined };
const conRol = (rol: string) => (e: NodoDeElemento) => e.props['role'] === rol;
const boton = (arbol: readonly Nodo[]): NodoDeElemento => buscarUno(arbol, conEtiqueta('button'));

describe('MensajeDeEstado (base)', () => {
  it('un mensaje de información: .mensaje con el texto dentro del elemento con rol, sin acciones', () => {
    const arbol = aNodos(<MensajeDeEstado variante="informacion" rol="status" titulo="Título" />);
    expect(arbol).toHaveLength(1);
    const mensaje = arbol[0] as NodoDeElemento;
    expect(mensaje.etiqueta).toBe('div');
    expect(clasesDe(mensaje)).toEqual(['mensaje']);
    expect(mensaje.hijos).toHaveLength(1);
    const texto = buscarUno(arbol, conRol('status'));
    expect(texto.hijos).toHaveLength(1);
    expect(clasesDe(buscarUno(arbol, conClase('mensaje__titulo')))).toEqual(['mensaje__titulo']);
    expect(buscarUno(arbol, conClase('mensaje__titulo')).etiqueta).toBe('p');
    expect(buscar(arbol, conClase('mensaje__acciones'))).toEqual([]);
  });

  it('un mensaje de error lleva además mensaje--error', () => {
    const arbol = aNodos(<MensajeDeEstado variante="error" rol="alert" titulo="Título" />);
    expect(clasesDe(arbol[0] as NodoDeElemento)).toEqual(['mensaje', 'mensaje--error']);
  });

  it('el detalle es un párrafo más dentro del elemento con rol, después del título', () => {
    const arbol = aNodos(<MensajeDeEstado variante="error" rol="alert" titulo="Título" detalle="Detalle" />);
    const texto = buscarUno(arbol, conRol('alert'));
    expect(texto.hijos.map((h) => (h.tipo === 'elemento' ? `${h.etiqueta}.${clasesDe(h).join(' ')}:${textoDe(h)}` : '#texto'))).toEqual(['p.mensaje__titulo:Título', 'p.:Detalle']);
  });

  it('las acciones van dentro de .mensaje__acciones y FUERA del elemento con rol', () => {
    const arbol = aNodos(
      <MensajeDeEstado
        variante="error"
        rol="alert"
        titulo="T"
        acciones={
          <button type="button" class="control">
            Acción
          </button>
        }
      />,
    );
    const mensaje = arbol[0] as NodoDeElemento;
    expect(mensaje.hijos.map((h) => (h.tipo === 'elemento' ? (h.props['role'] ?? clasesDe(h).join(' ')) : '#texto'))).toEqual(['alert', 'mensaje__acciones']);
    expect(buscar([buscarUno(arbol, conRol('alert'))], conEtiqueta('button'))).toEqual([]);
    expect(buscar([buscarUno(arbol, conClase('mensaje__acciones'))], conEtiqueta('button'))).toHaveLength(1);
  });

  it('el rol es el que se pidió y el título nunca es un encabezado', () => {
    for (const rol of ['alert', 'status'] as const) {
      const arbol = aNodos(<MensajeDeEstado variante="informacion" rol={rol} titulo="T" detalle="D" />);
      expect(buscar(arbol, conRol(rol))).toHaveLength(1);
      expect(buscar(arbol, (e) => /^h[1-6]$/.test(e.etiqueta))).toEqual([]);
    }
  });
});

describe('MensajeDePaginaNoEncontrada (Requisitos 5.4, 5.13 y 6.8)', () => {
  const dibujar = (onInicio: () => void = () => undefined) => aNodos(<MensajeDePaginaNoEncontrada onInicio={onInicio} />);

  it('es un mensaje de error con role="alert", el título y el detalle exactos', () => {
    const arbol = dibujar();
    expect(clasesDe(arbol[0] as NodoDeElemento)).toEqual(['mensaje', 'mensaje--error']);
    const texto = buscarUno(arbol, conRol('alert'));
    expect(textoDe(buscarUno([texto], conClase('mensaje__titulo')))).toBe('Página no encontrada');
    expect(textoDe(texto)).toBe('Página no encontradaEsa página no existe.');
    expect(buscar(arbol, conRol('status'))).toEqual([]);
  });

  it('ofrece volver a la Portada con un botón nativo de la clase control', () => {
    const arbol = dibujar();
    const volver = boton(arbol);
    expect(textoDe(volver)).toBe('Volver a Portada');
    expect(volver.props['type']).toBe('button');
    expect(clasesDe(volver)).toEqual(['control']);
    expect(Object.keys(volver.props).sort()).toEqual(['class', 'onClick', 'type']);
  });

  it('"Volver a Portada" avisa sin argumentos con el mismo manejador de Inicio', () => {
    const onInicio = vi.fn();
    manejador(boton(dibujar(onInicio)), 'onClick')({ tipo: 'evento de clic' });
    expect(onInicio).toHaveBeenCalledTimes(1);
    expect(onInicio).toHaveBeenCalledWith();
  });
});

describe('MensajeDeErrorDeCarga (Requisitos 5.5 y 14.9)', () => {
  const dibujar = (onReintentar: () => void = () => undefined) => aNodos(<MensajeDeErrorDeCarga onReintentar={onReintentar} />);

  it('es un mensaje de error con role="alert" que dice que no se pudo cargar y que no hay conexión ni contenido guardado', () => {
    const arbol = dibujar();
    expect(clasesDe(arbol[0] as NodoDeElemento)).toEqual(['mensaje', 'mensaje--error']);
    const texto = buscarUno(arbol, conRol('alert'));
    expect(textoDe(buscarUno([texto], conClase('mensaje__titulo')))).toBe('No se pudo cargar la página.');
    expect(textoDe(texto)).toBe('No se pudo cargar la página.No hay conexión ni contenido guardado para esta página.');
  });

  it('ofrece "Reintentar" con un botón nativo y no ofrece volver a la Portada', () => {
    const arbol = dibujar();
    const reintentar = boton(arbol);
    expect(textoDe(reintentar)).toBe('Reintentar');
    expect(reintentar.props['type']).toBe('button');
    expect(clasesDe(reintentar)).toEqual(['control']);
    expect(buscar(arbol, conEtiqueta('button'))).toHaveLength(1);
  });

  it('"Reintentar" avisa sin argumentos', () => {
    const onReintentar = vi.fn();
    manejador(boton(dibujar(onReintentar)), 'onClick')({ tipo: 'evento de clic' });
    expect(onReintentar).toHaveBeenCalledTimes(1);
    expect(onReintentar).toHaveBeenCalledWith();
  });
});

describe('MensajeDeCarga', () => {
  it('es un mensaje de información (sin mensaje--error) con role="status" y sin botones', () => {
    const arbol = aNodos(<MensajeDeCarga />);
    expect(clasesDe(arbol[0] as NodoDeElemento)).toEqual(['mensaje']);
    const texto = buscarUno(arbol, conRol('status'));
    expect(textoDe(texto)).toBe('Cargando la página');
    expect(buscar(arbol, conEtiqueta('button'))).toEqual([]);
    expect(buscar(arbol, conRol('alert'))).toEqual([]);
    expect(buscar(arbol, conClase('mensaje__acciones'))).toEqual([]);
  });
});

describe('MensajeDeDemora (decisión H4 del bloque 6, Requisito 5.5)', () => {
  const dibujar = (onReintentar: () => void = () => undefined) => aNodos(<MensajeDeDemora onReintentar={onReintentar} />);

  it('el texto es exactamente el aprobado y tiene 8 palabras (Requisito 18.7)', () => {
    expect(TEXTO_DE_CARGA_DEMORADA).toBe('La carga está tardando más de lo esperado.');
    expect(TEXTO_DE_CARGA_DEMORADA.split(/\s+/)).toHaveLength(8);
  });

  it('es un aviso de progreso: mensaje de información (sin mensaje--error) con role="status", no un error', () => {
    const arbol = dibujar();
    expect(clasesDe(arbol[0] as NodoDeElemento)).toEqual(['mensaje']);
    const texto = buscarUno(arbol, conRol('status'));
    expect(textoDe(texto)).toBe('La carga está tardando más de lo esperado.');
    expect(buscar(arbol, conRol('alert'))).toEqual([]);
    expect(textoDe(buscarUno(arbol, conClase('mensaje__titulo')))).toBe('La carga está tardando más de lo esperado.');
  });

  it('no afirma que la carga falló ni dice que no hay conexión: la carga sigue en curso', () => {
    const texto = textoDe(dibujar());
    expect(texto).not.toMatch(/no se pudo|no hay conexión|sin conexión|error|falló/i);
  });

  it('ofrece "Reintentar" con un botón nativo fuera del elemento con rol, y no ofrece volver a la Portada', () => {
    const arbol = dibujar();
    const reintentar = boton(arbol);
    expect(textoDe(reintentar)).toBe('Reintentar');
    expect(reintentar.props['type']).toBe('button');
    expect(clasesDe(reintentar)).toEqual(['control']);
    expect(buscar(arbol, conEtiqueta('button'))).toHaveLength(1);
    expect(buscar([buscarUno(arbol, conRol('status'))], conEtiqueta('button'))).toEqual([]);
  });

  it('"Reintentar" avisa sin argumentos', () => {
    const onReintentar = vi.fn();
    manejador(boton(dibujar(onReintentar)), 'onClick')({ tipo: 'evento de clic' });
    expect(onReintentar).toHaveBeenCalledTimes(1);
    expect(onReintentar).toHaveBeenCalledWith();
  });
});

describe('MensajeDeNavegacion', () => {
  const dibujar = (aviso: AvisoDeNavegacion, manejadores = sinManejadores) => aNodos(<MensajeDeNavegacion aviso={aviso} {...manejadores} />);

  it.each([
    ['cargando', 'status', 'Cargando la página'],
    ['demora', 'status', 'La carga está tardando más de lo esperado.'],
    ['no_encontrada', 'alert', 'Página no encontrada'],
    ['error_de_carga', 'alert', 'No se pudo cargar la página.'],
  ] as const)('el aviso %s pinta un único mensaje con rol %s y título "%s"', (tipo, rol, titulo) => {
    const arbol = dibujar({ tipo });
    expect(buscar(arbol, conClase('mensaje'))).toHaveLength(1);
    expect(buscar(arbol, conRol(rol))).toHaveLength(1);
    expect(buscar(arbol, conRol(rol === 'alert' ? 'status' : 'alert'))).toEqual([]);
    expect(textoDe(buscarUno(arbol, conClase('mensaje__titulo')))).toBe(titulo);
  });

  it('cada aviso conecta su botón con el manejador que le corresponde', () => {
    const onInicio = vi.fn();
    const onReintentar = vi.fn();
    manejador(boton(dibujar({ tipo: 'no_encontrada' }, { onInicio, onReintentar })), 'onClick')();
    expect(onInicio).toHaveBeenCalledTimes(1);
    expect(onReintentar).not.toHaveBeenCalled();
    manejador(boton(dibujar({ tipo: 'error_de_carga' }, { onInicio, onReintentar })), 'onClick')();
    expect(onInicio).toHaveBeenCalledTimes(1);
    expect(onReintentar).toHaveBeenCalledTimes(1);
    manejador(boton(dibujar({ tipo: 'demora' }, { onInicio, onReintentar })), 'onClick')();
    expect(onInicio).toHaveBeenCalledTimes(1);
    expect(onReintentar).toHaveBeenCalledTimes(2);
  });

  it('solo los errores usan mensaje--error; los errores y la demora llevan un botón y la carga no', () => {
    fc.assert(
      fc.property(fc.constantFrom<AvisoDeNavegacion['tipo']>('cargando', 'demora', 'no_encontrada', 'error_de_carga'), (tipo) => {
        const arbol = dibujar({ tipo });
        const esError = tipo === 'no_encontrada' || tipo === 'error_de_carga';
        expect(clasesDe(arbol[0] as NodoDeElemento).includes('mensaje--error')).toBe(esError);
        expect(buscar(arbol, conEtiqueta('button'))).toHaveLength(tipo === 'cargando' ? 0 : 1);
        expect(problemasDelArbol(arbol)).toEqual([]);
        for (const e of elementos(arbol)) expect(Object.keys(e.props).filter((k) => /^onKey/i.test(k))).toEqual([]);
      }),
    );
  });

  it('usa solo clases aprobadas de los mensajes y de los controles', () => {
    const usadas = new Set(
      (['cargando', 'demora', 'no_encontrada', 'error_de_carga'] as const).flatMap((tipo) => elementos(dibujar({ tipo })).flatMap(clasesDe)),
    );
    expect([...usadas].sort()).toEqual(['control', 'mensaje', 'mensaje--error', 'mensaje__acciones', 'mensaje__titulo']);
  });
});
