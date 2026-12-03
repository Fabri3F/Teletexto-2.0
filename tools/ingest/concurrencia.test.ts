import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ARCHIVOS_VITE, RAIZ, T0, arbolDe, arbolNuevoEsperado, crearEntorno, hashesDe, residuosEn, type Entorno } from './ayudas-de-prueba.ts';
import { MARCADOR_TEMPORAL } from './escritorAtomico.ts';

// Validates: Requirements 13.2, 9.6 (procesos reales: dos ingestas a la vez, un dueño del bloqueo que muere, interrupciones a mitad)
//
// Cada proceso hijo es un `node` real. Las interrupciones son `process.exit(77)` justo antes de una operación de disco concreta: el
// proceso muere sin ejecutar nada más (ni `finally` ni liberar el bloqueo), como al cortarse la luz o matar el proceso.

const CLI = join(RAIZ, 'tools', 'ingest', 'cli.ts');
const url = (nombre: string): string => pathToFileURL(join(RAIZ, 'tools', 'ingest', nombre)).href;

let carpetaScripts: string;
const entornos: Entorno[] = [];
const nuevo = (estado: 'vite' | 'publicada'): Entorno => {
  const e = crearEntorno(estado);
  entornos.push(e);
  return e;
};

beforeAll(() => {
  carpetaScripts = mkdtempSync(join(tmpdir(), 'teletexto-ingesta-scripts-'));
  // Ejecuta la CLI real con un FsOps que cuenta operaciones y, si CRASH_AT=k, muere justo antes de la operación k.
  writeFileSync(
    join(carpetaScripts, 'interrumpir.mjs'),
    `import { ejecutarIngesta } from '${url('cli.ts')}';
import { fsReal } from '${url('escritorAtomico.ts')}';
const k = Number(process.env.CRASH_AT ?? 0);
const traza = [];
const fs = { ...fsReal };
for (const op of Object.keys(fsReal)) {
  if (op === 'esperar') continue;
  fs[op] = (...a) => {
    traza.push([traza.length + 1, op, String(a[0]) + (op === 'rename' || op === 'copyFile' ? ' -> ' + String(a[1]) : '')]);
    if (traza.length === k) process.exit(77);
    return fsReal[op](...a);
  };
}
const codigo = await ejecutarIngesta(['--salida', process.env.SALIDA], { fs, stdout() {}, stderr() {} });
if (process.env.TRAZA === '1') console.log('TRAZA:' + JSON.stringify(traza));
process.exitCode = codigo;
`,
  );
  // Toma el bloqueo como lo hace la ingesta y se queda esperando hasta que lo maten.
  writeFileSync(
    join(carpetaScripts, 'dueno.mjs'),
    `import { adquirirBloqueo, procesoExisteReal } from '${url('bloqueo.ts')}';
import { fsReal } from '${url('escritorAtomico.ts')}';
import { hostname } from 'node:os';
const r = adquirirBloqueo(process.env.LOCK, { fs: fsReal, pid: process.pid, equipo: hostname(), ahoraIso: () => new Date().toISOString(), procesoExiste: procesoExisteReal });
if (!r.ok) { console.log('NO ' + r.detalle); process.exit(3); }
console.log('LISTO');
setInterval(() => {}, 1000);
`,
  );
});
afterAll(() => {
  rmSync(carpetaScripts, { recursive: true, force: true });
  for (const e of entornos.splice(0)) e.limpiar();
});

