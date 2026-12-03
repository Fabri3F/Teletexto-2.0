import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  CLASE_DE_PANTALLA_LISTA,
  ID_DE_LA_PANTALLA_DE_CARGA,
  crearPuertoDelNavegador,
  type DocumentoDelNavegador,
  type ElementoDeLaPantalla,
  type HistoriaLike,
  type VentanaLike,
} from './adaptadorDelNavegador.ts';
import { ID_DEL_CONTENIDO } from './Armazon.tsx';

// Tarea 7.4, bloque 6: el adaptador del navegador (historial, título, scroll, foco programático y pantalla de carga) con ventana y documento simulados.
type Registro = Array<['push' | 'replace', unknown, string, string]>;

function crearVentana(estadoInicial: unknown = null, pathname = '/') {
  const registro: Registro = [];
  const manejadores = new Set<() => void>();
  const historia: HistoriaLike & { state: unknown } = {
    state: estadoInicial,
    scrollRestoration: 'auto',
    pushState: vi.fn((estado: unknown, titulo: string, url: string) => {
      registro.push(['push', estado, titulo, url]);
      historia.state = estado;
    }),
    replaceState: vi.fn((estado: unknown, titulo: string, url: string) => {
      registro.push(['replace', estado, titulo, url]);
      historia.state = estado;
    }),
    back: vi.fn(),
  };
  const ubicacion = { pathname };
  const ventana: VentanaLike = {
    history: historia,
    location: ubicacion,
    addEventListener: vi.fn((_tipo: 'popstate', manejador: () => void) => void manejadores.add(manejador)),
    removeEventListener: vi.fn((_tipo: 'popstate', manejador: () => void) => void manejadores.delete(manejador)),
    scrollTo: vi.fn(),
  };
  /** Simula la navegación del usuario: el navegador cambia la ruta y la entrada, y avisa con `popstate`. */
  const popstate = (ruta: string, estado: unknown): void => {
    (ubicacion as { pathname: string }).pathname = ruta;
    historia.state = estado;
    for (const m of [...manejadores]) m();
  };
  return { ventana, historia, registro, manejadores, popstate, ubicacion };
}

function crearDocumento() {
  const contenido: ElementoDeLaPantalla & { enfocado: ReturnType<typeof vi.fn>; clases: string[] } = {
    enfocado: vi.fn(),
    clases: [],
    focus: vi.fn(),
    classList: { add: vi.fn() },
  };
  const pantalla: ElementoDeLaPantalla & { clases: string[] } = { clases: [], focus: vi.fn(), classList: { add: vi.fn((c: string) => void pantalla.clases.push(c)) } };
  const elementos: Record<string, ElementoDeLaPantalla | undefined> = { [ID_DEL_CONTENIDO]: contenido, [ID_DE_LA_PANTALLA_DE_CARGA]: pantalla };
  const documento: DocumentoDelNavegador = { title: 'inicial', getElementById: vi.fn((id: string) => elementos[id] ?? null) };
  return { documento, contenido, pantalla, elementos };
}

describe('preparar', () => {
  it('desactiva la restauración automática del scroll: cada página empieza arriba', () => {
    const { ventana, historia } = crearVentana();
    crearPuertoDelNavegador(ventana, crearDocumento().documento).preparar();
    expect(historia.scrollRestoration).toBe('manual');
  });

  it('no escribe en el historial ni cambia nada más', () => {
    const { ventana, registro } = crearVentana();
    const { documento } = crearDocumento();
    crearPuertoDelNavegador(ventana, documento).preparar();
    expect(registro).toEqual([]);
    expect(documento.title).toBe('inicial');
  });
});

