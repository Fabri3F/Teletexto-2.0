import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ARCHIVO_CONFIG_GITLEAKS,
  ARCHIVOS_DE_EXCLUSION_PROHIBIDOS,
  EXCEPCIONES_RED,
  FUENTES_PERMITIDAS,
  NAMESPACES_PERMITIDOS,
  SHA256_GITLEAKS,
  VARIABLES_ADMINISTRATIVAS,
  VARIABLES_IA,
  VARIABLES_SOLO_SERVIDOR,
  VERSION_GITLEAKS,
  entornoConCanarios,
  valorCanario,
} from './constantes.ts';
import { analizarArchivos, type ArchivoBundle, type Regla } from './analisis.ts';
import { RAIZ, polyfillDeVite } from './ayudas-de-prueba.ts';

// Tarea 14.5. Requisitos 15.4 y 15.5. Comprobaciones de que la configuración de los controles no se debilita sin que alguien
// tenga que tocar estas pruebas (y, por tanto, sin una revisión): excepciones de Gitleaks, workflow, scripts y constantes.

const leer = (ruta: string): string => readFileSync(join(RAIZ, ...ruta.split('/')), 'utf8');
const CONFIG = leer(ARCHIVO_CONFIG_GITLEAKS);
const WORKFLOW = leer('.github/workflows/seguridad.yml');
const PAQUETE_RAIZ = JSON.parse(leer('package.json')) as { scripts: Record<string, string>; devDependencies: Record<string, string>; workspaces: string[] };
/** Canario ficticio de las pruebas de workers/admin. Se arma aquí para no repetir el literal en otro archivo. */
const CANARIO_EXCEPTUADO = ['ghp', 'CANARIO_DE_PRUEBA_NO_FILTRAR_0123456789'].join('_');
const lineasSinComentarios = (texto: string): string[] =>
  texto
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));

