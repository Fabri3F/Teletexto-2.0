import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { analizarArchivos, analizarFuentes, type Hallazgo, type Regla } from './analisis.ts';
import { clavePrivadaPemEfimera, clavesJwkEfimeras, crearTemporal, escribirArchivos, RAIZ } from './ayudas-de-prueba.ts';
import { ejecutarBundle, fuentesDeMapas, leerArchivos, verificarBundle } from './bundle.ts';
import { PREFIJO_CANARIO, VARIABLES_SOLO_SERVIDOR, entornoConCanarios, valorCanario } from './constantes.ts';
import { construirCliente } from './construir.ts';

// Tarea 14.5. Requisitos 15.4 y 15.5. Compilaciones reales del cliente y de proyectos mínimos, siempre en carpetas temporales
// fuera del repositorio. Ninguna prueba escribe en `dist/`.

const reglas = (hallazgos: readonly Hallazgo[]): Regla[] => hallazgos.map((h) => h.regla);
const VITE = join(RAIZ, 'node_modules', 'vite', 'bin', 'vite.js');
const carpetasTemporalesDeBundle = (): string[] => readdirSync(tmpdir()).filter((nombre) => nombre.startsWith('teletexto-bundle-'));
const huellaDe = (carpeta: string): string => {
  const hash = createHash('sha256');
  for (const a of leerArchivos(carpeta).sort((x, y) => x.ruta.localeCompare(y.ruta))) hash.update(a.ruta).update('\0').update(a.contenido).update('\0');
  return hash.digest('hex');
};

/** Compila un proyecto mínimo (raíz con apps/web/index.html y main.ts) con el Vite del repositorio. Devuelve el código de salida. */
function compilarProyecto(raiz: string, salida: string, entorno: Record<string, string> = {}): { estado: number | null; salida: string } {
  const r = spawnSync(process.execPath, [VITE, 'build', '--outDir', salida, '--sourcemap', '--emptyOutDir'], {
    cwd: join(raiz, 'apps', 'web'),
    env: { ...process.env, ...entorno },
    encoding: 'utf8',
    windowsHide: true,
  });
  return { estado: r.status, salida: `${r.stdout}\n${r.stderr}` };
}
const INDEX = '<!doctype html><html lang="es"><body><div id="app"></div><script type="module" src="/main.ts"></script></body></html>';

describe('leerArchivos', () => {
  it('lee todos los archivos, anidados y los que empiezan por punto, con rutas relativas con "/"', () => {
    const t = crearTemporal('leer');
    try {
      escribirArchivos(t.ruta, { 'index.html': '<p>a</p>', '_headers': '/*\n', 'assets/a.js': 'x', 'assets/sub/b.css': 'y', '.oculto': 'z' });
      mkdirSync(join(t.ruta, 'vacia'));
      expect(leerArchivos(t.ruta).map((a) => a.ruta).sort()).toEqual(['.oculto', '_headers', 'assets/a.js', 'assets/sub/b.css', 'index.html']);
      expect(leerArchivos(t.ruta).find((a) => a.ruta === 'assets/a.js')?.contenido).toBe('x');
    } finally {
      t.limpiar();
    }
  });

  it('una carpeta vacía da una lista vacía', () => {
    const t = crearTemporal('leer-vacia');
    try {
      expect(leerArchivos(t.ruta)).toEqual([]);
    } finally {
      t.limpiar();
    }
  });
});

