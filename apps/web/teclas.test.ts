import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ClaseDeElemento, Direccion } from './foco.ts';
import { entradaVacia, push, PLAZO_ENTRADA_MS, type EstadoEntrada } from './nav/entryBuffer.ts';
import { historialVacio, visit, type Historial } from './nav/history.ts';
import { NUMERO_PORTADA } from './nav/router.ts';
import { aplicarAccion, interpretarTecla, procesarTecla, type AccionDeTeclado, type EstadoDeTeclado, type EventoDeTecla } from './teclas.ts';

// Tarea 7.4, bloque 3. Requisitos 5.1, 5.6, 5.7, 5.8, 5.9, 5.10, 6.2, 6.6, 6.7 y 18.2. Pruebas de `teclas.ts`.
//
// ORÁCULOS INDEPENDIENTES.
//   - Teclas: la tabla de teclas reconocidas y sus acciones está escrita a mano aquí. Una tecla que no está en la tabla no debe reconocerse (propiedad con textos al azar).
//   - Secuencias de dígitos: se generan como "tandas" de dígitos separadas por pausas de 5 s o más. El oráculo sale de la construcción: cada tres dígitos de una tanda
//     forman una solicitud y lo que sobra es lo que queda en el búfer. No usa `push` ni `tick`.
//   - Atrás: el historial se arma con una lista de visitas y el oráculo es el penúltimo elemento de esa lista sin repeticiones seguidas, calculado aquí con un arreglo.

const congelar = <T>(valor: T): T => {
  if (typeof valor === 'object' && valor !== null && !Object.isFrozen(valor)) {
    Object.freeze(valor);
    for (const hijo of Object.values(valor)) congelar(hijo);
  }
  return valor;
};
const sinComentarios = (fuente: string): string => fuente.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '');
const ev = (key: string, extra: Partial<EventoDeTecla> = {}): EventoDeTecla => ({ key, ...extra });
const estadoDe = (entrada: EstadoEntrada = entradaVacia, historial: Historial = historialVacio): EstadoDeTeclado => ({ entrada, historial });
const historialDe = (paginas: readonly number[]): Historial => paginas.reduce<Historial>((h, n) => visit(h, n), historialVacio);
/** Entrada con los dígitos dados, escritos en el instante `en`. */
const entradaCon = (digitos: string, en = 1000): EstadoEntrada => [...digitos].reduce<EstadoEntrada>((e, d) => push(e, d, en).estado, entradaVacia);

const DIGITOS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const FLECHAS: ReadonlyArray<readonly [string, Direccion]> = [
  ['ArrowUp', 'arriba'],
  ['ArrowDown', 'abajo'],
  ['ArrowLeft', 'izquierda'],
  ['ArrowRight', 'derecha'],
];
/** Tabla de teclas reconocidas con un control "otro" (cuerpo o contenido) enfocado. Escrita a mano. */
const TABLA: ReadonlyArray<readonly [string, AccionDeTeclado]> = [
  ...DIGITOS.map((d) => [d, { tipo: 'digito', digito: d }] as const),
  ['Enter', { tipo: 'confirmar' }],
  ['Escape', { tipo: 'cancelar' }],
  ['Home', { tipo: 'inicio' }],
  ['Backspace', { tipo: 'atras', tecla: 'Backspace' }],
  ['BrowserBack', { tipo: 'atras', tecla: 'BrowserBack' }],
  ...FLECHAS.map(([k, d]) => [k, { tipo: 'mover', direccion: d }] as const),
];
const TECLAS_RECONOCIDAS = new Set(TABLA.map(([k]) => k));

// ------------------------------------------------------------------------------------------------
// interpretarTecla
// ------------------------------------------------------------------------------------------------

describe('interpretarTecla: teclas reconocidas (decisión D3)', () => {
  it.each(TABLA)('la tecla %s con el foco en un elemento cualquiera da %j', (tecla, accion) => {
    expect(interpretarTecla(ev(tecla), 'otro')).toEqual(accion);
  });

  it('el teclado numérico del teclado físico da las mismas teclas "0" a "9" (key no distingue la fila de números del bloque numérico)', () => {
    for (const d of DIGITOS) expect(interpretarTecla(ev(d, { code: 'Numpad' + d } as Partial<EventoDeTecla>), 'otro')).toEqual({ tipo: 'digito', digito: d });
  });

  it('con el foco en un control interactivo (botón, enlace) se reconoce todo menos Enter, que es su activación', () => {
    for (const [tecla, accion] of TABLA) {
      expect(interpretarTecla(ev(tecla), 'interactivo'), tecla).toEqual(tecla === 'Enter' ? undefined : accion);
    }
  });

  it('con el foco en un control de entrada de datos no se intercepta ninguna tecla', () => {
    for (const [tecla] of TABLA) expect(interpretarTecla(ev(tecla), 'entrada'), tecla).toBeUndefined();
  });

  it('Enter fuera de un control interactivo es "confirmar"', () => {
    expect(interpretarTecla(ev('Enter'), 'otro')).toEqual({ tipo: 'confirmar' });
  });

  it('Backspace y BrowserBack son la acción Atrás, y la acción recuerda cuál de las dos teclas la produjo', () => {
    expect(interpretarTecla(ev('Backspace'), 'otro')).toEqual({ tipo: 'atras', tecla: 'Backspace' });
    expect(interpretarTecla(ev('BrowserBack'), 'otro')).toEqual({ tipo: 'atras', tecla: 'BrowserBack' });
    expect(interpretarTecla(ev('Backspace'), 'otro')).not.toEqual(interpretarTecla(ev('BrowserBack'), 'otro'));
  });
});

