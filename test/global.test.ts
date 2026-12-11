import { afterEach, describe, expect, it } from 'vitest';
import * as monitoring from '../src/index.js';
import { BASE, fakeFetch } from './helpers.js';

afterEach(async () => {
  await monitoring.close(100);
});

describe('API global', () => {
  it('sin init() todo es un no-op que no lanza', async () => {
    // este es el primer test del archivo: aún no se llamó a init()
    expect(monitoring.getClient()).toBeUndefined();

    expect(() => {
      monitoring.captureException(new Error('x'));
      monitoring.captureMessage('y');
      monitoring.setUser({ id: 1 });
      monitoring.setTag('a', 'b');
      monitoring.setContext('c', 1);
    }).not.toThrow();
    expect(monitoring.runWithRequest({ headers: {} }, () => 'resultado')).toBe('resultado');
    await expect(monitoring.flush()).resolves.toBeUndefined();
  });

  it('con init() las funciones usan el cliente global', async () => {
    const { fn, calls } = fakeFetch([201]);
    const client = monitoring.init({ ...BASE, fetch: fn, version: '9.9.9' });

    monitoring.setTag('release', 'r2');
    monitoring.captureException(new Error('global'));
    monitoring.captureMessage('mensaje', 'warning');
    await monitoring.flush();

    expect(monitoring.getClient()).toBe(client);
    const events = calls.flatMap((c) => c.body.events);
    expect(events.map((e: { message: string }) => e.message)).toEqual(['Error: global', 'mensaje']);
    expect(events[0].version).toBe('9.9.9');
    expect(events[0].context.tags).toEqual({ release: 'r2' });
  });
});
