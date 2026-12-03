import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analizarArchivos,
  analizarFuentes,
  clasificarFuente,
  normalizarFuente,
  type ArchivoBundle,
  type Hallazgo,
  type Regla,
} from './analisis.ts';
import { PREFIJO_CANARIO, VARIABLES_SOLO_SERVIDOR, valorCanario } from './constantes.ts';
import { clavePrivadaPemEfimera, clavesJwkEfimeras, polyfillDeVite, tokenConFormaDeGitHub } from './ayudas-de-prueba.ts';

// Tarea 14.5. Requisitos 15.4 y 15.5. Análisis puro del bundle del cliente, con archivos en memoria.
// Los valores con forma de secreto se fabrican en cada ejecución. No hay credenciales en este archivo.

const archivo = (ruta: string, contenido: string): ArchivoBundle => ({ ruta, contenido });
const reglas = (hallazgos: readonly Hallazgo[]): Regla[] => hallazgos.map((h) => h.regla);
const js = (contenido: string): ArchivoBundle => archivo('assets/index-abc123.js', contenido);

const NAMESPACES = 'var a=`http://www.w3.org/2000/svg`,b=`http://www.w3.org/1998/Math/MathML`,c=`http://www.w3.org/1999/xhtml`;';
const HTML = '<!doctype html><html lang="es"><head><link rel="stylesheet" href="/splash.css"></head><body><div id="app"></div><script type="module" src="/assets/index-abc123.js"></script></body></html>';
const GEOMETRIA = readFileSync(new URL('../../public/geo/departamentos.json', import.meta.url), 'utf8');

/** Bundle parecido al real: HTML, CSS, JS con el polyfill de Vite y los espacios de nombres de Preact, cabeceras y geometría. */
function bundleLimpio(): ArchivoBundle[] {
  return [
    archivo('index.html', HTML),
    archivo('_headers', "/*\n  Content-Security-Policy: default-src 'self'; connect-src 'self'\n"),
    archivo('assets/index-abc123.css', 'body{margin:0}@font-face{src:local(monospace)}'),
    js(`${polyfillDeVite()}${NAMESPACES}render(e);`),
    archivo('geo/departamentos.json', GEOMETRIA),
  ];
}

