import { afterEach, describe, expect, it, vi } from 'vitest';
import { MonitoringClient } from '../src/client.js';
import { FILTERED } from '../src/sanitize.js';
import { BASE, fakeFetch } from './helpers.js';

function make(options: Partial<ConstructorParameters<typeof MonitoringClient>[0]> = {}, replies: Parameters<typeof fakeFetch>[0] = [201]) {
  const { fn, calls } = fakeFetch(replies);
  const errors: unknown[] = [];
  const client = new MonitoringClient({ ...BASE, fetch: fn, onError: (e) => errors.push(e), ...options });

  /** Lo que llegó al servidor, ya desempaquetado de los lotes. */
  const sent = async () => {
    await client.flush();
    return calls.flatMap((c) => c.body.events ?? [c.body]);
  };

  return { client, calls, errors, sent };
}

afterEach(() => vi.useRealTimers());

describe('captureException', () => {
  it('arma el evento con el esquema del servidor', async () => {
    const { client, sent, calls } = make({ version: '2.5.1', environment: 'production' });

    client.captureException(new TypeError('x is not a function'));
    const [event] = await sent();

    expect(calls[0]!.url).toBe('https://monitoring.example.com/api/v1/events/batch');
    expect(event).toMatchObject({ type: 'exception', level: 'error', platform: 'javascript', version: '2.5.1' });
    expect(event.message).toBe('TypeError: x is not a function');
    expect(event.fingerprint).toMatch(/^js:[0-9a-f]{32}$/);
    expect(event.context.name).toBe('TypeError');
    expect(event.context.stack).toContain('TypeError: x is not a function');
    expect(event.context.environment).toBe('production');
    expect(event.context.runtime).toMatchObject({ node: process.version, platform: process.platform });
  });

  it('acepta valores lanzados que no son Error', async () => {
    const { client, sent } = make();

    client.captureException('algo se rompió');
    client.captureException({ code: 'E_RARO', password: 'p' });
    const events = await sent();

    expect(events[0].message).toBe('NonErrorThrown: algo se rompió');
    expect(events[1].message).toContain('E_RARO');
    expect(JSON.stringify(events[1])).not.toContain('"p"');
  });

  it('incluye la cadena de causas y las propiedades propias del error', async () => {
    const { client, sent } = make();
    const root = new Error('conexión rechazada');
    const err = Object.assign(new Error('no se pudo guardar', { cause: root }), { code: 'E_DB', status: 500 });

    client.captureException(err);
    const [event] = await sent();

    expect(event.context.cause).toMatchObject({ name: 'Error', message: 'conexión rechazada' });
    expect(event.context.error_properties).toEqual({ code: 'E_DB', status: 500 });
  });

  it('permite cambiar nivel, tipo y huella', async () => {
    const { client, sent } = make();

    client.captureException(new Error('x'), { level: 'critical', type: 'crash', fingerprint: 'mi-huella' });
    const [event] = await sent();

    expect(event).toMatchObject({ type: 'crash', level: 'critical', fingerprint: 'mi-huella' });
  });

  it('recorta el mensaje al máximo del servidor', async () => {
    const { client, sent } = make();

    client.captureException(new Error('m'.repeat(30_000)));
    const [event] = await sent();

    expect(event.message.length).toBe(20_000);
  });
});

describe('captureMessage', () => {
  it('deduce el tipo del nivel', async () => {
    const { client, sent } = make();

    client.captureMessage('hola');
    client.captureMessage('cuidado', 'warning');
    client.captureMessage('mal', 'error');
    const events = await sent();

    expect(events.map((e) => [e.type, e.level])).toEqual([['log', 'info'], ['warning', 'warning'], ['error', 'error']]);
  });
});

