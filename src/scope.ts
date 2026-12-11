import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestLike } from './request.js';
import type { User } from './types.js';

/**
 * Contexto de una unidad de trabajo (normalmente una petición HTTP): lo que se
 * adjunta a cualquier error capturado mientras dura, sin tener que pasarlo a
 * mano por cada función. Usa `AsyncLocalStorage`, así que sobrevive a `await`.
 */
export interface Scope {
  /** La petición en curso; se describe al capturar, para incluir lo que los middlewares agreguen después (body, usuario...). */
  source?: RequestLike;
  user?: User;
  tags: Record<string, string | number | boolean>;
  extra: Record<string, unknown>;
}

const storage = new AsyncLocalStorage<Scope>();

export function newScope(initial: Partial<Scope> = {}): Scope {
  return { tags: {}, extra: {}, ...initial };
}

/** Ejecuta `fn` con un scope propio: lo que se ponga en él no escapa de la petición. */
export function runWithScope<T>(scope: Scope, fn: () => T): T {
  return storage.run(scope, fn);
}

export function currentScope(): Scope | undefined {
  return storage.getStore();
}
