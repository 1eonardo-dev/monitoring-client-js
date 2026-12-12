'use strict';

/**
 * Prueba de humo del paquete YA COMPILADO (`npm run build`), pensada para correr en
 * Node 14, 16, 18... sin ninguna herramienta de desarrollo (vitest, tsup y compañía
 * necesitan Node 20+): solo `node test/compat/smoke.cjs`.
 */
const assert = require('assert');
const http = require('http');
const path = require('path');
const { pathToFileURL } = require('url');

const dist = path.join(__dirname, '..', '..', 'dist');

function startServer(noBatch) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      seen.push({ url: req.url, key: req.headers['x-api-key'], body: JSON.parse(body) });
      res.statusCode = noBatch && req.url.endsWith('/batch') ? 404 : 201;
      res.end('{}');
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: 'http://127.0.0.1:' + server.address().port }));
  });
}

async function main() {
  const { server, seen, url } = await startServer(false);

  // 1) CommonJS: init, captura de excepción y mensaje, envío por lotes
  const mon = require(path.join(dist, 'index.cjs'));
  const client = mon.init({ url, apiKey: 'mp_smoke', version: '1.0.0', environment: 'smoke', flushIntervalMs: 60000 });
  assert.ok(client.enabled, 'el cliente quedó activo');
  mon.setTag('runtime', process.version);
  mon.captureException(new TypeError('smoke cjs'));
  mon.captureMessage('hola', 'warning');
  await mon.flush();

  assert.strictEqual(seen.length, 1, 'un solo envío por lotes');
  assert.ok(seen[0].url.endsWith('/api/v1/events/batch'), 'va a /events/batch');
  assert.strictEqual(seen[0].key, 'mp_smoke');
  const events = seen[0].body.events;
  assert.strictEqual(events.length, 2);
  assert.strictEqual(events[0].message, 'TypeError: smoke cjs');
  assert.strictEqual(events[0].platform, 'javascript');
  assert.ok(/^js:[0-9a-f]{32}$/.test(events[0].fingerprint), 'huella calculada');
  assert.ok(events[0].context.stack.indexOf('smoke cjs') !== -1, 'stack en el contexto');
  assert.strictEqual(events[0].context.tags.runtime, process.version);
  assert.strictEqual(events[0].context.runtime.node, process.version);

  // 2) Adaptador de Express (sin Express instalado) y contexto de la petición con AsyncLocalStorage
  const express = require(path.join(dist, 'express.cjs'));
  const req = { method: 'POST', originalUrl: '/pedidos', headers: { authorization: 'Bearer secreto', 'x-request-id': 'r-1' }, body: { producto: 5, password: 'p' } };
  await new Promise((resolve) => {
    express.requestHandler({ client })(req, {}, () => {
      setTimeout(() => express.errorHandler({ client })(new Error('boom en la ruta'), req, {}, resolve), 5);
    });
  });
  await client.flush();
  const last = seen[seen.length - 1].body.events[0];
  assert.strictEqual(last.message, 'Error: boom en la ruta');
  assert.strictEqual(last.context.request.method, 'POST');
  assert.strictEqual(last.context.request.headers.authorization, '[Filtered]');
  assert.strictEqual(last.context.request.body.password, '[Filtered]');
  assert.strictEqual(last.context.request_id, 'r-1');

  // 3) ESM: el mismo paquete como módulo
  const esm = await import(pathToFileURL(path.join(dist, 'index.js')).href);
  const esmClient = new esm.MonitoringClient({ url, apiKey: 'mp_esm', flushIntervalMs: 60000 });
  esmClient.captureMessage('smoke esm');
  await esmClient.flush();
  assert.strictEqual(seen[seen.length - 1].key, 'mp_esm');
  assert.strictEqual(seen[seen.length - 1].body.events[0].message, 'smoke esm');

  // 4) Nunca lanza ni se cuelga si el servidor no está
  const down = new mon.MonitoringClient({ url: 'http://127.0.0.1:1', apiKey: 'k', maxRetries: 0, flushIntervalMs: 60000, onError: () => undefined });
  down.captureException(new Error('nadie escucha'));
  await down.flush();
  assert.strictEqual(down.stats.dropped, 1);

  // 5) Servidor sin /events/batch: cae a /events de a un evento
  const old = await startServer(true);
  const fallback = new mon.MonitoringClient({ url: old.url, apiKey: 'mp_old', flushIntervalMs: 60000 });
  fallback.captureMessage('uno');
  fallback.captureMessage('dos');
  await fallback.flush();
  assert.deepStrictEqual(old.seen.map((s) => s.url), ['/api/v1/events/batch', '/api/v1/events', '/api/v1/events']);
  assert.deepStrictEqual(old.seen.slice(1).map((s) => s.body.message), ['uno', 'dos']);

  await Promise.all([mon.close(), esmClient.close(), down.close(), fallback.close()]);
  server.close();
  old.server.close();
  console.log('OK  Node ' + process.version + ' — ' + (typeof fetch === 'function' ? 'con fetch global' : 'sin fetch (http/https)'));
}

main().catch((error) => {
  console.error('FALLÓ en Node ' + process.version);
  console.error(error);
  process.exit(1);
});