describe('interpretarTecla: teclas que no se interceptan', () => {
  it.each([
    'a', 'A', 'z', 'ñ', ' ', 'Tab', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'F1', 'F5', 'F11', 'F12', 'End', 'PageUp', 'PageDown', 'Delete', 'Insert', 'ContextMenu',
    'Unidentified', 'Dead', 'Process', 'Clear', 'Cancel', 'Select', 'Execute', 'Pause', 'NumLock',
    '10', '00', '', '١', '０', '٣', '+', '-', '*', '/', '.', ',', '!', '@', '#',
    'enter', 'escape', 'home', 'backspace', 'ENTER', 'ESCAPE', 'arrowup', 'ARROWUP', ' Enter', 'Enter ',
    'Digit1', 'Numpad1', 'NumpadEnter', 'Up', 'Down', 'Left', 'Right', 'ArrowUpp', 'Arrow',
    'GoBack', 'GoHome', 'BrowserHome', 'BrowserForward', 'BrowserRefresh', 'BrowserSearch', 'XF86Back', 'MediaPlayPause', 'ColorF0Red', 'ChannelUp', 'VolumeUp',
    // Nombres de propiedades de todo objeto: no deben confundirse con una flecha de la tabla interna.
    'toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf', 'isPrototypeOf',
  ])('la tecla %j no se reconoce', (tecla) => {
    for (const clase of ['otro', 'interactivo', 'entrada'] as const) expect(interpretarTecla(ev(tecla), clase)).toBeUndefined();
  });

  it('propiedad: ningún texto que no esté en la tabla de teclas reconocidas se intercepta', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 12 }), fc.constantFrom('Enter ', '1 ', ' 1', '01', 'Home1', 'Backspace\n')), fc.constantFrom<ClaseDeElemento>('otro', 'interactivo', 'entrada'), (tecla, clase) => {
        fc.pre(!TECLAS_RECONOCIDAS.has(tecla));
        expect(interpretarTecla(ev(tecla), clase), JSON.stringify(tecla)).toBeUndefined();
      }),
      { numRuns: 500 },
    );
  });

  it('propiedad: con cualquier tecla modificadora (Ctrl, Alt, Meta o Shift), sola o combinada, no se intercepta ninguna tecla reconocida', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TABLA.map(([k]) => k)),
        fc.record({ ctrlKey: fc.boolean(), altKey: fc.boolean(), metaKey: fc.boolean(), shiftKey: fc.boolean() }).filter((m) => m.ctrlKey || m.altKey || m.metaKey || m.shiftKey),
        fc.constantFrom<ClaseDeElemento>('otro', 'interactivo'),
        (tecla, modificadores, clase) => {
          expect(interpretarTecla(ev(tecla, modificadores), clase), `${tecla} ${JSON.stringify(modificadores)}`).toBeUndefined();
        },
      ),
      { numRuns: 500 },
    );
  });

  it('con los modificadores en falso las teclas se reconocen igual que sin ellos', () => {
    const sin = { ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false };
    for (const [tecla, accion] of TABLA) expect(interpretarTecla(ev(tecla, sin), 'otro'), tecla).toEqual(accion);
  });

  it('Alt+Flecha izquierda (atrás del navegador) y Alt+Flecha derecha no se interceptan', () => {
    expect(interpretarTecla(ev('ArrowLeft', { altKey: true }), 'otro')).toBeUndefined();
    expect(interpretarTecla(ev('ArrowRight', { altKey: true }), 'otro')).toBeUndefined();
    expect(interpretarTecla(ev('Home', { ctrlKey: true }), 'otro')).toBeUndefined();
  });

  it('si otro manejador ya atendió el evento (defaultPrevented), no se vuelve a atender', () => {
    for (const [tecla] of TABLA) expect(interpretarTecla(ev(tecla, { defaultPrevented: true }), 'otro'), tecla).toBeUndefined();
  });

  it('durante una composición de texto (isComposing) no se intercepta nada', () => {
    for (const [tecla] of TABLA) expect(interpretarTecla(ev(tecla, { isComposing: true }), 'otro'), tecla).toBeUndefined();
  });

  it('una tecla mantenida pulsada (repeat): solo las flechas se repiten; los dígitos, Enter, Escape, Home y Atrás se atienden una vez', () => {
    for (const [tecla, accion] of TABLA) {
      const esFlecha = accion.tipo === 'mover';
      expect(interpretarTecla(ev(tecla, { repeat: true }), 'otro'), tecla).toEqual(esFlecha ? accion : undefined);
    }
  });

  it('un evento que no es un objeto, o sin una tecla de texto, no se intercepta y no lanza errores', () => {
    for (const malo of [undefined, null, 5, 'Enter', true, [], {}, { key: 5 }, { key: null }, { key: undefined }, { key: ['Enter'] }, () => undefined]) {
      expect(interpretarTecla(malo as unknown as EventoDeTecla, 'otro'), JSON.stringify(malo)).toBeUndefined();
    }
  });

  it('no modifica el evento (congelado) y es determinista', () => {
    for (const [tecla] of TABLA) {
      const evento = congelar(ev(tecla, { ctrlKey: false, repeat: false }));
      expect(interpretarTecla(evento, 'otro')).toEqual(interpretarTecla(evento, 'otro'));
    }
  });

  it('una clase de elemento desconocida no impide reconocer las teclas (se trata como un elemento cualquiera)', () => {
    expect(interpretarTecla(ev('Home'), 'desconocida' as unknown as ClaseDeElemento)).toEqual({ tipo: 'inicio' });
  });
});

