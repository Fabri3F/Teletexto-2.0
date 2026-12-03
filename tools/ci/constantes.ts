// Constantes de las comprobaciones de seguridad de CI (tarea 14.5, Requisitos 15.4 y 15.5).
//
// Todo lo que "se permite" está aquí, de forma explícita y con su justificación. Agregar una entrada es una decisión del equipo:
// cada una debe revisarse como un cambio de seguridad.

// ---------------------------------------------------------------------------------------------------------------------------
// Gitleaks
// ---------------------------------------------------------------------------------------------------------------------------

/** Versión exacta de Gitleaks. Otra versión (más nueva o más vieja) hace fallar la comprobación. */
export const VERSION_GITLEAKS = '8.30.1';
/**
 * SHA-256 de los archivos de la versión fijada, copiados de `gitleaks_8.30.1_checksums.txt` de la publicación oficial.
 * El workflow descarga el archivo de Linux y verifica este valor antes de ejecutarlo. Una prueba exige que el workflow use
 * la misma versión y el mismo hash que este archivo.
 */
export const SHA256_GITLEAKS = {
  'linux_x64.tar.gz': '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb',
  'windows_x64.zip': 'd29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e',
} as const;
export const URL_BASE_GITLEAKS = `https://github.com/gitleaks/gitleaks/releases/download/v${VERSION_GITLEAKS}`;
/** Configuración de Gitleaks, en la raíz del repositorio. Se pasa siempre con `--config`. */
export const ARCHIVO_CONFIG_GITLEAKS = '.gitleaks.toml';
/** Variable de entorno que indica la ruta del binario. Si no existe, se busca `gitleaks` en el PATH. */
export const VARIABLE_BINARIO_GITLEAKS = 'GITLEAKS_BIN';
/**
 * Código de salida que se pide a Gitleaks cuando encuentra secretos. No puede ser 1 (error de la herramienta) ni 2 (el código
 * con el que termina un panic de Go, como una expresión regular inválida en la configuración): así un fallo de la herramienta
 * nunca se confunde con un hallazgo.
 */
export const CODIGO_SALIDA_SECRETOS = 42;
/** Archivos de exclusión que el verificador no acepta en la raíz: ocultarían hallazgos sin pasar por una revisión. */
export const ARCHIVOS_DE_EXCLUSION_PROHIBIDOS = ['.gitleaksignore'] as const;

// ---------------------------------------------------------------------------------------------------------------------------
// Variables de entorno que solo existen en el servidor (Requisito 15.4)
// ---------------------------------------------------------------------------------------------------------------------------

/**
 * Variables del Worker de administración (`workers/admin/index.ts` y `github.ts`). Ninguna debe aparecer en el cliente,
 * ni su nombre ni su valor.
 */
export const VARIABLES_ADMINISTRATIVAS = [
  'ADMIN_JWT_PUBLIC_KEY',
  'ADMIN_JWT_ISSUER',
  'ADMIN_JWT_AUDIENCE',
  'ADMIN_GITHUB_TOKEN',
  'ADMIN_GITHUB_OWNER',
  'ADMIN_GITHUB_REPO',
  'ADMIN_GITHUB_WORKFLOW',
  'ADMIN_GITHUB_REF',
] as const;
/**
 * PENDIENTE (tarea 10.4): variable de entorno con la clave del Resumidor_IA. Su nombre todavía no está definido y no se inventa
 * aquí. Cuando la tarea 10.4 lo defina, se agrega a esta lista (una sola línea). Con eso el verificador del bundle busca su
 * nombre y su valor en el cliente, y el build de CI le asigna un valor canario. Mientras esté vacía, la comprobación de la clave
 * de IA se apoya en Gitleaks (formatos de claves conocidos), en el análisis de destinos y en la procedencia de los módulos.
 */
export const VARIABLES_IA: readonly string[] = [];
export const VARIABLES_SOLO_SERVIDOR: readonly string[] = [...VARIABLES_ADMINISTRATIVAS, ...VARIABLES_IA];
/** Un valor de entorno más corto que esto no se busca en el bundle: produciría coincidencias accidentales. */
export const LONGITUD_MINIMA_VALOR_ENTORNO = 12;

// ---------------------------------------------------------------------------------------------------------------------------
// Valores canario
// ---------------------------------------------------------------------------------------------------------------------------

