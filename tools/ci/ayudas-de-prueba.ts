// Ayudas SOLO para las pruebas de `tools/ci`. Ningún script de producción las importa.
// Todo secreto de prueba se fabrica en memoria durante la ejecución (claves efímeras y valores aleatorios con la forma de una
// credencial). Ningún valor con aspecto de credencial se escribe en el repositorio: así Gitleaks no marca estas pruebas y no hay
// nada que filtrar. Los valores nunca corresponden a una cuenta real.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { comprobarBinario, ejecutorReal, rutaDelBinario } from './gitleaks.ts';

export const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
export const BINARIO_GITLEAKS = rutaDelBinario(process.env);
export const hayGitleaks = comprobarBinario(BINARIO_GITLEAKS, ejecutorReal, RAIZ).ok;
/** Actions define `CI=true`. En CI las pruebas de integración con Gitleaks nunca se omiten: si falta el binario, fallan. */
export const enCI = process.env['CI'] !== undefined && process.env['CI'] !== '' && process.env['CI'] !== 'false';
/** Tiempo de las pruebas con el binario real: lanza procesos, y el antivirus o la carga de una suite completa los retrasan. */
export const TIEMPO_PRUEBA_GITLEAKS_MS = 120_000;
/** `it` para pruebas que necesitan el binario real de Gitleaks. Localmente se omiten sin él. En CI siempre se ejecutan. */
export function itGitleaks(nombre: string, prueba: () => void | Promise<void>): void {
  (hayGitleaks || enCI ? it : it.skip)(nombre, prueba, TIEMPO_PRUEBA_GITLEAKS_MS);
}

const ALFANUMERICOS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Valor aleatorio con la forma de un token personal de GitHub (prefijo + 36 caracteres). No corresponde a ninguna cuenta. */
export function tokenConFormaDeGitHub(): string {
  return `${['gh', 'p'].join('')}_${[...randomBytes(36)].map((b) => ALFANUMERICOS[b % ALFANUMERICOS.length]).join('')}`;
}

/** Clave privada PEM (PKCS#8) de una clave EC P-256 generada ahora mismo y descartada al terminar la prueba. */
export function clavePrivadaPemEfimera(): string {
  return generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
}

export interface ClavesJwkEfimeras {
  readonly privado: Record<string, unknown>;
  readonly publico: Record<string, unknown>;
}
/** Par JWK EC P-256 efímero. El privado trae `d`; el público no. */
export function clavesJwkEfimeras(): ClavesJwkEfimeras {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    privado: privateKey.export({ format: 'jwk' }) as Record<string, unknown>,
    publico: publicKey.export({ format: 'jwk' }) as Record<string, unknown>,
  };
}

/** Carpeta temporal fuera del repositorio. `limpiar` la borra. */
export function crearTemporal(prefijo: string): { readonly ruta: string; readonly limpiar: () => void } {
  const ruta = mkdtempSync(join(tmpdir(), `teletexto-ci-${prefijo}-`));
  return { ruta, limpiar: () => rmSync(ruta, { recursive: true, force: true }) };
}

/** Escribe archivos (ruta relativa con `/` → contenido) dentro de una carpeta. */
export function escribirArchivos(carpeta: string, archivos: Readonly<Record<string, string>>): void {
  for (const [ruta, contenido] of Object.entries(archivos)) {
    const destino = join(carpeta, ...ruta.split('/'));
    mkdirSync(dirname(destino), { recursive: true });
    writeFileSync(destino, contenido);
  }
}

/**
 * Función del polyfill de modulepreload de Vite 8 tal como queda en un bundle minificado. Es la única llamada de red que el
 * cliente tiene aprobada. Los nombres de las variables pueden cambiar sin que cambie la estructura.
 */
export const POLYFILL_VITE = {
  /** Arranque del polyfill: comprueba si el navegador ya soporta modulepreload. */
  cabecera:
    '(function(){let e=document.createElement(`link`).relList;if(e&&e.supports&&e.supports(`modulepreload`))return;' +
    'for(let e of document.querySelectorAll(`link[rel="modulepreload"]`))n(e);',
  funcion: 'function n(e){if(e.ep)return;e.ep=!0;let n=t(e);fetch(e.href,n)}',
  cierre: '})();',
} as const;
export const polyfillDeVite = (): string => `${POLYFILL_VITE.cabecera}${POLYFILL_VITE.funcion}${POLYFILL_VITE.cierre}`;
