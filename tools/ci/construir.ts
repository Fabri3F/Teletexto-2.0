// Compilación del cliente para las comprobaciones de seguridad (tarea 14.5).
//
// Ejecuta el mismo comando que `npm run build` (`vite build` en apps/web) con el binario de Vite del repositorio. No pasa por
// `npm` para no depender de un intérprete de comandos. Una prueba comprueba que los scripts `build` siguen siendo esos.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fallo, ok, type Resultado } from './result.ts';

export interface OpcionesConstruccion {
  readonly raiz: string;
  /** Carpeta de salida. Sin ella se usa la de la configuración de Vite (`dist/`). */
  readonly salida?: string;
  /** Genera source maps. Solo se usa con una carpeta de salida temporal, nunca en `dist/`. */
  readonly sourcemap?: boolean;
  readonly entorno: Readonly<Record<string, string>>;
}

export function construirCliente(opciones: OpcionesConstruccion): Resultado<void> {
  const vite = join(opciones.raiz, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!existsSync(vite)) return fallo('No se encontró Vite en node_modules. Ejecute `npm ci`.');
  if (opciones.sourcemap === true && opciones.salida === undefined) {
    return fallo('Los source maps solo se generan en una carpeta temporal, nunca en la de publicación.');
  }
  const argumentos = [vite, 'build', ...(opciones.salida === undefined ? [] : ['--outDir', opciones.salida, '--emptyOutDir']), ...(opciones.sourcemap === true ? ['--sourcemap'] : [])];
  const r = spawnSync(process.execPath, argumentos, {
    cwd: join(opciones.raiz, 'apps', 'web'),
    env: { ...opciones.entorno },
    encoding: 'utf8',
    timeout: 180_000,
    windowsHide: true,
  });
  if (r.error !== undefined) return fallo(`No se pudo ejecutar la compilación: ${r.error.message}`);
  if (r.status !== 0) {
    // La salida de Vite no lleva secretos: el build no recibe ninguno real. Se recorta de todos modos.
    return fallo(`La compilación terminó con código ${String(r.status)}: ${`${r.stderr}\n${r.stdout}`.trim().slice(-600)}`);
  }
  return ok(undefined);
}
