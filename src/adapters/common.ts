import type { MonitoringClient } from '../client.js';
import { getClient } from '../global.js';
import type { RequestLike } from '../request.js';
import type { CaptureOptions, User } from '../types.js';

/**
 * Options common to all adapters. Adapters don't import the framework (they use
 * their own structural types), so they add no dependencies and don't affect the
 * core: they are only loaded if imported.
 */
export interface AdapterOptions<Req = unknown> {
  /** Client to use; defaults to the global one from `init()`. */
  client?: MonitoringClient;
  /** User of the request (for example, passport's `req.user`), if any. */
  user?: (request: Req) => User | null | undefined;
  /** Decides whether an error is reported. By default HTTP errors < 500 (400, 404...) are not reported. */
  shouldCapture?: (error: unknown) => boolean;
}

export function resolveClient(options: { client?: MonitoringClient }): MonitoringClient | undefined {
  return options.client ?? getClient();
}

/** HTTP status of an error if it carries one (`status`, `statusCode` or NestJS's `getStatus()`). */
export function httpStatusOf(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;

  const e = error as { status?: unknown; statusCode?: unknown; getStatus?: () => unknown };
  const status = typeof e.getStatus === 'function' ? e.getStatus() : (e.statusCode ?? e.status);

  return typeof status === 'number' ? status : undefined;
}

/** By default only server errors (5xx) or non-HTTP ones. */
export function defaultShouldCapture(error: unknown): boolean {
  const status = httpStatusOf(error);
  return status === undefined || status >= 500;
}

/**
 * Captures `error` with the data of `request`: inside the request context if
 * there already is one (keeping the user and any custom values that were
 * set), or opening it on the spot.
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
