// Aplicación: une el controlador con el armazón (tarea 7.4, bloque 6).
//
// Es la única pieza con estado de Preact y es deliberadamente mínima: se suscribe al controlador, vuelve a pintar con cada cambio de su estado y le pasa a `Armazon` los
// datos y los manejadores. Toda la lógica (estado, carga, temporizadores, teclado, historial, foco) está en `estadoShell.ts` y `controlador.ts`, que se prueban en Node.
// Esta pieza no lee la red, el reloj ni el DOM: recibe el controlador ya construido (`main.tsx` lo crea con las dependencias reales).
//
// El controlador se inicia ANTES de pintar (en `main.tsx`), así la primera pantalla ya muestra "Cargando la página" y no un armazón vacío. Al desmontar se detiene: cancela
// las cargas y los temporizadores y deja de escuchar el teclado y el historial.
import type { Page } from '@teletexto/modelo';
import type { ComponentChildren, VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Armazon } from './Armazon.tsx';
import type { Controlador } from './controlador.ts';
import { avisoDe } from './estadoShell.ts';

/** Contenido propio de cada tipo de página (`page.tipo`). En el bloque 6 no hay ninguno: las tareas 7.5 y 7.6 los aportan. */
export type VistasPorTipo = Readonly<Partial<Record<string, (pagina: Page) => ComponentChildren>>>;

export interface PropsDeAplicacion {
  readonly controlador: Controlador;
  readonly vistas?: VistasPorTipo;
}

export function Aplicacion({ controlador, vistas }: PropsDeAplicacion): VNode {
  const [estado, setEstado] = useState(controlador.estado());
  useEffect(() => {
    const baja = controlador.suscribir(setEstado);
    // Un cambio ocurrido entre el primer pintado y esta suscripción no se pierde.
    setEstado(controlador.estado());
    return () => {
      baja();
      controlador.detener();
    };
  }, [controlador]);

  const page = estado.mostrada?.page;
  const vista = page === undefined ? undefined : vistas?.[page.tipo];
  return (
    <Armazon
      pagina={page}
      entrada={estado.entrada}
      aviso={avisoDe(estado)}
      onDigito={controlador.onDigito}
      onInicio={controlador.onInicio}
      onAtras={controlador.onAtras}
      onReintentar={controlador.onReintentar}
    >
      {page !== undefined && vista !== undefined ? vista(page) : undefined}
    </Armazon>
  );
}
