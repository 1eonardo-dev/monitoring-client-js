import type { MonitoringClient } from '../client.js';
import type { RequestLike } from '../request.js';
import { captureWithRequest, httpStatusOf, resolveClient, type AdapterOptions } from './common.js';

/** Formas mínimas de NestJS (sin importar `@nestjs/common`). */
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
   * Filtro que responde al cliente (por ejemplo `new BaseExceptionFilter(httpAdapter)`).
   * Sin él, el filtro responde igual que Nest por defecto (`HttpException` con su
   * código y cuerpo; cualquier otro error, 500 «Internal server error»).
   */
  delegate?: ExceptionFilterLike;
}

const FILTER_CATCH_EXCEPTIONS = '__filterCatchExceptions__';

/**
 * Filtro global de excepciones: reporta los errores 5xx y responde como Nest.
 *
 *   app.useGlobalFilters(new MonitoringExceptionFilter({ client }));
 *   // o en un módulo: { provide: APP_FILTER, useClass: MonitoringExceptionFilter }
 *
 * Solo HTTP. Para que el contexto de la petición (usuario, valores propios) esté
 * disponible en todo el ciclo, monta además `requestHandler()` de `/express` (o
 * el plugin de `/fastify`) según el adaptador HTTP de tu app.
 */
export class MonitoringExceptionFilter implements ExceptionFilterLike {
  constructor(private readonly options: NestFilterOptions = {}) {
    // lo que hace `@Catch()` (lista vacía = todas las excepciones), sin depender de @nestjs/common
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
      // reportar nunca debe impedir responder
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
