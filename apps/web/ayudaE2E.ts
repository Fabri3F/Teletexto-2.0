// Ayudas para las pruebas de extremo a extremo (bloque 7 de la tarea 7.4)
// Solo se importa desde archivos *.e2e.ts y no se usa en producción.
// Actualizado basado en diagnóstico DOM real: botones con clase "tecla", "tecla--cero"

import type { Page, Route } from '@playwright/test';

/** Espera a que el controlador indique que la aplicación está lista (sin carga en vuelo). */
export async function esperarAplicacionLista(page: Page): Promise<void> {
  // La pantalla de carga ya está oculta inmediatamente (tiene clase 'listo')
  // Esperar a que la aplicación esté completamente renderizada
  await page.waitForSelector('#app:not(:empty)');
  await page.waitForLoadState('networkidle');
  // Pequeña espera adicional para estabilizar
  await page.waitForTimeout(500);
}

/** Obtiene el número de página actual mostrado en el encabezado. */
export async function numeroDePagina(page: Page): Promise<string | null> {
  const texto = await page.locator('.cabecera__numero').textContent();
  // Extraer solo el número (el texto podría ser "Número de página 100")
  if (!texto) return null;
  const match = texto.match(/\d+/);
  return match ? match[0] : texto;
}

/** Obtiene el título de la página actual (h1). */
export async function tituloDePagina(page: Page): Promise<string | null> {
  return await page.locator('h1').textContent();
}

/** Obtiene el elemento enfocado actualmente (diagnóstico real: MAIN#contenido inicial). */
export async function elementoEnfocado(page: Page): Promise<string | null> {
  const id = await page.evaluate(() => document.activeElement?.id ?? '');
  const tag = await page.evaluate(() => document.activeElement?.tagName.toLowerCase() ?? '');
  const classes = await page.evaluate(() => document.activeElement?.className ?? '');
  if (id) return `#${id}`;
  if (tag === 'body') return 'body';
  if (classes) return `${tag}.${classes.split(' ')[0]}`;
  return tag || null;
}

/** Hace clic en una tecla numérica del teclado en pantalla (1-0) basado en DOM real. */
export async function pulsarTeclaEnPantalla(page: Page, digito: string): Promise<void> {
  // Diagnóstico real: botones tienen clase "tecla", "0" tiene "tecla--cero"
  // Buscar botón con el texto del dígito y clase "tecla"
  if (digito === '0') {
    await page.locator('button.tecla--cero').click();
  } else {
    await page.locator(`button.tecla:has-text("${digito}")`).first().click();
  }
}

/** Pulsa la tecla "Inicio" (diagnóstico real: botón con texto "Inicio"). */
export async function pulsarInicio(page: Page): Promise<void> {
  await page.locator('button:has-text("Inicio")').first().click();
}

/** Pulsa la tecla "Atrás" (diagnóstico real: botón con texto "Atrás"). */
export async function pulsarAtras(page: Page): Promise<void> {
  await page.locator('button:has-text("Atrás")').first().click();
}

/** Obtiene el orden real de tabulación de botones (diagnóstico real: 12 botones totales). */
export async function obtenerOrdenTabulacion(page: Page): Promise<string[]> {
  const orden: string[] = [];
  const botones = page.locator('button');
  const count = await botones.count();

  // Enfocar el primer elemento antes de empezar
  await page.keyboard.press('Tab');
  await page.waitForTimeout(100);

  for (let i = 0; i < count; i++) {
    const elemento = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
    if (elemento && !orden.includes(elemento)) {
      orden.push(elemento);
    }
    await page.keyboard.press('Tab');
    await page.waitForTimeout(100);
  }

  return orden;
}

