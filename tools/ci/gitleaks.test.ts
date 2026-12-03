import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARCHIVO_CONFIG_GITLEAKS, CODIGO_SALIDA_SECRETOS, VERSION_GITLEAKS } from './constantes.ts';
import {
  argumentosDeEscaneo,
  comprobarBinario,
  ejecutorReal,
  escanear,
  rutaDelBinario,
  type Ejecucion,
  type Ejecutor,
} from './gitleaks.ts';
import {
  BINARIO_GITLEAKS,
  RAIZ,
  clavePrivadaPemEfimera,
  clavesJwkEfimeras,
  crearTemporal,
  enCI,
  escribirArchivos,
  hayGitleaks,
  itGitleaks,
  TIEMPO_PRUEBA_GITLEAKS_MS,
  tokenConFormaDeGitHub,
} from './ayudas-de-prueba.ts';
import { ejecutarSecretos } from './secretos.ts';

// Tarea 14.5. Requisito 15.4. Parte 1: Gitleaks simulado (falla de forma segura). Parte 2: el binario real, con secretos ficticios.

const SALIDA_GIT = 'INF 33 commits scanned.\nINF scanned ~2404434 bytes (2.40 MB) in 1.05s\nINF no leaks found\n';
const SALIDA_DIR = 'INF scanned ~238732 bytes (238.73 KB) in 22ms\nINF no leaks found\n';
const ok = (stderr: string): Ejecucion => ({ estado: 0, stdout: '', stderr });

interface Llamada {
  readonly comando: string;
  readonly argumentos: readonly string[];
  readonly cwd: string;
}
/** Ejecutor simulado: responde `version` con `version` y cualquier otra orden con `respuesta`. Registra las llamadas. */
function simulado(version: Ejecucion, respuesta: (argumentos: readonly string[]) => Ejecucion): { ejecutor: Ejecutor; llamadas: Llamada[] } {
  const llamadas: Llamada[] = [];
  const ejecutor: Ejecutor = (comando, argumentos, opciones) => {
    llamadas.push({ comando, argumentos, cwd: opciones.cwd });
    return argumentos[0] === 'version' ? version : respuesta(argumentos);
  };
  return { ejecutor, llamadas };
}
const versionFijada: Ejecucion = { estado: 0, stdout: `${VERSION_GITLEAKS}\n`, stderr: '' };
const valorDe = (argumentos: readonly string[], opcion: string): string => argumentos[argumentos.indexOf(opcion) + 1] ?? '';

describe('rutaDelBinario', () => {
  it('usa GITLEAKS_BIN si existe y, si no, busca gitleaks en el PATH', () => {
    expect(rutaDelBinario({})).toBe('gitleaks');
    expect(rutaDelBinario({ GITLEAKS_BIN: '' })).toBe('gitleaks');
    expect(rutaDelBinario({ GITLEAKS_BIN: '   ' })).toBe('gitleaks');
    expect(rutaDelBinario({ GITLEAKS_BIN: '  /opt/gitleaks/gitleaks  ' })).toBe('/opt/gitleaks/gitleaks');
  });
});

