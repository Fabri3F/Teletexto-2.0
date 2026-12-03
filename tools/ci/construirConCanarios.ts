// Compilación de `dist/` con valores canario (tarea 14.5, Requisito 15.4).
//
// Uso:  node tools/ci/construirConCanarios.ts
// Ejecuta el build del cliente con un valor ficticio y reconocible en cada variable del servidor. Así, si alguna configuración
// del build insertara variables de entorno en el bundle, `tools/ci/bundle.ts` lo encontraría. No se usa ningún valor real:
// los canarios reemplazan cualquier valor que esas variables tengan en el entorno. Los canarios no deben aparecer en `dist/`.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { entornoConCanarios } from './constantes.ts';
import { construirCliente } from './construir.ts';

const RAIZ = fileURLToPath(new URL('../../', import.meta.url));

export function ejecutarConstruccion(entorno: Readonly<Record<string, string | undefined>> = process.env, raiz: string = RAIZ): number {
  const r = construirCliente({ raiz, entorno: entornoConCanarios(entorno) });
  if (!r.ok) {
    console.error(`FALLO (compilación con canarios): ${r.error}`);
    return 2;
  }
  console.log('Compilación con valores canario terminada. Falta comprobar el bundle con `node tools/ci/bundle.ts`.');
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = ejecutarConstruccion();
}
