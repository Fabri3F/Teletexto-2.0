// Decisión pura del enlace al documento oficial original (tarea 7.4, bloque 2). Requisitos 9.4 y 9.5.
//
// Dado un Aviso_Oficial, decide qué se muestra en el lugar del enlace, por este orden:
//   1. Una URL válida (`urlOriginal`): un enlace que se abre en una pestaña nueva, con `rel="noopener noreferrer"`.
//   2. Si no hay una URL válida, la referencia textual (`referencia`) cuando tiene como máximo `MAX_REFERENCIA` (200) caracteres.
//   3. Si no hay ninguna de las dos, `NO_DISPONIBLE`.
// La URL válida manda sobre la referencia aunque haya las dos. Una URL inválida no impide usar la referencia.
//
// URL válida. Es un texto que empieza por `http://` o `https://` (sin importar mayúsculas), sin espacios ni caracteres de control, y que el analizador de URL del
// navegador acepta con un servidor. Es la misma regla del esquema de datos (`^https?://\S+$`). Cualquier otro esquema (`javascript:`, `data:`, `file:`, `ftp:`,
// `vbscript:`, `blob:`…), una ruta relativa, una URL sin servidor o un valor que no es un texto se rechazan. El `href` que se devuelve es el que el navegador
// abriría de verdad (`URL.href`), no el texto original.
// Tampoco es válida una URL con usuario o contraseña en la autoridad (`https://usuario:clave@ejemplo.com`, `https://senamhi.gob.pe@otro-sitio.com`): el texto antes
// de la arroba puede hacer pasar por oficial un servidor que no lo es. No se limita a qué dominios se enlaza: solo se rechazan las credenciales.
//
// Referencia válida. Es un texto con al menos un carácter que no sea un espacio y de 200 caracteres o menos, contados como caracteres Unicode (un emoji cuenta uno), igual
// que el límite del esquema. Nunca se trunca: una referencia de 201 caracteres no es válida y da `NO_DISPONIBLE`. El texto se devuelve tal como llegó.
//
// Solo se leen las propiedades PROPIAS del aviso: el cliente no valida el contenido con el esquema y no debe confiar en propiedades heredadas. No se valida ni se
// modifica nada más. Funciones puras: no leen el reloj, la red ni el DOM, no guardan estado y no modifican lo que reciben. El resultado es nuevo y está congelado.
import { MAX_REFERENCIA } from '@teletexto/modelo';
import { NO_DISPONIBLE } from './format/dates.ts';

/** Un enlace al documento original: se abre en una pestaña nueva y sin dar acceso a la página de origen. */
export interface EnlaceAlOriginal {
  readonly tipo: 'enlace';
  /** URL absoluta `http:` o `https:`, tal como la normaliza el navegador. */
  readonly href: string;
  readonly target: '_blank';
  readonly rel: 'noopener noreferrer';
}
/** El aviso no tiene URL válida, pero sí una referencia textual de 200 caracteres o menos. */
export interface ReferenciaDelOriginal {
  readonly tipo: 'referencia';
  readonly texto: string;
}
/** El aviso no tiene ni una URL válida ni una referencia válida. */
export interface OriginalNoDisponible {
  readonly tipo: 'no_disponible';
  readonly texto: typeof NO_DISPONIBLE;
}
export type EnlaceOriginal = EnlaceAlOriginal | ReferenciaDelOriginal | OriginalNoDisponible;

/** Valor de una propiedad propia de un objeto, o `undefined` si no es un objeto o no la tiene. */
function propia(objeto: unknown, clave: string): unknown {
  if (typeof objeto !== 'object' || objeto === null || !Object.hasOwn(objeto, clave)) return undefined;
  return (objeto as Record<string, unknown>)[clave];
}

const ESQUEMA_HTTP = /^https?:\/\/\S+$/i;
const CARACTERES_DE_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** La URL normalizada si el valor es una URL `http:` o `https:` válida, y `undefined` en cualquier otro caso. */
function urlValida(valor: unknown): string | undefined {
  if (typeof valor !== 'string' || !ESQUEMA_HTTP.test(valor) || CARACTERES_DE_CONTROL.test(valor)) return undefined;
  let url: URL;
  try {
    url = new URL(valor);
  } catch {
    return undefined;
  }
  // Sin credenciales: `https://senamhi.gob.pe@otro-sitio.com` parece un enlace a senamhi.gob.pe, pero abre otro-sitio.com. Se mira lo que el analizador de URL entiende
  // (`username` y `password`), no el texto: así también se rechazan las formas con %40, `usuario:@` o `:clave@`. Un `@` en la ruta, la consulta o el fragmento no es una
  // credencial y sigue siendo válido.
  if (url.username !== '' || url.password !== '') return undefined;
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '' ? url.href : undefined;
}

/** El texto si es una referencia válida: no vacío (ni solo espacios) y de `MAX_REFERENCIA` caracteres Unicode o menos. */
function referenciaValida(valor: unknown): string | undefined {
  if (typeof valor !== 'string' || valor.trim() === '') return undefined;
  return Array.from(valor).length <= MAX_REFERENCIA ? valor : undefined;
}

/**
 * Qué mostrar en el lugar del enlace al documento original de un Aviso_Oficial. Acepta cualquier valor: lo que no sea un objeto con una URL o una referencia
 * válidas da `NO_DISPONIBLE`. Nunca lanza errores ni modifica el aviso recibido.
 */
export function enlaceOriginal(aviso: unknown): EnlaceOriginal {
  const href = urlValida(propia(aviso, 'urlOriginal'));
  if (href !== undefined) return Object.freeze({ tipo: 'enlace', href, target: '_blank', rel: 'noopener noreferrer' });
  const texto = referenciaValida(propia(aviso, 'referencia'));
  if (texto !== undefined) return Object.freeze({ tipo: 'referencia', texto });
  return Object.freeze({ tipo: 'no_disponible', texto: NO_DISPONIBLE });
}