describe('comprobarBinario (simulado)', () => {
  it('acepta exactamente la versión fijada, con o sin "v"', () => {
    for (const salida of [`${VERSION_GITLEAKS}\n`, `v${VERSION_GITLEAKS}`, ` ${VERSION_GITLEAKS} `]) {
      const { ejecutor } = simulado({ estado: 0, stdout: salida, stderr: '' }, () => ok(''));
      expect(comprobarBinario('gitleaks', ejecutor, RAIZ), salida).toEqual({ ok: true, valor: VERSION_GITLEAKS });
    }
  });

  it('falla si el binario no existe, con instrucciones', () => {
    const { ejecutor } = simulado({ estado: null, stdout: '', stderr: '', errorInicio: 'ENOENT: spawn gitleaks ENOENT' }, () => ok(''));
    const r = comprobarBinario('gitleaks', ejecutor, RAIZ);
    expect(r).toMatchObject({ ok: false, error: { codigo: 'no_encontrado' } });
    expect(JSON.stringify(r)).toContain('GITLEAKS_BIN');
  });

  it('falla si el binario no se puede ejecutar (sin permisos u otro error de inicio)', () => {
    const { ejecutor } = simulado({ estado: null, stdout: '', stderr: '', errorInicio: 'EACCES: permission denied' }, () => ok(''));
    expect(comprobarBinario('gitleaks', ejecutor, RAIZ)).toMatchObject({ ok: false, error: { codigo: 'no_ejecutable' } });
  });

  it('falla si `gitleaks version` termina con error', () => {
    const { ejecutor } = simulado({ estado: 1, stdout: '', stderr: 'fallo' }, () => ok(''));
    expect(comprobarBinario('gitleaks', ejecutor, RAIZ)).toMatchObject({ ok: false, error: { codigo: 'no_ejecutable' } });
  });

  it('falla con otra versión, más vieja, más nueva o ilegible', () => {
    for (const salida of ['8.30.0', '8.30.2', '8.31.0', '9.0.0', '8.30', '8.30.1-rc1', '', 'no es una versión']) {
      const { ejecutor } = simulado({ estado: 0, stdout: salida, stderr: '' }, () => ok(''));
      const r = comprobarBinario('gitleaks', ejecutor, RAIZ);
      expect(r, `«${salida}»`).toMatchObject({ ok: false, error: { codigo: 'version_distinta' } });
      expect(JSON.stringify(r)).toContain(VERSION_GITLEAKS);
    }
  });

  it('pide solo la versión', () => {
    const { ejecutor, llamadas } = simulado(versionFijada, () => ok(''));
    comprobarBinario('ruta/a/gitleaks', ejecutor, RAIZ);
    expect(llamadas).toEqual([{ comando: 'ruta/a/gitleaks', argumentos: ['version'], cwd: RAIZ }]);
  });
});