describe('fuentesDeMapas', () => {
  const salida = join(tmpdir(), 'salida-ficticia');
  const mapa = (sources: unknown): { ruta: string; contenido: string } => ({ ruta: 'assets/a.js.map', contenido: JSON.stringify({ version: 3, sources }) });

  it('lee las fuentes de cada source map y cuenta los mapas, ignorando los demás archivos', () => {
    const raiz = join(tmpdir(), 'raiz-ficticia');
    const r = fuentesDeMapas(
      [{ ruta: 'assets/a.js', contenido: 'x' }, mapa(['../../raiz-ficticia/apps/web/main.tsx', 'vite/modulepreload-polyfill.js'])],
      salida,
      raiz,
    );
    expect(r).toMatchObject({ ok: true, valor: { mapas: 1 } });
    expect(r.ok ? r.valor.fuentes.map((f) => f.fuente) : []).toEqual(['apps/web/main.tsx', 'virtual:vite/modulepreload-polyfill.js']);
  });

  it('un source map que no es JSON, sin "sources" o con una fuente que no es texto es un error de la comprobación', () => {
    const raiz = join(tmpdir(), 'raiz-ficticia');
    expect(fuentesDeMapas([{ ruta: 'a.js.map', contenido: 'no es json' }], salida, raiz)).toMatchObject({ ok: false });
    expect(fuentesDeMapas([{ ruta: 'a.js.map', contenido: '{"version":3}' }], salida, raiz)).toMatchObject({ ok: false });
    expect(fuentesDeMapas([{ ruta: 'a.js.map', contenido: '[]' }], salida, raiz)).toMatchObject({ ok: false });
    expect(fuentesDeMapas([mapa(['a.ts', 7])], salida, raiz)).toMatchObject({ ok: false });
  });

  it('sin ningún source map no hay fuentes que comprobar', () => {
    expect(fuentesDeMapas([{ ruta: 'a.js', contenido: 'x' }], salida, join(tmpdir(), 'raiz-ficticia'))).toEqual({ ok: true, valor: { mapas: 0, fuentes: [] } });
  });
});

describe('construirCliente', () => {
  it('no genera source maps en la carpeta de publicación', () => {
    expect(construirCliente({ raiz: RAIZ, sourcemap: true, entorno: {} })).toMatchObject({ ok: false });
  });

  it('falla con un mensaje claro si no está Vite instalado', () => {
    const t = crearTemporal('sin-vite');
    try {
      const r = construirCliente({ raiz: t.ruta, salida: join(t.ruta, 'salida'), entorno: {} });
      expect(r).toMatchObject({ ok: false });
      expect(JSON.stringify(r)).toContain('npm ci');
    } finally {
      t.limpiar();
    }
  });
});

