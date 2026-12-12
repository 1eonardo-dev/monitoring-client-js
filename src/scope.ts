import { AsyncLocalStorage } from 'async_hooks';
import type { RequestLike } from './request.js';
import type { User } from './types.js';

/**
 * Context of a unit of work (normally an HTTP request): what gets attached to
 * any error captured while it lasts, without having to pass it by hand
 * through every function. Uses `AsyncLocalStorage`, so it survives `await`.
 */
export interface Scope {
  /** The request in progress; described at capture time, to include what middlewares add later (body, user...). */
  source?: RequestLike;
  user?: User;
  tags: Record<string, string | number | boolean>;
  extra: Record<string, unknown>;
}

const storage = new AsyncLocalStorage<Scope>();

export function newScope(initial: Partial<Scope> = {}): Scope {
  return { tags: {}, extra: {}, ...initial };
}

/** Runs `fn` with its own scope: whatever is set in it does not escape the request. */
export function runWithScope<T>(scope: Scope, fn: () => T): T {
  return storage.run(scope, fn);
}

export function currentScope(): Scope | undefined {
  return storage.getStore();
}