// ------------------------------------------------------------------------------------------------
// aplicarAccion: dígitos
// ------------------------------------------------------------------------------------------------

describe('aplicarAccion: dígitos (Requisitos 5.1, 5.9 y 5.10)', () => {
  const digito = (d: string): AccionDeTeclado => ({ tipo: 'digito', digito: d });

  it('tres dígitos seguidos piden la página en el tercero, sin confirmar (decisión D4)', () => {
    let estado = estadoDe();
    const r1 = aplicarAccion(digito('1'), estado, 1000);
    expect(r1.efecto).toEqual({ tipo: 'ninguno' });
    expect(r1.entrada.digitos).toBe('1');
    estado = estadoDe(r1.entrada);
    const r2 = aplicarAccion(digito('0'), estado, 1500);
    expect(r2.efecto).toEqual({ tipo: 'ninguno' });
    expect(r2.entrada.digitos).toBe('10');
    estado = estadoDe(r2.entrada);
    const r3 = aplicarAccion(digito('1'), estado, 2000);
    expect(r3.efecto).toEqual({ tipo: 'navegar', numero: 101, motivo: 'digitos' });
    expect(r3.entrada.digitos).toBe('');
  });

  it('los dígitos nunca impiden el efecto normal de la tecla', () => {
    for (const d of DIGITOS) expect(aplicarAccion(digito(d), estadoDe(), 0).impedirPorDefecto).toBe(false);
  });

  it('los ceros iniciales forman un número menor que 100 y se piden tal cual: 012 es 12 (decidir que no existe es del router)', () => {
    let e = entradaVacia;
    let ultimo = aplicarAccion(digito('0'), estadoDe(e), 0);
    e = ultimo.entrada;
    ultimo = aplicarAccion(digito('1'), estadoDe(e), 10);
    e = ultimo.entrada;
    ultimo = aplicarAccion(digito('2'), estadoDe(e), 20);
    expect(ultimo.efecto).toEqual({ tipo: 'navegar', numero: 12, motivo: 'digitos' });
  });

  it('el plazo de 5 s: con 4 999 ms se completa el número y con 5 000 ms la entrada empieza de nuevo', () => {
    const dos = entradaCon('12', 1000);
    const dentro = aplicarAccion(digito('3'), estadoDe(dos), 1000 + PLAZO_ENTRADA_MS - 1);
    expect(dentro.efecto).toEqual({ tipo: 'navegar', numero: 123, motivo: 'digitos' });
    const vencido = aplicarAccion(digito('3'), estadoDe(dos), 1000 + PLAZO_ENTRADA_MS);
    expect(vencido.efecto).toEqual({ tipo: 'ninguno' });
    expect(vencido.entrada.digitos).toBe('3');
  });

  it('si el reloj retrocede, la entrada anterior se descarta y no se forma un número con ella', () => {
    const dos = entradaCon('12', 5000);
    const r = aplicarAccion(digito('3'), estadoDe(dos), 100);
    expect(r.efecto).toEqual({ tipo: 'ninguno' });
    expect(r.entrada.digitos).toBe('3');
  });

  it('con una hora que no es un número finito el dígito se ignora y la entrada queda como estaba', () => {
    const uno = entradaCon('1', 1000);
    for (const mala of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const r = aplicarAccion(digito('2'), estadoDe(uno), mala);
      expect(r.efecto, String(mala)).toEqual({ tipo: 'ninguno' });
      expect(r.entrada.digitos, String(mala)).toBe('1');
    }
  });

  it('un dígito que no es de 0 a 9 no cambia nada (lo reconoce entryBuffer)', () => {
    const uno = entradaCon('1', 1000);
    for (const malo of ['', 'a', '10', ' 1', '١']) {
      const r = aplicarAccion({ tipo: 'digito', digito: malo }, estadoDe(uno), 1500);
      expect(r.efecto, malo).toEqual({ tipo: 'ninguno' });
      expect(r.entrada.digitos, malo).toBe('1');
    }
  });

  it('propiedad: tandas de dígitos separadas por pausas de 5 s o más forman, cada tres dígitos, una solicitud; lo que sobra queda en el búfer', () => {
    const arbTanda = fc.record({
      digitos: fc.array(fc.constantFrom(...DIGITOS), { minLength: 1, maxLength: 10 }),
      pausas: fc.array(fc.integer({ min: 0, max: PLAZO_ENTRADA_MS - 1 }), { minLength: 10, maxLength: 10 }),
      pausaAntes: fc.integer({ min: PLAZO_ENTRADA_MS, max: 30_000 }),
    });
    fc.assert(
      fc.property(fc.array(arbTanda, { minLength: 1, maxLength: 5 }), fc.integer({ min: 0, max: 1_000_000 }), (tandas, inicio) => {
        let entrada = entradaVacia;
        let ahora = inicio;
        const esperadas: number[] = [];
        const obtenidas: number[] = [];
        let sobra = '';
        for (const tanda of tandas) {
          ahora += tanda.pausaAntes;
          tanda.digitos.forEach((d, i) => {
            if (i > 0) ahora += tanda.pausas[i] as number;
            const r = aplicarAccion({ tipo: 'digito', digito: d }, estadoDe(entrada), ahora);
            entrada = r.entrada;
            if (r.efecto.tipo === 'navegar') {
              expect(r.efecto.motivo).toBe('digitos');
              obtenidas.push(r.efecto.numero);
            } else {
              expect(r.efecto).toEqual({ tipo: 'ninguno' });
            }
          });
          // Oráculo: cada tres dígitos de la tanda, un número; lo que sobra se descarta con la pausa de la tanda siguiente.
          const texto = tanda.digitos.join('');
          for (let k = 0; k + 3 <= texto.length; k += 3) esperadas.push(Number(texto.slice(k, k + 3)));
          sobra = texto.slice(texto.length - (texto.length % 3));
        }
        expect(obtenidas).toEqual(esperadas);
        expect(entrada.digitos).toBe(sobra);
      }),
      { numRuns: 300 },
    );
  });

  it('propiedad: con dígitos pegados (sin pausas) cada tres dígitos forman una solicitud y el búfer nunca guarda más de dos', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...DIGITOS), { minLength: 0, maxLength: 40 }), (digitos) => {
        let entrada = entradaVacia;
        const obtenidas: number[] = [];
        digitos.forEach((d, i) => {
          const r = aplicarAccion({ tipo: 'digito', digito: d }, estadoDe(entrada), i * 100);
          entrada = r.entrada;
          if (r.efecto.tipo === 'navegar') obtenidas.push(r.efecto.numero);
          expect(entrada.digitos.length).toBeLessThanOrEqual(2);
        });
        const texto = digitos.join('');
        const esperadas: number[] = [];
        for (let k = 0; k + 3 <= texto.length; k += 3) esperadas.push(Number(texto.slice(k, k + 3)));
        expect(obtenidas).toEqual(esperadas);
        expect(entrada.digitos).toBe(texto.slice(texto.length - (texto.length % 3)));
      }),
      { numRuns: 300 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// aplicarAccion: cancelar, confirmar, inicio, atrás y mover
// ------------------------------------------------------------------------------------------------

describe('aplicarAccion: Escape cancela la entrada en curso (Requisito 5.10)', () => {
  const cancelar: AccionDeTeclado = { tipo: 'cancelar' };

  it.each(['1', '12'])('con los dígitos "%s" pendientes se descartan y se atiende la tecla', (digitos) => {
    const r = aplicarAccion(cancelar, estadoDe(entradaCon(digitos, 1000)), 2000);
    expect(r.entrada.digitos).toBe('');
    expect(r.entrada.ultimoEn).toBeNull();
    expect(r.efecto).toEqual({ tipo: 'ninguno' });
    expect(r.impedirPorDefecto).toBe(true);
  });

  it('sin dígitos pendientes no se atiende la tecla: el navegador conserva el efecto de Escape', () => {
    const r = aplicarAccion(cancelar, estadoDe(), 2000);
    expect(r.entrada.digitos).toBe('');
    expect(r.efecto).toEqual({ tipo: 'ninguno' });
    expect(r.impedirPorDefecto).toBe(false);
  });

  it('unos dígitos vencidos (5 s o más) ya no cuentan como pendientes: Escape no se atiende', () => {
    const r = aplicarAccion(cancelar, estadoDe(entradaCon('12', 1000)), 1000 + PLAZO_ENTRADA_MS);
    expect(r.entrada.digitos).toBe('');
    expect(r.impedirPorDefecto).toBe(false);
  });

  it('después de cancelar, los dígitos empiezan una entrada nueva', () => {
    const cancelada = aplicarAccion(cancelar, estadoDe(entradaCon('12', 1000)), 1100);
    const r = aplicarAccion({ tipo: 'digito', digito: '3' }, estadoDe(cancelada.entrada), 1200);
    expect(r.efecto).toEqual({ tipo: 'ninguno' });
    expect(r.entrada.digitos).toBe('3');
  });
});

describe('aplicarAccion: Enter confirma, sin efecto propio (decisión D4)', () => {
  const confirmar: AccionDeTeclado = { tipo: 'confirmar' };

  it('no produce ningún efecto, no cambia los dígitos pendientes y no impide nada', () => {
    for (const digitos of ['', '1', '12']) {
      const entrada = entradaCon(digitos, 1000);
      const r = aplicarAccion(confirmar, estadoDe(entrada), 1500);
      expect(r.efecto, digitos).toEqual({ tipo: 'ninguno' });
      expect(r.entrada.digitos, digitos).toBe(digitos);
      expect(r.impedirPorDefecto, digitos).toBe(false);
    }
  });

  it('con dígitos incompletos no inventa un número: no navega', () => {
    expect(aplicarAccion(confirmar, estadoDe(entradaCon('10', 1000)), 1100).efecto).toEqual({ tipo: 'ninguno' });
  });
});

describe('aplicarAccion: Home vuelve a Inicio (Requisito 5.6)', () => {
  const inicio: AccionDeTeclado = { tipo: 'inicio' };

  it('pide la Portada, que es la página 100, y atiende la tecla', () => {
    const r = aplicarAccion(inicio, estadoDe(entradaVacia, historialDe([100, 101, 200])), 1000);
    expect(r.efecto).toEqual({ tipo: 'navegar', numero: 100, motivo: 'inicio' });
    expect(NUMERO_PORTADA).toBe(100);
    expect(r.impedirPorDefecto).toBe(true);
  });

  it('propiedad: desde cualquier historial y con o sin dígitos pendientes, pide la Portada y deja la entrada vacía', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 100, max: 999 }), { maxLength: 8 }), fc.constantFrom('', '1', '12'), (paginas, pendientes) => {
        const r = aplicarAccion(inicio, estadoDe(entradaCon(pendientes, 1000), historialDe(paginas)), 1500);
        expect(r.efecto).toEqual({ tipo: 'navegar', numero: 100, motivo: 'inicio' });
        expect(r.entrada.digitos).toBe('');
        expect(r.impedirPorDefecto).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it('también la pide cuando la página actual ya es la Portada (el shell decide si hace falta recargar)', () => {
    expect(aplicarAccion(inicio, estadoDe(entradaVacia, historialDe([100])), 1000).efecto).toEqual({ tipo: 'navegar', numero: 100, motivo: 'inicio' });
  });
});

