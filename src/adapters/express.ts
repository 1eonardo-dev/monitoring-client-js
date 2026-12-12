import type { MonitoringClient } from '../client.js';
import type { RequestLike } from '../request.js';
import { captureWithRequest, resolveClient, type AdapterOptions } from './common.js';

/** Forma mínima de la petición y la respuesta de Express (sin importar `express`). */
export type ExpressRequest = RequestLike & { user?: unknown };
type NextFunction = (error?: unknown) => void;

export interface ExpressOptions extends AdapterOptions<ExpressRequest> {
  client?: MonitoringClient;
}

/**
 * Abre el contexto de cada petición: todo lo que se capture mientras dure
 * (también tras `await`) lleva su método, URL, query, headers, body y usuario.
 * Va **primero**, antes de las rutas. La petición se describe al capturar, así
 * que incluye el body aunque `express.json()` se monte después.
 */
export function requestHandler(options: ExpressOptions = {}) {
  return (req: ExpressRequest, _res: unknown, next: NextFunction): void => {
    const client = resolveClient(options);
    if (!client) return next();

    client.runWithRequest(req, () => {
      const user = options.user?.(req);
      if (user) client.setUser(user);
      next();
    });
  };
}

/** Manejador de errores: reporta y deja seguir al siguiente. Va **después** de las rutas. */
export function errorHandler(options: ExpressOptions = {}) {
  return (error: unknown, req: ExpressRequest, _res: unknown, next: NextFunction): void => {
    try {
      const client = resolveClient(options);
      if (client) captureWithRequest(client, req, error, options);
    } catch {
      // reportar nunca debe impedir que Express responda el error
    }

    next(error);
  };
}
