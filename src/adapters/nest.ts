import type { MonitoringClient } from '../client.js';
import type { RequestLike } from '../request.js';
import { captureWithRequest, httpStatusOf, resolveClient, type AdapterOptions } from './common.js';

/** Minimal shapes of NestJS (without importing `@nestjs/common`). */
interface ArgumentsHostLike {
  getType?(): string;
  switchToHttp(): { getRequest<T = unknown>(): T; getResponse<T = unknown>(): T };
}

interface ExceptionFilterLike {
  catch(exception: unknown, host: ArgumentsHostLike): unknown;
}

type NestRequest = RequestLike & { user?: unknown };

export interface NestFilterOptions extends AdapterOptions<NestRequest> {
  client?: MonitoringClient;
  /**
   * Filter that responds to the client (for example `new BaseExceptionFilter(httpAdapter)`).
   * Without it, the filter responds like Nest does by default (`HttpException` with its
   * status and body; any other error, 500 "Internal server error").
   */
  delegate?: ExceptionFilterLike;
}

const FILTER_CATCH_EXCEPTIONS = '__filterCatchExceptions__';

/**
 * Global exception filter: reports 5xx errors and responds like Nest.
 *
 *   app.useGlobalFilters(new MonitoringExceptionFilter({ client }));
 *   // or in a module: { provide: APP_FILTER, useClass: MonitoringExceptionFilter }
 *
 * HTTP only. For the request context (user, custom values) to be available
 * throughout the whole cycle, also mount `requestHandler()` from `/express` (or
 * the plugin from `/fastify`) depending on your app's HTTP adapter.
 */
export class MonitoringExceptionFilter implements ExceptionFilterLike {
  constructor(private readonly options: NestFilterOptions = {}) {
    // what `@Catch()` does (empty list = all exceptions), without depending on @nestjs/common
    const reflect = (globalThis as { Reflect?: { defineMetadata?: (key: string, value: unknown, target: object) => void } }).Reflect;
    reflect?.defineMetadata?.(FILTER_CATCH_EXCEPTIONS, [], MonitoringExceptionFilter);
  }

  catch(exception: unknown, host: ArgumentsHostLike): unknown {
    const isHttp = (host.getType?.() ?? 'http') === 'http';

    try {
      const client = resolveClient(this.options);

      if (client && isHttp) {
        captureWithRequest(client, host.switchToHttp().getRequest<NestRequest>(), exception, this.options);
      } else if (client) {
        client.captureException(exception);
      }
    } catch {
      // reporting must never prevent responding
    }

    if (this.options.delegate) return this.options.delegate.catch(exception, host);
    if (isHttp) reply(exception, host);

    return undefined;
  }
}

function reply(exception: unknown, host: ArgumentsHostLike): void {
  const response = host.switchToHttp().getResponse<Record<string, unknown>>();
  const status = httpStatusOf(exception) ?? 500;
  const getResponse = (exception as { getResponse?: () => unknown } | null)?.getResponse;
  const body = typeof getResponse === 'function' ? getResponse.call(exception) : { statusCode: 500, message: 'Internal server error' };

  if (typeof response.status === 'function' && typeof response.json === 'function') {
    // Express
    ((response.status as (code: number) => { json(b: unknown): void })(status)).json(body);
  } else if (typeof response.code === 'function') {
    // Fastify
    ((response.code as (code: number) => { send(b: unknown): void })(status)).send(body);
  }
}
