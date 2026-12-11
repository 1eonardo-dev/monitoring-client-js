import type { MonitoringClient } from '../client.js';
import { getClient } from '../global.js';
import type { RequestLike } from '../request.js';
import type { CaptureOptions, User } from '../types.js';

/**
 * Opciones comunes de todos los adaptadores. Los adaptadores no importan el
 * framework (usan tipos estructurales propios), así que no añaden dependencias
 * ni afectan al núcleo: solo se cargan si se importan.
 */
export interface AdapterOptions<Req = unknown> {
  /** Cliente a usar; por defecto el global de `init()`. */
  client?: MonitoringClient;
  /** Usuario de la petición (por ejemplo, `req.user` de passport), si lo hay. */
  user?: (request: Req) => User | null | undefined;
  /** Decide si un error se reporta. Por defecto no se reportan los errores HTTP < 500 (400, 404...). */
  shouldCapture?: (error: unknown) => boolean;
}

export function resolveClient(options: { client?: MonitoringClient }): MonitoringClient | undefined {
  return options.client ?? getClient();
}

/** Código HTTP de un error si lo trae (`status`, `statusCode` o `getStatus()` de NestJS). */
export function httpStatusOf(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;

  const e = error as { status?: unknown; statusCode?: unknown; getStatus?: () => unknown };
  const status = typeof e.getStatus === 'function' ? e.getStatus() : (e.statusCode ?? e.status);

  return typeof status === 'number' ? status : undefined;
}

/** Por defecto solo los errores del servidor (5xx) o los que no son HTTP. */
export function defaultShouldCapture(error: unknown): boolean {
  const status = httpStatusOf(error);
  return status === undefined || status >= 500;
}

/**
 * Captura `error` con los datos de `request`: dentro del contexto de la
 * petición si ya hay uno (conserva el usuario y los valores propios que se
 * hayan puesto), o abriéndolo en el momento.
 */
export function captureWithRequest<Req extends RequestLike>(
  client: MonitoringClient,
  request: Req | RequestLike,
  error: unknown,
  options: AdapterOptions<Req> & { capture?: CaptureOptions } = {},
): void {
  const shouldCapture = options.shouldCapture ?? defaultShouldCapture;
  if (!shouldCapture(error)) return;

  const run = () => {
    const user = options.user?.(request as Req);
    client.captureException(error, { ...(user ? { user } : {}), ...options.capture });
  };

  if (client.inRequest) run();
  else client.runWithRequest(request, run);
}
