// Punto de entrada de la aplicación (tarea 7.4, bloque 6). Aquí, y solo aquí, se conectan las dependencias REALES del navegador: `fetch`, `setTimeout`, el reloj, `window` y
// `document`. Todo lo demás recibe esas dependencias inyectadas y se prueba sin navegador.
//
// Las vistas propias de cada página (Portada, Alertas, Precios y Mapa) son de las tareas 7.5 y siguientes: por ahora cada página muestra su título y sus metadatos.
import { render } from 'preact';
import './styles.css';
import {
  TIEMPO_LIMITE_POR_INTENTO_MS,
  crearCargarManifiesto,
  crearCargarPagina,
  programarConTemporizador,
  type DependenciasDeRed,
  type FetchDeRed,
} from './data/redDePaginas.ts';
import { ahoraDelSistema } from './format/dates.ts';
import { crearPuertoDeTeclado, type DocumentoDeTeclado } from './shell/adaptadorDeTeclado.ts';
import { crearPuertoDelNavegador, type DocumentoDelNavegador, type VentanaLike } from './shell/adaptadorDelNavegador.ts';
import { Aplicacion } from './shell/Aplicacion.tsx';
import { crearControlador } from './shell/controlador.ts';

const raiz = document.getElementById('app');
if (raiz) {
  const red: DependenciasDeRed = {
    solicitar: ((url, init) => fetch(url, init)) as FetchDeRed,
    programar: programarConTemporizador,
    ahora: ahoraDelSistema,
    // PENDIENTE de aprobación (H5): sin límite por intento. Ver el comentario de `data/redDePaginas.ts`.
    tiempoLimitePorIntentoMs: TIEMPO_LIMITE_POR_INTENTO_MS,
  };
  const controlador = crearControlador({
    cargarPagina: crearCargarPagina(red),
    cargarManifiesto: crearCargarManifiesto(red),
    programar: programarConTemporizador,
    ahora: ahoraDelSistema,
    teclado: crearPuertoDeTeclado(document as unknown as DocumentoDeTeclado),
    navegador: crearPuertoDelNavegador(window as unknown as VentanaLike, document as unknown as DocumentoDelNavegador),
  });
  controlador.iniciar();
  render(<Aplicacion controlador={controlador} />, raiz);
}
