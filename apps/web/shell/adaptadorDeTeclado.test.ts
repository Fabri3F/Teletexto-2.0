import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { entradaVacia, push, type EstadoEntrada } from '../nav/entryBuffer.ts';
import { historialVacio, visit, type Historial } from '../nav/history.ts';
import {
  crearAdaptadorDeFoco,
  crearManejadorDeTeclado,
  crearPuertoDeTeclado,
  descriptorDeElemento,
  origenDeFocoDe,
  type DocumentoDeTeclado,
  type ElementoDeDocumento,
  type EventoDeTeclaDelNavegador,
} from './adaptadorDeTeclado.ts';
import type { EventoShell } from './estadoShell.ts';

// Tarea 7.4, bloque 6: el adaptador del teclado y del foco, con un DOM simulado mínimo (sin dependencias nuevas).
interface OpcionesDeElemento {
  readonly atributos?: Readonly<Record<string, string>>;
  readonly clases?: readonly string[];
  readonly padre?: ElementoFalso;
  readonly rect?: { x: number; y: number; width: number; height: number };
  readonly editable?: boolean;
  readonly desactivado?: boolean;
}

class ElementoFalso implements ElementoDeDocumento {
  readonly tagName: string;
  readonly atributos: Record<string, string>;
  readonly clases: readonly string[];
  readonly padre: ElementoFalso | undefined;
  readonly rect: { x: number; y: number; width: number; height: number };
  readonly isContentEditable: boolean | undefined;
  readonly disabled: boolean | undefined;
  readonly enfocado = vi.fn();
  documento: DocumentoFalso | undefined;

  constructor(tagName: string, opciones: OpcionesDeElemento = {}) {
    this.tagName = tagName;
    this.atributos = { ...opciones.atributos };
    this.clases = opciones.clases ?? [];
    this.padre = opciones.padre;
    this.rect = opciones.rect ?? { x: 0, y: 0, width: 10, height: 10 };
    this.isContentEditable = opciones.editable;
    this.disabled = opciones.desactivado;
  }
  getAttribute(nombre: string): string | null {
    return Object.hasOwn(this.atributos, nombre) ? (this.atributos[nombre] as string) : null;
  }
  hasAttribute(nombre: string): boolean {
    return Object.hasOwn(this.atributos, nombre);
  }
  closest(selector: string): ElementoFalso | null {
    const clases = selector.split(',').map((s) => s.trim().replace(/^\./, ''));
    for (let el: ElementoFalso | undefined = this; el !== undefined; el = el.padre) if (clases.some((c) => el?.clases.includes(c))) return el;
    return null;
  }
  focus(): void {
    this.enfocado();
    if (this.documento !== undefined) this.documento.activeElement = this;
  }
  getBoundingClientRect(): { x: number; y: number; width: number; height: number } {
    return this.rect;
  }
}

class DocumentoFalso implements DocumentoDeTeclado {
  activeElement: ElementoFalso | null = null;
  readonly escuchas = new Map<string, Set<(evento: EventoDeTeclaDelNavegador) => void>>();
  readonly elementos: readonly ElementoFalso[];
  constructor(elementos: readonly ElementoFalso[] = []) {
    this.elementos = elementos;
    for (const e of elementos) e.documento = this;
  }
  querySelectorAll(): ArrayLike<ElementoDeDocumento> {
    return this.elementos;
  }
  addEventListener(tipo: 'keydown', manejador: (evento: EventoDeTeclaDelNavegador) => void): void {
    const set = this.escuchas.get(tipo) ?? new Set();
    set.add(manejador);
    this.escuchas.set(tipo, set);
  }
  removeEventListener(tipo: 'keydown', manejador: (evento: EventoDeTeclaDelNavegador) => void): void {
    this.escuchas.get(tipo)?.delete(manejador);
  }
}