/** Prefijo de todo valor canario. Es inconfundible y no corresponde a ninguna credencial real. */
export const PREFIJO_CANARIO = 'CANARIO-DE-PRUEBA-';
const SUFIJO_CANARIO = '-NO-ES-UN-SECRETO';
/** Valor ficticio que CI asigna a una variable del servidor durante el build. Si aparece en el bundle, hay una fuga. */
export const valorCanario = (variable: string): string => `${PREFIJO_CANARIO}${variable}${SUFIJO_CANARIO}`;
/** Entorno del build de CI: el del proceso más un canario por cada variable del servidor. Nunca valores reales. */
export function entornoConCanarios(base: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const entorno: Record<string, string> = {};
  for (const [nombre, valor] of Object.entries(base)) if (valor !== undefined) entorno[nombre] = valor;
  for (const variable of VARIABLES_SOLO_SERVIDOR) entorno[variable] = valorCanario(variable);
  return entorno;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Destinos de red del cliente (Requisito 15.5)
// ---------------------------------------------------------------------------------------------------------------------------

/**
 * Únicas URL absolutas permitidas en el código del cliente. Son identificadores de espacios de nombres XML que Preact usa para
 * crear elementos SVG, MathML y XHTML. No son solicitudes: el navegador no las descarga. Comparación exacta, sin prefijos.
 */
export const NAMESPACES_PERMITIDOS: readonly string[] = [
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/1998/Math/MathML',
];
/**
 * Hosts de proveedores de IA conocidos. Solo sirven para que el mensaje diga "solicitud al Resumidor_IA". La regla de fondo es
 * más amplia: cualquier destino externo en el código del cliente falla, sea o no de esta lista.
 */
export const HOSTS_RESUMIDOR_IA: readonly RegExp[] = [
  /(^|\.)anthropic\.com$/i,
  /(^|\.)openai\.com$/i,
  /(^|\.)googleapis\.com$/i,
  /(^|\.)generativelanguage\.googleapis\.com$/i,
  /(^|\.)mistral\.ai$/i,
  /(^|\.)cohere\.(ai|com)$/i,
  /(^|\.)groq\.com$/i,
  /(^|\.)openrouter\.ai$/i,
  /(^|\.)together\.(ai|xyz)$/i,
  /(^|\.)huggingface\.co$/i,
  /(^|\.)perplexity\.ai$/i,
];

// ---------------------------------------------------------------------------------------------------------------------------
// Llamadas de red permitidas en el cliente
// ---------------------------------------------------------------------------------------------------------------------------

export interface ExcepcionRed {
  readonly id: string;
  /** Mecanismo que exceptúa. Solo `fetch` tiene una excepción. */
  readonly mecanismo: 'fetch';
  /**
   * Estructura exacta de la función que contiene la llamada, tal como la emite Vite 8 al minificar. Los nombres de las variables
   * cambian de un build a otro, por eso se aceptan como `[\w$]+`. El resto debe coincidir carácter por carácter.
   */
  readonly funcion: RegExp;
  /** Texto que también debe estar en el archivo: la comprobación de soporte del navegador con la que arranca el polyfill. */
  readonly contexto: RegExp;
  readonly justificacion: string;
}
export const EXCEPCIONES_RED: readonly ExcepcionRed[] = [
  {
    id: 'vite-modulepreload-polyfill',
    mecanismo: 'fetch',
    funcion: /function [\w$]+\(([\w$]+)\)\{if\(\1\.ep\)return;\1\.ep=!0;let ([\w$]+)=[\w$]+\(\1\);fetch\(\1\.href,\2\)\}/g,
    contexto: /\.relList;if\([\w$]+&&[\w$]+\.supports&&[\w$]+\.supports\(`modulepreload`\)\)return;/,
    justificacion:
      'Polyfill de modulepreload que Vite agrega al bundle. Precarga con fetch los archivos que el HTML declara en <link rel="modulepreload">, ' +
      'del mismo origen. No contiene ningún destino propio ni lo escribe la aplicación.',
  },
  {
    // Tarea 7.4, bloque 6 (autorizada por el usuario). El Cliente_Web necesita UNA llamada a `fetch` para pedir `/p/NNN.json` y `/manifest.json` del mismo origen.
    // En `apps/web/main.tsx` es la única línea que toca `fetch`: `solicitar: ((url, init) => fetch(url, init)) as FetchDeRed`. Todo lo demás recibe esa función
    // inyectada (`data/redDePaginas.ts`), por eso la propiedad inyectada ya no se llama `fetch`.
    // Vite 8 la emite minificada como `solicitar:((e,t)=>fetch(e,t))`. La excepción cubre SOLO esa forma:
    //   - la propiedad se llama exactamente `solicitar` (no `xsolicitar`) y es una flecha de exactamente dos parámetros, distintos entre sí;
    //   - `fetch` recibe exactamente esos dos parámetros, en ese orden y sin más argumentos (las referencias `\1` y `\2` obligan a que sean los mismos);
    //   - la llamada está dentro de la flecha: no hay ningún destino escrito ahí.
    // No cubre otro `fetch`, `self.fetch`, `globalThis.fetch`, `fetch` con corchetes, una flecha con otro cuerpo, ni un destino literal. Cualquier otro uso del
    // identificador `fetch` en el mismo archivo se sigue rechazando con la regla `red_fetch`. Los destinos externos escritos en el bundle los sigue rechazando la regla
    // `destino_externo`, con o sin esta excepción.
    id: 'fetch-del-cliente-mismo-origen',
    mecanismo: 'fetch',
    funcion: /(?<![\w$])solicitar:\(\(([\w$]+),(?!\1\))([\w$]+)\)=>fetch\(\1,\2\)\)/g,
    // El archivo debe contener además el único sitio que llama a `solicitar`: pide una ruta recibida como parámetro, con una señal propia y el encabezado de JSON.
    // Si ese consumidor no está, la flecha no es la de la aplicación y no se exceptúa.
    contexto: /await [\w$]+\.solicitar\([\w$]+,\{signal:[\w$]+\.signal,headers:\{Accept:`application\/json`\}\}\)/,
    justificacion:
      'Llamada de red del Cliente_Web a su propio origen: `/p/NNN.json` y `/manifest.json`. Es la única línea de la aplicación que usa fetch; el resto recibe la función ' +
      'inyectada con el nombre `solicitar`. Solo se admite su forma exacta minificada: `solicitar:((e,t)=>fetch(e,t))`.',
  },
];

