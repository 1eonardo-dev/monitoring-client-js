import { afterEach, describe, expect, it } from 'vitest';
import * as monitoring from '../src/index.js';
import { BASE, fakeFetch } from './helpers.js';

afterEach(async () => {
  await monitoring.close(100);
});

describe('API global', () => {
  it('without init() everything is a no-op that does not throw', async () => {
    // this is the first test in the file: init() has not been called yet
    expect(monitoring.getClient()).toBeUndefined();

    expect(() => {
      monitoring.captureException(new Error('x'));
      monitoring.captureMessage('y');
      monitoring.setUser({ id: 1 });
      monitoring.setTag('a', 'b');
      monitoring.setContext('c', 1);
    }).not.toThrow();
    expect(monitoring.runWithRequest({ headers: {} }, () => 'result')).toBe('result');
    await expect(monitoring.flush()).resolves.toBeUndefined();
  });

  it('with init() the functions use the global client', async () => {
    const { fn, calls } = fakeFetch([201]);
    const client = monitoring.init({ ...BASE, fetch: fn, version: '9.9.9' });

    monitoring.setTag('release', 'r2');
    monitoring.captureException(new Error('global'));
    monitoring.captureMessage('message', 'warning');
    await monitoring.flush();

    expect(monitoring.getClient()).toBe(client);
    const events = calls.flatMap((c) => c.body.events);
    expect(events.map((e: { message: string }) => e.message)).toEqual(['Error: global', 'message']);
    expect(events[0].version).toBe('9.9.9');
    expect(events[0].context.tags).toEqual({ release: 'r2' });
  });
});