const boton = (opciones: OpcionesDeElemento = {}) => new ElementoFalso('BUTTON', opciones);
const evento = (key: string, extra: Partial<EventoDeTeclaDelNavegador> = {}) => ({ key, preventDefault: vi.fn(), ...extra });

describe('descriptorDeElemento', () => {
  it('traduce un botón, un enlace con href, un campo y un elemento editable', () => {
    expect(descriptorDeElemento(boton())).toEqual({ etiqueta: 'BUTTON', rol: null, tipo: null, tabindex: null, editable: false, desactivado: false, tieneHref: false });
    expect(descriptorDeElemento(new ElementoFalso('A', { atributos: { href: '/x' } }))).toMatchObject({ etiqueta: 'A', tieneHref: true });
    expect(descriptorDeElemento(new ElementoFalso('INPUT', { atributos: { type: 'text' } }))).toMatchObject({ etiqueta: 'INPUT', tipo: 'text' });
    expect(descriptorDeElemento(new ElementoFalso('DIV', { editable: true }))).toMatchObject({ editable: true });
    expect(descriptorDeElemento(new ElementoFalso('DIV', { atributos: { role: 'textbox' } }))).toMatchObject({ rol: 'textbox' });
  });

  it('el tabindex solo cuenta si es un número', () => {
    const tabindex = (valor: string) => descriptorDeElemento(new ElementoFalso('DIV', { atributos: { tabindex: valor } })).tabindex;
    expect(tabindex('-1')).toBe(-1);
    expect(tabindex('0')).toBe(0);
    expect(tabindex('3')).toBe(3);
    for (const invalido of ['', ' ', 'abc', 'NaN']) expect(tabindex(invalido)).toBeNull();
    expect(descriptorDeElemento(new ElementoFalso('DIV')).tabindex).toBeNull();
  });

  it('un elemento desactivado lo es por la propiedad o por el atributo', () => {
    expect(descriptorDeElemento(boton({ desactivado: true })).desactivado).toBe(true);
    expect(descriptorDeElemento(boton({ atributos: { disabled: '' } })).desactivado).toBe(true);
    expect(descriptorDeElemento(boton()).desactivado).toBe(false);
  });
});

describe('origenDeFocoDe', () => {
  const mensaje = new ElementoFalso('DIV', { clases: ['mensaje', 'mensaje--error'] });
  const acciones = new ElementoFalso('DIV', { clases: ['mensaje__acciones'], padre: mensaje });
  const cabecera = new ElementoFalso('HEADER', { clases: ['cabecera'] });
  const teclado = new ElementoFalso('DIV', { clases: ['teclado'] });
  const principal = new ElementoFalso('MAIN', { clases: [] });

  it('sin foco o con el foco en el cuerpo: otro', () => {
    expect(origenDeFocoDe(null)).toBe('otro');
    expect(origenDeFocoDe(new ElementoFalso('BODY'))).toBe('otro');
    expect(origenDeFocoDe(new ElementoFalso('body'))).toBe('otro');
  });

  it('un botón dentro de un mensaje: mensaje', () => {
    expect(origenDeFocoDe(boton({ padre: acciones }))).toBe('mensaje');
    expect(origenDeFocoDe(boton({ padre: mensaje }))).toBe('mensaje');
  });

  it('un control de la cabecera o del teclado en pantalla: persistente', () => {
    expect(origenDeFocoDe(boton({ padre: cabecera }))).toBe('persistente');
    expect(origenDeFocoDe(boton({ padre: teclado }))).toBe('persistente');
  });

  it('main y el contenido de la página (también los enlaces): otro', () => {
    expect(origenDeFocoDe(principal)).toBe('otro');
    expect(origenDeFocoDe(new ElementoFalso('A', { atributos: { href: 'https://x.pe' }, padre: principal }))).toBe('otro');
  });
});