// ---------------------------------------------------------------------------------------------------------------------------
// Procedencia de los módulos del bundle
// ---------------------------------------------------------------------------------------------------------------------------

export interface FuentePermitida {
  readonly prefijo: string;
  readonly excluir: readonly RegExp[];
  readonly justificacion: string;
}
/** Rutas relativas a la raíz del repositorio, con `/`. Lo que no esté aquí no puede estar en el bundle del cliente. */
export const FUENTES_PERMITIDAS: readonly FuentePermitida[] = [
  {
    prefijo: 'apps/web/',
    excluir: [/\/node_modules\/(?!preact\/)/, /\.(?:test|e2e)\.[cm]?[jt]sx?$/],
    justificacion: 'Código de la aplicación web (Cliente_Web).',
  },
  {
    prefijo: 'packages/modelo/',
    excluir: [/\/node_modules\//, /\.test\.[cm]?[jt]sx?$/, /^packages\/modelo\/esquemas\//],
    justificacion: 'Tipos y constantes del modelo único. El cliente nunca importa los esquemas (structure.md).',
  },
  {
    prefijo: 'node_modules/preact/',
    excluir: [],
    justificacion: 'Preact, la única biblioteca de ejecución aprobada en tech.md.',
  },
];
/** Módulos virtuales de Vite que pueden aparecer como fuente de un mapa. No son archivos del repositorio. */
export const FUENTES_VIRTUALES_VITE: readonly string[] = ['vite/modulepreload-polyfill.js', 'vite/preload-helper.js'];
/** Rutas que, si aparecen, se explican con un motivo más claro que "módulo no aprobado". */
export const RUTAS_DE_SERVIDOR: readonly RegExp[] = [/^workers\//, /^tools\//];
export const PAQUETES_DE_IA: readonly RegExp[] = [
  /(^|\/)node_modules\/@anthropic-ai\//,
  /(^|\/)node_modules\/openai\//,
  /(^|\/)node_modules\/@google\/(generative-ai|genai)\//,
  /(^|\/)node_modules\/@google-cloud\//,
  /(^|\/)node_modules\/@mistralai\//,
  /(^|\/)node_modules\/cohere-ai\//,
  /(^|\/)node_modules\/groq-sdk\//,
  /(^|\/)node_modules\/@aws-sdk\/client-bedrock/,
];

// ---------------------------------------------------------------------------------------------------------------------------
// Archivos que se analizan como código
// ---------------------------------------------------------------------------------------------------------------------------

/** Extensiones de JavaScript (incluye el service worker, que es un `.js`). */
export const EXTENSIONES_JS: readonly string[] = ['.js', '.mjs', '.cjs'];
/**
 * Archivos de código del cliente: se analizan sus destinos de red. Los JSON de datos (`p/NNN.json`, `d/alertas.json`, geometría)
 * quedan fuera porque son datos y llevan enlaces legítimos (por ejemplo `urlOriginal`). Sí se revisan en busca de secretos.
 * El manifiesto de la PWA debe llamarse `*.webmanifest` para entrar aquí. Su nombre se define en la tarea 8.2.
 */
export const EXTENSIONES_DE_CODIGO: readonly string[] = [...EXTENSIONES_JS, '.html', '.htm', '.css', '.webmanifest', '.svg'];