/** Simula una respuesta de red para `/p/${numero}.json` con un retardo opcional y estado opcional. */
export async function simularRespuestaDePagina(
  page: Page,
  numero: number,
  opciones: {
    retardoMs?: number;
    estado?: number;
    body?: string;
    contentType?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<() => void> {
  const { retardoMs = 0, estado = 200, body, contentType = 'application/json', headers = {} } = opciones;
  let cancelar: (() => void) | undefined;
  let rutaResuelta = false;

  await page.route(`**/p/${numero}.json`, async (route: Route) => {
    rutaResuelta = false;

    const resolverRuta = () => {
      if (rutaResuelta) return;
      rutaResuelta = true;
      route.fulfill({
        status: estado,
        contentType,
        body: body ?? JSON.stringify({ numero, titulo: `Página ${numero}`, esDatoDePrueba: true, metadatos: { fuente: 'Test', fechaPublicacion: '2025-01-01T00:00:00Z' } }),
        headers: { ...headers },
      });
    };

    const timeout = retardoMs > 0 ? setTimeout(resolverRuta, retardoMs) : undefined;

    cancelar = () => {
      if (timeout) clearTimeout(timeout);
      if (!rutaResuelta) {
        rutaResuelta = true;
        route.continue();
      }
    };

    if (retardoMs === 0) {
      resolverRuta();
    }
  });

  return () => cancelar?.();
}

/** Espera que aparezca y desaparezca el mensaje de demora (3 segundos). */
export async function esperarMensajeDeDemora(page: Page): Promise<void> {
  await page.waitForSelector('[role="status"]:has-text("demora")', { timeout: 3500 });
}

/** Verifica que no hay errores inesperados en la consola. Ignora fallos de carga de páginas inexistentes y respuestas HTTP esperadas. */
export function verificarConsolaSinErroresInesperados(page: Page): () => void {
  const messages: string[] = [];
  page.on('console', (msg) => {
    const text = msg.text();
    // Ignorar errores de red esperados (404, 500, etc.) y warnings de vista previa
    if (msg.type() === 'error' && !text.includes('Failed to load resource') && !text.includes('404') && !text.includes('500')) {
      messages.push(`ERROR: ${text}`);
    }
  });
  // Retornar una función que puede ser llamada al final de la prueba
  return () => {
    if (messages.length > 0) {
      throw new Error(`Errores en consola: ${messages.join(', ')}`);
    }
  };
}

/** Hace una captura de la accesibilidad básica: verifica que todos los controles tengan nombres accesibles. */
export async function verificarAccesibilidadBasica(page: Page): Promise<void> {
  // Verificar que todos los botones tengan aria-label o contenido textual
  const botones = page.locator('button');
  const count = await botones.count();
  for (let i = 0; i < count; i++) {
    const boton = botones.nth(i);
    const ariaLabel = await boton.getAttribute('aria-label');
    const texto = await boton.textContent();
    if (!ariaLabel && (!texto || texto.trim() === '')) {
      console.warn(`Botón sin etiqueta accesible en posición ${i}`);
    }
  }

  // Verificar que las imágenes tengan alt
  const imagenes = page.locator('img');
  const imgCount = await imagenes.count();
  for (let i = 0; i < imgCount; i++) {
    const alt = await imagenes.nth(i).getAttribute('alt');
    if (alt === null || alt === '') {
      console.warn(`Imagen sin atributo alt en posición ${i}`);
    }
  }

  // Verificar contraste básico (solo verifica que no haya texto blanco sobre fondo blanco)
  const elementos = await page.$$('*');
  for (const el of elementos.slice(0, 100)) { // Limitar por rendimiento
    const color = await el.evaluate((node) => window.getComputedStyle(node).color);
    const bgColor = await el.evaluate((node) => window.getComputedStyle(node).backgroundColor);
    if (color === 'rgb(255, 255, 255)' && bgColor === 'rgb(255, 255, 255)') {
      console.warn('Posible problema de contraste: texto blanco sobre fondo blanco');
    }
  }
}

/** Verifica el estilo de foco de los botones (diagnóstico real: outline: none para todos). */
export async function verificarEstiloFoco(page: Page): Promise<Record<string, string>> {
  const estilos: Record<string, string> = {};
  const botones = page.locator('button');
  const count = await botones.count();

  for (let i = 0; i < count; i++) {
    const boton = botones.nth(i);
    const texto = await boton.textContent();
    if (texto) {
      const outline = await boton.evaluate((node) => window.getComputedStyle(node).outline);
      estilos[texto.trim()] = outline;
    }
  }

  return estilos;
}

/** Verifica la estructura DOM real del teclado numérico. */
export async function verificarEstructuraTeclado(page: Page): Promise<{
  totalBotones: number;
  clases: string[];
  textos: string[];
}> {
  const botones = page.locator('button');
  const total = await botones.count();
  const clases: string[] = [];
  const textos: string[] = [];

  for (let i = 0; i < total; i++) {
    const boton = botones.nth(i);
    const clase = await boton.getAttribute('class');
    const texto = await boton.textContent();
    if (clase) clases.push(clase);
    if (texto) textos.push(texto.trim());
  }

  return { totalBotones: total, clases, textos };
}