describe('verificarBundle con compilaciones reales del cliente', () => {
  const base = crearTemporal('bundle-base');
  let distBase = '';
  let copias: ReturnType<typeof crearTemporal>;
  let carpetasAntes: string[] = [];

  beforeAll(() => {
    distBase = join(base.ruta, 'dist');
    // Compilación como la de CI: con canarios en el entorno, sin source maps, en una carpeta temporal.
    const r = construirCliente({ raiz: RAIZ, salida: distBase, entorno: entornoConCanarios({}) });
    expect(r, JSON.stringify(r)).toEqual({ ok: true, valor: undefined });
    // Los source maps son solo de la compilación de verificación: el bundle de partida no los tiene.
    expect(leerArchivos(distBase).some((a) => a.ruta.endsWith('.map'))).toBe(false);
  }, 120_000);
  afterAll(() => base.limpiar());
  beforeEach(() => {
    copias = crearTemporal('bundle-copia');
    carpetasAntes = carpetasTemporalesDeBundle();
  });
  afterEach(() => copias.limpiar());

  /** Copia del bundle limpio para modificarla. */
  const copiarBundle = (): string => {
    const destino = join(copias.ruta, 'dist');
    cpSync(distBase, destino, { recursive: true });
    return destino;
  };
  const verificar = (dist: string, entorno: Record<string, string> = {}) => verificarBundle({ raiz: RAIZ, dist, entorno });
  const hallazgosDe = (dist: string, entorno: Record<string, string> = {}): Hallazgo[] => {
    const r = verificar(dist, entorno);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    return r.ok ? [...r.valor.hallazgos] : [];
  };
  const archivoJs = (dist: string): string => join(dist, 'assets', readdirSync(join(dist, 'assets')).find((n) => n.endsWith('.js')) ?? 'no-hay.js');

  it('bundle limpio: sin infracciones, con módulos comprobados y sin dejar la compilación temporal', () => {
    const dist = copiarBundle();
    const antes = huellaDe(dist);
    const r = verificar(dist);
    expect(r).toMatchObject({ ok: true, valor: { hallazgos: [] } });
    if (r.ok) {
      expect(r.valor.archivosDist).toBeGreaterThanOrEqual(4);
      expect(r.valor.mapas).toBeGreaterThanOrEqual(1);
      // Preact, el JSX runtime y main.tsx, como mínimo.
      expect(r.valor.fuentes).toBeGreaterThanOrEqual(3);
    }
    // El bundle verificado no cambió y los source maps temporales no llegaron a él.
    expect(huellaDe(dist)).toBe(antes);
    expect(leerArchivos(dist).some((a) => a.ruta.endsWith('.map') || a.contenido.includes('sourceMappingURL'))).toBe(false);
    expect(carpetasTemporalesDeBundle()).toEqual(carpetasAntes);
  }, 60_000);

  it('el bundle limpio real no contiene ningún canario aunque se compiló con canarios en el entorno', () => {
    for (const archivo of leerArchivos(distBase)) {
      expect(archivo.contenido.includes(PREFIJO_CANARIO), archivo.ruta).toBe(false);
      for (const variable of VARIABLES_SOLO_SERVIDOR) expect(archivo.contenido.includes(variable), `${archivo.ruta}: ${variable}`).toBe(false);
    }
  });

  it('una solicitud directa a un proveedor de IA añadida al código del cliente se detecta', () => {
    const dist = copiarBundle();
    const js = archivoJs(dist);
    writeFileSync(js, `${readFileSync(js, 'utf8')}\nasync function resumir(t){return fetch("https://api.anthropic.com/v1/messages",{method:"POST",body:t})}`);
    const encontrados = reglas(hallazgosDe(dist));
    expect(encontrados).toContain('red_fetch');
    expect(encontrados).toContain('resumidor_ia');
  }, 60_000);

  it('el fetch del polyfill de Vite del bundle real no se rechaza, pero otro fetch en el mismo archivo sí', () => {
    const dist = copiarBundle();
    const js = archivoJs(dist);
    const original = readFileSync(js, 'utf8');
    expect(original).toContain('modulepreload');
    expect(original).toMatch(/fetch\(/);
    expect(reglas(hallazgosDe(dist))).toEqual([]);
    writeFileSync(js, `${original}\nfetch("/p/101.json");`);
    expect(reglas(hallazgosDe(dist))).toEqual(['red_fetch']);
  }, 60_000);

  it('un destino externo, XMLHttpRequest y un import dinámico añadidos al cliente se detectan', () => {
    const dist = copiarBundle();
    const js = archivoJs(dist);
    writeFileSync(js, `${readFileSync(js, 'utf8')}\nvar u="https://api.example.com/x";new XMLHttpRequest;import(u);`);
    expect(reglas(hallazgosDe(dist)).sort()).toEqual(['destino_externo', 'import_dinamico', 'red_xmlhttprequest']);
  }, 60_000);

  it('un bundle con credenciales falla, sin mostrar sus valores', () => {
    const dist = copiarBundle();
    const { privado } = clavesJwkEfimeras();
    const valorReal = `valor-ficticio-${Math.random().toString(36).slice(2)}-${Date.now()}`;
    escribirArchivos(dist, {
      'secretos/clave.pem': clavePrivadaPemEfimera(),
      'secretos/clave.json': JSON.stringify(privado),
      'secretos/canario.txt': valorCanario('ADMIN_GITHUB_TOKEN'),
      'secretos/valor.txt': `token=${valorReal}`,
    });
    const hallazgos = hallazgosDe(dist, { ADMIN_GITHUB_OWNER: valorReal });
    expect(new Set(reglas(hallazgos))).toEqual(new Set(['clave_pem', 'clave_jwk_privada', 'canario', 'variable_servidor', 'valor_servidor']));
    const texto = JSON.stringify(hallazgos);
    expect(texto).not.toContain(valorReal);
    expect(texto).not.toContain(String(privado['d']));
  }, 60_000);

  it('source maps en el bundle final se detectan', () => {
    const dist = copiarBundle();
    const js = archivoJs(dist);
    writeFileSync(`${js}.map`, '{"version":3,"sources":[],"mappings":""}');
    writeFileSync(js, `${readFileSync(js, 'utf8')}\n//# sourceMappingURL=${js.split(/[\\/]/).at(-1)}.map`);
    expect(reglas(hallazgosDe(dist)).sort()).toEqual(['sourcemap_en_artefacto', 'sourcemap_en_artefacto']);
  }, 60_000);

  it('una carpeta existente sin archivos, o sin código, es una infracción', () => {
    const vacia = join(copias.ruta, 'vacia');
    mkdirSync(vacia);
    expect(reglas(hallazgosDe(vacia))).toEqual(['sin_archivos']);
    const soloDatos = join(copias.ruta, 'datos');
    escribirArchivos(soloDatos, { 'p/100.json': '{}' });
    expect(reglas(hallazgosDe(soloDatos))).toEqual(['sin_archivos']);
  }, 60_000);

  it('una carpeta de bundle que no existe no se da por buena: es un error de la comprobación', () => {
    expect(verificar(join(copias.ruta, 'no-existe'))).toMatchObject({ ok: false });
  });

  describe('ejecutarBundle (códigos de salida)', () => {
    beforeEach(() => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => vi.restoreAllMocks());

    it('0 con un bundle limpio', () => {
      expect(ejecutarBundle(['--dist', copiarBundle()], {})).toBe(0);
    }, 60_000);

    it('1 con un bundle con credenciales, e imprime la regla sin el valor', () => {
      const dist = copiarBundle();
      const pem = clavePrivadaPemEfimera();
      escribirArchivos(dist, { 'secretos/clave.pem': pem });
      expect(ejecutarBundle(['--dist', dist], {})).toBe(1);
      const impreso = vi.mocked(console.error).mock.calls.flat().join('\n');
      expect(impreso).toContain('clave_pem');
      expect(impreso).not.toContain(pem.split('\n')[1] ?? 'x');
    }, 60_000);

    it('2 si la carpeta no existe, si falta el valor de --dist o si el argumento es desconocido', () => {
      expect(ejecutarBundle(['--dist', join(copias.ruta, 'no-existe')], {})).toBe(2);
      expect(ejecutarBundle(['--dist'], {})).toBe(2);
      expect(ejecutarBundle(['--otra-cosa'], {})).toBe(2);
    });
  });
});

describe('procedencia de los módulos con compilaciones reales (proyecto mínimo)', () => {
  let proyecto: ReturnType<typeof crearTemporal>;
  beforeEach(() => {
    proyecto = crearTemporal('proyecto');
  });
  afterEach(() => proyecto.limpiar());

  function fuentesDe(archivos: Record<string, string>) {
    escribirArchivos(proyecto.ruta, archivos);
    const salida = join(proyecto.ruta, '_salida');
    const r = compilarProyecto(proyecto.ruta, salida);
    expect(r.estado, r.salida).toBe(0);
    const extraidas = fuentesDeMapas(leerArchivos(salida), salida, proyecto.ruta);
    expect(extraidas.ok).toBe(true);
    return extraidas.ok ? extraidas.valor : { mapas: 0, fuentes: [] };
  }
  const rutas = (fuentes: ReadonlyArray<{ fuente: string }>): string[] => fuentes.map((f) => f.fuente).sort();

  const BASE = {
    'apps/web/index.html': INDEX,
    'packages/modelo/ok.ts': "export function a(v: string) { return 'modelo-' + v + String(Date.now()); }",
    'node_modules/preact/package.json': '{"name":"preact","version":"0.0.0","type":"module","main":"index.js"}',
    'node_modules/preact/index.js': "export function p(v) { return 'preact-' + v + String(Date.now()); }",
  };

  it('módulos aprobados (aplicación web, packages/modelo y Preact): sin hallazgos', () => {
    const { fuentes, mapas } = fuentesDe({
      ...BASE,
      'apps/web/main.ts': "import { a } from '../../packages/modelo/ok.ts'; import { p } from 'preact'; console.log(a('x'), p('x'));",
    });
    expect(mapas).toBe(1);
    expect(rutas(fuentes)).toEqual(['apps/web/main.ts', 'node_modules/preact/index.js', 'packages/modelo/ok.ts']);
    expect(analizarFuentes(fuentes)).toEqual([]);
  }, 60_000);

  it('módulos prohibidos (workers, herramientas internas, SDK de IA y una biblioteca nueva) se detectan uno por uno', () => {
    const { fuentes } = fuentesDe({
      ...BASE,
      'workers/admin/servidor.ts': "export function b(v: string) { return 'servidor-' + v + String(Date.now()); }",
      'tools/ingest/resumidor.ts': "export function c(v: string) { return 'resumidor-' + v + String(Date.now()); }",
      'packages/modelo/esquemas/page.ts': "export function e(v: string) { return 'esquema-' + v + String(Date.now()); }",
      'node_modules/@anthropic-ai/sdk/package.json': '{"name":"@anthropic-ai/sdk","version":"0.0.0","type":"module","main":"index.js"}',
      'node_modules/@anthropic-ai/sdk/index.js': "export function sdk(v) { return 'sdk-' + v + String(Date.now()); }",
      'node_modules/axios/package.json': '{"name":"axios","version":"0.0.0","type":"module","main":"index.js"}',
      'node_modules/axios/index.js': "export function ax(v) { return 'axios-' + v + String(Date.now()); }",
      'apps/web/main.ts': [
        "import { a } from '../../packages/modelo/ok.ts';",
        "import { b } from '../../workers/admin/servidor.ts';",
        "import { c } from '../../tools/ingest/resumidor.ts';",
        "import { e } from '../../packages/modelo/esquemas/page.ts';",
        "import { sdk } from '@anthropic-ai/sdk';",
        "import { ax } from 'axios';",
        "console.log(a('x'), b('x'), c('x'), e('x'), sdk('x'), ax('x'));",
      ].join('\n'),
    });
    const hallazgos = analizarFuentes(fuentes);
    expect(reglas(hallazgos)).toEqual(Array(5).fill('modulo_no_permitido'));
    const detalle = hallazgos.map((h) => h.detalle).join('\n');
    for (const prohibido of ['workers/admin/servidor.ts', 'tools/ingest/resumidor.ts', 'packages/modelo/esquemas/page.ts', '@anthropic-ai/sdk', 'node_modules/axios']) {
      expect(detalle, prohibido).toContain(prohibido);
    }
    // Lo aprobado sigue sin aparecer entre los hallazgos.
    expect(detalle).not.toContain('apps/web/main.ts');
    expect(detalle).not.toContain('packages/modelo/ok.ts');
    expect(detalle).not.toContain('node_modules/preact/');
    expect(detalle).toContain('IA');
  }, 60_000);
});

describe('verificarBundle de extremo a extremo con un proyecto mínimo que tiene su propia raíz', () => {
  let proyecto: ReturnType<typeof crearTemporal>;
  beforeEach(() => {
    proyecto = crearTemporal('e2e');
    // El proyecto usa el Vite del repositorio mediante un enlace, sin copiarlo ni instalarlo.
    mkdirSync(join(proyecto.ruta, 'node_modules'), { recursive: true });
    symlinkSync(join(RAIZ, 'node_modules', 'vite'), join(proyecto.ruta, 'node_modules', 'vite'), 'junction');
    escribirArchivos(proyecto.ruta, {
      'apps/web/index.html': INDEX,
      'packages/modelo/ok.ts': "export function a(v: string) { return 'modelo-' + v + String(Date.now()); }",
      'workers/admin/servidor.ts': "export function b(v: string) { return 'servidor-' + v + String(Date.now()); }",
      // Bundle ya compilado que se verifica: sin nada sospechoso en su contenido.
      'dist/index.html': '<!doctype html><div id="app"></div>',
      'dist/assets/app.js': 'var a=1;',
    });
  });
  afterEach(() => proyecto.limpiar());

  const verificarProyecto = () => verificarBundle({ raiz: proyecto.ruta, dist: join(proyecto.ruta, 'dist'), entorno: {} });

  it('un módulo de servidor dentro del cliente hace fallar la verificación, aunque el contenido del bundle esté limpio', () => {
    writeFileSync(join(proyecto.ruta, 'apps/web/main.ts'), "import { a } from '../../packages/modelo/ok.ts'; import { b } from '../../workers/admin/servidor.ts'; console.log(a('x'), b('x'));");
    const r = verificarProyecto();
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (r.ok) {
      expect(reglas(r.valor.hallazgos)).toEqual(['modulo_no_permitido']);
      expect(r.valor.hallazgos[0]?.detalle).toContain('workers/admin/servidor.ts');
      expect(r.valor.mapas).toBe(1);
    }
  }, 60_000);

  it('con solo módulos aprobados la verificación pasa', () => {
    writeFileSync(join(proyecto.ruta, 'apps/web/main.ts'), "import { a } from '../../packages/modelo/ok.ts'; console.log(a('x'));");
    const r = verificarProyecto();
    expect(r).toMatchObject({ ok: true, valor: { hallazgos: [] } });
  }, 60_000);

  it('un build que inserta una variable del servidor en el bundle se detecta durante la verificación (canario en la compilación temporal)', () => {
    writeFileSync(join(proyecto.ruta, 'apps/web/vite.config.mjs'), 'export default { define: { __FUGA__: JSON.stringify(process.env.ADMIN_GITHUB_TOKEN) } };');
    writeFileSync(join(proyecto.ruta, 'apps/web/main.ts'), 'console.log(__FUGA__);');
    const r = verificarProyecto();
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (r.ok) {
      const canarios = r.valor.hallazgos.filter((h) => h.regla === 'canario');
      expect(canarios.length).toBeGreaterThanOrEqual(1);
      expect(canarios[0]?.archivo).toContain('[compilación temporal]');
      expect(canarios[0]?.detalle).toContain('ADMIN_GITHUB_TOKEN');
    }
  }, 60_000);

  it('el entorno real nunca llega a la compilación: un valor real de una variable del servidor se reemplaza por su canario', () => {
    const valorReal = `valor-real-simulado-${Math.random().toString(36).slice(2)}-${Date.now()}`;
    writeFileSync(join(proyecto.ruta, 'apps/web/vite.config.mjs'), 'export default { define: { __FUGA__: JSON.stringify(process.env.ADMIN_GITHUB_TOKEN) } };');
    writeFileSync(join(proyecto.ruta, 'apps/web/main.ts'), 'console.log(__FUGA__);');
    const r = verificarBundle({ raiz: proyecto.ruta, dist: join(proyecto.ruta, 'dist'), entorno: { ADMIN_GITHUB_TOKEN: valorReal } });
    expect(r.ok).toBe(true);
    if (r.ok) {
      // Se ve el canario (lo que recibió el build), nunca el valor real.
      expect(r.valor.hallazgos.some((h) => h.regla === 'canario')).toBe(true);
      expect(r.valor.hallazgos.some((h) => h.regla === 'valor_servidor')).toBe(false);
      expect(JSON.stringify(r.valor.hallazgos)).not.toContain(valorReal);
    }
  }, 60_000);

  it('una compilación temporal que falla es un error de la comprobación, nunca un bundle aprobado', () => {
    writeFileSync(join(proyecto.ruta, 'apps/web/main.ts'), "import { x } from './no-existe.ts'; console.log(x);");
    expect(verificarProyecto()).toMatchObject({ ok: false });
  }, 60_000);
});

describe('canarios: se detectan si hay una fuga y no aparecen si no la hay (proyecto mínimo)', () => {
  let proyecto: ReturnType<typeof crearTemporal>;
  beforeEach(() => {
    proyecto = crearTemporal('canarios');
  });
  afterEach(() => proyecto.limpiar());

  function compilarYLeer(archivos: Record<string, string>): ReturnType<typeof leerArchivos> {
    escribirArchivos(proyecto.ruta, { 'apps/web/index.html': INDEX, ...archivos });
    const salida = join(proyecto.ruta, '_salida');
    const r = compilarProyecto(proyecto.ruta, salida, entornoConCanarios({}));
    expect(r.estado, r.salida).toBe(0);
    return leerArchivos(salida);
  }

  it('una configuración del build que inserta una variable del servidor en el bundle se detecta con su canario', () => {
    const salida = compilarYLeer({
      'apps/web/vite.config.mjs': 'export default { define: { __FUGA__: JSON.stringify(process.env.ADMIN_GITHUB_TOKEN) } };',
      'apps/web/main.ts': 'console.log(__FUGA__);',
    });
    const hallazgos = analizarArchivos(salida, { esCompilacionTemporal: true });
    expect(reglas(hallazgos)).toContain('canario');
    expect(hallazgos.find((h) => h.regla === 'canario')?.detalle).toContain('ADMIN_GITHUB_TOKEN');
  }, 60_000);

  it('con un envPrefix que expone las variables ADMIN_ a import.meta.env, el canario también se detecta', () => {
    const salida = compilarYLeer({
      'apps/web/vite.config.mjs': "export default { envPrefix: 'ADMIN_' };",
      'apps/web/main.ts': 'console.log(import.meta.env.ADMIN_GITHUB_TOKEN);',
    });
    expect(reglas(analizarArchivos(salida, { esCompilacionTemporal: true }))).toContain('canario');
  }, 60_000);

  it('la configuración normal no inserta el entorno: el canario no aparece y el bundle pasa', () => {
    const salida = compilarYLeer({ 'apps/web/main.ts': 'console.log(import.meta.env.ADMIN_GITHUB_TOKEN, 1);' });
    expect(salida.some((a) => a.contenido.includes(PREFIJO_CANARIO))).toBe(false);
    expect(analizarArchivos(salida.filter((a) => !a.ruta.endsWith('.map')), { esCompilacionTemporal: true }).filter((h) => h.regla === 'canario')).toEqual([]);
  }, 60_000);

  it('el entorno de las compilaciones lleva un canario por variable y nunca el valor real', () => {
    const real = `valor-real-simulado-${Date.now()}`;
    const entorno = entornoConCanarios({ ADMIN_GITHUB_TOKEN: real, OTRA: 'se-conserva' });
    expect(entorno['OTRA']).toBe('se-conserva');
    expect(Object.values(entorno)).not.toContain(real);
    for (const variable of VARIABLES_SOLO_SERVIDOR) expect(entorno[variable]).toBe(valorCanario(variable));
  });
});

describe('el repositorio', () => {
  it('no tiene source maps en dist/ si existe (los temporales no se distribuyen)', () => {
    const dist = join(RAIZ, 'dist');
    if (!existsSync(dist)) return;
    expect(leerArchivos(dist).some((a) => a.ruta.endsWith('.map') || a.contenido.includes('sourceMappingURL'))).toBe(false);
  });
});