describe('aplicarAccion: Atrás (Requisitos 5.7 y 5.8) con las dos teclas', () => {
  const backspace: AccionDeTeclado = { tipo: 'atras', tecla: 'Backspace' };
  const browserBack: AccionDeTeclado = { tipo: 'atras', tecla: 'BrowserBack' };
  const teclas: ReadonlyArray<readonly [string, AccionDeTeclado]> = [
    ['Backspace', backspace],
    ['BrowserBack', browserBack],
  ];
  /** Historial de ejemplo: la página actual es la 200 y la anterior la 101. */
  const historial = historialDe([100, 101, 200]);

  describe.each(teclas)('%s sin dígitos pendientes (el comportamiento de retroceso del bloque 3)', (_nombre, accion) => {
    it('vuelve a la página visitada inmediatamente antes y atiende la tecla', () => {
      const r = aplicarAccion(accion, estadoDe(entradaVacia, historial), 1000);
      expect(r.efecto).toEqual({ tipo: 'navegar', numero: 101, motivo: 'atras' });
      expect(r.entrada.digitos).toBe('');
      expect(r.impedirPorDefecto).toBe(true);
    });

    it('sin una página anterior (historial vacío o de una sola página) no navega, pero atiende la tecla (Requisito 5.8)', () => {
      for (const paginas of [[], [100], [101, 101, 101]]) {
        const r = aplicarAccion(accion, estadoDe(entradaVacia, historialDe(paginas)), 1000);
        expect(r.efecto, JSON.stringify(paginas)).toEqual({ tipo: 'ninguno' });
        expect(r.impedirPorDefecto, JSON.stringify(paginas)).toBe(true);
      }
    });

    it('con dígitos vencidos (5 s o más) ya no hay entrada en curso y Atrás navega como sin dígitos', () => {
      const r = aplicarAccion(accion, estadoDe(entradaCon('12', 1000), historialDe([100, 101])), 1000 + PLAZO_ENTRADA_MS);
      expect(r.efecto).toEqual({ tipo: 'navegar', numero: 100, motivo: 'atras' });
      expect(r.entrada.digitos).toBe('');
      expect(r.impedirPorDefecto).toBe(true);
    });

    it('propiedad: el destino es el penúltimo elemento de las visitas sin repeticiones seguidas; sin penúltimo no hay efecto', () => {
      const arbVisitas = fc.array(fc.oneof({ weight: 6, arbitrary: fc.integer({ min: 100, max: 104 }) }, { weight: 1, arbitrary: fc.constantFrom(0, 99, 1000, -1, 100.5, Number.NaN, Number.POSITIVE_INFINITY) }), { maxLength: 14 });
      fc.assert(
        fc.property(arbVisitas, (visitas) => {
          // Oráculo: solo cuentan los enteros de 100 a 999, y una visita igual a la anterior no se repite.
          const lista: number[] = [];
          for (const v of visitas) if (Number.isInteger(v) && v >= 100 && v <= 999 && lista[lista.length - 1] !== v) lista.push(v);
          const r = aplicarAccion(accion, estadoDe(entradaVacia, historialDe(visitas)), 1000);
          expect(r.efecto).toEqual(lista.length >= 2 ? { tipo: 'navegar', numero: lista[lista.length - 2], motivo: 'atras' } : { tipo: 'ninguno' });
          expect(r.impedirPorDefecto).toBe(true);
        }),
        { numRuns: 300 },
      );
    });

    it('no modifica el historial: Atrás solo propone la página; quien navega registra la vuelta', () => {
      const propio = historialDe([100, 101, 200]);
      aplicarAccion(accion, estadoDe(entradaVacia, propio), 1000);
      expect(propio.paginas).toEqual([100, 101, 200]);
    });
  });

  describe('Backspace con dígitos pendientes: no retrocede, no borra y atiende la tecla', () => {
    it.each(['1', '12'])('con los dígitos "%s": sin efecto, el búfer intacto y preventDefault', (digitos) => {
      const entrada = entradaCon(digitos, 1000);
      const r = aplicarAccion(backspace, estadoDe(entrada, historial), 1500);
      expect(r.efecto).toEqual({ tipo: 'ninguno' });
      expect(r.entrada.digitos).toBe(digitos);
      expect(r.entrada).toBe(entrada);
      expect(r.impedirPorDefecto).toBe(true);
    });

    it('tampoco retrocede aunque haya una página anterior ni borra "un solo dígito": "12" no pasa a "1"', () => {
      const r = aplicarAccion(backspace, estadoDe(entradaCon('12', 1000), historial), 1500);
      expect(r.efecto.tipo).not.toBe('navegar');
      expect(r.entrada.digitos).not.toBe('1');
      expect(r.entrada.digitos).toBe('12');
    });

    it('con dígitos pendientes e historial sin página anterior tampoco hace nada, pero atiende la tecla', () => {
      const r = aplicarAccion(backspace, estadoDe(entradaCon('1', 1000), historialDe([100])), 1500);
      expect(r.efecto).toEqual({ tipo: 'ninguno' });
      expect(r.entrada.digitos).toBe('1');
      expect(r.impedirPorDefecto).toBe(true);
    });

    it('después del Backspace los dígitos siguen valiendo: el tercero completa el número', () => {
      const r1 = aplicarAccion(backspace, estadoDe(entradaCon('10', 1000), historial), 1500);
      const r2 = aplicarAccion({ tipo: 'digito', digito: '1' }, estadoDe(r1.entrada, historial), 2000);
      expect(r2.efecto).toEqual({ tipo: 'navegar', numero: 101, motivo: 'digitos' });
    });
  });

  describe('BrowserBack con dígitos pendientes: descarta la entrada y retrocede', () => {
    it.each(['1', '12'])('con los dígitos "%s": navega a la página anterior, la entrada queda vacía y preventDefault', (digitos) => {
      const r = aplicarAccion(browserBack, estadoDe(entradaCon(digitos, 1000), historial), 1500);
      expect(r.efecto).toEqual({ tipo: 'navegar', numero: 101, motivo: 'atras' });
      expect(r.entrada.digitos).toBe('');
      expect(r.entrada.ultimoEn).toBeNull();
      expect(r.impedirPorDefecto).toBe(true);
    });

    it('descarta la entrada entera, nunca un dígito suelto: "12" no pasa a "1"', () => {
      const r = aplicarAccion(browserBack, estadoDe(entradaCon('12', 1000), historial), 1500);
      expect(r.entrada.digitos).not.toBe('1');
      expect(r.entrada.digitos).toBe('');
    });

    it('sin página anterior descarta la entrada igual y no navega (Requisito 5.8), atendiendo la tecla', () => {
      for (const paginas of [[], [100], [101, 101]]) {
        const r = aplicarAccion(browserBack, estadoDe(entradaCon('12', 1000), historialDe(paginas)), 1500);
        expect(r.efecto, JSON.stringify(paginas)).toEqual({ tipo: 'ninguno' });
        expect(r.entrada.digitos, JSON.stringify(paginas)).toBe('');
        expect(r.impedirPorDefecto, JSON.stringify(paginas)).toBe(true);
      }
    });

    it('después del BrowserBack, los dígitos empiezan una entrada nueva', () => {
      const r1 = aplicarAccion(browserBack, estadoDe(entradaCon('12', 1000), historial), 1500);
      const r2 = aplicarAccion({ tipo: 'digito', digito: '3' }, estadoDe(r1.entrada, historial), 2000);
      expect(r2.efecto).toEqual({ tipo: 'ninguno' });
      expect(r2.entrada.digitos).toBe('3');
    });
  });

  it('propiedad: con dígitos pendientes, Backspace deja la entrada y no navega; BrowserBack navega a la página anterior (si la hay) y vacía la entrada', () => {
    const arbVisitas = fc.array(fc.integer({ min: 100, max: 104 }), { maxLength: 12 });
    fc.assert(
      fc.property(arbVisitas, fc.constantFrom('1', '12'), fc.integer({ min: 0, max: PLAZO_ENTRADA_MS - 1 }), (visitas, pendientes, espera) => {
        // Oráculo: la lista de visitas sin repeticiones seguidas; la página anterior es el penúltimo elemento.
        const lista: number[] = [];
        for (const v of visitas) if (lista[lista.length - 1] !== v) lista.push(v);
        const anterior = lista.length >= 2 ? lista[lista.length - 2] : undefined;
        const entrada = entradaCon(pendientes, 1000);
        const ahora = 1000 + espera; // dentro del plazo: los dígitos siguen pendientes
        const estado = estadoDe(entrada, historialDe(visitas));

        const b = aplicarAccion(backspace, estado, ahora);
        expect(b.efecto).toEqual({ tipo: 'ninguno' });
        expect(b.entrada.digitos).toBe(pendientes);
        expect(b.impedirPorDefecto).toBe(true);

        const r = aplicarAccion(browserBack, estado, ahora);
        expect(r.efecto).toEqual(anterior === undefined ? { tipo: 'ninguno' } : { tipo: 'navegar', numero: anterior, motivo: 'atras' });
        expect(r.entrada.digitos).toBe('');
        expect(r.impedirPorDefecto).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it('propiedad: sin dígitos pendientes las dos teclas dan exactamente el mismo resultado', () => {
    const arbVisitas = fc.array(fc.integer({ min: 100, max: 104 }), { maxLength: 12 });
    fc.assert(
      fc.property(arbVisitas, fc.integer({ min: 0, max: 1_000_000 }), (visitas, ahora) => {
        const estado = estadoDe(entradaVacia, historialDe(visitas));
        expect(aplicarAccion(backspace, estado, ahora)).toEqual(aplicarAccion(browserBack, estado, ahora));
      }),
      { numRuns: 200 },
    );
  });

  it('procesarTecla: de la tecla al resultado, con y sin dígitos pendientes', () => {
    const conPendientes = estadoDe(entradaCon('12', 1000), historial);
    const sinPendientes = estadoDe(entradaVacia, historial);
    // Backspace
    expect(procesarTecla(ev('Backspace'), 'otro', conPendientes, 1500)).toMatchObject({ accion: { tipo: 'atras', tecla: 'Backspace' }, efecto: { tipo: 'ninguno' }, impedirPorDefecto: true });
    expect(procesarTecla(ev('Backspace'), 'otro', conPendientes, 1500)?.entrada.digitos).toBe('12');
    expect(procesarTecla(ev('Backspace'), 'otro', sinPendientes, 1500)).toMatchObject({ efecto: { tipo: 'navegar', numero: 101, motivo: 'atras' }, impedirPorDefecto: true });
    // BrowserBack
    expect(procesarTecla(ev('BrowserBack'), 'otro', conPendientes, 1500)).toMatchObject({ accion: { tipo: 'atras', tecla: 'BrowserBack' }, efecto: { tipo: 'navegar', numero: 101, motivo: 'atras' }, impedirPorDefecto: true });
    expect(procesarTecla(ev('BrowserBack'), 'otro', conPendientes, 1500)?.entrada.digitos).toBe('');
    expect(procesarTecla(ev('BrowserBack'), 'otro', sinPendientes, 1500)).toMatchObject({ efecto: { tipo: 'navegar', numero: 101, motivo: 'atras' }, impedirPorDefecto: true });
    // Con el foco en un control de entrada de datos, ninguna de las dos se intercepta.
    expect(procesarTecla(ev('Backspace'), 'entrada', conPendientes, 1500)).toBeUndefined();
    expect(procesarTecla(ev('BrowserBack'), 'entrada', conPendientes, 1500)).toBeUndefined();
    // Mantenidas pulsadas, se atienden una sola vez.
    expect(procesarTecla(ev('BrowserBack', { repeat: true }), 'otro', conPendientes, 1500)).toBeUndefined();
    expect(procesarTecla(ev('Backspace', { repeat: true }), 'otro', conPendientes, 1500)).toBeUndefined();
  });
});

describe('aplicarAccion: flechas', () => {
  it.each(FLECHAS)('%s pide mover el foco hacia %s y no intercepta la flecha por sí sola (D12: solo si hay un destino)', (_tecla, direccion) => {
    const r = aplicarAccion({ tipo: 'mover', direccion }, estadoDe(entradaCon('1', 1000)), 1500);
    expect(r.efecto).toEqual({ tipo: 'mover_foco', direccion });
    expect(r.impedirPorDefecto).toBe(false);
    expect(r.entrada.digitos).toBe('1');
  });
});

// ------------------------------------------------------------------------------------------------
// procesarTecla (interpretar y aplicar)
// ------------------------------------------------------------------------------------------------

describe('procesarTecla', () => {
  it('una tecla reconocida devuelve la acción junto con el resultado', () => {
    const r = procesarTecla(ev('Home'), 'otro', estadoDe(), 1000);
    expect(r?.accion).toEqual({ tipo: 'inicio' });
    expect(r?.efecto).toEqual({ tipo: 'navegar', numero: 100, motivo: 'inicio' });
    expect(r?.impedirPorDefecto).toBe(true);
    expect(r?.entrada.digitos).toBe('');
  });

  it('una tecla que no se intercepta devuelve undefined: el shell no hace nada y no llama a preventDefault', () => {
    expect(procesarTecla(ev('Tab'), 'otro', estadoDe(), 1000)).toBeUndefined();
    expect(procesarTecla(ev('Enter'), 'interactivo', estadoDe(), 1000)).toBeUndefined();
    expect(procesarTecla(ev('1'), 'entrada', estadoDe(), 1000)).toBeUndefined();
    expect(procesarTecla(ev('Backspace', { ctrlKey: true }), 'otro', estadoDe(), 1000)).toBeUndefined();
  });

  it('tres dígitos con el foco en un botón del teclado en pantalla se aceptan igual: la clase interactivo no los bloquea', () => {
    let entrada = entradaVacia;
    const efectos: unknown[] = [];
    ['4', '0', '0'].forEach((d, i) => {
      const r = procesarTecla(ev(d), 'interactivo', estadoDe(entrada), i * 200);
      expect(r).toBeDefined();
      entrada = (r as NonNullable<typeof r>).entrada;
      efectos.push((r as NonNullable<typeof r>).efecto);
    });
    expect(efectos[2]).toEqual({ tipo: 'navegar', numero: 400, motivo: 'digitos' });
  });

  it('una flecha mantenida pulsada se sigue atendiendo, pero un Backspace mantenido no retrocede varias veces', () => {
    const estado = estadoDe(entradaVacia, historialDe([100, 101, 200]));
    expect(procesarTecla(ev('ArrowDown', { repeat: true }), 'otro', estado, 1000)?.efecto).toEqual({ tipo: 'mover_foco', direccion: 'abajo' });
    expect(procesarTecla(ev('Backspace'), 'otro', estado, 1000)?.efecto).toEqual({ tipo: 'navegar', numero: 101, motivo: 'atras' });
    expect(procesarTecla(ev('Backspace', { repeat: true }), 'otro', estado, 1000)).toBeUndefined();
  });

  it('propiedad: cualquier tecla del teclado, con cualquier clase de elemento y estado, devuelve undefined o un resultado coherente y nunca lanza errores', () => {
    const arbClase = fc.constantFrom<ClaseDeElemento>('otro', 'interactivo', 'entrada');
    const arbTecla = fc.oneof(fc.constantFrom(...TABLA.map(([k]) => k)), fc.string({ maxLength: 8 }));
    fc.assert(
      fc.property(arbTecla, arbClase, fc.constantFrom('', '1', '12'), fc.array(fc.integer({ min: 100, max: 103 }), { maxLength: 5 }), fc.integer({ min: 1000, max: 20_000 }), (tecla, clase, pendientes, paginas, ahora) => {
        const estado = estadoDe(entradaCon(pendientes, 1000), historialDe(paginas));
        const r = procesarTecla(ev(tecla), clase, estado, ahora);
        if (r === undefined) return;
        expect(['digito', 'confirmar', 'cancelar', 'inicio', 'atras', 'mover']).toContain(r.accion.tipo);
        expect(['ninguno', 'navegar', 'mover_foco']).toContain(r.efecto.tipo);
        // Una flecha y los dígitos nunca piden impedir el efecto normal; el efecto "navegar" solo sale de un dígito, Home o Atrás.
        if (r.accion.tipo === 'mover' || r.accion.tipo === 'digito' || r.accion.tipo === 'confirmar') expect(r.impedirPorDefecto).toBe(false);
        if (r.efecto.tipo === 'navegar') expect(['digito', 'inicio', 'atras']).toContain(r.accion.tipo);
        // Un control de entrada de datos nunca llega aquí.
        expect(clase).not.toBe('entrada');
      }),
      { numRuns: 400 },
    );
  });
});

// ------------------------------------------------------------------------------------------------
// Inmutabilidad y pureza
// ------------------------------------------------------------------------------------------------

describe('Inmutabilidad y pureza', () => {
  it('no modifica el estado recibido (congelado en profundidad) y devuelve resultados congelados', () => {
    const entrada = entradaCon('12', 1000);
    const historial = historialDe([100, 101, 200]);
    const estado = congelar({ entrada, historial });
    const antes = JSON.stringify(estado);
    for (const accion of [{ tipo: 'digito', digito: '3' }, { tipo: 'cancelar' }, { tipo: 'inicio' }, { tipo: 'atras', tecla: 'Backspace' }, { tipo: 'atras', tecla: 'BrowserBack' }, { tipo: 'confirmar' }, { tipo: 'mover', direccion: 'arriba' }] as AccionDeTeclado[]) {
      const r = aplicarAccion(congelar(accion), estado, 1500);
      expect(Object.isFrozen(r), accion.tipo).toBe(true);
      expect(Object.isFrozen(r.efecto), accion.tipo).toBe(true);
    }
    expect(JSON.stringify(estado)).toBe(antes);
  });

  it('el mismo estado y la misma hora dan siempre el mismo resultado', () => {
    const estado = estadoDe(entradaCon('1', 1000), historialDe([100, 101]));
    for (const accion of [{ tipo: 'digito', digito: '2' }, { tipo: 'cancelar' }, { tipo: 'atras', tecla: 'Backspace' }, { tipo: 'atras', tecla: 'BrowserBack' }] as AccionDeTeclado[]) {
      expect(aplicarAccion(accion, estado, 1500)).toEqual(aplicarAccion(accion, estado, 1500));
    }
  });

  const codigo = sinComentarios(readFileSync(new URL('./teclas.ts', import.meta.url), 'utf8'));

  it('no usa el DOM, eventos, temporizadores, reloj, azar, red ni almacenamiento, y no lee keyCode', () => {
    for (const prohibido of [
      'document',
      'window',
      'addEventListener',
      '.preventDefault(',
      '.focus(',
      'activeElement',
      'querySelector',
      'setTimeout',
      'setInterval',
      'requestAnimationFrame',
      'Date',
      'performance',
      'Math.random',
      'fetch',
      'localStorage',
      'sessionStorage',
      'history.pushState',
      'location',
      'console',
      'keyCode',
      '.which',
    ]) {
      expect(codigo, prohibido).not.toContain(prohibido);
    }
  });

  it('reutiliza entryBuffer, history y router: importa de ellos y no repite sus reglas (5 s, tres dígitos, la Portada)', () => {
    expect([...codigo.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1])).toEqual(['./foco.ts', './nav/entryBuffer.ts', './nav/history.ts', './nav/router.ts']);
    expect(codigo).not.toMatch(/\b5000\b/);
    expect(codigo).not.toMatch(/\b100\b/);
    expect(codigo).not.toMatch(/\.length\s*[>=<]/);
    expect(codigo).toContain('NUMERO_PORTADA');
    expect(codigo).toMatch(/\bpush\(/);
    expect(codigo).toMatch(/\bcancel\(/);
    expect(codigo).toMatch(/\bback\(/);
    expect(codigo).toMatch(/\btick\(/);
  });

  it('no inventa una operación para borrar un solo dígito: no recorta el búfer ni lo reconstruye a mano', () => {
    expect(codigo).not.toMatch(/slice\(|substring\(|substr\(|\.pop\(|\.splice\(/);
    expect(codigo).not.toMatch(/digitos\s*\+|\+\s*accion\.digito/);
  });
});
