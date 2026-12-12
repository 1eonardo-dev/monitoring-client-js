import { createServer, type IncomingMessage, type Server } from 'http';
import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MonitoringClient } from '../src/client.js';
import { fetchSender, nodeSender } from '../src/http.js';
import { BASE } from './helpers.js';

interface Seen {
  method?: string;
  url?: string;
  headers: IncomingMessage['headers'];
  body: string;
}

let server: Server | undefined;

/** Servidor local que guarda lo que recibe y responde con el código y headers pedidos. */
async function listen(status = 201, headers: Record<string, string> = {}, delayMs = 0): Promise<{ base: string; seen: Seen[] }> {
  const seen: Seen[] = [];

  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      setTimeout(() => {
        res.writeHead(status, headers);
        res.end('{}');
      }, delayMs);
    });
  });

  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));

  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

describe('nodeSender (http/https de Node, sin fetch)', () => {
  it('envía un POST con el cuerpo, los headers y Content-Length', async () => {
    const { base, seen } = await listen(201);
    const body = JSON.stringify({ evento: 'ñandú ✓' });

    const response = await nodeSender()(`${base}/api/v1/events/batch?x=1`, body, { 'Content-Type': 'application/json', 'X-API-KEY': 'mp_k' }, 2000);

    expect(response).toEqual({ status: 201, retryAfter: null });
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/api/v1/events/batch?x=1', body });
    expect(seen[0]!.headers['x-api-key']).toBe('mp_k');
    expect(seen[0]!.headers['content-type']).toBe('application/json');
    expect(seen[0]!.headers['content-length']).toBe(String(Buffer.byteLength(body))); // bytes, no caracteres
  });

  it('devuelve el código de error y el header Retry-After', async () => {
    const { base } = await listen(429, { 'Retry-After': '7' });

    expect(await nodeSender()(`${base}/x`, '{}', {}, 2000)).toEqual({ status: 429, retryAfter: '7' });
  });

  it('rechaza ante un servidor que no escucha, un timeout y una URL inválida', async () => {
    await expect(nodeSender()('http://127.0.0.1:1/x', '{}', {}, 2000)).rejects.toThrow();

    const { base } = await listen(201, {}, 300);
    await expect(nodeSender()(`${base}/x`, '{}', {}, 50)).rejects.toThrow(/timeout/);

    await expect(nodeSender()('no es una url', '{}', {}, 2000)).rejects.toThrow();
  });
});

describe('fetchSender', () => {
  it('devuelve el código y Retry-After de la respuesta', async () => {
    const fake = vi.fn(async () => new Response('{}', { status: 503, headers: { 'Retry-After': '3' } }));

    expect(await fetchSender(fake as unknown as typeof fetch)('https://x.test/a', '{}', {}, 1000)).toEqual({ status: 503, retryAfter: '3' });
  });

  it('aborta la petición al vencer el timeout', async () => {
    const hangs = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('abortado')));
    }));

    await expect(fetchSender(hangs as unknown as typeof fetch)('https://x.test/a', '{}', {}, 30)).rejects.toThrow('abortado');
  });
});

describe('el cliente sin fetch (Node anterior a 18) usa http/https', () => {
  it('entrega los eventos por lotes con el transporte de Node', async () => {
    const { base, seen } = await listen(201);
    vi.stubGlobal('fetch', undefined); // como en Node 14/16

    const client = new MonitoringClient({ ...BASE, url: base, apiKey: 'mp_node14' });
    client.captureException(new Error('sin fetch'));
    client.captureMessage('segundo', 'warning');
    await client.flush();

    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe('/api/v1/events/batch');
    expect(seen[0]!.headers['x-api-key']).toBe('mp_node14');
    const events = JSON.parse(seen[0]!.body).events;
    expect(events.map((e: { message: string }) => e.message)).toEqual(['Error: sin fetch', 'segundo']);
  });

  it('con una opción fetch inyectada usa esa en vez de http/https', async () => {
    const calls: string[] = [];
    const fake = (async (url: string) => (calls.push(String(url)), new Response('{}', { status: 201 }))) as unknown as typeof fetch;
    vi.stubGlobal('fetch', undefined);

    const client = new MonitoringClient({ ...BASE, fetch: fake });
    client.captureMessage('x');
    await client.flush();

    expect(calls).toEqual(['https://monitoring.example.com/api/v1/events/batch']);
  });
});
