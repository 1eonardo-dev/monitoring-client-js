import { describe, expect, it } from 'vitest';
import { MonitoringClient } from '../src/client.js';
import { errorHandler, requestHandler } from '../src/adapters/express.js';
import { monitoringPlugin } from '../src/adapters/fastify.js';
import { MonitoringExceptionFilter } from '../src/adapters/nest.js';
import { captureRequestError, withMonitoring, withMonitoringApi } from '../src/adapters/next.js';
import { BASE, fakeFetch } from './helpers.js';

function setup(options: Partial<ConstructorParameters<typeof MonitoringClient>[0]> = {}) {
  const { fn, calls } = fakeFetch([201]);
  const errors: unknown[] = [];
  const client = new MonitoringClient({ ...BASE, fetch: fn, onError: (e) => errors.push(e), ...options });
  const sent = async () => {
    await client.flush();
    return calls.flatMap((c) => c.body.events ?? [c.body]);
  };

  return { client, sent, errors };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 2));

describe('Express', () => {
  it('requestHandler + errorHandler: el error lleva la petición, el body que llegó después y el usuario', async () => {
    const { client, sent } = setup();
    const opts = { client, user: (r: { user?: unknown }) => r.user as { id: number } | undefined };
    const req: Record<string, unknown> = { method: 'POST', originalUrl: '/pedidos', headers: { authorization: 'Bearer x', 'x-request-id': 'r-9' }, user: { id: 3 } };
    const passed: unknown[] = [];

    await new Promise<void>((resolve) => {
      requestHandler(opts)(req, {}, () => {
        void (async () => {
          await tick();
          req.body = { producto: 1, password: 'p' }; // express.json() montado después
          errorHandler(opts)(new Error('boom'), req, {}, (e) => {
            passed.push(e);
            resolve();
          });
        })();
      });
    });
    const [event] = await sent();

    expect(passed).toHaveLength(1); // el error sigue su camino
    expect(event.context.request).toMatchObject({ method: 'POST', url: '/pedidos', body: { producto: 1, password: '[Filtered]' }, headers: { authorization: '[Filtered]' } });
    expect(event.context.request_id).toBe('r-9');
    expect(event.context.user).toEqual({ id: 3 });
  });

  it('errorHandler sin requestHandler abre el contexto por su cuenta', async () => {
    const { client, sent } = setup();

    errorHandler({ client })(new Error('x'), { method: 'GET', url: '/a', headers: {} }, {}, () => undefined);
    const [event] = await sent();

    expect(event.context.request).toMatchObject({ method: 'GET', url: '/a' });
  });

  it('no reporta los errores HTTP < 500 salvo que se pida', async () => {
    const { client, sent } = setup();
    const notFound = Object.assign(new Error('no existe'), { status: 404 });
    const broken = Object.assign(new Error('roto'), { statusCode: 503 });

    errorHandler({ client })(notFound, { headers: {} }, {}, () => undefined);
    errorHandler({ client })(broken, { headers: {} }, {}, () => undefined);
    errorHandler({ client, shouldCapture: () => true })(notFound, { headers: {} }, {}, () => undefined);

    expect((await sent()).map((e) => e.message)).toEqual(['Error: roto', 'Error: no existe']);
  });

  it('sin cliente (ni init) pasa de largo y nunca lanza', () => {
    let nexted = 0;

    requestHandler()({ headers: {} }, {}, () => nexted++);
    errorHandler()(new Error('x'), { headers: {} }, {}, () => nexted++);

    expect(nexted).toBe(2);
  });
});

describe('Fastify', () => {
  function register(options: Parameters<typeof monitoringPlugin>[1]) {
    const hooks: Record<string, (...args: any[]) => void> = {};
    let ready = false;

    monitoringPlugin({ addHook: (name: string, fn: (...args: any[]) => void) => void (hooks[name] = fn) } as any, options, () => (ready = true));

    return { hooks, ready: () => ready };
  }

  it('abre el contexto en onRequest y reporta en onError', async () => {
    const { client, sent } = setup();
    const { hooks, ready } = register({ client });
    const request = { method: 'GET', url: '/ping?x=1', headers: { cookie: 'sid=1', 'user-agent': 'ua' }, query: { x: '1' }, ip: '1.2.3.4', id: 'req-1' };

    await new Promise<void>((resolve) => {
      hooks.onRequest!(request, {}, () => {
        void tick().then(() => hooks.onError!(request, {}, new Error('falló'), () => resolve()));
      });
    });
    const [event] = await sent();

    expect(ready()).toBe(true);
    expect(event.context.request).toMatchObject({ method: 'GET', url: '/ping?x=1', query: { x: '1' }, ip: '1.2.3.4', headers: { cookie: '[Filtered]', 'user-agent': 'ua' } });
    expect(event.context.request_id).toBe('req-1');
  });

  it('el plugin no se encapsula (skip-override)', () => {
    expect((monitoringPlugin as any)[Symbol.for('skip-override')]).toBe(true);
  });
});

