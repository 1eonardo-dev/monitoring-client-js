import { MonitoringClient } from './client.js';
import type { RequestLike } from './request.js';
import type { CaptureOptions, Level, MonitoringOptions, User } from './types.js';

/**
 * Global client: `init()` creates it once at startup and the other functions
 * use it, so it doesn't have to be passed around the code. If `init()` was not
 * called, they are all no-ops (they never throw).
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

/** Opens a request context with the global client (without a client, it just runs `fn`). */
export function runWithRequest<T>(request: RequestLike, fn: () => T): T {
  return globalClient ? globalClient.runWithRequest(request, fn) : fn();
}

export async function flush(timeoutMs?: number): Promise<void> {
  await globalClient?.flush(timeoutMs);
}

export async function close(timeoutMs?: number): Promise<void> {
  await globalClient?.close(timeoutMs);
}