describe('escanear (simulado)', () => {
  let raiz: ReturnType<typeof crearTemporal>;
  let objetivo: string;
  beforeEach(() => {
    raiz = crearTemporal('gitleaks-unidad');
    escribirArchivos(raiz.ruta, { [ARCHIVO_CONFIG_GITLEAKS]: 'title = "prueba"\n', 'dist/index.html': '<p>hola</p>' });
    objetivo = join(raiz.ruta, 'dist');
  });
  afterEach(() => raiz.limpiar());

  const escanearCon = (ejecutor: Ejecutor, modo: 'git' | 'dir' = 'dir') => escanear({ modo, objetivo: modo === 'git' ? raiz.ruta : objetivo, raiz: raiz.ruta, binario: 'gitleaks', ejecutar: ejecutor });

  it('los argumentos usan la configuración del repositorio, ocultan los valores y no admiten excepciones por comentario ni línea base', () => {
    const argumentos = argumentosDeEscaneo('git', '/repo', '/repo/.gitleaks.toml', '/tmp/r.json');
    expect(argumentos[0]).toBe('git');
    expect(valorDe(argumentos, '--config')).toBe('/repo/.gitleaks.toml');
    expect(argumentos).toContain('--redact');
    expect(argumentos).toContain('--ignore-gitleaks-allow');
    expect(argumentos).toContain('--no-banner');
    expect(valorDe(argumentos, '--exit-code')).toBe(String(CODIGO_SALIDA_SECRETOS));
    expect(valorDe(argumentos, '--report-format')).toBe('json');
    expect(argumentos.at(-1)).toBe('/repo');
    for (const prohibido of ['--baseline-path', '-b', '--enable-rule', '--gitleaks-ignore-path', '-i', '--max-target-megabytes']) {
      expect(argumentos, prohibido).not.toContain(prohibido);
    }
  });

  it('el código de salida de los secretos no coincide con el de un error de la herramienta (1) ni con el de un panic de Go (2)', () => {
    expect(CODIGO_SALIDA_SECRETOS).not.toBe(0);
    expect(CODIGO_SALIDA_SECRETOS).not.toBe(1);
    expect(CODIGO_SALIDA_SECRETOS).not.toBe(2);
  });

  it('historial: acepta un análisis con commits y bytes, y ejecuta desde la raíz del repositorio', () => {
    const { ejecutor, llamadas } = simulado(versionFijada, () => ok(SALIDA_GIT));
    expect(escanearCon(ejecutor, 'git')).toEqual({ ok: true, valor: { modo: 'git', bytes: 2404434, commits: 33 } });
    expect(llamadas[0]?.cwd).toBe(raiz.ruta);
  });

  it('bundle: acepta un análisis con bytes', () => {
    const { ejecutor } = simulado(versionFijada, () => ok(SALIDA_DIR));
    expect(escanearCon(ejecutor)).toEqual({ ok: true, valor: { modo: 'dir', bytes: 238732 } });
  });

  it('falla si termina bien pero no analizó nada: sin la línea de bytes, con 0 bytes o sin commits', () => {
    const casos: Array<readonly ['git' | 'dir', string]> = [
      ['dir', ''],
      ['dir', 'INF no leaks found\n'],
      ['dir', 'INF scanned ~0 bytes (0 B) in 1ms\nINF no leaks found\n'],
      ['git', 'INF scanned ~100 bytes (100 B) in 1ms\nINF no leaks found\n'],
      ['git', 'INF 0 commits scanned.\nINF scanned ~100 bytes (100 B) in 1ms\n'],
      ['git', 'INF 5 commits scanned.\nINF scanned ~0 bytes (0 B) in 1ms\n'],
    ];
    for (const [modo, salida] of casos) {
      const { ejecutor } = simulado(versionFijada, () => ok(salida));
      expect(escanearCon(ejecutor, modo), `${modo}: «${salida}»`).toMatchObject({ ok: false, error: { codigo: 'nada_analizado' } });
    }
  });

  it('con secretos detectados informa de regla, archivo, línea y commit, y nunca de los valores', () => {
    const secreto = `valor-ficticio-${Math.random().toString(36).slice(2)}-${Date.now()}`;
    const { ejecutor } = simulado(versionFijada, (argumentos) => {
      writeFileSync(
        valorDe(argumentos, '--report-path'),
        JSON.stringify([{ RuleID: 'github-pat', File: 'src/a.ts', StartLine: 7, Commit: '0123456789abcdef', Secret: secreto, Match: `t = ${secreto}`, Line: `t = "${secreto}"` }]),
      );
      return { estado: CODIGO_SALIDA_SECRETOS, stdout: '', stderr: `WRN leaks found: 1 ${secreto}` };
    });
    const r = escanearCon(ejecutor, 'git');
    expect(r).toMatchObject({ ok: false, error: { codigo: 'secretos_detectados', hallazgos: [{ regla: 'github-pat', archivo: 'src/a.ts', linea: 7, commit: '01234567' }] } });
    expect(JSON.stringify(r)).not.toContain(secreto);
  });

  it('con secretos detectados y un reporte ilegible o ausente sigue siendo un fallo por secretos', () => {
    for (const reporte of [undefined, 'no es json', '{"no":"lista"}']) {
      const { ejecutor } = simulado(versionFijada, (argumentos) => {
        if (reporte !== undefined) writeFileSync(valorDe(argumentos, '--report-path'), reporte);
        return { estado: CODIGO_SALIDA_SECRETOS, stdout: '', stderr: '' };
      });
      expect(escanearCon(ejecutor), String(reporte)).toMatchObject({ ok: false, error: { codigo: 'secretos_detectados' } });
    }
  });

  it('un panic de Go (código 2), un error (código 1) o un código desconocido NO se interpretan como "sin secretos" ni como hallazgos', () => {
    for (const estado of [1, 2, 3, 126, 137, null]) {
      const { ejecutor } = simulado(versionFijada, () => ({ estado, stdout: '', stderr: 'panic: regexp: Compile' }));
      expect(escanearCon(ejecutor), String(estado)).toMatchObject({ ok: false, error: { codigo: 'fallo_ejecucion' } });
    }
  });

  it('si no se puede iniciar el proceso al escanear, falla', () => {
    const { ejecutor } = simulado(versionFijada, () => ({ estado: null, stdout: '', stderr: '', errorInicio: 'ENOENT: spawn' }));
    expect(escanearCon(ejecutor)).toMatchObject({ ok: false, error: { codigo: 'no_ejecutable' } });
  });

  it('falla si falta .gitleaks.toml, si existe .gitleaksignore o si no existe la carpeta a analizar', () => {
    const { ejecutor, llamadas } = simulado(versionFijada, () => ok(SALIDA_DIR));
    writeFileSync(join(raiz.ruta, '.gitleaksignore'), 'src/a.ts:github-pat:7\n');
    expect(escanearCon(ejecutor)).toMatchObject({ ok: false, error: { codigo: 'exclusion_no_autorizada' } });
    rmSync(join(raiz.ruta, '.gitleaksignore'));
    rmSync(join(raiz.ruta, ARCHIVO_CONFIG_GITLEAKS));
    expect(escanearCon(ejecutor)).toMatchObject({ ok: false, error: { codigo: 'configuracion_ausente' } });
    writeFileSync(join(raiz.ruta, ARCHIVO_CONFIG_GITLEAKS), 'title = "prueba"\n');
    expect(escanear({ modo: 'dir', objetivo: join(raiz.ruta, 'no-existe'), raiz: raiz.ruta, binario: 'gitleaks', ejecutar: ejecutor })).toMatchObject({ ok: false, error: { codigo: 'objetivo_inexistente' } });
    // En ninguno de esos casos se llegó a ejecutar Gitleaks.
    expect(llamadas).toEqual([]);
  });

  it('no deja el reporte en el disco, ni con éxito ni con fallo', () => {
    const rutas: string[] = [];
    for (const estado of [0, CODIGO_SALIDA_SECRETOS, 1]) {
      const { ejecutor } = simulado(versionFijada, (argumentos) => {
        const reporte = valorDe(argumentos, '--report-path');
        rutas.push(reporte);
        writeFileSync(reporte, '[]');
        return { estado, stdout: '', stderr: SALIDA_DIR };
      });
      escanearCon(ejecutor);
    }
    expect(rutas).toHaveLength(3);
    for (const ruta of rutas) expect(existsSync(ruta), ruta).toBe(false);
  });
});

