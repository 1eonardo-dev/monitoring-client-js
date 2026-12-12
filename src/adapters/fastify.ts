import type { MonitoringClient } from '../client.js';
import type { RequestLike } from '../request.js';
import { captureWithRequest, resolveClient, type AdapterOptions } from './common.js';

/** Minimal shape of Fastify's request (without importing `fastify`). */
export type FastifyRequestLike = RequestLike & { user?: unknown };

interface FastifyInstanceLike {
  addHook(name: 'onRequest', fn: (request: FastifyRequestLike, reply: unknown, done: () => void) => void): unknown;
  addHook(name: 'onError', fn: (request: FastifyRequestLike, reply: unknown, error: unknown, done: () => void) => void): unknown;
}

export interface FastifyOptions extends AdapterOptions<FastifyRequestLike> {
  client?: MonitoringClient;
}

/**
 * Fastify plugin: `await app.register(monitoringPlugin, { client })`.
 * Opens the context in `onRequest` and reports in `onError`.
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
      // reporting must never affect the response
    }

    hookDone();
  });

  done();
}

// No encapsulation: the hooks apply to the whole application (same as `fastify-plugin` does).
Object.assign(monitoringPlugin, {
  [Symbol.for('skip-override')]: true,
  [Symbol.for('fastify.display-name')]: 'monitoring-client',
});
