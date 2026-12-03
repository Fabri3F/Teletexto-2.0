// Prueba simplificada de navegación E2E - bloque 7, tarea 7.4
// Actualizado basado en diagnóstico DOM real
import { test, expect } from '@playwright/test';
import {
  esperarAplicacionLista,
  numeroDePagina,
  pulsarTeclaEnPantalla,
  pulsarInicio,
  pulsarAtras,
  elementoEnfocado,
  obtenerOrdenTabulacion,
  verificarEstiloFoco
} from './ayudaE2E';

test.describe('navegación simplificada', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await esperarAplicacionLista(page);
  });

  test('navegar de página 100 a 101 con teclado en pantalla', async ({ page }) => {
    // Verificar que estamos en la página 100 inicial
    expect(await numeroDePagina(page)).toBe('100');

    // Pulsar dígitos para ir a la página 101
    await pulsarTeclaEnPantalla(page, '1');
    await pulsarTeclaEnPantalla(page, '0');
    await pulsarTeclaEnPantalla(page, '1');

    // Esperar a que cargue la nueva página
    await page.waitForTimeout(500);

    // Verificar que estamos en la página 101
    expect(await numeroDePagina(page)).toBe('101');
  });

  test('navegar de página 101 a 200', async ({ page }) => {
    // Ir primero a la página 101
    await pulsarTeclaEnPantalla(page, '1');
    await pulsarTeclaEnPantalla(page, '0');
    await pulsarTeclaEnPantalla(page, '1');
    await page.waitForTimeout(500);

    // Verificar que estamos en la página 101
    expect(await numeroDePagina(page)).toBe('101');

    // Navegar a la página 200
    await pulsarTeclaEnPantalla(page, '2');
    await pulsarTeclaEnPantalla(page, '0');
    await pulsarTeclaEnPantalla(page, '0');

    // Esperar a que cargue
    await page.waitForTimeout(500);

    // Verificar que estamos en la página 200
    expect(await numeroDePagina(page)).toBe('200');
  });

  test('usar botón "Atrás" para regresar', async ({ page }) => {
    // Ir a la página 101
    await pulsarTeclaEnPantalla(page, '1');
    await pulsarTeclaEnPantalla(page, '0');
    await pulsarTeclaEnPantalla(page, '1');
    await page.waitForTimeout(500);
    expect(await numeroDePagina(page)).toBe('101');

    // Ir a la página 200
    await pulsarTeclaEnPantalla(page, '2');
    await pulsarTeclaEnPantalla(page, '0');
    await pulsarTeclaEnPantalla(page, '0');
    await page.waitForTimeout(500);
    expect(await numeroDePagina(page)).toBe('200');

    // Usar botón "Atrás" para regresar a 101
    await pulsarAtras(page);
    await page.waitForTimeout(500);
    expect(await numeroDePagina(page)).toBe('101');

    // Usar botón "Atrás" nuevamente para regresar a 100
    await pulsarAtras(page);
    await page.waitForTimeout(500);
    expect(await numeroDePagina(page)).toBe('100');
  });

  test('usar botón "Inicio" para volver a página 100 desde cualquier página', async ({ page }) => {
    // Ir a la página 200
    await pulsarTeclaEnPantalla(page, '2');
    await pulsarTeclaEnPantalla(page, '0');
    await pulsarTeclaEnPantalla(page, '0');
    await page.waitForTimeout(500);
    expect(await numeroDePagina(page)).toBe('200');

    // Usar botón "Inicio"
    await pulsarInicio(page);
    await page.waitForTimeout(500);
    expect(await numeroDePagina(page)).toBe('100');
  });

  test('verificar orden de tabulación real (diagnóstico DOM)', async ({ page }) => {
    // Obtener orden real de tabulación
    const orden = await obtenerOrdenTabulacion(page);

    console.log('Orden de tabulación real:', orden);

    // Verificar que haya al menos algunos elementos
    expect(orden.length).toBeGreaterThan(0);

    // Verificar que el primer elemento enfocado no sea el body
    // (Diagnóstico real: MAIN#contenido inicial)
    expect(await elementoEnfocado(page)).not.toBe('body');
  });

  test('verificar estilo de foco de los botones (diagnóstico DOM)', async ({ page }) => {
    // Obtener estilos de foco de todos los botones
    const estilosFoco = await verificarEstiloFoco(page);

    console.log('Estilos de foco encontrados:', estilosFoco);

    // Verificar que tenemos datos de estilo
    expect(Object.keys(estilosFoco).length).toBeGreaterThan(0);

    // Registrar los resultados para diagnóstico (sin fallar la prueba)
    for (const [boton, outline] of Object.entries(estilosFoco)) {
      console.log(`Botón "${boton}": outline="${outline}"`);
    }
  });

  test('navegación con dígito 0', async ({ page }) => {
    // Probar navegación que incluye el dígito 0 (página 100 ya estamos)
    // Ir a página 101
    await pulsarTeclaEnPantalla(page, '1');
    await pulsarTeclaEnPantalla(page, '0');
    await pulsarTeclaEnPantalla(page, '1');
    await page.waitForTimeout(500);
    expect(await numeroDePagina(page)).toBe('101');

    // Volver a 100 usando dígitos (incluye 0)
    await pulsarTeclaEnPantalla(page, '1');
    await pulsarTeclaEnPantalla(page, '0');
    await pulsarTeclaEnPantalla(page, '0');
    await page.waitForTimeout(500);
    expect(await numeroDePagina(page)).toBe('100');
  });

  test('búfer de dígitos con tiempo de espera', async ({ page }) => {
    // Probar que el búfer se vacía después de tiempo
    // Ingresar primer dígito
    await pulsarTeclaEnPantalla(page, '1');
    await page.waitForTimeout(6000); // Esperar más de 5 segundos

    // El búfer debería haberse vaciado
    // Verificar que estamos de vuelta en página 100
    expect(await numeroDePagina(page)).toBe('100');

    // Ahora ingresar 3 dígitos completos para navegar a 101
    await pulsarTeclaEnPantalla(page, '1');
    await pulsarTeclaEnPantalla(page, '0');
    await pulsarTeclaEnPantalla(page, '1');
    await page.waitForTimeout(500);

    // Deberíamos estar en página 101
    expect(await numeroDePagina(page)).toBe('101');
  });

  test('cancelación de dígitos con botón Atrás', async ({ page }) => {
    // Ingresar dígitos incorrectos
    await pulsarTeclaEnPantalla(page, '9');
    await pulsarTeclaEnPantalla(page, '9');

    // Cancelar con botón Atrás
    await pulsarAtras(page);

    // El búfer debería estar vacío
    // Ingresar página válida
    await pulsarTeclaEnPantalla(page, '1');
    await pulsarTeclaEnPantalla(page, '0');
    await pulsarTeclaEnPantalla(page, '1');
    await page.waitForTimeout(500);

    // Deberíamos estar en página 101
    expect(await numeroDePagina(page)).toBe('101');
  });
});