interface Salida {
  codigo: number | null;
  stdout: string;
  stderr: string;
}
function correr(args: string[], extraEnv: Record<string, string> = {}): Promise<Salida> {
  return new Promise((resolver, rechazar) => {
    const entorno = { ...process.env, ...extraEnv };
    delete entorno.CI;
    const hijo = spawn(process.execPath, args, { cwd: RAIZ, env: entorno, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    hijo.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')));
    hijo.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
    hijo.on('error', rechazar);
    hijo.on('close', (codigo) => resolver({ codigo, stdout, stderr }));
  });
}
const cli = (salida: string, ...extra: string[]): Promise<Salida> => correr([CLI, '--salida', salida, ...extra]);

type Trazas = Array<[number, string, string]>;
const trazaDe = (s: Salida): Trazas => {
  const linea = s.stdout.split('\n').find((l) => l.startsWith('TRAZA:'));
  if (linea === undefined) throw new Error(`Sin traza. stdout=${s.stdout} stderr=${s.stderr}`);
  return JSON.parse(linea.slice(6)) as Trazas;
};

const volatiles = new Set(['manifest.json', MARCADOR_TEMPORAL]);
const sinVolatiles = (m: Map<string, string> | undefined): Map<string, string> | undefined => (m === undefined ? undefined : new Map([...m].filter(([r]) => !volatiles.has(r))));
const mismo = (a: Map<string, string> | undefined, b: Map<string, string> | undefined): boolean =>
  a !== undefined && b !== undefined && a.size === b.size && [...a].every(([r, h]) => b.get(r) === h);

/** `dist/` terminada: la versión nueva (el manifiesto cambia por el reloj), con Vite intacto, sin obsoletos y sin residuos. */
function esVersionNueva(env: Entorno): boolean {
  const dist = arbolDe(env.dist);
  if (dist === undefined || !mismo(sinVolatiles(dist), sinVolatiles(arbolNuevoEsperado(T0)))) return false;
  for (const [ruta, hash] of hashesDe(ARCHIVOS_VITE)) if (dist.get(ruta) !== hash) return false;
  const manifiesto = JSON.parse(readFileSync(join(env.dist, 'manifest.json'), 'utf8')) as { generadoEn: string };
  return Date.parse(manifiesto.generadoEn) > Date.now() - 10 * 60 * 1000 && residuosEn(env.base).length === 0 && !existsSync(join(env.dist, MARCADOR_TEMPORAL));
}
/** A, B o C del barrido de fallos, con los archivos volátiles tolerados en B. */
function situacion(env: Entorno): 'A' | 'B' | 'C' | undefined {
  const dist = arbolDe(env.dist);
  const old = arbolDe(`${env.dist}.old`);
  if (mismo(dist, env.anterior)) return 'A';
  if (dist !== undefined && mismo(sinVolatiles(dist), sinVolatiles(arbolNuevoEsperado(T0))) && (old === undefined || mismo(old, env.anterior))) return 'B';
  if (dist === undefined && old !== undefined && mismo(old, env.anterior)) return 'C';
  return undefined;
}

describe('la CLI real con procesos hijos', () => {
  it('una ejecución real publica y una segunda es idempotente (solo cambia manifest.json)', async () => {
    const env = nuevo('vite');
    const a = await cli(env.dist);
    expect(a.codigo, a.stderr).toBe(0);
    expect(a.stdout).toContain('RESULTADO: PUBLICADO_COMPLETO');
    expect(esVersionNueva(env)).toBe(true);
    const primero = arbolDe(env.dist);
    const b = await cli(env.dist);
    expect(b.codigo, b.stderr).toBe(0);
    const segundo = arbolDe(env.dist);
    expect(mismo(sinVolatiles(primero), sinVolatiles(segundo))).toBe(true);
    expect(esVersionNueva(env)).toBe(true);
  }, 60_000);

  it('4 ingestas simultáneas, 3 rondas: solo salen 0 (publicó) o 2 (bloqueo ocupado), al menos una publica y el árbol final es válido', async () => {
    const env = nuevo('publicada');
    for (let ronda = 1; ronda <= 3; ronda += 1) {
      const salidas = await Promise.all([cli(env.dist), cli(env.dist), cli(env.dist), cli(env.dist)]);
      const codigos = salidas.map((s) => s.codigo);
      expect(
        codigos.every((c) => c === 0 || c === 2),
        `ronda ${ronda}: códigos ${codigos.join(',')}\n${salidas.map((s) => s.stderr).join('\n---\n')}`,
      ).toBe(true);
      expect(codigos.some((c) => c === 0), `ronda ${ronda}: nadie publicó (${codigos.join(',')})`).toBe(true);
      for (const s of salidas) {
        if (s.codigo === 0) expect(s.stdout).toMatch(/RESULTADO: PUBLICADO_(COMPLETO|CON_RESIDUOS)/);
        else expect(s.stdout).toContain('RESULTADO: PRECONDICION_FALLIDA');
      }
      expect(esVersionNueva(env), `ronda ${ronda}: ${JSON.stringify([...(arbolDe(env.dist) ?? [])].length)} archivos, residuos ${residuosEn(env.base).join(',')}`).toBe(true);
    }
  }, 180_000);
});

describe('el dueño del bloqueo muere', () => {
  it('mientras vive, la CLI sale con 2 sin tocar nada; una vez muerto, la CLI retira el bloqueo huérfano y publica', async () => {
    const env = nuevo('publicada');
    const lock = `${env.dist}.lock`;
    const dueno = spawn(process.execPath, [join(carpetaScripts, 'dueno.mjs')], { cwd: RAIZ, env: { ...process.env, LOCK: lock }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    try {
      await new Promise<void>((resolver, rechazar) => {
        let texto = '';
        dueno.stdout.on('data', (d: Buffer) => {
          texto += d.toString('utf8');
          if (texto.includes('LISTO')) resolver();
          else if (texto.includes('NO ')) rechazar(new Error(texto));
        });
        dueno.on('error', rechazar);
        dueno.on('exit', (c) => rechazar(new Error(`El dueño terminó antes de tiempo (${c}): ${texto}`)));
      });
      const propietario = readFileSync(join(lock, 'propietario.json'), 'utf8');

      const bloqueada = await cli(env.dist);
      expect(bloqueada.codigo, bloqueada.stderr).toBe(2);
      expect(bloqueada.stdout).toContain('RESULTADO: PRECONDICION_FALLIDA');
      expect(bloqueada.stderr).toContain(String(dueno.pid));
      expect(mismo(arbolDe(env.dist), env.anterior)).toBe(true);
      expect(readFileSync(join(lock, 'propietario.json'), 'utf8')).toBe(propietario);
      expect(existsSync(`${env.dist}.tmp`)).toBe(false);
      expect(existsSync(`${env.dist}.old`)).toBe(false);
    } finally {
      dueno.removeAllListeners('exit');
      const murio = new Promise<void>((resolver) => {
        if (dueno.exitCode !== null || dueno.signalCode !== null) resolver();
        else dueno.once('exit', () => resolver());
      });
      dueno.kill();
      await murio;
    }
    expect(existsSync(lock)).toBe(true); // murió sin liberarlo

    const r = await cli(env.dist);
    expect(r.codigo, r.stderr).toBe(0);
    expect(r.stderr).toContain('huérfano');
    expect(esVersionNueva(env)).toBe(true);
  }, 120_000);
});

describe('interrupción del proceso en mitad de una publicación', () => {
  it('muriendo justo antes de cada operación clave, la versión anterior no se pierde y la siguiente ejecución recupera', async () => {
    // Traza de una ejecución completa sobre otra copia para elegir los puntos de interrupción.
    const referencia = nuevo('publicada');
    const traza = trazaDe(await correr([join(carpetaScripts, 'interrumpir.mjs')], { SALIDA: referencia.dist, TRAZA: '1' }));
    expect(esVersionNueva(referencia)).toBe(true);
    const rel = (t: Trazas[number]): string => t[2].replaceAll('\\', '/').replaceAll(referencia.base.replaceAll('\\', '/'), '<base>');
    const primero = (pred: (t: Trazas[number], r: string) => boolean): number => {
      const hallada = traza.find((t) => pred(t, rel(t)));
      if (hallada === undefined) throw new Error('No se encontró la operación en la traza');
      return hallada[0];
    };
    const ultimo = (pred: (t: Trazas[number], r: string) => boolean): number => {
      const todas = traza.filter((t) => pred(t, rel(t)));
      const hallada = todas[todas.length - 1];
      if (hallada === undefined) throw new Error('No se encontró la operación en la traza');
      return hallada[0];
    };
    const puntos: Record<string, number> = {
      'mkdir del bloqueo': primero((t, r) => t[1] === 'mkdir' && r === '<base>/dist.lock'),
      'propietario del bloqueo': primero((t, r) => t[1] === 'writeFile' && r.endsWith('dist.lock/propietario.json')),
      'borrado de dist.tmp previo o mkdir de dist.tmp': primero((t, r) => t[1] === 'mkdir' && r === '<base>/dist.tmp'),
      'marcador de dist.tmp': primero((t, r) => t[1] === 'writeFile' && r.endsWith('dist.tmp/.ingesta-temporal')),
      'copia de un archivo de Vite': primero((t) => t[1] === 'copyFile'),
      'escritura de una página': primero((t, r) => t[1] === 'writeFile' && r.endsWith('dist.tmp/p/101.json')),
      'escritura del manifiesto': primero((t, r) => t[1] === 'writeFile' && r.endsWith('dist.tmp/manifest.json')),
      'P1 (dist -> dist.old)': primero((t, r) => t[1] === 'rename' && r.endsWith('/dist -> <base>/dist.old')),
      'P2 (dist.tmp -> dist)': primero((t, r) => t[1] === 'rename' && r.endsWith('/dist.tmp -> <base>/dist')),
      'borrado del marcador': primero((t, r) => t[1] === 'rm' && r.endsWith('dist/.ingesta-temporal')),
      'borrado de dist.old': primero((t, r) => t[1] === 'rm' && r === '<base>/dist.old'),
      'liberar el bloqueo': ultimo((t, r) => t[1] === 'rm' && r === '<base>/dist.lock'),
    };
    // Las operaciones deben estar en el orden del diseño.
    expect(puntos['P1 (dist -> dist.old)']).toBeLessThan(puntos['P2 (dist.tmp -> dist)']!);
    expect(puntos['P2 (dist.tmp -> dist)']).toBeLessThan(puntos['borrado de dist.old']!);
    expect(puntos['borrado de dist.old']).toBeLessThan(puntos['liberar el bloqueo']!);

    const vistas = new Set<string>();
    for (const [nombre, k] of Object.entries(puntos)) {
      const env = nuevo('publicada');
      const muerto = await correr([join(carpetaScripts, 'interrumpir.mjs')], { SALIDA: env.dist, CRASH_AT: String(k) });
      expect(muerto.codigo, `${nombre} (operación ${k}): ${muerto.stderr}`).toBe(77);
      const s = situacion(env);
      expect(s, `${nombre} (operación ${k}): se perdió la versión anterior o dist/ quedó en un estado desconocido`).toBeDefined();
      vistas.add(s!);

      if (nombre === 'propietario del bloqueo') {
        // LIMITACIÓN CONOCIDA Y DOCUMENTADA: morir entre crear dist.lock/ y escribir su propietario.json deja un bloqueo sin dueño
        // legible. Un bloqueo sin propietario podría estar creándose ahora mismo, así que nunca se retira solo: la ingesta sale con 2,
        // no toca nada y pide borrarlo a mano. No se pierde ni se altera ningún dato.
        const bloqueada = await cli(env.dist);
        expect(bloqueada.codigo, bloqueada.stderr).toBe(2);
        expect(bloqueada.stderr).toContain('borre');
        expect(mismo(arbolDe(env.dist), env.anterior)).toBe(true);
        expect(existsSync(`${env.dist}.tmp`)).toBe(false);
        rmSync(`${env.dist}.lock`, { recursive: true, force: true }); // la acción manual que pide el mensaje
      }
      const recuperada = await cli(env.dist);
      expect(recuperada.codigo, `${nombre}: ${recuperada.stderr}`).toBe(0);
      expect(recuperada.stdout, nombre).toContain('RESULTADO: PUBLICADO_COMPLETO');
      expect(esVersionNueva(env), `${nombre}: la ejecución siguiente no dejó la versión nueva sin residuos`).toBe(true);
    }
    // Las interrupciones cubren los tres estados posibles del invariante.
    expect([...vistas].sort()).toEqual(['A', 'B', 'C']);
  }, 300_000);
});