describe('contexto', () => {
  it('usuario, tags y valores propios globales acompañan a todo', async () => {
    const { client, sent } = make();

    client.setUser({ id: 7, email: 'a@b.c', password: 'secreto' });
    client.setTag('release', 'r1');
    client.setContext('feature_flags', { nuevo_checkout: true });
    client.captureException(new Error('x'), { tags: { puntual: 1 }, extra: { pedido: 42 } });
    const [event] = await sent();

    expect(event.context.user).toEqual({ id: 7, email: 'a@b.c', password: FILTERED });
    expect(event.context.tags).toEqual({ release: 'r1', puntual: 1 });
    expect(event.context.extra).toEqual({ feature_flags: { nuevo_checkout: true }, pedido: 42 });
  });

  it('runWithRequest adjunta la petición (sin credenciales) a lo capturado dentro, aun tras await', async () => {
    const { client, sent } = make();
    const req = {
      method: 'POST',
      originalUrl: '/api/pedidos?x=1',
      headers: { Authorization: 'Bearer abc', 'X-Request-Id': 'req-1', 'User-Agent': 'curl' },
      query: { x: '1' },
      body: { producto: 5, password: 'p' },
      ip: '10.0.0.1',
    };

    await client.runWithRequest(req, async () => {
      await new Promise((r) => setTimeout(r, 5));
      client.setUser({ id: 'u1' }); // solo dentro de esta petición
      client.captureException(new Error('falló dentro'));
    });
    client.captureException(new Error('falló fuera'));
    const [inside, outside] = await sent();

    expect(inside.context.request).toMatchObject({
      method: 'POST',
      url: '/api/pedidos?x=1',
      query: { x: '1' },
      body: { producto: 5, password: FILTERED },
      ip: '10.0.0.1',
      headers: { authorization: FILTERED, 'x-request-id': 'req-1', 'user-agent': 'curl' },
    });
    expect(inside.context.request_id).toBe('req-1');
    expect(inside.context.user).toEqual({ id: 'u1' });
    expect(outside.context.request).toBeUndefined();
    expect(outside.context.user).toBeUndefined();
  });

  it('omite query y params vacíos (PHP guardaría {} como [])', async () => {
    const { client, sent } = make();

    client.runWithRequest({ method: 'GET', url: '/a', query: {}, params: {}, headers: {} }, () => client.captureException(new Error('x')));
    const [event] = await sent();

    expect(event.context.request).not.toHaveProperty('query');
    expect(event.context.request).not.toHaveProperty('params');
  });

  it('captureBody:false omite el body y maxBodyBytes lo recorta', async () => {
    const off = make({ captureBody: false });
    off.client.runWithRequest({ method: 'POST', body: { a: 1 } }, () => off.client.captureException(new Error('x')));
    expect((await off.sent())[0].context.request.body).toBeUndefined();

    const short = make({ maxBodyBytes: 10 });
    short.client.runWithRequest({ method: 'POST', body: 'z'.repeat(50) }, () => short.client.captureException(new Error('x')));
    expect((await short.sent())[0].context.request.body).toBe(`${'z'.repeat(10)}… [truncado]`);
  });

  it('scrubKeys amplía el enmascarado y [] lo apaga', async () => {
    const more = make({ scrubKeys: ['authorization', 'dni'] });
    more.client.setContext('cliente', { dni: '123', nombre: 'Ana' });
    more.client.captureException(new Error('x'));
    expect((await more.sent())[0].context.extra.cliente).toEqual({ dni: FILTERED, nombre: 'Ana' });

    const none = make({ scrubKeys: [] });
    none.client.setContext('cliente', { password: 'visible' });
    none.client.captureException(new Error('x'));
    expect((await none.sent())[0].context.extra.cliente).toEqual({ password: 'visible' });
  });
});

describe('beforeSend y deduplicación', () => {
  it('beforeSend puede modificar o descartar', async () => {
    const { client, sent } = make({
      beforeSend: (e) => (e.message?.includes('ruido') ? null : { ...e, message: `[app] ${e.message}` }),
    });

    client.captureMessage('ruido de fondo');
    client.captureMessage('importante');
    const events = await sent();

    expect(events.map((e) => e.message)).toEqual(['[app] importante']);
  });

  it('dedupeWindowMs ignora repeticiones dentro de la ventana (apagado por defecto)', async () => {
    const off = make();
    for (let i = 0; i < 3; i++) off.client.captureException(new Error('igual'));
    expect(await off.sent()).toHaveLength(3);

    vi.useFakeTimers({ toFake: ['Date'] });
    const on = make({ dedupeWindowMs: 1000 });
    const boom = () => on.client.captureException(new Error('igual'));
    // mismo punto de llamada (misma huella): inmediato, inmediato y 1.5 s después
    for (const wait of [0, 0, 1500]) {
      vi.setSystemTime(Date.now() + wait);
      boom();
    }
    expect(await on.sent()).toHaveLength(2);
  });
});

describe('nunca lanza', () => {
  it('sin apiKey o url queda desactivado y avisa por onError', () => {
    const errors: unknown[] = [];
    const client = new MonitoringClient({ url: '', apiKey: '', onError: (e) => errors.push(e) });

    expect(client.enabled).toBe(false);
    expect(() => {
      client.captureException(new Error('x'));
      client.captureMessage('y');
      client.setUser({ id: 1 });
    }).not.toThrow();
    expect(errors).toHaveLength(1);
  });

  it('un fetch que revienta no se propaga', async () => {
    const { client, errors } = make({ maxRetries: 0 }, [new Error('red caída')]);

    client.captureException(new Error('x'));
    await expect(client.flush()).resolves.toBeUndefined();

    expect(errors.length).toBeGreaterThan(0);
  });

  it('un beforeSend o un onError defectuosos no rompen la captura', async () => {
    const { fn } = fakeFetch([201]);
    const client = new MonitoringClient({
      ...BASE,
      fetch: fn,
      beforeSend: () => {
        throw new Error('hook roto');
      },
      onError: () => {
        throw new Error('onError roto');
      },
    });

    expect(() => client.captureException(new Error('x'))).not.toThrow();
  });
});

describe('captureUncaught', () => {
  it('instala y retira los listeners del proceso', async () => {
    const before = process.listenerCount('uncaughtException');
    const { client } = make({ captureUncaught: true });

    expect(process.listenerCount('uncaughtException')).toBe(before + 1);
    await client.close();
    expect(process.listenerCount('uncaughtException')).toBe(before);
  });
});
