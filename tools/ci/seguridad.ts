// Todas las comprobaciones de seguridad de CI, en orden (tarea 14.5, Requisitos 15.4 y 15.5).
//
// Uso:  node tools/ci/seguridad.ts
//   1. Gitleaks sobre el historial Git completo.
//   2. Compilación de dist/ con valores canario.
//   3. Verificador del bundle (módulos, destinos, mecanismos de red, secretos, source maps).
//   4. Gitleaks sobre dist/.
// Si la compilación falla, no se puede comprobar el bundle y el resultado es un fallo. Se ejecutan todos los pasos posibles para
// mostrar todas las infracciones de una vez. El código de salida es el mayor de los códigos de los pasos (0 solo si todos pasan).
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ejecutarBundle } from './bundle.ts';
import { ejecutarConstruccion } from './construirConCanarios.ts';
import { ejecutarSecretos } from './secretos.ts';

export function ejecutarSeguridad(): number {
  let codigo = 0;
  console.log('== 1/4 Gitleaks: historial Git ==');
  codigo = Math.max(codigo, ejecutarSecretos(['--historial']));
  console.log('== 2/4 Compilación con valores canario ==');
  const construccion = ejecutarConstruccion();
  codigo = Math.max(codigo, construccion);
  if (construccion !== 0) {
    console.error('No se comprobará el bundle porque la compilación falló.');
    return codigo;
  }
  console.log('== 3/4 Verificador del bundle ==');
  codigo = Math.max(codigo, ejecutarBundle([]));
  console.log('== 4/4 Gitleaks: bundle compilado ==');
  codigo = Math.max(codigo, ejecutarSecretos(['--bundle']));
  console.log(codigo === 0 ? 'Todas las comprobaciones de seguridad pasaron.' : 'Hay comprobaciones de seguridad que fallaron.');
  return codigo;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = ejecutarSeguridad();
}
