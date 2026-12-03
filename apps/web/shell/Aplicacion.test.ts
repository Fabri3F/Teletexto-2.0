import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as redDePaginas from '../data/redDePaginas.ts';

// Tarea 7.4, bloque 6: reglas de arquitectura de la integración. `Aplicacion.tsx` usa hooks de Preact y no se puede pintar sin DOM (se verifica en el navegador, bloque 7):
// aquí se comprueba, leyendo el código fuente sin comentarios, que la integración respeta la separación entre lógica, presentación y adaptadores (structure.md).
const raiz = new URL('../', import.meta.url);

/** El código de un archivo sin comentarios (los comentarios explican lo que NO se hace y nombran las palabras prohibidas). */
const codigo = (ruta: string): string =>
  readFileSync(new URL(ruta, raiz), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

/** Todos los archivos de la aplicación que no son pruebas, con su ruta relativa a `apps/web`. */
function fuentesDeLaAplicacion(): string[] {
  return readdirSync(fileURLToPath(raiz), { recursive: true, encoding: 'utf8' })
    .map((ruta) => ruta.replaceAll('\\', '/'))
    .filter((ruta) => /\.(ts|tsx)$/.test(ruta) && !/\.test\.tsx?$/.test(ruta) && !ruta.includes('node_modules') && !ruta.endsWith('shell/vnodes.ts') && !/(^|\/)vite\.config\.ts$/.test(ruta));
}

const ADAPTADORES_DEL_DOM = ['main.tsx', 'shell/adaptadorDeTeclado.ts', 'shell/adaptadorDelNavegador.ts'];

describe('la lógica del shell no toca el navegador', () => {
  const logica = ['shell/estadoShell.ts', 'shell/controlador.ts'];

  it.each(logica)('%s no usa el DOM, la red, el almacenamiento, el reloj ni temporizadores directamente', (archivo) => {
    expect(codigo(archivo)).not.toMatch(
      /\bdocument\b|\bwindow\b|\bglobalThis\b|\bfetch\(|XMLHttpRequest|\bcaches\b|serviceWorker|indexedDB|localStorage|sessionStorage|\bnavigator\b|setTimeout|setInterval|requestAnimationFrame|Date\.now|new Date\(|performance\.|addEventListener|\.focus\(|pushState|replaceState|popstate|\blocation\b|innerHTML/,
    );
  });

  it('el reductor no importa nada de la red, los adaptadores ni el controlador, y de Preact solo un tipo', () => {
    const importaciones = [...readFileSync(new URL('shell/estadoShell.ts', raiz), 'utf8').matchAll(/^import (type )?[^;]*from '([^']+)'/gm)].map((m) => ({ tipo: m[1] !== undefined, origen: m[2] as string }));
    for (const { origen } of importaciones) expect(origen).not.toMatch(/redDePaginas|adaptador|controlador|Aplicacion|armazon|preact$|preact\//i);
    // Mensajes.tsx se importa solo como tipo (AvisoDeNavegacion): no arrastra componentes al reductor.
    expect(importaciones.filter((i) => i.origen.endsWith('Mensajes.tsx')).every((i) => i.tipo)).toBe(true);
    expect(importaciones.filter((i) => i.origen.endsWith('pageLoader.ts')).every((i) => i.tipo)).toBe(true);
  });

  it('el controlador no importa componentes ni el DOM: solo el reductor, teclas y los tipos de los puertos', () => {
    const importaciones = [...readFileSync(new URL('shell/controlador.ts', raiz), 'utf8').matchAll(/^import (type )?[^;]*from '([^']+)'/gm)].map((m) => ({ tipo: m[1] !== undefined, origen: m[2] as string }));
    for (const { origen } of importaciones) expect(origen).not.toMatch(/\.tsx$|preact|Armazon|Mensajes|Cabecera/);
    // De la red solo se importa un tipo (`Programar`): el controlador no llama a ningún adaptador de red.
    expect(importaciones.filter((i) => i.origen.endsWith('redDePaginas.ts')).every((i) => i.tipo)).toBe(true);
  });
});

describe('solo los adaptadores y main.tsx tocan el DOM, el historial y la red', () => {
  const fuentes = fuentesDeLaAplicacion();

  it('se encuentran los archivos de la aplicación', () => {
    expect(fuentes).toEqual(expect.arrayContaining(['main.tsx', 'shell/estadoShell.ts', 'shell/controlador.ts', 'shell/Aplicacion.tsx', 'data/redDePaginas.ts', 'data/pageLoader.ts']));
  });

  it('document y window solo aparecen en main.tsx y en los dos adaptadores', () => {
    for (const archivo of fuentes.filter((f) => !ADAPTADORES_DEL_DOM.includes(f))) expect(codigo(archivo), archivo).not.toMatch(/\bdocument\.|\bwindow\./);
  });

  it('el historial del navegador solo lo escribe adaptadorDelNavegador.ts', () => {
    for (const archivo of fuentes.filter((f) => f !== 'shell/adaptadorDelNavegador.ts')) expect(codigo(archivo), archivo).not.toMatch(/\.pushState\(|\.replaceState\(|\.scrollRestoration|\.history\.back\(|'popstate'/);
  });

  it('fetch solo se llama en main.tsx (los demás lo reciben inyectado) y setTimeout solo en redDePaginas.ts', () => {
    for (const archivo of fuentes) {
      if (archivo !== 'main.tsx') expect(codigo(archivo), archivo).not.toMatch(/(^|[^.\w])fetch\(/);
      if (archivo !== 'data/redDePaginas.ts') expect(codigo(archivo), archivo).not.toMatch(/\bsetTimeout\(|\bsetInterval\(|\bclearTimeout\(/);
    }
  });

  it('ningún archivo de la aplicación usa innerHTML, dangerouslySetInnerHTML, estilos en línea ni eval', () => {
    for (const archivo of fuentes) expect(codigo(archivo), archivo).not.toMatch(/innerHTML|dangerouslySetInnerHTML|\bstyle\s*=|\beval\(|new Function\(|document\.write/);
  });

  it('el reloj del sistema (Date.now) se lee solo en format/dates.ts; todos los demás lo reciben inyectado', () => {
    const conReloj = fuentes.filter((f) => /Date\.now\(\)/.test(codigo(f)));
    expect(conReloj.sort()).toEqual(['format/dates.ts']);
  });
});

describe('Aplicacion.tsx: delgada y sin lógica', () => {
  const fuente = readFileSync(new URL('shell/Aplicacion.tsx', raiz), 'utf8');
  const sinComentarios = codigo('shell/Aplicacion.tsx');

  it('tiene pocas líneas de código: la lógica está en el reductor y el controlador', () => {
    const lineas = sinComentarios.split('\n').filter((l) => l.trim() !== '');
    expect(lineas.length).toBeLessThan(45);
  });

  it('solo se suscribe al controlador y lo detiene al desmontar', () => {
    expect(sinComentarios).toMatch(/useEffect\(/);
    expect(sinComentarios).toMatch(/controlador\.suscribir\(/);
    expect(sinComentarios).toMatch(/controlador\.detener\(\)/);
    expect(sinComentarios).toMatch(/return \(\) => \{[\s\S]*baja\(\);[\s\S]*controlador\.detener\(\);[\s\S]*\}/);
  });

  it('no inicia el controlador (main.tsx lo hace antes de pintar) ni lee la red, el reloj, el DOM ni el historial', () => {
    expect(sinComentarios).not.toMatch(/\.iniciar\(/);
    expect(sinComentarios).not.toMatch(/\bfetch\(|setTimeout|Date\.now|\bdocument\b|\bwindow\b|pushState|\bnavigator\b/);
    expect(fuente).toContain("from 'preact/hooks'");
  });

  it('pasa a Armazon los manejadores del controlador tal cual, sin envolverlos', () => {
    for (const [prop, valor] of [
      ['onDigito', 'controlador.onDigito'],
      ['onInicio', 'controlador.onInicio'],
      ['onAtras', 'controlador.onAtras'],
      ['onReintentar', 'controlador.onReintentar'],
    ]) {
      expect(sinComentarios).toContain(`${prop}={${valor}}`);
    }
    expect(sinComentarios).toContain('aviso={avisoDe(estado)}');
    expect(sinComentarios).toContain('entrada={estado.entrada}');
    expect(sinComentarios).toContain('pagina={page}');
  });

  it('las vistas por tipo de página no se dan en el bloque 6: el contenido propio es opcional y por tipo', () => {
    expect(sinComentarios).toMatch(/vistas\?\.\[page\.tipo\]/);
  });
});

describe('main.tsx: la composición real', () => {
  const fuente = codigo('main.tsx');

  it('inicia el controlador ANTES de pintar la aplicación', () => {
    const iniciar = fuente.indexOf('controlador.iniciar()');
    const pintar = fuente.indexOf('render(');
    expect(iniciar).toBeGreaterThan(0);
    expect(pintar).toBeGreaterThan(iniciar);
  });

  it('conecta las dependencias reales a los adaptadores y pinta <Aplicacion controlador=...>', () => {
    expect(fuente).toContain('crearPuertoDeTeclado(document as unknown as DocumentoDeTeclado)');
    expect(fuente).toContain('crearPuertoDelNavegador(window as unknown as VentanaLike, document as unknown as DocumentoDelNavegador)');
    expect(fuente).toContain('crearCargarPagina(red)');
    expect(fuente).toContain('crearCargarManifiesto(red)');
    expect(fuente).toContain('<Aplicacion controlador={controlador} />');
    expect(fuente).toMatch(/solicitar: \(\(url, init\) => fetch\(url, init\)\) as FetchDeRed/);
  });

  it('H5: pasa el tiempo límite aprobado por intento (la constante de redDePaginas, 5 000 ms) sin escribir ningún número en main.tsx', () => {
    expect(fuente).toContain('tiempoLimitePorIntentoMs: TIEMPO_LIMITE_POR_INTENTO_MS');
    expect(redDePaginas.TIEMPO_LIMITE_POR_INTENTO_MS).toBe(5000);
    expect(fuente).not.toMatch(/tiempoLimitePorIntentoMs:\s*\d/);
    expect(fuente).not.toMatch(/\b10_?000\b|\b3_?000\b|\b5_?000\b/);
  });

  it('no usa la caché, el service worker ni la sincronización (tarea 8.1)', () => {
    expect(fuente).not.toMatch(/\bcaches\b|serviceWorker|indexedDB|sync/i);
  });
});

describe('la política de reintentos de 7.1 no se tocó', () => {
  it('pageLoader.ts y retry.ts no importan nada nuevo del shell ni de la red', () => {
    for (const archivo of ['data/pageLoader.ts', 'data/retry.ts']) expect(codigo(archivo), archivo).not.toMatch(/shell\/|redDePaginas|controlador|estadoShell/);
  });

  it('las carpetas de la aplicación mantienen su estructura: sin archivos fuera de lo aprobado en shell/ y data/', () => {
    const shell = readdirSync(new URL('shell/', raiz), { encoding: 'utf8' }).filter((f) => !/\.test\.tsx?$/.test(f));
    expect(shell.sort()).toEqual(
      [
        'Aplicacion.tsx',
        'Armazon.tsx',
        'Cabecera.tsx',
        'EnlaceAlOriginal.tsx',
        'EtiquetaDePrueba.tsx',
        'Mensajes.tsx',
        'MetadatosDePagina.tsx',
        'PaginaDeTeletexto.tsx',
        'TecladoNumerico.tsx',
        'adaptadorDeTeclado.ts',
        'adaptadorDelNavegador.ts',
        'controlador.ts',
        'estadoShell.ts',
        'vnodes.ts',
      ].sort(),
    );
    const data = readdirSync(new URL('data/', raiz), { encoding: 'utf8' }).filter((f) => !/\.test\.tsx?$/.test(f));
    expect(data.sort()).toEqual(['pageLoader.ts', 'redDePaginas.ts', 'retry.ts']);
  });
});