describe('bundle limpio', () => {
  it('un bundle con el polyfill de Vite, los espacios de nombres W3C y la geometría no tiene infracciones', () => {
    expect(analizarArchivos(bundleLimpio())).toEqual([]);
  });

  it('la geometría real tiene claves "d" de SVG y no se confunde con un JWK privado', () => {
    expect(GEOMETRIA.match(/"d"\s*:\s*"/g)?.length).toBeGreaterThanOrEqual(25);
    expect(analizarArchivos([archivo('index.html', HTML), archivo('geo/departamentos.json', GEOMETRIA)])).toEqual([]);
  });

  it('un valor "d" de 43 caracteres base64url sin "kty" cerca (un SVG compacto) no es una clave', () => {
    const d = 'M10-5L20-6L30-7L40-8L50-9L60-10L70-11L80-12L90';
    expect(d).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(analizarArchivos([archivo('index.html', HTML), archivo('geo/forma.json', JSON.stringify({ d }))])).toEqual([]);
  });

  it('un JWK público (sin "d") no es una infracción', () => {
    const { publico } = clavesJwkEfimeras();
    expect(analizarArchivos([archivo('index.html', HTML), archivo('clave.json', JSON.stringify(publico))])).toEqual([]);
  });
});

describe('sin archivos analizables', () => {
  it('una lista vacía es una infracción: un análisis que no vio nada no aprueba el bundle', () => {
    expect(reglas(analizarArchivos([]))).toEqual(['sin_archivos']);
  });

  it('archivos sin ningún archivo de código también lo son', () => {
    expect(reglas(analizarArchivos([archivo('p/100.json', '{}'), archivo('d/alertas.json', '[]')]))).toEqual(['sin_archivos']);
  });
});

describe('claves privadas y credenciales', () => {
  it('detecta una clave privada PEM, también dentro de un archivo de datos', () => {
    const pem = clavePrivadaPemEfimera();
    expect(pem).toContain('PRIVATE KEY');
    expect(reglas(analizarArchivos([archivo('index.html', HTML), archivo('p/100.json', JSON.stringify({ nota: pem }))]))).toEqual(['clave_pem']);
    expect(reglas(analizarArchivos([js(`var k=\`${pem}\`;`)]))).toEqual(['clave_pem']);
  });

  it('detecta cabeceras PEM RSA, EC, OpenSSH y PGP', () => {
    for (const tipo of ['RSA PRIVATE KEY', 'EC PRIVATE KEY', 'OPENSSH PRIVATE KEY', 'ENCRYPTED PRIVATE KEY', 'PGP PRIVATE KEY BLOCK']) {
      const cabecera = ['-----BEGIN', tipo].join(' ') + '-----';
      expect(reglas(analizarArchivos([archivo('index.html', `${HTML}<!-- ${cabecera} -->`)])), tipo).toEqual(['clave_pem']);
    }
  });

  it('una clave pública PEM no es una infracción', () => {
    const publica = `${['-----BEGIN', 'PUBLIC KEY'].join(' ')}-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE\n${['-----END', 'PUBLIC KEY'].join(' ')}-----`;
    expect(analizarArchivos([archivo('index.html', HTML), archivo('clave.pub', publica)])).toEqual([]);
  });

  it('detecta un JWK privado con "kty" antes o después de "d", y como objeto de JavaScript', () => {
    const { privado } = clavesJwkEfimeras();
    const { d, ...resto } = privado;
    expect(typeof d).toBe('string');
    const kPrimero = JSON.stringify({ ...resto, d });
    const dPrimero = JSON.stringify({ d, ...resto });
    const comoObjeto = `var k={kty:"EC",crv:"P-256",d:"${String(d)}",x:"abc",y:"def"};`;
    expect(reglas(analizarArchivos([archivo('index.html', HTML), archivo('a.json', kPrimero)]))).toEqual(['clave_jwk_privada']);
    expect(reglas(analizarArchivos([archivo('index.html', HTML), archivo('b.json', dPrimero)]))).toEqual(['clave_jwk_privada']);
    expect(reglas(analizarArchivos([js(comoObjeto)]))).toEqual(['clave_jwk_privada']);
  });

  it('el aviso de un JWK privado no incluye el valor de "d"', () => {
    const { privado } = clavesJwkEfimeras();
    const hallazgos = analizarArchivos([archivo('index.html', HTML), archivo('a.json', JSON.stringify(privado))]);
    expect(JSON.stringify(hallazgos)).not.toContain(String(privado['d']));
  });

  it('un token con la forma de una credencial de GitHub no es una regla del verificador propio: lo cubre Gitleaks', () => {
    // El verificador propio solo cubre lo que Gitleaks no conoce (JWK, valores del entorno del proyecto, canarios).
    expect(analizarArchivos([js(`var t="${tokenConFormaDeGitHub()}";`)])).toEqual([]);
  });
});

describe('variables de entorno del servidor y canarios', () => {
  it('detecta el nombre de cada variable del servidor', () => {
    expect(VARIABLES_SOLO_SERVIDOR.length).toBeGreaterThanOrEqual(8);
    for (const variable of VARIABLES_SOLO_SERVIDOR) {
      expect(reglas(analizarArchivos([js(`var x=env.${variable};`)])), variable).toEqual(['variable_servidor']);
    }
  });

  it('no confunde un nombre más largo o más corto con una variable del servidor', () => {
    expect(analizarArchivos([js('var a="NO_ADMIN_GITHUB_TOKEN_X";var b="ADMIN_GITHUB";')])).toEqual([]);
  });

  it('detecta cada canario y el prefijo de un canario desconocido', () => {
    for (const variable of VARIABLES_SOLO_SERVIDOR) {
      const hallazgos = analizarArchivos([js(`var x="${valorCanario(variable)}";`)]);
      expect(reglas(hallazgos), variable).toContain('canario');
    }
    expect(reglas(analizarArchivos([js(`var x="${PREFIJO_CANARIO}OTRA_VARIABLE-NO-ES-UN-SECRETO";`)]))).toEqual(['canario']);
  });

  it('detecta el valor real de una variable del servidor presente en el entorno, en cada codificación, sin mostrarlo', () => {
    // El valor lleva caracteres que cambian entre las codificaciones: comillas, barra, "?", ">" y espacios.
    const valor = `va"lor\\??>>-ficticio ${Math.random().toString(36).slice(2)}-${Date.now()}`;
    const entorno = { ADMIN_GITHUB_TOKEN: valor };
    const codificaciones: Record<string, string> = {
      literal: valor,
      json: JSON.stringify(valor).slice(1, -1),
      url: encodeURIComponent(valor),
      base64: Buffer.from(valor).toString('base64'),
      base64url: Buffer.from(valor).toString('base64url'),
    };
    // Cada codificación es distinta de las demás: así cada una se prueba por separado.
    expect(new Set(Object.values(codificaciones)).size).toBe(5);
    for (const [nombre, texto] of Object.entries(codificaciones)) {
      const hallazgos = analizarArchivos([js(`var x="${texto}";`)], { entorno });
      expect(reglas(hallazgos), nombre).toEqual(['valor_servidor']);
      expect(JSON.stringify(hallazgos), nombre).not.toContain(valor);
    }
  });
  it('un valor de entorno demasiado corto no se busca (evita coincidencias accidentales)', () => {
    expect(analizarArchivos([js('var x="abc123";')], { entorno: { ADMIN_GITHUB_REF: 'abc123' } })).toEqual([]);
    expect(analizarArchivos([js('var x="main";')], { entorno: { ADMIN_GITHUB_REF: 'main' } })).toEqual([]);
  });

  it('una variable del entorno que no es del servidor no se busca', () => {
    const valor = 'un-valor-largo-de-otra-variable-12345';
    expect(analizarArchivos([js(`var x="${valor}";`)], { entorno: { HOME: valor } })).toEqual([]);
  });
});

describe('destinos externos', () => {
  it('permite exactamente los tres espacios de nombres W3C', () => {
    expect(analizarArchivos([js(NAMESPACES), archivo('index.html', HTML)])).toEqual([]);
  });

  it('rechaza destinos que se parecen a un espacio de nombres pero no lo son', () => {
    const imitaciones = [
      'http://www.w3.org/2000/svg.evil.example/x',
      'http://www.w3.org/2000/svg/extra',
      'https://www.w3.org/2000/svg',
      'http://www.w3.org/1999/xlink',
      'http://www.w3.org.evil.example/2000/svg',
    ];
    for (const url of imitaciones) {
      expect(reglas(analizarArchivos([js(`var a="${url}";`)])), url).toEqual(['destino_externo']);
    }
  });

  it('rechaza un destino externo en JavaScript, HTML, CSS y manifest', () => {
    const casos: ArchivoBundle[] = [
      js('var a="https://api.example.com/datos";'),
      archivo('index.html', `${HTML}<img src="https://cdn.example.com/a.png">`),
      archivo('assets/x.css', '@font-face{src:url(https://fuentes.example.com/a.woff2)}'),
      archivo('app.webmanifest', '{"start_url":"https://otro.example.com/"}'),
      archivo('sw.js', 'var a="wss://tiempo-real.example.com/";'),
    ];
    for (const caso of casos) {
      expect(reglas(analizarArchivos([archivo('index.html', HTML), caso])), caso.ruta).toEqual(['destino_externo']);
    }
  });

  it('rechaza destinos sin esquema (//host) en atributos de HTML y en CSS', () => {
    expect(reglas(analizarArchivos([archivo('index.html', `${HTML}<script src="//cdn.example.com/x.js"></script>`)]))).toEqual(['destino_externo']);
    expect(reglas(analizarArchivos([archivo('index.html', HTML), archivo('a.css', 'a{background:url(//cdn.example.com/a.png)}')]))).toEqual(['destino_externo']);
    expect(reglas(analizarArchivos([archivo('index.html', HTML), archivo('a.css', '@import "//fuentes.example.com/a.css";')]))).toEqual(['destino_externo']);
  });

  it('una ruta del mismo origen no es un destino externo', () => {
    expect(analizarArchivos([archivo('index.html', `${HTML}<a href="/p/101.json">101</a><img src="/img/a.svg">`)])).toEqual([]);
  });

  it('las URL de los archivos de datos (urlOriginal, licencias) no se tratan como destinos del cliente', () => {
    const datos = JSON.stringify({ urlOriginal: 'https://example.com/teletexto/prueba/aviso-003', licencia: 'https://opendatacommons.org/licenses/by/1.0/' });
    expect(analizarArchivos([archivo('index.html', HTML), archivo('d/alertas.json', datos), archivo('p/101.json', datos)])).toEqual([]);
  });

  it('el aviso de un destino no muestra la ruta ni la consulta, que podrían llevar una clave', () => {
    const clave = `clave-ficticia-${Math.random().toString(36).slice(2)}`;
    const hallazgos = analizarArchivos([js(`var a="https://api.example.com/v1/x?key=${clave}";`)]);
    expect(reglas(hallazgos)).toEqual(['destino_externo']);
    expect(JSON.stringify(hallazgos)).not.toContain(clave);
    expect(hallazgos[0]?.detalle).toContain('https://api.example.com');
  });
});

describe('solicitudes directas al Resumidor_IA', () => {
  const PROVEEDORES = [
    'https://api.anthropic.com/v1/messages',
    'https://api.openai.com/v1/chat/completions',
    'https://generativelanguage.googleapis.com/v1beta/models/modelo:generateContent',
    'https://api.mistral.ai/v1/chat',
    'https://api.groq.com/openai/v1/chat',
    'https://openrouter.ai/api/v1/chat',
  ];

  it('rechaza la URL de un proveedor de IA con la regla del Resumidor_IA, en cualquier archivo de código', () => {
    for (const url of PROVEEDORES) {
      expect(reglas(analizarArchivos([js(`var u="${url}";`)])), url).toEqual(['resumidor_ia']);
      expect(reglas(analizarArchivos([archivo('index.html', HTML), archivo('sw.js', `var u="${url}";`)])), `sw ${url}`).toEqual(['resumidor_ia']);
    }
  });

  it('rechaza una llamada a fetch con la URL de un proveedor, con las dos reglas', () => {
    const hallazgos = analizarArchivos([js('async function f(m){return fetch("https://api.anthropic.com/v1/messages",{method:"POST",body:m})}')]);
    expect(reglas(hallazgos).sort()).toEqual(['red_fetch', 'resumidor_ia']);
  });

  it('rechaza otro host de IA que no está en la lista, porque cualquier destino externo falla', () => {
    expect(reglas(analizarArchivos([js('var u="https://llm.nuevo-proveedor.example/v1";')]))).toEqual(['destino_externo']);
  });

  it('rechaza una URL de IA guardada en un manifest o en el HTML', () => {
    expect(reglas(analizarArchivos([archivo('index.html', `${HTML}<link rel="preconnect" href="https://api.openai.com">`)]))).toEqual(['resumidor_ia']);
  });
});

describe('mecanismos de comunicación de red', () => {
  const CASOS: ReadonlyArray<readonly [string, Regla, string]> = [
    ['fetch(url)', 'red_fetch', 'function f(u){return fetch(u)}'],
    ['self.fetch', 'red_fetch', 'self.fetch("/p/101.json")'],
    ['window.fetch', 'red_fetch', 'window.fetch(u)'],
    ['alias de fetch', 'red_fetch', 'const g=fetch;g("/x")'],
    ['fetch con corchetes', 'red_fetch', 'self["fetch"]("/x")'],
    ['fetch con plantilla', 'red_fetch', 'globalThis[`fetch`](x)'],
    ['XMLHttpRequest', 'red_xmlhttprequest', 'var r=new XMLHttpRequest;r.open("GET","/x")'],
    ['sendBeacon', 'red_sendbeacon', 'navigator.sendBeacon("/x",d)'],
    ['WebSocket', 'red_websocket', 'new WebSocket(u)'],
    ['EventSource', 'red_eventsource', 'new EventSource(u)'],
    ['importScripts', 'red_importscripts', 'importScripts(u)'],
    ['import dinámico con literal', 'import_dinamico', 'import("./chunk.js")'],
    ['import dinámico con variable', 'import_dinamico', 'import(u)'],
  ];

  it.each(CASOS)('detecta %s', (_nombre, regla, codigo) => {
    expect(reglas(analizarArchivos([js(codigo)]))).toEqual([regla]);
  });

  it('detecta los mecanismos de red también en un service worker y en el HTML', () => {
    expect(reglas(analizarArchivos([archivo('index.html', HTML), archivo('sw.js', 'self.addEventListener("fetch",e=>e.respondWith(fetch(e.request)))')]))).toEqual(['red_fetch']);
    expect(reglas(analizarArchivos([archivo('index.html', `${HTML}<script>new XMLHttpRequest</script>`)]))).toEqual(['red_xmlhttprequest']);
  });

  it('el nombre "fetch" como cadena sola (evento de un service worker) no es una llamada', () => {
    expect(analizarArchivos([archivo('index.html', HTML), archivo('sw.js', 'self.addEventListener("fetch",o);self.addEventListener(`fetch`,o);')])).toEqual([]);
  });

  it('no confunde import.meta, nombres más largos ni propiedades con los mecanismos de red', () => {
    const codigo = 'var a=import.meta.url,b=prefetch,c=fetchData,d=o.import(x),e="XMLHttpRequestX",f=refetch(1),g=WebSocketServer;';
    expect(analizarArchivos([js(codigo)])).toEqual([]);
  });

  it('un mecanismo de red en un archivo de datos no se analiza (son datos, no código)', () => {
    expect(analizarArchivos([archivo('index.html', HTML), archivo('p/100.json', '{"texto":"fetch XMLHttpRequest WebSocket"}')])).toEqual([]);
  });

  it('informa de la posición del hallazgo (línea y columna)', () => {
    const [h] = analizarArchivos([js('var a=1;\nvar b=2;\n  fetch(x)')]);
    expect(h).toMatchObject({ regla: 'red_fetch', archivo: 'assets/index-abc123.js', linea: 3, columna: 3 });
  });
});

describe('excepción del fetch de Vite (polyfill de modulepreload)', () => {
  it('el polyfill completo de Vite pasa', () => {
    expect(analizarArchivos([js(polyfillDeVite())])).toEqual([]);
  });

  it('pasa con otros nombres de variables, porque el minificador los cambia', () => {
    const otro = polyfillDeVite().replaceAll('e.ep', 'q.ep').replace('function n(e)', 'function z(q)').replace('let n=t(e);fetch(e.href,n)', 'let w=t(q);fetch(q.href,w)');
    expect(otro).not.toBe(polyfillDeVite());
    expect(analizarArchivos([js(otro)])).toEqual([]);
  });

  it('un fetch distinto en el mismo archivo se rechaza aunque el polyfill esté presente', () => {
    const hallazgos = analizarArchivos([js(`${polyfillDeVite()}function g(u){return fetch(u)}`)]);
    expect(reglas(hallazgos)).toEqual(['red_fetch']);
  });

  it('el polyfill modificado para llamar a otro destino se rechaza', () => {
    const variantes = [
      polyfillDeVite().replace('fetch(e.href,n)', 'fetch("/otro",n)'),
      polyfillDeVite().replace('fetch(e.href,n)', 'fetch(e.src,n)'),
      polyfillDeVite().replace('fetch(e.href,n)', 'fetch(e.href,n),fetch(e.href)'),
      polyfillDeVite().replace('if(e.ep)return;', ''),
      polyfillDeVite().replace('fetch(e.href,n)', 'self.fetch(e.href,n)'),
    ];
    for (const variante of variantes) {
      expect(reglas(analizarArchivos([js(variante)])), variante).toContain('red_fetch');
    }
  });

  it('la función sin el arranque del polyfill (sin su contexto) no se exceptúa', () => {
    expect(reglas(analizarArchivos([js('function n(e){if(e.ep)return;e.ep=!0;let n=t(e);fetch(e.href,n)}')]))).toEqual(['red_fetch']);
  });

  it('la excepción es solo para fetch: los demás mecanismos siguen rechazados dentro del polyfill', () => {
    const hallazgos = analizarArchivos([js(`${polyfillDeVite()}var r=new XMLHttpRequest;navigator.sendBeacon(u);`)]);
    expect(reglas(hallazgos).sort()).toEqual(['red_sendbeacon', 'red_xmlhttprequest']);
  });

  it('la excepción no deja pasar un destino externo escrito dentro del polyfill', () => {
    const hallazgos = analizarArchivos([js(polyfillDeVite().replace('fetch(e.href,n)', 'fetch("https://api.anthropic.com/v1/messages",n)'))]);
    expect(reglas(hallazgos)).toContain('resumidor_ia');
  });
});

describe('source maps en el artefacto final', () => {
  it('un archivo .map en el bundle es una infracción', () => {
    expect(reglas(analizarArchivos([...bundleLimpio(), archivo('assets/index-abc123.js.map', '{"version":3,"sources":[]}')]))).toEqual(['sourcemap_en_artefacto']);
  });

  it('la referencia //# sourceMappingURL en un JS o CSS es una infracción', () => {
    expect(reglas(analizarArchivos([js('var a=1;\n//# sourceMappingURL=index.js.map')]))).toEqual(['sourcemap_en_artefacto']);
    expect(reglas(analizarArchivos([archivo('a.css', 'a{b:c}\n/*# sourceMappingURL=a.css.map */'), archivo('index.html', HTML)]))).toEqual(['sourcemap_en_artefacto']);
  });

  it('en la compilación temporal los source maps son esperados', () => {
    const archivos = [js('var a=1;\n//# sourceMappingURL=index.js.map'), archivo('assets/index.js.map', '{"version":3,"sources":[]}')];
    expect(analizarArchivos(archivos, { esCompilacionTemporal: true })).toEqual([]);
  });

  it('en la compilación temporal se siguen detectando los secretos fuera de los .map', () => {
    const archivos = [js(`var a="${valorCanario('ADMIN_GITHUB_TOKEN')}";`), archivo('assets/index.js.map', '{"version":3,"sources":[]}')];
    expect(reglas(analizarArchivos(archivos, { esCompilacionTemporal: true }))).toContain('canario');
  });
});

describe('procedencia de los módulos', () => {
  it('permite la aplicación web, packages/modelo, Preact y los módulos internos de Vite', () => {
    const permitidas = [
      'apps/web/main.tsx',
      'apps/web/pages/Alertas.tsx',
      'apps/web/data/pageLoader.ts',
      'packages/modelo/tipos.ts',
      'packages/modelo/constantes.ts',
      'node_modules/preact/dist/preact.mjs',
      'node_modules/preact/jsx-runtime/dist/jsxRuntime.mjs',
      'node_modules/preact/hooks/dist/hooks.mjs',
      'virtual:vite/modulepreload-polyfill.js',
      'virtual:vite/preload-helper.js',
    ];
    for (const fuente of permitidas) expect(clasificarFuente(fuente), fuente).toMatchObject({ permitida: true });
  });

  it('rechaza código de servidor y herramientas internas, con un motivo claro', () => {
    for (const fuente of ['workers/admin/index.ts', 'workers/admin/github.ts', 'tools/ingest/index.ts', 'tools/geo/cli.ts', 'tools/ci/bundle.ts']) {
      const r = clasificarFuente(fuente);
      expect(r.permitida, fuente).toBe(false);
      expect(r.permitida ? '' : r.motivo, fuente).toContain('servidor');
    }
  });

  it('rechaza los SDK de proveedores de IA', () => {
    for (const fuente of [
      'node_modules/@anthropic-ai/sdk/index.mjs',
      'node_modules/openai/index.mjs',
      'node_modules/@google/generative-ai/dist/index.mjs',
      'node_modules/@google/genai/dist/index.mjs',
      'node_modules/@mistralai/mistralai/index.js',
      'node_modules/groq-sdk/index.mjs',
    ]) {
      const r = clasificarFuente(fuente);
      expect(r.permitida, fuente).toBe(false);
      expect(r.permitida ? '' : r.motivo, fuente).toContain('IA');
    }
  });

  it('rechaza bibliotecas nuevas, pruebas, esquemas, módulos de Vite que no son los aprobados y rutas ajenas al repositorio', () => {
    const rechazadas = [
      'node_modules/axios/index.js',
      'node_modules/preact-render-to-string/dist/index.mjs',
      'node_modules/preactx/index.js',
      'node_modules/@preact/signals/dist/signals.mjs',
      'node_modules/vite/dist/client/client.mjs',
      'apps/web/data/pageLoader.test.ts',
      'apps/web/mapa.e2e.ts',
      'apps/web/node_modules/axios/index.js',
      'packages/modelo/esquemas/page.schema.json',
      'packages/modelo/constantes.test.ts',
      'packages/verifier/verificar.ts',
      'virtual:vite/otro-modulo.js',
      '../fuera/del/repositorio.ts',
      '/ruta/absoluta.ts',
    ];
    for (const fuente of rechazadas) expect(clasificarFuente(fuente).permitida, fuente).toBe(false);
  });

  it('permite Preact instalado dentro de apps/web (instalación anidada)', () => {
    expect(clasificarFuente('apps/web/node_modules/preact/dist/preact.mjs').permitida).toBe(true);
  });

  it('analizarFuentes informa de cada módulo no aprobado, con el mapa y el motivo', () => {
    const hallazgos = analizarFuentes([
      { mapa: 'assets/index.js.map', fuente: 'apps/web/main.tsx' },
      { mapa: 'assets/index.js.map', fuente: 'workers/admin/index.ts' },
      { mapa: 'assets/index.js.map', fuente: 'node_modules/@anthropic-ai/sdk/index.mjs' },
    ]);
    expect(reglas(hallazgos)).toEqual(['modulo_no_permitido', 'modulo_no_permitido']);
    expect(hallazgos[0]?.detalle).toContain('workers/admin/index.ts');
    expect(hallazgos[1]?.detalle).toContain('@anthropic-ai/sdk');
  });

  it('sin ninguna fuente declarada no se puede comprobar nada y es una infracción', () => {
    expect(reglas(analizarFuentes([]))).toEqual(['sin_archivos']);
  });

  it('normaliza las rutas de un source map respecto de la raíz del repositorio', () => {
    const base = resolve(tmpdir(), 'proyecto-ficticio');
    const raiz = resolve(base, 'repo');
    const carpetaMapa = resolve(base, 'salida-temporal', 'assets');
    expect(normalizarFuente('../../repo/apps/web/main.tsx', carpetaMapa, raiz)).toBe('apps/web/main.tsx');
    expect(normalizarFuente('../../repo/node_modules/preact/dist/preact.mjs', carpetaMapa, raiz)).toBe('node_modules/preact/dist/preact.mjs');
    expect(normalizarFuente('../../otra-carpeta/x.ts', carpetaMapa, raiz).startsWith('../')).toBe(true);
    expect(normalizarFuente('vite/modulepreload-polyfill.js', carpetaMapa, raiz)).toBe('virtual:vite/modulepreload-polyfill.js');
    expect(normalizarFuente('\0vite/preload-helper.js', carpetaMapa, raiz)).toBe('virtual:vite/preload-helper.js');
  });
});
describe('las excepciones no dejan pasar los casos negativos', () => {
  const NEGATIVOS: ReadonlyArray<readonly [string, ArchivoBundle[]]> = [
    ['fetch ajeno junto al polyfill', [js(`${polyfillDeVite()}fetch(u)`)]],
    ['URL externa junto a los espacios de nombres', [js(`${NAMESPACES}var u="https://api.example.com";`)]],
    ['URL de IA junto a los espacios de nombres', [js(`${NAMESPACES}var u="https://api.openai.com/v1";`)]],
    ['canario en un bundle limpio', [...bundleLimpio(), archivo('extra.txt', valorCanario('ADMIN_GITHUB_TOKEN'))]],
    ['PEM en un bundle limpio', [...bundleLimpio(), archivo('extra.txt', `${['-----BEGIN', 'PRIVATE KEY'].join(' ')}-----`)]],
    ['source map en un bundle limpio', [...bundleLimpio(), archivo('a.js.map', '{}')]],
  ];

  it.each(NEGATIVOS)('sigue fallando: %s', (_nombre, archivos) => {
    expect(analizarArchivos(archivos).length).toBeGreaterThan(0);
  });

  it('y el bundle limpio de partida sí pasa (control positivo)', () => {
    expect(analizarArchivos(bundleLimpio())).toEqual([]);
  });
});
