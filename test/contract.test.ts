import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MonitoringClient } from '../src/client.js';
import { BASE, fakeFetch } from './helpers.js';

/**
 * Contract with the server: the payloads the client generates are saved as
 * fixtures and the PHP suite (`tests/Feature/JavascriptClientContractTest.php`)
 * sends them to `/api/v1/events` and `/api/v1/events/batch` to check that the
 * platform accepts them as they are. Regenerate them with `UPDATE_FIXTURES=1 npm test`.
 */
const FIXTURES = join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'fixtures');

const STACK = [
  'TypeError: Cannot read properties of undefined (reading \'id\')',
  '    at createOrder (/app/src/orders.js:42:9)',
  '    at handler (/app/src/routes.js:20:3)',
  '    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)',
].join('\n');

function build() {
  const { fn, calls } = fakeFetch([201]);
  const client = new MonitoringClient({
    ...BASE,
    fetch: fn,
    version: '2.5.1',
    environment: 'production',
    // the environment changes from machine to machine: it is pinned so the fixture is stable
    beforeSend: (e) => ({ ...e, context: { ...e.context, runtime: { node: 'v24.0.0', platform: 'linux', arch: 'x64', pid: 1, uptime_s: 10, memory_mb: 80 } } }),
  });

  // stacks are pinned: real ones carry machine paths and would break the fixture on another machine
  const cause = new Error('order without customer');
  cause.stack = 'Error: order without customer\n    at findCustomer (/app/src/customers.js:10:11)';
  const error = new TypeError("Cannot read properties of undefined (reading 'id')", { cause });
  error.stack = STACK;

  client.setUser({ id: 7, email: 'ana@empresa.com', password: 'secret' });
  client.setTag('region', 'eu');

  client.runWithRequest(
    { method: 'POST', originalUrl: '/api/pedidos?dry=1', headers: { authorization: 'Bearer abc', 'user-agent': 'curl/8', 'x-request-id': 'req-123' }, query: { dry: '1' }, body: { product: 5, password: 'p' }, ip: '10.0.0.5' },
    () => client.captureException(error),
  );
  client.captureMessage('Slow cache', 'warning', { extra: { ms: 1800 } });
  client.captureMessage('Startup complete');

  return { client, calls };
}

describe('contract with the platform', () => {
  it('payloads match the fixtures used by the PHP suite', async () => {
    const { client, calls } = build();
    await client.flush();

    const batch = calls[0]!.body;
    const single = batch.events[0];

    if (process.env.UPDATE_FIXTURES) {
      mkdirSync(FIXTURES, { recursive: true });
      writeFileSync(join(FIXTURES, 'batch.json'), `${JSON.stringify(batch, null, 2)}\n`);
      writeFileSync(join(FIXTURES, 'single.json'), `${JSON.stringify(single, null, 2)}\n`);
    }

    expect(existsSync(join(FIXTURES, 'batch.json')), 'fixture missing: run UPDATE_FIXTURES=1 npm test').toBe(true);
    expect(batch).toEqual(JSON.parse(readFileSync(join(FIXTURES, 'batch.json'), 'utf8')));
    expect(single).toEqual(JSON.parse(readFileSync(join(FIXTURES, 'single.json'), 'utf8')));
  });

  it('respects the server limits', async () => {
    const { client, calls } = build();
    await client.flush();

    for (const event of calls[0]!.body.events) {
      expect(['crash', 'exception', 'error', 'warning', 'log', 'performance', 'custom']).toContain(event.type);
      expect(['debug', 'info', 'warning', 'error', 'critical', 'performance']).toContain(event.level);
      expect(event.message.length).toBeLessThanOrEqual(20000);
      expect(event.platform.length).toBeLessThanOrEqual(50);
      expect(event.version.length).toBeLessThanOrEqual(50);
      expect(event.fingerprint.length).toBeLessThanOrEqual(191);
      expect(typeof event.context).toBe('object');
    }
  });
});