describe('.gitleaks.toml', () => {
  const lineas = lineasSinComentarios(CONFIG);
  const secciones = lineas.filter((l) => /^\[/.test(l));

  it('extiende las reglas predeterminadas y no las desactiva', () => {
    expect(lineas).toContain('[extend]');
    expect(lineas).toContain('useDefault = true');
    expect(CONFIG).not.toMatch(/disabledRules/);
    expect(CONFIG).not.toMatch(/^\s*path\s*=/m);
  });

  it('solo tiene las secciones aprobadas: 2 reglas de JWK y 1 excepción acotada', () => {
    expect(secciones).toEqual(['[extend]', '[[rules]]', '[[rules]]', '[[allowlists]]']);
    expect(lineas.filter((l) => l.startsWith('id = '))).toEqual(['id = "jwk-private-key-kty-primero"', 'id = "jwk-private-key-d-primero"']);
  });

  it('no usa la sección global [allowlist], ni commits, ni palabras ignoradas, ni línea base', () => {
    for (const prohibido of [/^\[allowlist\]/m, /^\s*commits\s*=/m, /^\s*stopwords\s*=/m, /baseline/i, /^\s*regexTarget\s*=/m, /^\s*httpStatus/m]) {
      expect(CONFIG, String(prohibido)).not.toMatch(prohibido);
    }
  });

  it('la única excepción combina ruta Y valor exactos, para una sola regla', () => {
    const bloque = CONFIG.slice(CONFIG.indexOf('[[allowlists]]'));
    const claves = lineasSinComentarios(bloque)
      .slice(1)
      .map((l) => l.split('=')[0]?.trim());
    expect(claves).toEqual(['description', 'condition', 'targetRules', 'paths', 'regexes']);
    expect(bloque).toContain('condition = "AND"');
    expect(bloque).toContain('targetRules = ["generic-api-key"]');
    expect(bloque.match(/paths = \[('''[^']*'''(?:, *'''[^']*''')*)\]/)?.[1]).toBe("'''^workers/admin/ayudas-de-prueba\\.ts$'''");
    expect(bloque.match(/regexes = \[('''[^']*'''(?:, *'''[^']*''')*)\]/)?.[1]).toBe(`'''^${CANARIO_EXCEPTUADO}$'''`);
  });

  it('el valor exceptuado es el canario ficticio que define el archivo exceptuado', () => {
    const ayudas = leer('workers/admin/ayudas-de-prueba.ts');
    expect(ayudas).toContain(`TOKEN_GITHUB_CANARIO = '${CANARIO_EXCEPTUADO}'`);
    expect(CANARIO_EXCEPTUADO).toContain('CANARIO_DE_PRUEBA_NO_FILTRAR');
  });

  it('las reglas de JWK no coinciden con los datos SVG: exigen "kty" y un valor de 43 caracteres o más', () => {
    const reglas = CONFIG.match(/regex = '''([^\n]+)'''/g) ?? [];
    expect(reglas).toHaveLength(2);
    for (const regla of reglas) {
      expect(regla).toContain('"kty"');
      expect(regla).toContain('{43,}');
      expect(regla).toContain('{0,1000}?');
    }
    expect(CONFIG.match(/keywords = \["kty"\]/g)).toHaveLength(2);
  });

  it('no hay archivos de exclusión ni líneas base en la raíz del repositorio', () => {
    for (const nombre of ARCHIVOS_DE_EXCLUSION_PROHIBIDOS) expect(existsSync(join(RAIZ, nombre)), nombre).toBe(false);
    const enRaiz = readdirSync(RAIZ).filter((n) => /baseline/i.test(n));
    expect(enRaiz).toEqual([]);
  });
});

describe('.github/workflows/seguridad.yml', () => {
  const lineas = WORKFLOW.split('\n');
  const posicion = (fragmento: string): number => {
    const i = WORKFLOW.indexOf(fragmento);
    expect(i, `Falta «${fragmento}» en el workflow`).toBeGreaterThanOrEqual(0);
    return i;
  };

  it('tiene permisos mínimos: solo contents: read', () => {
    const bloque = WORKFLOW.match(/^permissions:\n((?:  .+\n)+)/m)?.[1];
    expect(bloque).toBe('  contents: read\n');
    expect(WORKFLOW).not.toMatch(/:\s*write\b/);
    expect(WORKFLOW).not.toMatch(/\bpermissions:[^\n]*\bwrite\b/);
  });

  it('fija cada acción por SHA completo y solo usa las dos acciones aprobadas', () => {
    const usos = lineas.map((l) => l.match(/^\s*(?:-\s*)?uses:\s*(\S+)/)?.[1]).filter((u): u is string => u !== undefined);
    expect(usos).toHaveLength(2);
    for (const uso of usos) expect(uso, uso).toMatch(/^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/);
    expect(usos.map((u) => u.split('@')[0]).sort()).toEqual(['actions/checkout', 'actions/setup-node']);
  });

  it('desactiva la persistencia de credenciales, descarga todo el historial y usa Node 24', () => {
    expect(WORKFLOW).toMatch(/persist-credentials: false/);
    expect(WORKFLOW).toMatch(/fetch-depth: 0/);
    expect(WORKFLOW).toMatch(/node-version: 24\b/);
  });

  it('no usa secretos, ni el token del repositorio, ni disparadores con permisos ampliados, ni pasos que ignoren fallos', () => {
    for (const prohibido of [/secrets\./, /GITHUB_TOKEN/, /pull_request_target/, /workflow_run/, /continue-on-error/, /\|\|\s*true/, /if:\s*always\(\)/, /if:\s*failure\(\)/, /set \+e/, /id-token/]) {
      expect(WORKFLOW, String(prohibido)).not.toMatch(prohibido);
    }
  });

  it('usa la misma versión y el mismo SHA-256 de Gitleaks que tools/ci/constantes.ts', () => {
    expect(WORKFLOW.match(/GITLEAKS_VERSION: '([^']+)'/)?.[1]).toBe(VERSION_GITLEAKS);
    expect(WORKFLOW.match(/GITLEAKS_SHA256: '([^']+)'/)?.[1]).toBe(SHA256_GITLEAKS['linux_x64.tar.gz']);
    for (const hash of Object.values(SHA256_GITLEAKS)) expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('descarga Gitleaks por HTTPS, verifica el hash antes de extraerlo y falla ante cualquier error', () => {
    const descarga = posicion('curl --fail');
    const verificacion = posicion('sha256sum --check --strict');
    const extraccion = posicion('tar --extract');
    expect(descarga).toBeLessThan(verificacion);
    expect(verificacion).toBeLessThan(extraccion);
    expect(WORKFLOW).toContain('set -euo pipefail');
    expect(WORKFLOW).toContain("--proto '=https'");
    expect(WORKFLOW).toContain('https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/');
    expect(WORKFLOW).not.toMatch(/http:\/\//);
  });

  it('ejecuta las comprobaciones en el orden aprobado', () => {
    const orden = [
      'actions/checkout@',
      'actions/setup-node@',
      'Instalar Gitleaks',
      'node tools/ci/secretos.ts --historial',
      'run: npm ci',
      'npx vitest run tools/ci',
      'node tools/ci/construirConCanarios.ts',
      'node tools/ci/bundle.ts',
      'node tools/ci/secretos.ts --bundle',
    ].map(posicion);
    expect(orden).toEqual([...orden].sort((a, b) => a - b));
  });

  it('no deja pasos sin ejecutar: cada paso tiene un solo comando y ninguno está condicionado', () => {
    expect(WORKFLOW).not.toMatch(/^\s+if:/m);
    expect(WORKFLOW).not.toMatch(/^\s+timeout-minutes:\s*0/m);
  });
});

describe('scripts de package.json', () => {
  it('define los tres scripts de seguridad', () => {
    expect(PAQUETE_RAIZ.scripts['seguridad']).toBe('node tools/ci/seguridad.ts');
    expect(PAQUETE_RAIZ.scripts['seguridad:secretos']).toBe('node tools/ci/secretos.ts');
    expect(PAQUETE_RAIZ.scripts['seguridad:bundle']).toBe('node tools/ci/bundle.ts');
    for (const ruta of ['seguridad', 'secretos', 'bundle', 'construirConCanarios']) expect(existsSync(join(RAIZ, 'tools', 'ci', `${ruta}.ts`)), ruta).toBe(true);
  });

  it('el build que usan los verificadores es el mismo que `npm run build` (vite build en apps/web)', () => {
    expect(PAQUETE_RAIZ.scripts['build']).toBe('npm run build --workspace @teletexto/web');
    const web = JSON.parse(leer('apps/web/package.json')) as { scripts: Record<string, string> };
    expect(web.scripts['build']).toBe('vite build');
  });

  it('tools/ci es un workspace y no añade dependencias (sin Acorn ni otro analizador)', () => {
    expect(PAQUETE_RAIZ.workspaces).toContain('tools/*');
    const paquete = JSON.parse(leer('tools/ci/package.json')) as Record<string, unknown>;
    expect(paquete['dependencies']).toBeUndefined();
    expect(paquete['devDependencies']).toBeUndefined();
    expect(Object.keys(PAQUETE_RAIZ.devDependencies).sort()).toEqual(['@playwright/test', '@types/node', 'fast-check', 'typescript', 'vitest']);
  });

  it('el código de producción de tools/ci solo importa módulos de Node y de sí mismo', () => {
    const carpeta = join(RAIZ, 'tools', 'ci');
    const produccion = readdirSync(carpeta).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && n !== 'ayudas-de-prueba.ts');
    expect(produccion.length).toBeGreaterThanOrEqual(8);
    for (const nombre of produccion) {
      const texto = readFileSync(join(carpeta, nombre), 'utf8');
      for (const m of texto.matchAll(/^import\s[^;]*?from\s+'([^']+)';/gms)) {
        const origen = m[1] ?? '';
        expect(origen.startsWith('node:') || origen.startsWith('./'), `${nombre} importa ${origen}`).toBe(true);
      }
    }
  });
});

describe('constantes', () => {
  it('cubren todas las variables que usa el Worker de administración', () => {
    const carpeta = join(RAIZ, 'workers', 'admin');
    const usadas = new Set<string>();
    for (const nombre of readdirSync(carpeta).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && n !== 'ayudas-de-prueba.ts')) {
      for (const m of readFileSync(join(carpeta, nombre), 'utf8').matchAll(/\b(ADMIN_[A-Z_]+)\b/g)) usadas.add(m[1] ?? '');
    }
    expect([...usadas].sort()).toEqual([...VARIABLES_ADMINISTRATIVAS].sort());
  });

  it('cada variable del servidor recibe un canario distinto y reconocible en el build de CI', () => {
    const entorno = entornoConCanarios({});
    const valores = VARIABLES_SOLO_SERVIDOR.map((v) => entorno[v]);
    expect(new Set(valores).size).toBe(VARIABLES_SOLO_SERVIDOR.length);
    for (const v of VARIABLES_SOLO_SERVIDOR) {
      expect(entorno[v]).toBe(valorCanario(v));
      expect(entorno[v]).toMatch(/^CANARIO-DE-PRUEBA-[A-Z_]+-NO-ES-UN-SECRETO$/);
    }
  });

  it('la variable de la clave del Resumidor_IA sigue pendiente de la tarea 10.4 y está documentada, sin inventar un nombre', () => {
    expect(VARIABLES_IA).toEqual([]);
    expect(leer('tools/ci/constantes.ts')).toContain('PENDIENTE (tarea 10.4)');
  });

  it('las excepciones de red son solo dos, las dos de fetch y con justificación: el polyfill de Vite y la llamada del cliente a su propio origen', () => {
    expect(EXCEPCIONES_RED.map((e) => [e.id, e.mecanismo])).toEqual([
      ['vite-modulepreload-polyfill', 'fetch'],
      ['fetch-del-cliente-mismo-origen', 'fetch'],
    ]);
    for (const excepcion of EXCEPCIONES_RED) expect(excepcion.justificacion.length).toBeGreaterThan(40);
    expect(EXCEPCIONES_RED[1]?.justificacion).toContain('solicitar:((e,t)=>fetch(e,t))');
  });

  it('los destinos permitidos son solo los tres espacios de nombres W3C y las fuentes aprobadas son tres', () => {
    expect(NAMESPACES_PERMITIDOS).toEqual(['http://www.w3.org/2000/svg', 'http://www.w3.org/1999/xhtml', 'http://www.w3.org/1998/Math/MathML']);
    expect(FUENTES_PERMITIDAS.map((f) => f.prefijo)).toEqual(['apps/web/', 'packages/modelo/', 'node_modules/preact/']);
  });
});

// Excepción de fetch del cliente (tarea 7.4, bloque 6, autorizada por el usuario). Solo se admite la forma exacta que genera el bundle: `solicitar:((e,t)=>fetch(e,t))`,
// dentro de un archivo que contiene al consumidor de `solicitar`. La regla `red_fetch` sigue activa para cualquier otro uso de `fetch`.
describe('excepción de fetch del cliente a su propio origen', () => {
  const js = (contenido: string): ArchivoBundle => ({ ruta: 'assets/index-abc123.js', contenido });
  const reglas = (contenido: string): Regla[] => analizarArchivos([js(contenido)]).map((h) => h.regla);
  /** La forma que emite Vite 8 al minificar `solicitar: ((url, init) => fetch(url, init)) as FetchDeRed`. */
  const LLAMADA = 'solicitar:((e,t)=>fetch(e,t))';
  /** El único consumidor de `solicitar` en la aplicación, tal como queda minificado (`data/redDePaginas.ts`). */
  const CONSUMIDOR = 'async function p(e,t,n){let r=new AbortController;return await e.solicitar(t,{signal:r.signal,headers:{Accept:`application/json`}})}';
  const completo = (llamada = LLAMADA, consumidor = CONSUMIDOR): string => `${consumidor}var x={${llamada},programar:me};`;

  describe('lo que se admite', () => {
    it('la llamada exacta con su consumidor no tiene infracciones', () => {
      expect(reglas(completo())).toEqual([]);
    });

    it('los nombres de los parámetros cambian de un build a otro: se admiten otros nombres, con $ y varias letras', () => {
      expect(reglas(completo('solicitar:((a,b)=>fetch(a,b))'))).toEqual([]);
      expect(reglas(completo('solicitar:(($a,b2)=>fetch($a,b2))'))).toEqual([]);
      expect(reglas(completo('solicitar:((ee,e)=>fetch(ee,e))'))).toEqual([]);
    });

    it('convive con la excepción del polyfill de Vite: las dos juntas pasan', () => {
      expect(reglas(`${polyfillDeVite()}${completo()}`)).toEqual([]);
    });

    it('el bundle real de la aplicación (compilado por el CI) tiene exactamente esa forma', () => {
      // `apps/web/main.tsx` es la única fuente que toca fetch: una sola línea, con el nombre `solicitar`.
      const principal = leer('apps/web/main.tsx');
      expect(principal).toContain('solicitar: ((url, init) => fetch(url, init)) as FetchDeRed,');
    });
  });

  describe('lo que NO se admite (la regla red_fetch sigue activa)', () => {
    it('sin el consumidor de solicitar, ni la llamada exacta se exceptúa', () => {
      expect(reglas(`var x={${LLAMADA}};`)).toEqual(['red_fetch']);
    });

    it('con un consumidor distinto (otra cabecera, otra señal, sin señal) tampoco', () => {
      for (const consumidor of [
        CONSUMIDOR.replace('Accept:`application/json`', 'Accept:`text/html`'),
        CONSUMIDOR.replace('signal:r.signal,', ''),
        CONSUMIDOR.replace('headers:{Accept:`application/json`}', 'headers:{}'),
        CONSUMIDOR.replace('e.solicitar(', 'e.enviar('),
      ]) {
        expect(consumidor).not.toBe(CONSUMIDOR);
        expect(reglas(completo(LLAMADA, consumidor))).toEqual(['red_fetch']);
      }
    });

    it.each([
      ['los argumentos en otro orden', 'solicitar:((e,t)=>fetch(t,e))'],
      ['solo un argumento', 'solicitar:((e,t)=>fetch(e))'],
      ['un argumento de más', 'solicitar:((e,t)=>fetch(e,t,1))'],
      ['otro argumento derivado', 'solicitar:((e,t)=>fetch(e.href,t))'],
      ['otro argumento derivado (segundo)', 'solicitar:((e,t)=>fetch(e,t.x))'],
      ['otro identificador como primer argumento', 'solicitar:((e,t)=>fetch(n,t))'],
      ['otro identificador como segundo argumento', 'solicitar:((e,t)=>fetch(e,n))'],
      ['un número como argumento', 'solicitar:((e,t)=>fetch(e,0))'],
      ['un destino literal relativo', 'solicitar:((e,t)=>fetch("/otro",t))'],
      ['un destino literal en una plantilla', 'solicitar:((e,t)=>fetch(`/otro`,t))'],
      ['un destino externo', 'solicitar:((e,t)=>fetch("https://api.anthropic.com/v1/messages",t))'],
      ['self.fetch', 'solicitar:((e,t)=>self.fetch(e,t))'],
      ['window.fetch', 'solicitar:((e,t)=>window.fetch(e,t))'],
      ['globalThis.fetch', 'solicitar:((e,t)=>globalThis.fetch(e,t))'],
      ['fetch con corchetes', 'solicitar:((e,t)=>window["fetch"](e,t))'],
      ['fetch dentro de otra expresión', 'solicitar:((e,t)=>(fetch(e,t),fetch(e)))'],
      ['la flecha sin el paréntesis exterior', 'solicitar:(e,t)=>fetch(e,t)'],
      ['una flecha asíncrona', 'solicitar:(async(e,t)=>fetch(e,t))'],
      ['una flecha con otro cuerpo', 'solicitar:((e,t)=>{return fetch(e,t)})'],
      ['una función en lugar de una flecha', 'solicitar:function(e,t){return fetch(e,t)}'],
      ['tres parámetros', 'solicitar:((e,t,n)=>fetch(e,t))'],
      ['un solo parámetro', 'solicitar:(e=>fetch(e,e))'],
      ['dos parámetros con el mismo nombre', 'solicitar:((e,e)=>fetch(e,e))'],
      ['otra propiedad', 'enviar:((e,t)=>fetch(e,t))'],
      ['una propiedad que solo termina en solicitar', 'xsolicitar:((e,t)=>fetch(e,t))'],
      ['una propiedad con mayúscula', 'Solicitar:((e,t)=>fetch(e,t))'],
      ['sin los dos puntos de la propiedad', 'solicitar((e,t)=>fetch(e,t))'],
      ['una asignación en lugar de una propiedad', 'solicitar=((e,t)=>fetch(e,t))'],
      ['el fetch sin la flecha', 'fetch(e,t)'],
    ])('%s', (_nombre, llamada) => {
      expect(reglas(completo(llamada))).toContain('red_fetch');
    });

    it('un fetch distinto en el mismo archivo se rechaza aunque la llamada prevista esté presente', () => {
      for (const extra of ['function g(u){return fetch(u)}', 'fetch("/p/100.json")', 'var a=fetch', 'self.fetch(u)', 'window["fetch"](u)']) {
        const hallazgos = analizarArchivos([js(`${completo()}${extra}`)]);
        expect(hallazgos.map((h) => h.regla)).toContain('red_fetch');
        // Solo se rechaza el fetch añadido, no la llamada prevista.
        expect(hallazgos.length).toBeGreaterThanOrEqual(1);
      }
    });

    it('con la llamada prevista presente, un segundo fetch sigue contando y el prevista no cuenta', () => {
      const hallazgos = analizarArchivos([js(`${completo()}function g(u){return fetch(u)}`)]);
      expect(hallazgos.filter((h) => h.regla === 'red_fetch')).toHaveLength(1);
      const posicion = `${completo()}function g(u){return `.length;
      expect(hallazgos[0]?.columna).toBe(posicion + 1);
    });

    it('la excepción es solo para fetch: los demás mecanismos de red siguen rechazados', () => {
      const hallazgos = reglas(`${completo()}var r=new XMLHttpRequest;navigator.sendBeacon(u);new WebSocket(u);new EventSource(u);importScripts(u);import(u)`);
      expect(hallazgos).toEqual(expect.arrayContaining(['red_xmlhttprequest', 'red_sendbeacon', 'red_websocket', 'red_eventsource', 'red_importscripts', 'import_dinamico']));
      expect(hallazgos).not.toContain('red_fetch');
    });

    it('un destino externo escrito en el bundle se sigue rechazando con la excepción presente', () => {
      expect(reglas(`${completo()}var u="https://cdn.ejemplo.com/x.js";`)).toEqual(['destino_externo']);
      // Un destino de un proveedor de IA tiene su propia regla, también activa.
      expect(reglas(`${completo()}var u="https://api.anthropic.com/v1/messages";`)).toContain('resumidor_ia');
    });

    it('una referencia suelta a fetch junto a la llamada prevista (sin llamarla) también se rechaza', () => {
      expect(reglas(`${completo()}var b=fetch;`)).toEqual(['red_fetch']);
      expect(reglas(`${completo()}var b=window.fetch.bind(window);`)).toEqual(['red_fetch']);
    });

  });

  describe('la fuente de la aplicación', () => {
    const sinComentarios = (texto: string): string => texto.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    const IDENTIFICADOR_FETCH = /(?<![\w$])fetch(?![\w$])/g;

    /** Todos los archivos de código de la aplicación que no son pruebas. */
    function fuentesDelCliente(): string[] {
      const base = join(RAIZ, 'apps', 'web');
      return readdirSync(base, { recursive: true, encoding: 'utf8' })
        .map((ruta) => ruta.replaceAll('\\', '/'))
        .filter((ruta) => /\.(ts|tsx)$/.test(ruta) && !/\.(test|e2e)\.tsx?$/.test(ruta) && !ruta.includes('node_modules') && !ruta.endsWith('vite.config.ts'));
    }

    it('solo apps/web/main.tsx usa el identificador fetch, y lo usa una sola vez', () => {
      const usos = fuentesDelCliente()
        .map((ruta) => ({ ruta, veces: [...sinComentarios(leer(`apps/web/${ruta}`)).matchAll(IDENTIFICADOR_FETCH)].length }))
        .filter((f) => f.veces > 0);
      expect(usos).toEqual([{ ruta: 'main.tsx', veces: 1 }]);
    });

    it('esa única vez es la llamada prevista', () => {
      const codigo = sinComentarios(leer('apps/web/main.tsx'));
      expect(codigo.match(/.*\bfetch\b.*/g)).toEqual(['    solicitar: ((url, init) => fetch(url, init)) as FetchDeRed,']);
    });
  });
});