describe('crearAdaptadorDeFoco', () => {
  const a = boton({ rect: { x: 0, y: 0, width: 40, height: 20 } });
  const b = boton({ rect: { x: 100, y: 0, width: 40, height: 20 } });
  const c = boton({ rect: { x: 0, y: 100, width: 40, height: 20 } });

  it('los controles son los elementos enfocables y visibles, en orden de documento, con la posición como identificador', () => {
    const noEnfocables = [
      new ElementoFalso('DIV'),
      new ElementoFalso('MAIN', { atributos: { tabindex: '-1' } }),
      boton({ desactivado: true }),
    ];
    const enlace = new ElementoFalso('A', { atributos: { href: '/x' }, rect: { x: 200, y: 0, width: 30, height: 20 } });
    const documento = new DocumentoFalso([noEnfocables[0] as ElementoFalso, a, noEnfocables[1] as ElementoFalso, b, noEnfocables[2] as ElementoFalso, enlace, c]);
    const controles = crearAdaptadorDeFoco(documento).controles();
    // Los que no son controles (un div, main con tabindex -1, un botón desactivado) no están en la lista.
    expect(controles.map((x) => x.id)).toEqual(['0', '1', '2', '3']);
    expect(controles[0]).toEqual({ id: '0', rect: { x: 0, y: 0, ancho: 40, alto: 20 } });
    expect(controles[2]).toEqual({ id: '2', rect: { x: 200, y: 0, ancho: 30, alto: 20 } });
  });

  it('busca los candidatos con un selector que incluye botones, enlaces con href, campos, listas, resúmenes y elementos con tabindex, contenteditable o rol', () => {
    const documento = new DocumentoFalso([a]);
    const consulta = vi.spyOn(documento, 'querySelectorAll');
    crearAdaptadorDeFoco(documento).controles();
    const selector = String((consulta.mock.calls[0] as unknown as [string] | undefined)?.[0]);
    for (const parte of ['a[href]', 'area[href]', 'button', 'input', 'select', 'textarea', 'summary', '[tabindex]', '[contenteditable]', '[role]']) expect(selector.split(',').map((s) => s.trim())).toContain(parte);
  });

  it('idEnfocado dice cuál de los controles tiene el foco y undefined si es otro elemento', () => {
    const documento = new DocumentoFalso([a, b, c]);
    const adaptador = crearAdaptadorDeFoco(documento);
    expect(adaptador.idEnfocado()).toBeUndefined();
    documento.activeElement = b;
    expect(adaptador.idEnfocado()).toBe('1');
    documento.activeElement = new ElementoFalso('MAIN');
    expect(adaptador.idEnfocado()).toBeUndefined();
  });

  it('enfocar llama a focus() del control elegido y a ningún otro', () => {
    const documento = new DocumentoFalso([a, b, c]);
    const adaptador = crearAdaptadorDeFoco(documento);
    adaptador.controles();
    adaptador.enfocar('2');
    expect(c.enfocado).toHaveBeenCalledTimes(1);
    expect(a.enfocado).not.toHaveBeenCalled();
    expect(b.enfocado).not.toHaveBeenCalled();
    expect(documento.activeElement).toBe(c);
  });
});

describe('crearPuertoDeTeclado', () => {
  it('la clase del objetivo sale del descriptor del elemento con el foco', () => {
    const documento = new DocumentoFalso();
    const puerto = crearPuertoDeTeclado(documento);
    expect(puerto.claseDelObjetivo()).toBe('otro');
    documento.activeElement = boton();
    expect(puerto.claseDelObjetivo()).toBe('interactivo');
    documento.activeElement = new ElementoFalso('INPUT', { atributos: { type: 'text' } });
    expect(puerto.claseDelObjetivo()).toBe('entrada');
    documento.activeElement = new ElementoFalso('DIV', { editable: true });
    expect(puerto.claseDelObjetivo()).toBe('entrada');
    documento.activeElement = new ElementoFalso('MAIN', { atributos: { tabindex: '-1' } });
    expect(puerto.claseDelObjetivo()).toBe('otro');
  });

  it('instalar escucha keydown y devuelve la baja que deja de escuchar exactamente ese manejador', () => {
    const documento = new DocumentoFalso();
    const puerto = crearPuertoDeTeclado(documento);
    const manejador = vi.fn();
    const baja = puerto.instalar(manejador);
    expect(documento.escuchas.get('keydown')?.has(manejador)).toBe(true);
    expect(documento.escuchas.get('keydown')?.size).toBe(1);
    baja();
    expect(documento.escuchas.get('keydown')?.size).toBe(0);
  });
});