describe('NestJS', () => {
  const host = (request: unknown, response: unknown, type = 'http') =>
    ({
      getType: () => type,
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    }) as any;

  /** Como la respuesta de Express: `status()` devuelve la misma respuesta y `json()` la cierra. */
  const expressResponse = () => {
    const out: { status?: number; body?: unknown } = {};
    const res = {
      status(s: number) {
        out.status = s;
        return res;
      },
      json: (b: unknown) => void (out.body = b),
    };
    return { res, out };
  };

  it('reporta un error 500 y responde como Nest por defecto', async () => {
    const { client, sent } = setup();
    const { res, out } = expressResponse();

    new MonitoringExceptionFilter({ client }).catch(new TypeError('x'), host({ method: 'GET', url: '/a', headers: {} }, res));
    const [event] = await sent();

    expect(out).toEqual({ status: 500, body: { statusCode: 500, message: 'Internal server error' } });
    expect(event.message).toBe('TypeError: x');
    expect(event.context.request).toMatchObject({ method: 'GET', url: '/a' });
  });

  it('una HttpException < 500 no se reporta pero se responde con su código y cuerpo', async () => {
    const { client, sent } = setup();
    const { res, out } = expressResponse();
    const notFound = { getStatus: () => 404, getResponse: () => ({ statusCode: 404, message: 'Not Found' }) };

    new MonitoringExceptionFilter({ client }).catch(notFound, host({ headers: {} }, res));

    expect(out).toEqual({ status: 404, body: { statusCode: 404, message: 'Not Found' } });
    expect(await sent()).toHaveLength(0);
  });

  it('responde también en Fastify (reply.code().send())', () => {
    const { client } = setup();
    const out: { status?: number; body?: unknown } = {};
    const reply = { code: (s: number) => ((out.status = s), { send: (b: unknown) => void (out.body = b) }) };

    new MonitoringExceptionFilter({ client }).catch(new Error('x'), host({ headers: {} }, reply));

    expect(out.status).toBe(500);
  });

  it('con un delegate, él responde', () => {
    const { client } = setup();
    const delegated: unknown[] = [];

    new MonitoringExceptionFilter({ client, delegate: { catch: (e) => void delegated.push(e) } }).catch(new Error('x'), host({ headers: {} }, {}));

    expect(delegated).toHaveLength(1);
  });

  it('fuera de HTTP reporta sin tocar la respuesta', async () => {
    const { client, sent } = setup();

    expect(() => new MonitoringExceptionFilter({ client }).catch(new Error('rpc'), host({}, {}, 'rpc'))).not.toThrow();
    expect(await sent()).toHaveLength(1);
  });

  it('marca la clase para atrapar todas las excepciones cuando hay reflect-metadata', () => {
    const defined: unknown[][] = [];
    const reflect = (globalThis as any).Reflect;
    const original = reflect.defineMetadata;
    reflect.defineMetadata = (...args: unknown[]) => void defined.push(args);

    try {
      new MonitoringExceptionFilter();
    } finally {
      if (original) reflect.defineMetadata = original;
      else delete reflect.defineMetadata;
    }

    expect(defined[0]!.slice(0, 2)).toEqual(['__filterCatchExceptions__', []]);
  });
});

describe('Next.js', () => {
  it('withMonitoring: reporta con la petición y su body (JSON), relanza el error y no consume el body original', async () => {
    const { client, sent } = setup();
    const request = new Request('https://app.example.com/api/pedidos?x=1', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer x', 'x-request-id': 'n-1' },
      body: JSON.stringify({ producto: 5, token: 't' }),
    });
    let bodyInHandler: unknown;

    const handler = withMonitoring(async (req: Request) => {
      bodyInHandler = await req.json(); // el handler aún puede leerlo
      throw new Error('falló la ruta');
    }, { client });

    await expect(handler(request)).rejects.toThrow('falló la ruta');
    const [event] = await sent();

    expect(bodyInHandler).toEqual({ producto: 5, token: 't' });
    expect(event.context.request).toMatchObject({
      method: 'POST',
      url: 'https://app.example.com/api/pedidos?x=1',
      body: { producto: 5, token: '[Filtered]' },
      headers: { authorization: '[Filtered]' },
    });
    expect(event.context.request_id).toBe('n-1');
  });

  it('withMonitoring: si todo sale bien devuelve la respuesta y no reporta; un 4xx tampoco', async () => {
    const { client, sent } = setup();

    const ok = withMonitoring(async () => new Response('ok'), { client });
    expect(await (await ok(new Request('https://x.test/a'))).text()).toBe('ok');

    const notFound = withMonitoring(async () => {
      throw Object.assign(new Error('nada'), { status: 404 });
    }, { client });
    await expect(notFound(new Request('https://x.test/b'))).rejects.toThrow('nada');

    expect(await sent()).toHaveLength(0);
  });

  it('withMonitoringApi (Pages Router)', async () => {
    const { client, sent } = setup();
    const handler = withMonitoringApi(async () => {
      throw new Error('api rota');
    }, { client });

    await expect(handler({ method: 'GET', url: '/api/x', headers: { cookie: 'a=1' } }, {})).rejects.toThrow('api rota');
    const [event] = await sent();

    expect(event.context.request).toMatchObject({ method: 'GET', url: '/api/x', headers: { cookie: '[Filtered]' } });
  });

  it('captureRequestError (instrumentation.ts) lleva la ruta de Next', async () => {
    const { client, sent } = setup();

    await captureRequestError({ client })(new Error('render'), { path: '/dash', method: 'GET', headers: { host: 'x' } }, { routePath: '/dash', routeType: 'render', routerKind: 'App Router' });
    const [event] = await sent();

    expect(event.context.request).toMatchObject({ method: 'GET', url: '/dash' });
    expect(event.context.extra).toEqual({ route: '/dash', route_type: 'render', router_kind: 'App Router' });
  });

  it('sin cliente ejecuta el handler tal cual', async () => {
    const handler = withMonitoring(async () => new Response('sin cliente'));

    expect(await (await handler(new Request('https://x.test/'))).text()).toBe('sin cliente');
  });
});
