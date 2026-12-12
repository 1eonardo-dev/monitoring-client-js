import type { MonitoringClient } from '../client.js';
import type { RequestLike } from '../request.js';
import { captureWithRequest, resolveClient, type AdapterOptions } from './common.js';

/** Minimal shape of Express's request and response (without importing `express`). */
export type ExpressRequest = RequestLike & { user?: unknown };
type NextFunction = (error?: unknown) => void;

export interface ExpressOptions extends AdapterOptions<ExpressRequest> {
  client?: MonitoringClient;
}

/**
 * Opens the context of each request: everything captured while it lasts
 * (also after `await`) carries its method, URL, query, headers, body and user.
 * Goes **first**, before the routes. The request is described at capture time,
 * so it includes the body even if `express.json()` is mounted later.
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

/** Error handler: reports and lets the next one continue. Goes **after** the routes. */
export function errorHandler(options: ExpressOptions = {}) {
  return (error: unknown, req: ExpressRequest, _res: unknown, next: NextFunction): void => {
    try {
      const client = resolveClient(options);
      if (client) captureWithRequest(client, req, error, options);
    } catch {
      // reporting must never prevent Express from responding with the error
    }

    next(error);
  };
}