describe('leerUbicacion', () => {
  it('lee la ruta y la pila guardada en la entrada actual', () => {
    const { ventana } = crearVentana({ paginas: [100, 101] }, '/101');
    expect(crearPuertoDelNavegador(ventana, crearDocumento().documento).leerUbicacion()).toEqual({ pathname: '/101', paginas: [100, 101] });
  });

  it.each([null, undefined, 'texto', 5, [], [100, 101], {}, { otra: 1 }])('un estado que no es { paginas } (%j) no da pila', (estado) => {
    const { ventana } = crearVentana(estado);
    expect(crearPuertoDelNavegador(ventana, crearDocumento().documento).leerUbicacion().paginas).toBeUndefined();
  });

  it('solo cuenta la propiedad propia: una heredada no vale', () => {
    const { ventana } = crearVentana(Object.create({ paginas: [100] }));
    expect(crearPuertoDelNavegador(ventana, crearDocumento().documento).leerUbicacion().paginas).toBeUndefined();
  });

  it('devuelve lo guardado sin validarlo (lo valida el reductor)', () => {
    const { ventana } = crearVentana({ paginas: 'cualquier cosa' });
    expect(crearPuertoDelNavegador(ventana, crearDocumento().documento).leerUbicacion().paginas).toBe('cualquier cosa');
  });
});

describe('historia', () => {
  it('push añade una entrada con la pila de la sesión, sin título y con la URL pedida', () => {
    const { ventana, historia, registro } = crearVentana();
    crearPuertoDelNavegador(ventana, crearDocumento().documento).historia('push', '/101', [100, 101]);
    expect(registro).toEqual([['push', { paginas: [100, 101] }, '', '/101']]);
    expect(historia.replaceState).not.toHaveBeenCalled();
  });

  it('replace reemplaza la entrada actual', () => {
    const { ventana, historia, registro } = crearVentana();
    crearPuertoDelNavegador(ventana, crearDocumento().documento).historia('replace', '/100', [100]);
    expect(registro).toEqual([['replace', { paginas: [100] }, '', '/100']]);
    expect(historia.pushState).not.toHaveBeenCalled();
  });

  it('guarda una copia de la pila: cambiar el arreglo original después no altera lo guardado', () => {
    const { ventana, historia } = crearVentana();
    const pila = [100, 101];
    crearPuertoDelNavegador(ventana, crearDocumento().documento).historia('push', '/101', pila);
    pila.push(200);
    expect(historia.state).toEqual({ paginas: [100, 101] });
  });

  it('lo que se escribe se puede volver a leer', () => {
    const { ventana } = crearVentana();
    const puerto = crearPuertoDelNavegador(ventana, crearDocumento().documento);
    puerto.historia('push', '/200', [100, 200]);
    expect(puerto.leerUbicacion().paginas).toEqual([100, 200]);
  });

  it('historiaAtras llama a history.back() una vez', () => {
    const { ventana, historia } = crearVentana();
    crearPuertoDelNavegador(ventana, crearDocumento().documento).historiaAtras();
    expect(historia.back).toHaveBeenCalledTimes(1);
  });
});

describe('alCambiarLaHistoria (popstate)', () => {
  it('avisa con la ruta y la pila de la entrada a la que se llegó', () => {
    const { ventana, popstate } = crearVentana();
    const manejador = vi.fn();
    crearPuertoDelNavegador(ventana, crearDocumento().documento).alCambiarLaHistoria(manejador);
    popstate('/100', { paginas: [100] });
    expect(manejador).toHaveBeenCalledTimes(1);
    expect(manejador).toHaveBeenCalledWith({ pathname: '/100', paginas: [100] });
  });

  it('la baja quita exactamente el listener que se puso, y después ya no avisa', () => {
    const { ventana, manejadores, popstate } = crearVentana();
    const manejador = vi.fn();
    const baja = crearPuertoDelNavegador(ventana, crearDocumento().documento).alCambiarLaHistoria(manejador);
    expect(manejadores.size).toBe(1);
    baja();
    expect(manejadores.size).toBe(0);
    popstate('/100', { paginas: [100] });
    expect(manejador).not.toHaveBeenCalled();
  });

  it('un popstate no escribe en el historial: ni pushState ni replaceState (decisión H11)', () => {
    const { ventana, historia, popstate } = crearVentana();
    crearPuertoDelNavegador(ventana, crearDocumento().documento).alCambiarLaHistoria(() => undefined);
    popstate('/100', { paginas: [100] });
    popstate('/101', { paginas: [100, 101] });
    expect(historia.pushState).not.toHaveBeenCalled();
    expect(historia.replaceState).not.toHaveBeenCalled();
    expect(historia.back).not.toHaveBeenCalled();
  });

  it('con cualquier mezcla de escrituras y popstate, pushState se llama solo por las escrituras push (propiedad)', () => {
    type Paso = { p: 'push' | 'replace' } | { p: 'popstate' };
    const arbPaso = fc.oneof(fc.constantFrom<Paso>({ p: 'push' }, { p: 'replace' }), fc.constant<Paso>({ p: 'popstate' }));
    fc.assert(
      fc.property(fc.array(arbPaso, { maxLength: 40 }), (pasos) => {
        const { ventana, historia, popstate } = crearVentana();
        const puerto = crearPuertoDelNavegador(ventana, crearDocumento().documento);
        puerto.alCambiarLaHistoria(() => undefined);
        let pushes = 0;
        let replaces = 0;
        for (const paso of pasos) {
          if (paso.p === 'popstate') popstate('/101', { paginas: [100, 101] });
          else {
            puerto.historia(paso.p, '/100', [100]);
            if (paso.p === 'push') pushes++;
            else replaces++;
          }
        }
        expect(historia.pushState).toHaveBeenCalledTimes(pushes);
        expect(historia.replaceState).toHaveBeenCalledTimes(replaces);
      }),
    );
  });
});

