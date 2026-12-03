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
import { RAIZ } from './ayudas-de-prueba.ts';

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

  it('las excepciones de red son solo el fetch de Vite, con justificación', () => {
    expect(EXCEPCIONES_RED.map((e) => [e.id, e.mecanismo])).toEqual([['vite-modulepreload-polyfill', 'fetch']]);
    expect(EXCEPCIONES_RED[0]?.justificacion.length).toBeGreaterThan(40);
  });

  it('los destinos permitidos son solo los tres espacios de nombres W3C y las fuentes aprobadas son tres', () => {
    expect(NAMESPACES_PERMITIDOS).toEqual(['http://www.w3.org/2000/svg', 'http://www.w3.org/1999/xhtml', 'http://www.w3.org/1998/Math/MathML']);
    expect(FUENTES_PERMITIDAS.map((f) => f.prefijo)).toEqual(['apps/web/', 'packages/modelo/', 'node_modules/preact/']);
  });
});
