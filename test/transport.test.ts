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

/** Deja correr los temporizadores falsos mientras la promesa se resuelve. */
async function settle<T>(promise: Promise<T>, ms = 120_000): Promise<T> {
  await vi.advanceTimersByTimeAsync(ms);
  return promise;
}

describe('Transport', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('envía lo acumulado en un solo lote con la API Key', async () => {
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

  it('envía solo, tras el intervalo, lo que se acumuló', async () => {
    const { transport, calls } = make([201], { flushIntervalMs: 1000 });

    transport.enqueue(event(1));
    expect(calls).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1100);

    expect(calls).toHaveLength(1);
  });

  it('envía de inmediato al llenarse el lote y parte lo que sobra', async () => {
    const { transport, calls } = make([201], { batchSize: 2 });

    for (let i = 1; i <= 5; i++) transport.enqueue(event(i));
    await settle(transport.flush());

    expect(calls.map((c) => c.body.events.length)).toEqual([2, 2, 1]);
  });

  it('reintenta ante 5xx con espera creciente y termina entregando', async () => {
    const { transport, calls, errors } = make([503, 502, 201]);

    transport.enqueue(event(1));
    await settle(transport.flush());

    expect(calls).toHaveLength(3);
    expect(errors).toHaveLength(0);
    expect(transport.pending).toBe(0);
  });

  it('respeta Retry-After en un 429', async () => {
    const { transport, calls } = make([{ status: 429, headers: { 'Retry-After': '7' } }, 201]);

    transport.enqueue(event(1));
    const done = transport.flush();

    await vi.advanceTimersByTimeAsync(6000);
    expect(calls).toHaveLength(1); // todavía esperando
    await vi.advanceTimersByTimeAsync(1500);
    await done;

    expect(calls).toHaveLength(2);
  });

  it('tras agotar los reintentos descarta el lote y avisa, sin lanzar', async () => {
    const { transport, calls, errors } = make([500]);

    transport.enqueue(event(1));
    await expect(settle(transport.flush())).resolves.toBeUndefined();

    expect(calls).toHaveLength(3); // intento inicial + 2 reintentos
    expect(errors).toHaveLength(1);
    expect(transport.dropped).toBe(1);
  });

  it('un fallo de red se reintenta y no lanza', async () => {
    const { transport, calls, errors } = make([new Error('ECONNREFUSED'), 201]);

    transport.enqueue(event(1));
    await expect(settle(transport.flush())).resolves.toBeUndefined();

    expect(calls).toHaveLength(2);
    expect(errors).toHaveLength(0);
  });

  it.each([401, 403, 422])('un %i se descarta sin reintentar', async (status) => {
    const { transport, calls, errors } = make([status]);

    transport.enqueue(event(1));
    await settle(transport.flush());

    expect(calls).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(String((errors[0] as Error).message)).toContain(String(status));
    expect(transport.dropped).toBe(1);
  });

  it('si el servidor no tiene /events/batch (404) envía de a uno a /events', async () => {
    const { transport, calls, errors } = make([404, 201, 201, 201]);

    for (let i = 1; i <= 3; i++) transport.enqueue(event(i));
    await settle(transport.flush());

    expect(calls[0]!.url).toContain('/events/batch');
    expect(calls.slice(1).map((c) => c.url)).toEqual(Array(3).fill('https://monitoring.example.com/api/v1/events'));
    expect(calls.slice(1).map((c) => c.body.message)).toEqual(['e1', 'e2', 'e3']);
    expect(errors).toHaveLength(0);

    // y se recuerda: el siguiente envío ya va directo a /events
    transport.enqueue(event(4));
    await settle(transport.flush());
    expect(calls.at(-1)!.url).toBe('https://monitoring.example.com/api/v1/events');
  });

  it('sin batch, un evento inválido se descarta y los demás siguen', async () => {
    const { transport, calls } = make([404, 201, 422, 201]);

    for (let i = 1; i <= 3; i++) transport.enqueue(event(i));
    await settle(transport.flush());

    expect(calls.slice(1).map((c) => c.body.message)).toEqual(['e1', 'e2', 'e3']);
    expect(transport.dropped).toBe(1);
    expect(transport.pending).toBe(0);
  });

  it('con la cola llena descarta los más viejos', async () => {
    const { transport, calls } = make([201], { maxQueueSize: 3, batchSize: 20 });

    for (let i = 1; i <= 5; i++) transport.enqueue(event(i));
    await settle(transport.flush());

    expect(calls[0]!.body.events.map((e: MonitoringEvent) => e.message)).toEqual(['e3', 'e4', 'e5']);
    expect(transport.dropped).toBe(2);
  });

  it('flush con timeout no espera más de lo indicado', async () => {
    const { transport } = make([503]); // reintentos largos

    transport.enqueue(event(1));
    const done = transport.flush(50);
    await vi.advanceTimersByTimeAsync(60);

    await expect(done).resolves.toBeUndefined();
  });

  it('close envía lo pendiente y después ignora eventos nuevos', async () => {
    const { transport, calls } = make([201]);

    transport.enqueue(event(1));
    await settle(transport.close());
    transport.enqueue(event(2));
    await settle(transport.flush());

    expect(calls).toHaveLength(1);
  });
});
