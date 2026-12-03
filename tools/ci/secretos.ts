// Verificador de secretos con Gitleaks (tarea 14.5, Requisito 15.4).
//
// Uso:  node tools/ci/secretos.ts [--historial] [--bundle] [--dist <carpeta>]
//   --historial  escanea todo el historial Git alcanzable (`gitleaks git`)
//   --bundle     escanea la carpeta compilada (`gitleaks dir dist`)
//   Sin opciones se hacen las dos cosas.
// Salida: 0 sin secretos, 1 con secretos detectados, 2 si la comprobación no pudo ejecutarse (falta el binario, otra versión,
// error de ejecución o nada analizado). Cualquier valor distinto de 0 falla CI. Los valores de los secretos nunca se imprimen.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { comprobarBinario, ejecutorReal, escanear, rutaDelBinario, type Ejecutor, type ErrorGitleaks, type ModoGitleaks } from './gitleaks.ts';

const RAIZ = fileURLToPath(new URL('../../', import.meta.url));

export interface DependenciasSecretos {
  readonly raiz?: string;
  readonly entorno?: Readonly<Record<string, string | undefined>>;
  readonly ejecutar?: Ejecutor;
}

function imprimirError(titulo: string, error: ErrorGitleaks): void {
  console.error(`FALLO (${titulo}): ${error.mensaje}`);
  for (const h of error.hallazgos ?? []) {
    console.error(`  [${h.regla}] ${h.archivo}:${h.linea}${h.commit === undefined ? '' : ` (commit ${h.commit})`}`);
  }
}

export function ejecutarSecretos(argumentos: readonly string[], dependencias: DependenciasSecretos = {}): number {
  const raiz = dependencias.raiz ?? RAIZ;
  const entorno = dependencias.entorno ?? process.env;
  const ejecutar = dependencias.ejecutar ?? ejecutorReal;
  let historial = false;
  let bundle = false;
  let dist = resolve(raiz, 'dist');
  for (let i = 0; i < argumentos.length; i += 1) {
    const argumento = argumentos[i];
    if (argumento === '--historial') historial = true;
    else if (argumento === '--bundle') bundle = true;
    else if (argumento === '--dist') {
      const valor = argumentos[i + 1];
      if (valor === undefined) {
        console.error('Falta el valor de --dist.');
        return 2;
      }
      dist = resolve(valor);
      i += 1;
    } else {
      console.error(`Argumento desconocido: ${String(argumento)}`);
      return 2;
    }
  }
  if (!historial && !bundle) {
    historial = true;
    bundle = true;
  }

  const binario = rutaDelBinario(entorno);
  const version = comprobarBinario(binario, ejecutar, raiz);
  if (!version.ok) {
    imprimirError('Gitleaks no disponible', version.error);
    return 2;
  }
  console.log(`Gitleaks ${version.valor} (versión fijada).`);

  let codigo = 0;
  const ambitos: Array<{ modo: ModoGitleaks; titulo: string; objetivo: string }> = [];
  if (historial) ambitos.push({ modo: 'git', titulo: 'historial Git', objetivo: raiz });
  if (bundle) ambitos.push({ modo: 'dir', titulo: 'bundle compilado', objetivo: dist });
  for (const ambito of ambitos) {
    const resultado = escanear({ modo: ambito.modo, objetivo: ambito.objetivo, raiz, binario, ejecutar });
    if (resultado.ok) {
      const { bytes, commits } = resultado.valor;
      console.log(`Sin secretos en el ${ambito.titulo}: ${bytes} bytes analizados${commits === undefined ? '' : ` en ${commits} commit(s)`}.`);
    } else {
      imprimirError(ambito.titulo, resultado.error);
      codigo = resultado.error.codigo === 'secretos_detectados' ? Math.max(codigo, 1) : 2;
    }
  }
  return codigo;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = ejecutarSecretos(process.argv.slice(2));
}
