import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchSender } from '../src/http.js';
import { Transport } from '../src/transport.js';
import type { MonitoringEvent } from '../src/types.js';
import { fakeFetch } from './helpers.js';

const event = (n: number): MonitoringEvent => ({ type: 'exception', message: `e${n}`, platform: 'javascript' });

function make(replies: Parameters<typeof fakeFetch>[0], extra: Partial<ConstructorParameters<typeof Transport>[0]> = {}) {
  const { fn, calls } = fakeFetch(replies);
  const errors: unknown[] = [];
  const transport = new Transport({
    baseUrl: 'https://monitoring.example.com',
    apiKey: 'mp_k',
    timeoutMs: 1000,
    batchSize: 20,
    flushIntervalMs: 60_000,
    maxQueueSize: 100,
    maxRetries: 2,
    send: fetchSender(fn),
    onError: (e) => errors.push(e),
    ...extra,
  });

  return { transport, calls, errors };
}

/** Lets the fake timers run while the promise resolves. */
async function settle<T>(promise: Promise<T>, ms = 120_000): Promise<T> {
  await vi.advanceTimersByTimeAsync(ms);
  return promise;
}

describe('Transport', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends what has accumulated in a single batch with the API Key', async () => {
    const { transport, calls } = make([201]);

    transport.enqueue(event(1));
    transport.enqueue(event(2));
    await settle(transport.flush());

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://monitoring.example.com/api/v1/events/batch');
    expect(calls[0]!.headers['X-API-KEY']).toBe('mp_k');
    expect(calls[0]!.body.events.map((e: MonitoringEvent) => e.message)).toEqual(['e1', 'e2']);
    expect(transport.pending).toBe(0);
  });

  it('sends on its own, after the interval, what has accumulated', async () => {
    const { transport, calls } = make([201], { flushIntervalMs: 1000 });

    transport.enqueue(event(1));
    expect(calls).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1100);

    expect(calls).toHaveLength(1);
  });

  it('sends immediately when the batch fills up and splits the remainder', async () => {
    const { transport, calls } = make([201], { batchSize: 2 });

    for (let i = 1; i <= 5; i++) transport.enqueue(event(i));
    await settle(transport.flush());

    expect(calls.map((c) => c.body.events.length)).toEqual([2, 2, 1]);
  });

  it('retries on 5xx with growing backoff and ends up delivering', async () => {
    const { transport, calls, errors } = make([503, 502, 201]);

    transport.enqueue(event(1));
    await settle(transport.flush());

    expect(calls).toHaveLength(3);
    expect(errors).toHaveLength(0);
    expect(transport.pending).toBe(0);
  });

  it('honors Retry-After on a 429', async () => {
    const { transport, calls } = make([{ status: 429, headers: { 'Retry-After': '7' } }, 201]);

    transport.enqueue(event(1));
    const done = transport.flush();

    await vi.advanceTimersByTimeAsync(6000);
    expect(calls).toHaveLength(1); // still waiting
    await vi.advanceTimersByTimeAsync(1500);
    await done;

    expect(calls).toHaveLength(2);
  });

  it('after exhausting retries it drops the batch and notifies, without throwing', async () => {
    const { transport, calls, errors } = make([500]);

    transport.enqueue(event(1));
    await expect(settle(transport.flush())).resolves.toBeUndefined();

    expect(calls).toHaveLength(3); // initial attempt + 2 retries
    expect(errors).toHaveLength(1);
    expect(transport.dropped).toBe(1);
  });

  it('a network failure is retried and does not throw', async () => {
    const { transport, calls, errors } = make([new Error('ECONNREFUSED'), 201]);

    transport.enqueue(event(1));
    await expect(settle(transport.flush())).resolves.toBeUndefined();

    expect(calls).toHaveLength(2);
    expect(errors).toHaveLength(0);
  });

  it.each([401, 403, 422])('a %i is dropped without retrying', async (status) => {
    const { transport, calls, errors } = make([status]);

    transport.enqueue(event(1));
    await settle(transport.flush());

    expect(calls).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(String((errors[0] as Error).message)).toContain(String(status));
    expect(transport.dropped).toBe(1);
  });

  it('if the server has no /events/batch (404) it sends one by one to /events', async () => {
    const { transport, calls, errors } = make([404, 201, 201, 201]);

    for (let i = 1; i <= 3; i++) transport.enqueue(event(i));
    await settle(transport.flush());

    expect(calls[0]!.url).toContain('/events/batch');
    expect(calls.slice(1).map((c) => c.url)).toEqual(Array(3).fill('https://monitoring.example.com/api/v1/events'));
    expect(calls.slice(1).map((c) => c.body.message)).toEqual(['e1', 'e2', 'e3']);
    expect(errors).toHaveLength(0);

    // and it is remembered: the next send goes straight to /events
    transport.enqueue(event(4));
    await settle(transport.flush());
    expect(calls.at(-1)!.url).toBe('https://monitoring.example.com/api/v1/events');
  });

  it('without batch, an invalid event is dropped and the rest continue', async () => {
    const { transport, calls } = make([404, 201, 422, 201]);

    for (let i = 1; i <= 3; i++) transport.enqueue(event(i));
    await settle(transport.flush());

    expect(calls.slice(1).map((c) => c.body.message)).toEqual(['e1', 'e2', 'e3']);
    expect(transport.dropped).toBe(1);
    expect(transport.pending).toBe(0);
  });

  it('with a full queue it drops the oldest', async () => {
    const { transport, calls } = make([201], { maxQueueSize: 3, batchSize: 20 });

    for (let i = 1; i <= 5; i++) transport.enqueue(event(i));
    await settle(transport.flush());

    expect(calls[0]!.body.events.map((e: MonitoringEvent) => e.message)).toEqual(['e3', 'e4', 'e5']);
    expect(transport.dropped).toBe(2);
  });

  it('flush with timeout does not wait longer than indicated', async () => {
    const { transport } = make([503]); // long retries

    transport.enqueue(event(1));
    const done = transport.flush(50);
    await vi.advanceTimersByTimeAsync(60);

    await expect(done).resolves.toBeUndefined();
  });

  it('close sends what is pending and then ignores new events', async () => {
    const { transport, calls } = make([201]);

    transport.enqueue(event(1));
    await settle(transport.close());
    transport.enqueue(event(2));
    await settle(transport.flush());

    expect(calls).toHaveLength(1);
  });
});
