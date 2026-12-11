import type { MonitoringClient } from '../client.js';
import type { RequestLike } from '../request.js';
import { captureWithRequest, resolveClient, type AdapterOptions } from './common.js';

/** Forma mínima de la petición de Fastify (sin importar `fastify`). */
export type FastifyRequestLike = RequestLike & { user?: unknown };

interface FastifyInstanceLike {
  addHook(name: 'onRequest', fn: (request: FastifyRequestLike, reply: unknown, done: () => void) => void): unknown;
  addHook(name: 'onError', fn: (request: FastifyRequestLike, reply: unknown, error: unknown, done: () => void) => void): unknown;
}

export interface FastifyOptions extends AdapterOptions<FastifyRequestLike> {
  client?: MonitoringClient;
}

/**
 * Plugin de Fastify: `await app.register(monitoringPlugin, { client })`.
 * Abre el contexto en `onRequest` y reporta en `onError`.
 */
export function monitoringPlugin(fastify: FastifyInstanceLike, options: FastifyOptions, done: (error?: Error) => void): void {
  fastify.addHook('onRequest', (request, _reply, hookDone) => {
    const client = resolveClient(options);
    if (!client) return hookDone();

    client.runWithRequest(request, () => {
      const user = options.user?.(request);
      if (user) client.setUser(user);
      hookDone();
    });
  });

  fastify.addHook('onError', (request, _reply, error, hookDone) => {
    try {
      const client = resolveClient(options);
      if (client) captureWithRequest(client, request, error, options);
    } catch {
      // reportar nunca debe afectar a la respuesta
    }

    hookDone();
  });

  done();
}

// Sin encapsulación: los hooks valen para toda la aplicación (lo mismo que hace `fastify-plugin`).
Object.assign(monitoringPlugin, {
  [Symbol.for('skip-override')]: true,
  [Symbol.for('fastify.display-name')]: 'monitoring-client',
});
