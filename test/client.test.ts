import { afterEach, describe, expect, it, vi } from 'vitest';
import { MonitoringClient } from '../src/client.js';
import { FILTERED } from '../src/sanitize.js';
import { BASE, fakeFetch } from './helpers.js';

function make(options: Partial<ConstructorParameters<typeof MonitoringClient>[0]> = {}, replies: Parameters<typeof fakeFetch>[0] = [201]) {
  const { fn, calls } = fakeFetch(replies);
  const errors: unknown[] = [];
  const client = new MonitoringClient({ ...BASE, fetch: fn, onError: (e) => errors.push(e), ...options });

  /** What reached the server, already unpacked from the batches. */
  const sent = async () => {
    await client.flush();
    return calls.flatMap((c) => c.body.events ?? [c.body]);
  };

  return { client, calls, errors, sent };
}

afterEach(() => vi.useRealTimers());

describe('captureException', () => {
  it('builds the event with the server schema', async () => {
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

  it('accepts thrown values that are not Error', async () => {
    const { client, sent } = make();

    client.captureException('something broke');
    client.captureException({ code: 'E_ODD', password: 'p' });
    const events = await sent();

    expect(events[0].message).toBe('NonErrorThrown: something broke');
    expect(events[1].message).toContain('E_ODD');
    expect(JSON.stringify(events[1])).not.toContain('"p"');
  });

  it('includes the cause chain and the properties of the error itself', async () => {
    const { client, sent } = make();
    const root = new Error('connection refused');
    const err = Object.assign(new Error('could not save', { cause: root }), { code: 'E_DB', status: 500 });

    client.captureException(err);
    const [event] = await sent();

    expect(event.context.cause).toMatchObject({ name: 'Error', message: 'connection refused' });
    expect(event.context.error_properties).toEqual({ code: 'E_DB', status: 500 });
  });

  it('allows changing level, type and fingerprint', async () => {
    const { client, sent } = make();

    client.captureException(new Error('x'), { level: 'critical', type: 'crash', fingerprint: 'my-fingerprint' });
    const [event] = await sent();

    expect(event).toMatchObject({ type: 'crash', level: 'critical', fingerprint: 'my-fingerprint' });
  });

  it('truncates the message to the server maximum', async () => {
    const { client, sent } = make();

    client.captureException(new Error('m'.repeat(30_000)));
    const [event] = await sent();

    expect(event.message.length).toBe(20_000);
  });
});

describe('captureMessage', () => {
  it('infers the type from the level', async () => {
    const { client, sent } = make();

    client.captureMessage('hello');
    client.captureMessage('careful', 'warning');
    client.captureMessage('bad', 'error');
    const events = await sent();

    expect(events.map((e) => [e.type, e.level])).toEqual([['log', 'info'], ['warning', 'warning'], ['error', 'error']]);
  });
});

describe('context', () => {
  it('global user, tags and custom values accompany everything', async () => {
    const { client, sent } = make();

    client.setUser({ id: 7, email: 'a@b.c', password: 'secret' });
    client.setTag('release', 'r1');
    client.setContext('feature_flags', { new_checkout: true });
    client.captureException(new Error('x'), { tags: { one_off: 1 }, extra: { order: 42 } });
    const [event] = await sent();

    expect(event.context.user).toEqual({ id: 7, email: 'a@b.c', password: FILTERED });
    expect(event.context.tags).toEqual({ release: 'r1', one_off: 1 });
    expect(event.context.extra).toEqual({ feature_flags: { new_checkout: true }, order: 42 });
  });

  it('runWithRequest attaches the request (without credentials) to what is captured inside, even after await', async () => {
    const { client, sent } = make();
    const req = {
      method: 'POST',
      originalUrl: '/api/orders?x=1',
      headers: { Authorization: 'Bearer abc', 'X-Request-Id': 'req-1', 'User-Agent': 'curl' },
      query: { x: '1' },
      body: { product: 5, password: 'p' },
      ip: '10.0.0.1',
    };

    await client.runWithRequest(req, async () => {
      await new Promise((r) => setTimeout(r, 5));
      client.setUser({ id: 'u1' }); // only inside this request
      client.captureException(new Error('failed inside'));
    });
    client.captureException(new Error('failed outside'));
    const [inside, outside] = await sent();

    expect(inside.context.request).toMatchObject({
      method: 'POST',
      url: '/api/orders?x=1',
      query: { x: '1' },
      body: { product: 5, password: FILTERED },
      ip: '10.0.0.1',
      headers: { authorization: FILTERED, 'x-request-id': 'req-1', 'user-agent': 'curl' },
    });
    expect(inside.context.request_id).toBe('req-1');
    expect(inside.context.user).toEqual({ id: 'u1' });
    expect(outside.context.request).toBeUndefined();
    expect(outside.context.user).toBeUndefined();
  });

  it('omits empty query and params (PHP would store {} as [])', async () => {
    const { client, sent } = make();

    client.runWithRequest({ method: 'GET', url: '/a', query: {}, params: {}, headers: {} }, () => client.captureException(new Error('x')));
    const [event] = await sent();

    expect(event.context.request).not.toHaveProperty('query');
    expect(event.context.request).not.toHaveProperty('params');
  });

  it('captureBody:false omits the body and maxBodyBytes truncates it', async () => {
    const off = make({ captureBody: false });
    off.client.runWithRequest({ method: 'POST', body: { a: 1 } }, () => off.client.captureException(new Error('x')));
    expect((await off.sent())[0].context.request.body).toBeUndefined();

    const short = make({ maxBodyBytes: 10 });
    short.client.runWithRequest({ method: 'POST', body: 'z'.repeat(50) }, () => short.client.captureException(new Error('x')));
    expect((await short.sent())[0].context.request.body).toBe(`${'z'.repeat(10)}… [truncated]`);
  });

  it('scrubKeys extends the masking and [] turns it off', async () => {
    const more = make({ scrubKeys: ['authorization', 'national_id'] });
    more.client.setContext('customer', { national_id: '123', name: 'Ana' });
    more.client.captureException(new Error('x'));
    expect((await more.sent())[0].context.extra.customer).toEqual({ national_id: FILTERED, name: 'Ana' });

    const none = make({ scrubKeys: [] });
    none.client.setContext('customer', { password: 'visible' });
    none.client.captureException(new Error('x'));
    expect((await none.sent())[0].context.extra.customer).toEqual({ password: 'visible' });
  });
});

describe('beforeSend and deduplication', () => {
  it('beforeSend can modify or discard', async () => {
    const { client, sent } = make({
      beforeSend: (e) => (e.message?.includes('noise') ? null : { ...e, message: `[app] ${e.message}` }),
    });

    client.captureMessage('background noise');
    client.captureMessage('important');
    const events = await sent();

    expect(events.map((e) => e.message)).toEqual(['[app] important']);
  });

  it('dedupeWindowMs ignores repeats within the window (off by default)', async () => {
    const off = make();
    for (let i = 0; i < 3; i++) off.client.captureException(new Error('same'));
    expect(await off.sent()).toHaveLength(3);

    vi.useFakeTimers({ toFake: ['Date'] });
    const on = make({ dedupeWindowMs: 1000 });
    const boom = () => on.client.captureException(new Error('same'));
    // same call site (same fingerprint): immediately, immediately and 1.5 s later
    for (const wait of [0, 0, 1500]) {
      vi.setSystemTime(Date.now() + wait);
      boom();
    }
    expect(await on.sent()).toHaveLength(2);
  });
});

describe('never throws', () => {
  it('without apiKey or url it is disabled and notifies through onError', () => {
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

  it('a fetch that blows up does not propagate', async () => {
    const { client, errors } = make({ maxRetries: 0 }, [new Error('network down')]);

    client.captureException(new Error('x'));
    await expect(client.flush()).resolves.toBeUndefined();

    expect(errors.length).toBeGreaterThan(0);
  });

  it('a faulty beforeSend or onError does not break the capture', async () => {
    const { fn } = fakeFetch([201]);
    const client = new MonitoringClient({
      ...BASE,
      fetch: fn,
      beforeSend: () => {
        throw new Error('broken hook');
      },
      onError: () => {
        throw new Error('broken onError');
      },
    });

    expect(() => client.captureException(new Error('x'))).not.toThrow();
  });
});

describe('captureUncaught', () => {
  it('installs and removes the process listeners', async () => {
    const before = process.listenerCount('uncaughtException');
    const { client } = make({ captureUncaught: true });

    expect(process.listenerCount('uncaughtException')).toBe(before + 1);
    await client.close();
    expect(process.listenerCount('uncaughtException')).toBe(before);
  });
});
