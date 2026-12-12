import { MonitoringClient } from './client.js';
import type { RequestLike } from './request.js';
import type { CaptureOptions, Level, MonitoringOptions, User } from './types.js';

/**
 * Cliente global: `init()` lo crea una vez al arrancar y el resto de las
 * funciones lo usan, así no hay que pasarlo por todo el código. Si no se llamó
 * a `init()`, todas son no-ops (nunca lanzan).
 */
let globalClient: MonitoringClient | undefined;

export function init(options: MonitoringOptions): MonitoringClient {
  globalClient = new MonitoringClient(options);
  return globalClient;
}

export function getClient(): MonitoringClient | undefined {
  return globalClient;
}

export function captureException(error: unknown, options?: CaptureOptions): void {
  globalClient?.captureException(error, options);
}

export function captureMessage(message: string, level?: Level, options?: CaptureOptions): void {
  globalClient?.captureMessage(message, level, options);
}

export function setUser(user: User | null): void {
  globalClient?.setUser(user);
}

export function setTag(key: string, value: string | number | boolean): void {
  globalClient?.setTag(key, value);
}

export function setContext(name: string, value: unknown): void {
  globalClient?.setContext(name, value);
}

/** Abre el contexto de una petición con el cliente global (sin cliente, solo ejecuta `fn`). */
export function runWithRequest<T>(request: RequestLike, fn: () => T): T {
  return globalClient ? globalClient.runWithRequest(request, fn) : fn();
}

export async function flush(timeoutMs?: number): Promise<void> {
  await globalClient?.flush(timeoutMs);
}

export async function close(timeoutMs?: number): Promise<void> {
  await globalClient?.close(timeoutMs);
}