describe('ejecutarSecretos (simulado)', () => {
  let raiz: ReturnType<typeof crearTemporal>;
  beforeEach(() => {
    raiz = crearTemporal('secretos-cli');
    escribirArchivos(raiz.ruta, { [ARCHIVO_CONFIG_GITLEAKS]: 'title = "prueba"\n', 'dist/index.html': '<p>hola</p>' });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    raiz.limpiar();
    vi.restoreAllMocks();
  });
  const salidaSegunModo = (argumentos: readonly string[]): Ejecucion => ok(argumentos[0] === 'git' ? SALIDA_GIT : SALIDA_DIR);
  const dependencias = (ejecutor: Ejecutor, entorno: Record<string, string> = {}) => ({ raiz: raiz.ruta, entorno, ejecutar: ejecutor });

  it('sin opciones escanea el historial y el bundle, y termina en 0', () => {
    const { ejecutor, llamadas } = simulado(versionFijada, salidaSegunModo);
    expect(ejecutarSecretos([], dependencias(ejecutor))).toBe(0);
    expect(llamadas.map((l) => l.argumentos[0])).toEqual(['version', 'git', 'dir']);
  });

  it('--historial y --bundle escanean solo lo pedido', () => {
    const a = simulado(versionFijada, salidaSegunModo);
    expect(ejecutarSecretos(['--historial'], dependencias(a.ejecutor))).toBe(0);
    expect(a.llamadas.map((l) => l.argumentos[0])).toEqual(['version', 'git']);
    const b = simulado(versionFijada, salidaSegunModo);
    expect(ejecutarSecretos(['--bundle'], dependencias(b.ejecutor))).toBe(0);
    expect(b.llamadas.map((l) => l.argumentos[0])).toEqual(['version', 'dir']);
  });

  it('usa el binario de GITLEAKS_BIN', () => {
    const { ejecutor, llamadas } = simulado(versionFijada, salidaSegunModo);
    ejecutarSecretos(['--bundle'], dependencias(ejecutor, { GITLEAKS_BIN: '/ruta/propia/gitleaks' }));
    expect(new Set(llamadas.map((l) => l.comando))).toEqual(new Set(['/ruta/propia/gitleaks']));
  });

  it('falla con 2 si falta el binario, si la versión no coincide o si no se puede ejecutar, sin escanear nada', () => {
    const casos: Ejecucion[] = [
      { estado: null, stdout: '', stderr: '', errorInicio: 'ENOENT: spawn' },
      { estado: 0, stdout: '8.29.0', stderr: '' },
      { estado: 1, stdout: '', stderr: 'error' },
    ];
    for (const version of casos) {
      const { ejecutor, llamadas } = simulado(version, salidaSegunModo);
      expect(ejecutarSecretos([], dependencias(ejecutor))).toBe(2);
      expect(llamadas.map((l) => l.argumentos[0])).toEqual(['version']);
    }
  });

  it('con secretos termina en 1 y sigue con el otro ámbito', () => {
    const { ejecutor, llamadas } = simulado(versionFijada, (argumentos) =>
      argumentos[0] === 'git' ? { estado: CODIGO_SALIDA_SECRETOS, stdout: '', stderr: '' } : ok(SALIDA_DIR),
    );
    expect(ejecutarSecretos([], dependencias(ejecutor))).toBe(1);
    expect(llamadas.map((l) => l.argumentos[0])).toEqual(['version', 'git', 'dir']);
  });

  it('un fallo de la herramienta (2) prevalece sobre un hallazgo (1)', () => {
    const { ejecutor } = simulado(versionFijada, (argumentos) =>
      argumentos[0] === 'git' ? { estado: CODIGO_SALIDA_SECRETOS, stdout: '', stderr: '' } : { estado: 1, stdout: '', stderr: 'error' },
    );
    expect(ejecutarSecretos([], dependencias(ejecutor))).toBe(2);
  });

  it('un bundle vacío o inexistente falla', () => {
    const { ejecutor } = simulado(versionFijada, () => ok(SALIDA_DIR));
    expect(ejecutarSecretos(['--bundle', '--dist', join(raiz.ruta, 'no-existe')], dependencias(ejecutor))).toBe(2);
  });

  it('rechaza argumentos desconocidos o incompletos', () => {
    const { ejecutor, llamadas } = simulado(versionFijada, salidaSegunModo);
    expect(ejecutarSecretos(['--otra-cosa'], dependencias(ejecutor))).toBe(2);
    expect(ejecutarSecretos(['--dist'], dependencias(ejecutor))).toBe(2);
    expect(llamadas).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------
// Gitleaks real, con secretos ficticios fabricados durante la prueba
// ---------------------------------------------------------------------------------------------------------------------------

describe('Gitleaks real: el binario de CI', () => {
  it.runIf(enCI)(
    'en CI el binario existe y es la versión fijada (nunca se omite)',
    () => {
      expect(hayGitleaks, 'Gitleaks no está disponible en CI').toBe(true);
      expect(comprobarBinario(BINARIO_GITLEAKS, ejecutorReal, RAIZ)).toEqual({ ok: true, valor: VERSION_GITLEAKS });
    },
    TIEMPO_PRUEBA_GITLEAKS_MS,
  );

  itGitleaks('es exactamente la versión fijada (requiere Gitleaks)', () => {
    expect(comprobarBinario(BINARIO_GITLEAKS, ejecutorReal, RAIZ)).toEqual({ ok: true, valor: VERSION_GITLEAKS });
  });
});

describe('Gitleaks real: detección con la configuración del repositorio', () => {
  let fixture: ReturnType<typeof crearTemporal>;
  beforeEach(() => {
    fixture = crearTemporal('gitleaks-real');
  });
  afterEach(() => fixture.limpiar());

  const escanearCarpeta = (carpeta: string) => escanear({ modo: 'dir', objetivo: carpeta, raiz: RAIZ, binario: BINARIO_GITLEAKS, ejecutar: ejecutorReal });
  const reglasDe = (r: ReturnType<typeof escanearCarpeta>): string[] => (r.ok ? [] : (r.error.hallazgos ?? []).map((h) => h.regla));

  itGitleaks('detecta un secreto ficticio con la forma de un token de GitHub, sin mostrar su valor (requiere Gitleaks)', () => {
    const token = tokenConFormaDeGitHub();
    escribirArchivos(fixture.ruta, { 'assets/app.js': `var t="${token}";` });
    const r = escanearCarpeta(fixture.ruta);
    expect(r).toMatchObject({ ok: false, error: { codigo: 'secretos_detectados' } });
    expect(reglasDe(r)).toContain('github-pat');
    expect(JSON.stringify(r)).not.toContain(token);
  });

  itGitleaks('detecta una clave privada PEM ficticia (requiere Gitleaks)', () => {
    const pem = clavePrivadaPemEfimera();
    escribirArchivos(fixture.ruta, { 'assets/dato.txt': pem });
    const r = escanearCarpeta(fixture.ruta);
    expect(reglasDe(r)).toContain('private-key');
    expect(JSON.stringify(r)).not.toContain(pem.split('\n')[1] ?? 'x');
  });

  itGitleaks('detecta un JWK privado con kty antes o después de d, con las reglas propias (requiere Gitleaks)', () => {
    const { privado } = clavesJwkEfimeras();
    const { d, ...resto } = privado;
    escribirArchivos(fixture.ruta, { 'a/clave.json': JSON.stringify({ ...resto, d }) });
    expect(reglasDe(escanearCarpeta(fixture.ruta))).toContain('jwk-private-key-kty-primero');
    const otra = crearTemporal('gitleaks-real-d');
    try {
      escribirArchivos(otra.ruta, { 'b/clave.json': JSON.stringify({ d, ...resto }) });
      const r = escanearCarpeta(otra.ruta);
      expect(reglasDe(r)).toContain('jwk-private-key-d-primero');
      expect(JSON.stringify(r)).not.toContain(String(d));
    } finally {
      otra.limpiar();
    }
  });

  itGitleaks('un JWK público no es un hallazgo (requiere Gitleaks)', () => {
    escribirArchivos(fixture.ruta, { 'a/clave.json': JSON.stringify(clavesJwkEfimeras().publico) });
    expect(escanearCarpeta(fixture.ruta)).toMatchObject({ ok: true });
  });

  itGitleaks('la geometría real, con las claves "d" de los SVG, no es un hallazgo (requiere Gitleaks)', () => {
    escribirArchivos(fixture.ruta, { 'geo/departamentos.json': readFileSync(join(RAIZ, 'public', 'geo', 'departamentos.json'), 'utf8') });
    const r = escanearCarpeta(fixture.ruta);
    expect(r).toMatchObject({ ok: true });
    expect(r.ok ? r.valor.bytes : 0).toBeGreaterThan(200_000);
  });

  itGitleaks('una carpeta limpia pasa y se informa de los bytes analizados (requiere Gitleaks)', () => {
    escribirArchivos(fixture.ruta, { 'index.html': '<!doctype html><p>Teletexto 2.0</p>', 'assets/a.css': 'body{margin:0}' });
    const r = escanearCarpeta(fixture.ruta);
    expect(r).toMatchObject({ ok: true });
    expect(r.ok ? r.valor.bytes : 0).toBeGreaterThan(0);
  });

  itGitleaks('una carpeta vacía no se acepta como "sin secretos" (requiere Gitleaks)', () => {
    const r = escanearCarpeta(fixture.ruta);
    expect(r.ok).toBe(false);
  });

  itGitleaks('un comentario gitleaks:allow no oculta un secreto (requiere Gitleaks)', () => {
    escribirArchivos(fixture.ruta, { 'assets/app.js': `var t="${tokenConFormaDeGitHub()}"; // gitleaks:allow` });
    expect(escanearCarpeta(fixture.ruta)).toMatchObject({ ok: false, error: { codigo: 'secretos_detectados' } });
  });

  itGitleaks('el historial de una carpeta que no es un repositorio es un fallo de ejecución, no "sin secretos" (requiere Gitleaks)', () => {
    escribirArchivos(fixture.ruta, { 'a.txt': 'hola' });
    const r = escanear({ modo: 'git', objetivo: fixture.ruta, raiz: RAIZ, binario: BINARIO_GITLEAKS, ejecutar: ejecutorReal });
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.error.codigo).not.toBe('secretos_detectados');
  });

  itGitleaks('una versión distinta del binario se rechaza antes de escanear (requiere Gitleaks)', () => {
    // El ejecutor real, pero que dice ser otra versión: así se comprueba la puerta sin tener dos binarios.
    const otraVersion: Ejecutor = (comando, argumentos, opciones) => (argumentos[0] === 'version' ? { estado: 0, stdout: '8.0.0', stderr: '' } : ejecutorReal(comando, argumentos, opciones));
    expect(comprobarBinario(BINARIO_GITLEAKS, otraVersion, RAIZ)).toMatchObject({ ok: false, error: { codigo: 'version_distinta' } });
  });
});

// ---------------------------------------------------------------------------------------------------------------------------
// La excepción de .gitleaks.toml: acotada, y sin ocultar otros secretos
// ---------------------------------------------------------------------------------------------------------------------------

describe('Gitleaks real: la excepción del canario es exacta', () => {
  let fixture: ReturnType<typeof crearTemporal>;
  beforeEach(() => {
    fixture = crearTemporal('gitleaks-excepcion');
    writeFileSync(join(fixture.ruta, ARCHIVO_CONFIG_GITLEAKS), readFileSync(join(RAIZ, ARCHIVO_CONFIG_GITLEAKS), 'utf8'));
  });
  afterEach(() => fixture.limpiar());

  const CANARIO = ['ghp', 'CANARIO_DE_PRUEBA_NO_FILTRAR_0123456789'].join('_');
  const OTRO_VALOR = ['ghp', 'OTRO_VALOR_QUE_NO_ESTA_EXCEPTUADO_9876543210'].join('_');
  const linea = (valor: string): string => `export const TOKEN_GITHUB_CANARIO = '${valor}';\n`;
  const RUTA_EXCEPTUADA = 'workers/admin/ayudas-de-prueba.ts';

  /** Igual que el verificador pero con la carpeta de la prueba como directorio de trabajo, para que las rutas sean relativas. */
  function escanearDesdeCarpeta() {
    const reporte = join(fixture.ruta, 'reporte.json');
    const argumentos = argumentosDeEscaneo('dir', '.', join(fixture.ruta, ARCHIVO_CONFIG_GITLEAKS), reporte);
    const r = ejecutorReal(BINARIO_GITLEAKS, argumentos, { cwd: fixture.ruta, tiempoLimiteMs: 60_000 });
    const hallazgos = r.estado === CODIGO_SALIDA_SECRETOS && existsSync(reporte) ? (JSON.parse(readFileSync(reporte, 'utf8')) as Array<{ RuleID: string; File: string }>) : [];
    return { estado: r.estado, hallazgos: hallazgos.map((h) => `${h.RuleID}@${h.File.replaceAll('\\', '/')}`) };
  }

  itGitleaks('el canario exacto en el archivo exacto no se marca (requiere Gitleaks)', () => {
    escribirArchivos(fixture.ruta, { [RUTA_EXCEPTUADA]: linea(CANARIO) });
    expect(escanearDesdeCarpeta()).toEqual({ estado: 0, hallazgos: [] });
  });

  itGitleaks('el mismo canario en otro archivo se sigue marcando (requiere Gitleaks)', () => {
    escribirArchivos(fixture.ruta, { [RUTA_EXCEPTUADA]: linea(CANARIO), 'otro.ts': linea(CANARIO), 'workers/admin/otro.ts': linea(CANARIO) });
    expect(escanearDesdeCarpeta().hallazgos.sort()).toEqual(['generic-api-key@otro.ts', 'generic-api-key@workers/admin/otro.ts']);
  });

  itGitleaks('otro valor en el archivo exceptuado se sigue marcando (requiere Gitleaks)', () => {
    escribirArchivos(fixture.ruta, { [RUTA_EXCEPTUADA]: linea(OTRO_VALOR) });
    expect(escanearDesdeCarpeta().hallazgos).toEqual([`generic-api-key@${RUTA_EXCEPTUADA}`]);
  });

  itGitleaks('un secreto de otra regla en el archivo exceptuado se sigue marcando (requiere Gitleaks)', () => {
    escribirArchivos(fixture.ruta, { [RUTA_EXCEPTUADA]: `${linea(CANARIO)}export const otro = '${tokenConFormaDeGitHub()}';\n` });
    expect(escanearDesdeCarpeta().hallazgos).toEqual([`github-pat@${RUTA_EXCEPTUADA}`]);
  });
});
