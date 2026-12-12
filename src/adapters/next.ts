import type { MonitoringClient } from '../client.js';
import { getClient } from '../global.js';
import { headersToObject, type RequestLike } from '../request.js';
import { captureWithRequest, resolveClient, type AdapterOptions } from './common.js';

/** Forma mínima de `Request` de Fetch/Next (sin importar `next`). */
interface FetchRequestLike {
  method: string;
  url: string;
  headers: unknown;
  clone(): { text(): Promise<string> };
}

type ApiRequestLike = RequestLike & { user?: unknown };

export interface NextOptions<Req = unknown> extends AdapterOptions<Req> {
  client?: MonitoringClient;
  /** Espera a que se envíe lo capturado antes de devolver el error (útil en serverless). Por defecto `true`. */
  flush?: boolean;
  /** Máximo de espera del envío, en ms. Por defecto 2000. */
  flushTimeoutMs?: number;
}

/**
 * Route handlers del App Router (`app/api/**\/route.ts`):
 *
 *   export const POST = withMonitoring(async (request) => { ... });
 */
export function withMonitoring<Req extends FetchRequestLike, Rest extends unknown[], Res>(
  handler: (request: Req, ...rest: Rest) => Res | Promise<Res>,
  options: NextOptions<Req> = {},
) {
  return async (request: Req, ...rest: Rest): Promise<Res> => {
    const client = resolveClient(options);
    if (!client) return handler(request, ...rest);

    const like = await fetchRequestLike(request, client);

    return client.runWithRequest(like, async () => {
      try {
        return await handler(request, ...rest);
      } catch (error) {
        report(client, like, error, options);
        await settle(client, options);
        throw error;
      }
    });
  };
}

/** Rutas de API del Pages Router (`pages/api/*`): `export default withMonitoringApi((req, res) => { ... })`. */
export function withMonitoringApi<Req extends ApiRequestLike, Res, R>(
  handler: (req: Req, res: Res) => R | Promise<R>,
  options: NextOptions<Req> = {},
) {
  return async (req: Req, res: Res): Promise<R> => {
    const client = resolveClient(options);
    if (!client) return handler(req, res);

    return client.runWithRequest(req, async () => {
      try {
        return await handler(req, res);
      } catch (error) {
        report(client, req, error, options);
        await settle(client, options);
        throw error;
      }
    });
  };
}

/**
 * `instrumentation.ts` de Next 15+: reporta los errores del servidor
 * (renderizado, route handlers, server actions, middleware).
 *
 *   export const onRequestError = captureRequestError();
 */
export function captureRequestError(options: NextOptions = {}) {
  return async (
    error: unknown,
    request: { path: string; method: string; headers: unknown },
    context: { routerKind?: string; routePath?: string; routeType?: string } = {},
  ): Promise<void> => {
    const client = resolveClient(options) ?? getClient();
    if (!client) return;

    try {
      const like: RequestLike = { method: request.method, url: request.path, headers: request.headers };

      captureWithRequest(client, like, error, {
        ...options,
        capture: { extra: { route: context.routePath, route_type: context.routeType, router_kind: context.routerKind } },
      });
      await settle(client, options);
    } catch {
      // reportar nunca debe afectar a la respuesta
    }
  };
}

function report(client: MonitoringClient, request: RequestLike, error: unknown, options: NextOptions<never>): void {
  try {
    captureWithRequest(client, request, error, options as AdapterOptions<RequestLike>);
  } catch {
    // reportar nunca debe tapar el error original
  }
}

async function settle(client: MonitoringClient, options: NextOptions<never>): Promise<void> {
  if (options.flush === false) return;
  await client.flush(options.flushTimeoutMs ?? 2000);
}

/** Describe una `Request` de Fetch; su body se lee de una copia para no consumir el original. */
async function fetchRequestLike(request: FetchRequestLike, client: MonitoringClient): Promise<RequestLike> {
  const headers = headersToObject(request.headers);
  const like: RequestLike = { method: request.method, url: request.url, headers };

  if (client.options.captureBody && !['GET', 'HEAD'].includes(request.method.toUpperCase())) {
    try {
      const text = await request.clone().text();

      if (text !== '') {
        const max = client.options.maxBodyBytes;
        const isJson = (headers['content-type'] ?? '').includes('json');
        like.body = isJson && text.length <= max ? JSON.parse(text) : text;
      }
    } catch {
      // body ilegible o JSON inválido: se omite
    }
  }

  return like;
}
