import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatasetAlertas, Manifiesto, Page } from '@teletexto/modelo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GEO_REAL, RAIZ, T0, T1, arbolDe, igualesMapas, residuosEn, sha256 } from './ayudas-de-prueba.ts';
import { ejecutarIngesta } from './cli.ts';
import { parseAlertas, parsePage } from './parser.ts';

// Validates: Requirements 2.8, 4.13, 9.6, 9.7, 13.2, 14.3, 14.4, 17.2 (ingesta de extremo a extremo sobre una compilación real de Vite)
//
// Se compila el cliente de verdad con Vite, en una carpeta temporal (nunca en dist/ del repositorio), y se ejecuta la CLI sobre ella con
// los datos de prueba y la geometría reales del proyecto.

const PROPIOS = new Set(['p', 'd', 'geo', 'manifest.json']);
let base: string;
let compilada: string;
let hashesDeVite: Map<string, string>;
let salida: string;
let alertas: DatasetAlertas;

async function ingerir(dist: string, ahora: number): Promise<{ codigo: number; stderr: string[] }> {
  const stderr: string[] = [];
  const codigo = await ejecutarIngesta(['--salida', dist], { ahora: () => ahora, stdout: () => undefined, stderr: (l) => void stderr.push(l), pid: 4242, equipo: 'equipo-de-prueba', procesoExiste: () => false });
  return { codigo, stderr };
}
const leer = (dist: string, ruta: string): string => readFileSync(join(dist, ...ruta.split('/')), 'utf8');

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'teletexto-ingesta-vite-'));
  compilada = join(base, 'compilada');
  const vite = spawnSync(process.execPath, [join(RAIZ, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', compilada], { cwd: join(RAIZ, 'apps', 'web'), encoding: 'utf8' });
  if (vite.status !== 0) throw new Error(`Vite no compiló (${vite.status}): ${vite.stdout}\n${vite.stderr}`);
  const antes = arbolDe(compilada);
  if (antes === undefined) throw new Error('Vite no produjo salida');
  hashesDeVite = antes;
  salida = join(base, 'dist');
  cpSync(compilada, salida, { recursive: true });
  const r = await ingerir(salida, T1);
  if (r.codigo !== 0) throw new Error(`La ingesta falló (${r.codigo}): ${r.stderr.join('\n')}`);
  const a = parseAlertas(readFileSync(join(RAIZ, 'data', 'prueba', 'alertas.json'), 'utf8'), 'alertas.json');
  if (!a.ok) throw new Error('alertas.json de prueba no es válido');
  alertas = a.valor;
}, 180_000);
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('ingesta sobre una compilación real de Vite', () => {
  it('la compilación de Vite tiene lo esperado: index.html, assets con hash y _headers', () => {
    expect(hashesDeVite.has('index.html')).toBe(true);
    expect(hashesDeVite.has('_headers')).toBe(true);
    expect([...hashesDeVite.keys()].some((r) => /^assets\/.+-[A-Za-z0-9_-]{6,}\.(js|css)$/.test(r))).toBe(true);
  });

  it('cada archivo de Vite que la ingesta no posee conserva su ruta y su hash', () => {
    const despues = arbolDe(salida);
    const conservados = [...hashesDeVite].filter(([ruta]) => !PROPIOS.has(ruta.split('/')[0] ?? ''));
    expect(conservados.length).toBeGreaterThanOrEqual(3);
    for (const [ruta, hash] of conservados) expect(despues?.get(ruta), ruta).toBe(hash);
    expect(despues?.get('_headers')).toBe(hashesDeVite.get('_headers'));
    expect(existsSync(join(salida, 'index.html'))).toBe(true);
  });

  it('no queda ningún residuo ni el marcador interno', () => {
    expect(residuosEn(base)).toEqual([]);
    expect(existsSync(join(salida, '.ingesta-temporal'))).toBe(false);
  });

  it('la geometría publicada es idéntica byte a byte a public/geo/departamentos.json (que Vite también copia)', () => {
    expect(readFileSync(join(salida, 'geo', 'departamentos.json')).equals(GEO_REAL)).toBe(true);
    expect(readFileSync(join(RAIZ, 'public', 'geo', 'departamentos.json')).equals(GEO_REAL)).toBe(true);
  });

  it('la geometría tiene 25 departamentos y todas las partes de la fuente, salvo la parte autorizada de Puno', () => {
    const geo = JSON.parse(leer(salida, 'geo/departamentos.json')) as { departamentos: Array<{ codigo: string; d: string }> };
    expect(geo.departamentos).toHaveLength(25);
    const config = JSON.parse(readFileSync(join(RAIZ, 'tools', 'geo', 'fuente.config.json'), 'utf8')) as { verificacion: { partesTotales: number; esperadoPorDepartamento: Array<{ codigo: string; partes: number }> } };
    const esperado = new Map(config.verificacion.esperadoPorDepartamento.map((e) => [e.codigo, e.partes]));
    let subrutas = 0;
    for (const dep of geo.departamentos) {
      const cierres = (dep.d.match(/[zZ]/g) ?? []).length;
      subrutas += cierres;
      expect(cierres, `departamento ${dep.codigo}`).toBe(dep.codigo === '21' ? (esperado.get('21') ?? 0) - 1 : esperado.get(dep.codigo));
    }
    expect(config.verificacion.partesTotales).toBe(40);
    expect(subrutas).toBe(39);
  });

  it('ninguna página ni el conjunto de alertas contiene la geometría', () => {
    const geo = JSON.parse(leer(salida, 'geo/departamentos.json')) as { departamentos: Array<{ d: string }> };
    const archivos = ['p/100.json', 'p/101.json', 'p/200.json', 'p/400.json', 'd/alertas.json'].map((r) => leer(salida, r));
    for (const texto of archivos) for (const dep of geo.departamentos) expect(texto.includes(dep.d.slice(0, 40))).toBe(false);
  });

  it('el manifiesto describe exactamente el disco: rutas, hashes, bytes y umbrales 24, 6, 24 y 6', () => {
    const manifiesto = JSON.parse(leer(salida, 'manifest.json')) as Manifiesto;
    expect(manifiesto.version).toBe('1');
    expect(manifiesto.generadoEn).toBe('2026-11-21T12:00:00Z');
    expect(manifiesto.paginas.map((p) => [p.numero, p.ruta, p.umbralHoras])).toEqual([
      [100, '/p/100.json', 24],
      [101, '/p/101.json', 6],
      [200, '/p/200.json', 24],
      [400, '/p/400.json', 6],
    ]);
    expect(manifiesto.recursos.map((r) => r.ruta)).toEqual(['/d/alertas.json', '/geo/departamentos.json']);
    for (const entrada of [...manifiesto.paginas, ...manifiesto.recursos]) {
      const bytes = readFileSync(join(salida, ...entrada.ruta.slice(1).split('/')));
      expect(entrada.bytes, entrada.ruta).toBe(bytes.length);
      expect(entrada.hash, entrada.ruta).toBe(sha256(bytes));
    }
    // Y la carpeta p/ no tiene páginas que el manifiesto no liste.
    const enDisco = [...(arbolDe(salida) ?? [])].map(([r]) => r).filter((r) => r.startsWith('p/')).sort();
    expect(enDisco).toEqual(manifiesto.paginas.map((p) => p.ruta.slice(1)).sort());
  });

  it('las páginas 101 y 400 llevan los metadatos del conjunto de alertas y el resto de su contenido es el de sus fuentes', () => {
    for (const numero of [100, 101, 200, 400]) {
      const publicada = parsePage(leer(salida, `p/${numero}.json`), `p/${numero}.json`);
      const fuente = parsePage(readFileSync(join(RAIZ, 'data', 'prueba', `${numero}.json`), 'utf8'), `${numero}.json`);
      expect(publicada.ok && fuente.ok, `página ${numero}`).toBe(true);
      if (!publicada.ok || !fuente.ok) continue;
      const p: Page = publicada.valor;
      if (p.datos === 'alertas') {
        const delConjunto = { fuente: alertas.metadatos.fuente, publicadoEn: alertas.metadatos.publicadoEn, actualizadoEn: alertas.metadatos.actualizadoEn };
        expect(p.metadatos, `página ${numero}`).toEqual(delConjunto);
        expect({ ...p, metadatos: undefined }).toEqual({ ...fuente.valor, metadatos: undefined, esDatoDePrueba: p.esDatoDePrueba });
        expect(p.esDatoDePrueba).toBe(true); // datos de prueba: nunca se publican como oficiales
      } else {
        expect(p).toEqual(fuente.valor);
      }
    }
    expect(JSON.parse(leer(salida, 'p/101.json')).metadatos).toEqual(JSON.parse(leer(salida, 'p/400.json')).metadatos);
  });

  it('el conjunto de alertas publicado es el de la fuente, una sola vez', () => {
    expect(leer(salida, 'd/alertas.json')).toBe(readFileSync(join(RAIZ, 'data', 'prueba', 'alertas.json'), 'utf8'));
    expect(JSON.parse(leer(salida, 'p/101.json'))).not.toHaveProperty('registros');
    expect(JSON.parse(leer(salida, 'p/400.json'))).not.toHaveProperty('registros');
  });

  it('es idempotente: con el mismo instante el árbol es idéntico y con otro solo cambia manifest.json', async () => {
    const antes = arbolDe(salida);
    const igual = await ingerir(salida, T1);
    expect(igual.codigo, igual.stderr.join('\n')).toBe(0);
    expect(igualesMapas(arbolDe(salida), antes)).toBe(true);

    const otra = await ingerir(salida, T0);
    expect(otra.codigo, otra.stderr.join('\n')).toBe(0);
    const despues = arbolDe(salida);
    const cambiaron = [...(despues ?? [])].filter(([r, h]) => antes?.get(r) !== h).map(([r]) => r);
    expect(cambiaron).toEqual(['manifest.json']);
    expect(despues?.size).toBe(antes?.size);
    expect(JSON.parse(leer(salida, 'manifest.json')).generadoEn).toBe('2026-11-20T12:00:00Z');
    for (const [ruta, hash] of hashesDeVite) if (!PROPIOS.has(ruta.split('/')[0] ?? '')) expect(despues?.get(ruta), ruta).toBe(hash);
    expect(residuosEn(base)).toEqual([]);
  });
});