describe('crearManejadorDeTeclado', () => {
  const con = (digitos: string): EstadoEntrada => [...digitos].reduce<EstadoEntrada>((estado, d) => push(estado, d, 1000).estado, entradaVacia);
  const conHistorial = (...paginas: number[]): Historial => paginas.reduce<Historial>((h, n) => visit(h, n), historialVacio);

  function crear(opciones: { entrada?: EstadoEntrada; historial?: Historial; activo?: ElementoFalso | null; elementos?: ElementoFalso[] } = {}) {
    const documento = new DocumentoFalso(opciones.elementos ?? []);
    documento.activeElement = opciones.activo ?? null;
    const despachar = vi.fn<(e: EventoShell) => void>();
    const manejador = crearManejadorDeTeclado({
      puerto: crearPuertoDeTeclado(documento),
      estado: () => ({ entrada: opciones.entrada ?? entradaVacia, historial: opciones.historial ?? conHistorial(100, 101) }),
      ahora: () => 1000,
      despachar,
    });
    return { documento, despachar, manejador };
  }
  const accion = (despachar: { mock: { calls: unknown[][] } }, n = 0) => despachar.mock.calls[n]?.[0] as Extract<EventoShell, { tipo: 'accion' }>;

  it('un dígito con el foco en el cuerpo se despacha sin impedir su efecto', () => {
    const { manejador, despachar } = crear();
    const e = evento('5');
    manejador(e);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(despachar).toHaveBeenCalledTimes(1);
    expect(accion(despachar)).toMatchObject({ tipo: 'accion', origen: 'otro', ahora: 1000 });
    expect(accion(despachar).resultado.entrada.digitos).toBe('5');
  });

  it('un dígito con el foco en un botón se atiende como dígito (no activa el botón)', () => {
    const { manejador, despachar } = crear({ activo: boton() });
    const e = evento('5');
    manejador(e);
    expect(accion(despachar).resultado.entrada.digitos).toBe('5');
    expect(e.preventDefault).not.toHaveBeenCalled();
  });

  it('el tercer dígito pide la página', () => {
    const { manejador, despachar } = crear({ entrada: con('10') });
    manejador(evento('1'));
    expect(accion(despachar).resultado.efecto).toEqual({ tipo: 'navegar', numero: 101, motivo: 'digitos' });
  });

  it.each([
    ['Enter en un botón', 'Enter', boton()],
    ['Enter en un enlace', 'Enter', new ElementoFalso('A', { atributos: { href: '/x' } })],
  ])('%s no se intercepta: es la activación nativa', (_n, tecla, activo) => {
    const { manejador, despachar } = crear({ activo });
    const e = evento(tecla);
    manejador(e);
    expect(despachar).not.toHaveBeenCalled();
    expect(e.preventDefault).not.toHaveBeenCalled();
  });

  it('Enter fuera de un control es "confirmar" sin efecto y sin impedir nada', () => {
    const { manejador, despachar } = crear();
    const e = evento('Enter');
    manejador(e);
    expect(accion(despachar).resultado.efecto).toEqual({ tipo: 'ninguno' });
    expect(e.preventDefault).not.toHaveBeenCalled();
  });

  it.each([
    ['un campo de texto', new ElementoFalso('INPUT', { atributos: { type: 'text' } })],
    ['un área de texto', new ElementoFalso('TEXTAREA')],
    ['una lista', new ElementoFalso('SELECT')],
    ['un elemento editable', new ElementoFalso('DIV', { editable: true })],
    ['un rol de cuadro de texto', new ElementoFalso('DIV', { atributos: { role: 'textbox' } })],
  ])('con el foco en %s ninguna tecla se intercepta', (_n, activo) => {
    for (const tecla of ['0', '5', 'Enter', 'Escape', 'Home', 'Backspace', 'BrowserBack', 'ArrowDown', 'ArrowLeft']) {
      const { manejador, despachar } = crear({ activo, entrada: con('1'), elementos: [boton(), boton()] });
      const e = evento(tecla);
      manejador(e);
      expect(despachar).not.toHaveBeenCalled();
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Alt', { altKey: true }],
    ['Meta', { metaKey: true }],
    ['Shift', { shiftKey: true }],
    ['una composición IME', { isComposing: true }],
    ['un evento ya atendido por otro', { defaultPrevented: true }],
  ])('con %s no se intercepta ninguna tecla', (_n, extra) => {
    for (const tecla of ['5', 'Backspace', 'Home', 'Escape', 'ArrowRight', 'BrowserBack']) {
      const { manejador, despachar } = crear({ entrada: con('1') });
      const e = evento(tecla, extra);
      manejador(e);
      expect(despachar).not.toHaveBeenCalled();
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
  });

  it('una tecla mantenida pulsada no se repite, salvo las flechas', () => {
    const { manejador, despachar } = crear({ entrada: con('1'), elementos: [boton(), boton()] });
    for (const tecla of ['5', 'Backspace', 'Home', 'Escape', 'Enter']) manejador(evento(tecla, { repeat: true }));
    expect(despachar).not.toHaveBeenCalled();
    manejador(evento('ArrowDown', { repeat: true }));
    expect(despachar).toHaveBeenCalledTimes(1);
  });

  it('una tecla que la aplicación no conoce no se intercepta', () => {
    const { manejador, despachar } = crear();
    for (const tecla of ['a', 'Tab', ' ', 'F5', 'PageDown', 'GoBack']) {
      const e = evento(tecla);
      manejador(e);
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
    expect(despachar).not.toHaveBeenCalled();
  });

  describe('Atrás (Backspace y BrowserBack)', () => {
    it('sin dígitos y con página anterior, las dos retroceden y se atienden', () => {
      for (const tecla of ['Backspace', 'BrowserBack']) {
        const { manejador, despachar } = crear();
        const e = evento(tecla);
        manejador(e);
        expect(accion(despachar).resultado.efecto).toEqual({ tipo: 'navegar', numero: 100, motivo: 'atras' });
        expect(e.preventDefault).toHaveBeenCalledTimes(1);
      }
    });

    it('con dígitos pendientes, Backspace no navega ni borra, pero se atiende (el navegador tampoco retrocede)', () => {
      const { manejador, despachar } = crear({ entrada: con('12') });
      const e = evento('Backspace');
      manejador(e);
      expect(accion(despachar).resultado.efecto).toEqual({ tipo: 'ninguno' });
      expect(accion(despachar).resultado.entrada.digitos).toBe('12');
      expect(e.preventDefault).toHaveBeenCalledTimes(1);
    });

    it('con dígitos pendientes, BrowserBack los descarta y retrocede', () => {
      const { manejador, despachar } = crear({ entrada: con('12') });
      const e = evento('BrowserBack');
      manejador(e);
      expect(accion(despachar).resultado.efecto).toEqual({ tipo: 'navegar', numero: 100, motivo: 'atras' });
      expect(accion(despachar).resultado.entrada.digitos).toBe('');
      expect(e.preventDefault).toHaveBeenCalledTimes(1);
    });

    it('sin página anterior no navega (Requisito 5.8), pero la tecla se atiende', () => {
      for (const tecla of ['Backspace', 'BrowserBack']) {
        const { manejador, despachar } = crear({ historial: conHistorial(100) });
        const e = evento(tecla);
        manejador(e);
        expect(accion(despachar).resultado.efecto).toEqual({ tipo: 'ninguno' });
        expect(e.preventDefault).toHaveBeenCalledTimes(1);
      }
    });
  });

  it('Home va a la Portada y descarta los dígitos pendientes', () => {
    const { manejador, despachar } = crear({ entrada: con('12') });
    const e = evento('Home');
    manejador(e);
    expect(accion(despachar).resultado.efecto).toEqual({ tipo: 'navegar', numero: 100, motivo: 'inicio' });
    expect(accion(despachar).resultado.entrada.digitos).toBe('');
    expect(e.preventDefault).toHaveBeenCalledTimes(1);
  });

  it('Escape descarta los dígitos pendientes y se atiende; sin dígitos no se intercepta', () => {
    const con1 = crear({ entrada: con('1') });
    const e1 = evento('Escape');
    con1.manejador(e1);
    expect(accion(con1.despachar).resultado.entrada.digitos).toBe('');
    expect(e1.preventDefault).toHaveBeenCalledTimes(1);
    const sin = crear();
    const e2 = evento('Escape');
    sin.manejador(e2);
    expect(e2.preventDefault).not.toHaveBeenCalled();
  });

  describe('las flechas', () => {
    const izquierda = boton({ rect: { x: 0, y: 0, width: 40, height: 20 } });
    const derecha = boton({ rect: { x: 100, y: 0, width: 40, height: 20 } });
    const abajo = boton({ rect: { x: 0, y: 100, width: 40, height: 20 } });

    it('con un destino enfocable mueven el foco, impiden el desplazamiento y avisan', () => {
      const { manejador, despachar, documento } = crear({ elementos: [izquierda, derecha, abajo], activo: izquierda });
      const e = evento('ArrowRight');
      manejador(e);
      expect(derecha.enfocado).toHaveBeenCalledTimes(1);
      expect(documento.activeElement).toBe(derecha);
      expect(e.preventDefault).toHaveBeenCalledTimes(1);
      expect(accion(despachar).resultado.efecto).toEqual({ tipo: 'mover_foco', direccion: 'derecha' });
    });

    it('sin destino no se intercepta la flecha: la página se puede desplazar', () => {
      const { manejador, documento } = crear({ elementos: [izquierda, derecha, abajo], activo: derecha });
      const e = evento('ArrowRight');
      manejador(e);
      expect(e.preventDefault).not.toHaveBeenCalled();
      for (const control of [izquierda, derecha, abajo]) expect(control.enfocado).not.toHaveBeenCalled();
      expect(documento.activeElement).toBe(derecha);
    });

    it('sin ningún control en la página la flecha tampoco se intercepta', () => {
      const { manejador } = crear({ elementos: [] });
      const e = evento('ArrowDown');
      manejador(e);
      expect(e.preventDefault).not.toHaveBeenCalled();
    });

    it('un control sin tamaño (oculto) no recibe el foco con las flechas', () => {
      const a = boton({ rect: { x: 0, y: 0, width: 40, height: 20 } });
      const oculto = boton({ rect: { x: 50, y: 0, width: 0, height: 0 } });
      const b = boton({ rect: { x: 100, y: 0, width: 40, height: 20 } });
      const { manejador } = crear({ elementos: [a, oculto, b], activo: a });
      manejador(evento('ArrowRight'));
      expect(oculto.enfocado).not.toHaveBeenCalled();
      expect(b.enfocado).toHaveBeenCalledTimes(1);
    });

    it('sin un control con el foco, cualquier flecha lleva al primer control (la entrada al recorrido con el mando)', () => {
      for (const flecha of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
        const a = boton({ rect: { x: 0, y: 0, width: 40, height: 20 } });
        const b = boton({ rect: { x: 100, y: 0, width: 40, height: 20 } });
        const { manejador } = crear({ elementos: [a, b], activo: null });
        const e = evento(flecha);
        manejador(e);
        expect(a.enfocado).toHaveBeenCalledTimes(1);
        expect(b.enfocado).not.toHaveBeenCalled();
        expect(e.preventDefault).toHaveBeenCalledTimes(1);
      }
    });

    it('el origen del foco que se despacha es el que había ANTES de mover el foco', () => {
      const cabecera = new ElementoFalso('HEADER', { clases: ['cabecera'] });
      const enCabecera = boton({ padre: cabecera, rect: { x: 0, y: 0, width: 40, height: 20 } });
      const enContenido = boton({ rect: { x: 100, y: 0, width: 40, height: 20 } });
      const { manejador, despachar } = crear({ elementos: [enCabecera, enContenido], activo: enCabecera });
      manejador(evento('ArrowRight'));
      expect(accion(despachar).origen).toBe('persistente');
    });

    it('un teclado en pantalla de 3 columnas se recorre con las flechas hasta el 0 (todas las teclas son alcanzables)', () => {
      const teclas = Array.from({ length: 10 }, (_, i) => {
        const digito = i < 9 ? i + 1 : 0;
        const fila = Math.floor(i / 3);
        const columna = i < 9 ? i % 3 : 1;
        return { digito, el: boton({ rect: { x: columna * 50, y: fila * 50, width: 44, height: 44 } }) };
      });
      const { manejador, documento } = crear({ elementos: teclas.map((t) => t.el), activo: teclas[0]?.el ?? null });
      const posicion = (): number => teclas.findIndex((t) => t.el === documento.activeElement);
      for (const flecha of ['ArrowDown', 'ArrowDown', 'ArrowDown']) manejador(evento(flecha));
      // Desde el 1: 4, 7 y después el 0 (centrado en la fila de abajo).
      expect(teclas[posicion()]?.digito).toBe(0);
      manejador(evento('ArrowUp'));
      expect(teclas[posicion()]?.digito).toBe(8);
    });
  });

  it('el mismo objeto de evento no se procesa dos veces, ni siquiera con dos manejadores del mismo evento', () => {
    const { manejador, despachar } = crear();
    const e = evento('5');
    manejador(e);
    manejador(e);
    expect(despachar).toHaveBeenCalledTimes(1);
    manejador(evento('5'));
    expect(despachar).toHaveBeenCalledTimes(2);
  });

  it('para cualquier tecla, un evento solo produce un despacho como máximo y el foco solo se mueve con flechas (propiedad)', () => {
    const teclas = ['0', '1', '5', '9', 'Enter', 'Escape', 'Home', 'Backspace', 'BrowserBack', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'a', 'Tab', ' '];
    fc.assert(
      fc.property(
        fc.constantFrom(...teclas),
        fc.constantFrom('', '1', '12'),
        fc.boolean(),
        fc.constantFrom<'cuerpo' | 'boton' | 'campo'>('cuerpo', 'boton', 'campo'),
        (tecla, digitos, repeat, donde) => {
          const a = boton({ rect: { x: 0, y: 0, width: 40, height: 20 } });
          const b = boton({ rect: { x: 100, y: 0, width: 40, height: 20 } });
          const activo = donde === 'cuerpo' ? null : donde === 'boton' ? a : new ElementoFalso('INPUT', { atributos: { type: 'text' } });
          const { manejador, despachar } = crear({ entrada: con(digitos), elementos: [a, b], activo });
          const e = evento(tecla, { repeat });
          manejador(e);
          expect(despachar.mock.calls.length).toBeLessThanOrEqual(1);
          const seMovio = a.enfocado.mock.calls.length + b.enfocado.mock.calls.length > 0;
          if (seMovio) {
            expect(tecla.startsWith('Arrow')).toBe(true);
            expect(donde).not.toBe('campo');
            expect(e.preventDefault).toHaveBeenCalledTimes(1);
          }
          if (donde === 'campo') {
            expect(despachar).not.toHaveBeenCalled();
            expect(e.preventDefault).not.toHaveBeenCalled();
          }
        },
      ),
    );
  });
});
