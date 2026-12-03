// Resultado tipado de las operaciones de tools/ci que pueden fallar de forma esperada (tech.md, "Convenciones de código").
export type Resultado<T, E = string> = { readonly ok: true; readonly valor: T } | { readonly ok: false; readonly error: E };

export function ok<T>(valor: T): Resultado<T, never> {
  return { ok: true, valor };
}

export function fallo<E>(error: E): Resultado<never, E> {
  return { ok: false, error };
}
