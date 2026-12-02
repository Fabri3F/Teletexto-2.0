import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  conTiempoLimite,
  ErrorTiempoLimite,
  ErrorValorSinMapeo,
  IDS_CONECTOR,
  TIEMPO_LIMITE_CONECTOR_MS,
  validarTiempoLimite,
  type ConectorFuente,
  type RegistroCrudo,
} from './conectores.ts';

// Tarea 2.6: contrato de los conectores y tiempo límite (Requisitos 13.6 y 13.7). Todo con reloj simulado: sin esperas reales y sin red.

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('contrato de ConectorFuente', () => {
  it('las fuentes admitidas y el tiempo límite son los de design.md', () => {
    expect([...IDS_CONECTOR]).toEqual(['senamhi', 'indeci', 'midagri']);
    expect(TIEMPO_LIMITE_CONECTOR_MS).toBe(10_000);
  });

  it('un conector real futuro solo necesita un id y un método leer que devuelva registros crudos', async () => {
    const registros: RegistroCrudo[] = [{ nombre: 'alertas.json', texto: '{}' }];
    const conector: ConectorFuente = { id: 'senamhi', leer: (opts) => Promise.resolve(opts.timeoutMs > 0 ? registros : []) };
    await expect(conector.leer({ timeoutMs: TIEMPO_LIMITE_CONECTOR_MS })).resolves.toBe(registros);
  });
});

describe('conTiempoLimite', () => {
  it('devuelve el resultado de una operación que termina a tiempo y no deja temporizadores activos', async () => {
    const resultado = conTiempoLimite(() => new Promise<string>((resolver) => setTimeout(() => resolver('listo'), 9_000)), 10_000);
    await vi.advanceTimersByTimeAsync(9_000);
    await expect(resultado).resolves.toBe('listo');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('propaga el mismo error de la operación y no deja temporizadores activos', async () => {
    const falla = new Error('la fuente respondió con un error');
    await expect(conTiempoLimite(() => Promise.reject(falla), 10_000)).rejects.toBe(falla);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rechaza con ErrorTiempoLimite exactamente al llegar al límite, no antes', async () => {
    let estado = 'pendiente';
    const resultado = conTiempoLimite(() => new Promise<never>(() => undefined), 10_000);
    resultado.then(
      () => (estado = 'resuelta'),
      (error: unknown) => (estado = error instanceof ErrorTiempoLimite ? 'tiempo' : 'otro'),
    );
    await vi.advanceTimersByTimeAsync(9_999);
    expect(estado).toBe('pendiente');
    await vi.advanceTimersByTimeAsync(1);
    expect(estado).toBe('tiempo');
    await expect(resultado).rejects.toMatchObject({ name: 'ErrorTiempoLimite', timeoutMs: 10_000 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('respeta un límite distinto del de 10 s', async () => {
    const resultado = conTiempoLimite(() => new Promise<never>(() => undefined), 250);
    const aserto = expect(resultado).rejects.toMatchObject({ timeoutMs: 250 });
    await vi.advanceTimersByTimeAsync(250);
    await aserto;
  });

  it('el resultado tardío, bueno o malo, se descarta sin provocar rechazos sin manejar', async () => {
    const sinManejar = vi.fn();
    process.on('unhandledRejection', sinManejar);
    try {
      for (const tardia of [() => new Promise<string>((resolver) => setTimeout(() => resolver('tarde'), 20_000)), () => new Promise<string>((_r, rechazar) => setTimeout(() => rechazar(new Error('tarde')), 20_000))]) {
        const resultado = conTiempoLimite(tardia, 10_000);
        const aserto = expect(resultado).rejects.toBeInstanceOf(ErrorTiempoLimite);
        await vi.advanceTimersByTimeAsync(20_000);
        await aserto;
      }
      // Da una vuelta al ciclo de eventos real para que Node avise de cualquier rechazo sin manejar.
      vi.useRealTimers();
      await new Promise((resolver) => setTimeout(resolver, 20));
      expect(sinManejar).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', sinManejar);
    }
  });

  it('una operación que lanza de forma síncrona se convierte en un rechazo y no deja temporizadores activos', async () => {
    const falla = new Error('falla inmediata');
    await expect(
      conTiempoLimite(() => {
        throw falla;
      }, 10_000),
    ).rejects.toBe(falla);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('un límite que no es un número positivo se rechaza antes de iniciar la operación', async () => {
    for (const invalido of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31]) {
      const iniciar = vi.fn(() => Promise.resolve('x'));
      await expect(conTiempoLimite(iniciar, invalido)).rejects.toBeInstanceOf(RangeError);
      expect(iniciar).not.toHaveBeenCalled();
      expect(() => validarTiempoLimite(invalido)).toThrow(RangeError);
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('acepta el límite más pequeño y el mayor que admite setTimeout', () => {
    expect(() => validarTiempoLimite(1)).not.toThrow();
    expect(() => validarTiempoLimite(2_147_483_647)).not.toThrow();
  });
});

describe('errores del contrato', () => {
  it('ErrorTiempoLimite lleva el límite y ErrorValorSinMapeo lleva el detalle del mapeo', () => {
    const tiempo = new ErrorTiempoLimite(10_000);
    expect(tiempo).toBeInstanceOf(Error);
    expect(tiempo.timeoutMs).toBe(10_000);
    expect(tiempo.message).toContain('10000');

    const detalle = { tipo: 'valor_sin_mapeo' as const, fuente: 'SENAMHI', valorOficial: 'Azul', regla: 'El valor oficial "Azul" no está en la escala de SENAMHI' };
    const sinMapeo = new ErrorValorSinMapeo(detalle);
    expect(sinMapeo).toBeInstanceOf(Error);
    expect(sinMapeo.detalle).toBe(detalle);
    expect(sinMapeo.message).toBe(detalle.regla);
  });
});