describe('título, scroll, foco y pantalla de carga', () => {
  it('titulo cambia document.title', () => {
    const { ventana } = crearVentana();
    const { documento } = crearDocumento();
    crearPuertoDelNavegador(ventana, documento).titulo('Alertas - Teletexto 2.0');
    expect(documento.title).toBe('Alertas - Teletexto 2.0');
  });

  it('scrollAlInicio lleva la ventana a (0, 0)', () => {
    const { ventana } = crearVentana();
    crearPuertoDelNavegador(ventana, crearDocumento().documento).scrollAlInicio();
    expect(ventana.scrollTo).toHaveBeenCalledTimes(1);
    expect(ventana.scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('enfocarContenido enfoca main#contenido sin desplazar la página por su cuenta', () => {
    const { ventana } = crearVentana();
    const { documento, contenido } = crearDocumento();
    crearPuertoDelNavegador(ventana, documento).enfocarContenido();
    expect(documento.getElementById).toHaveBeenCalledWith('contenido');
    expect(contenido.focus).toHaveBeenCalledTimes(1);
    expect(contenido.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('enfocarContenido sin ese elemento no falla', () => {
    const { ventana } = crearVentana();
    const { documento, elementos } = crearDocumento();
    delete elementos[ID_DEL_CONTENIDO];
    expect(() => crearPuertoDelNavegador(ventana, documento).enfocarContenido()).not.toThrow();
  });

  it('ocultarPantallaDeCarga añade la clase listo a #pantalla-de-carga y a ningún otro elemento', () => {
    const { ventana } = crearVentana();
    const { documento, pantalla, contenido } = crearDocumento();
    crearPuertoDelNavegador(ventana, documento).ocultarPantallaDeCarga();
    expect(documento.getElementById).toHaveBeenCalledWith('pantalla-de-carga');
    expect(pantalla.classList.add).toHaveBeenCalledTimes(1);
    expect(pantalla.classList.add).toHaveBeenCalledWith('listo');
    expect(contenido.classList.add).not.toHaveBeenCalled();
  });

  it('ocultarPantallaDeCarga sin ese elemento no falla', () => {
    const { ventana } = crearVentana();
    const { documento, elementos } = crearDocumento();
    delete elementos[ID_DE_LA_PANTALLA_DE_CARGA];
    expect(() => crearPuertoDelNavegador(ventana, documento).ocultarPantallaDeCarga()).not.toThrow();
  });

  it('los identificadores y la clase son los de index.html y splash.css', () => {
    expect(ID_DE_LA_PANTALLA_DE_CARGA).toBe('pantalla-de-carga');
    expect(CLASE_DE_PANTALLA_LISTA).toBe('listo');
    expect(ID_DEL_CONTENIDO).toBe('contenido');
  });
});
