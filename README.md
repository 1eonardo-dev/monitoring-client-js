# monitoring-client-js

JavaScript/TypeScript client that reports the errors of a **Node.js backend** to an
**error-monitoring platform** (over HTTP). It is the counterpart of the PHP clients
([`monitoring-client`](https://github.com/1eonardo-dev/monitoring-client) and
[`monitoring-client-legacy`](https://github.com/1eonardo-dev/monitoring-client-legacy)), with
adapters for **Express**, **Fastify**, **NestJS** and **Next.js**.

- No runtime dependencies. Node.js **14 or later** (native `fetch` when available; otherwise `http`/`https`). ESM and CommonJS, with types.
- **Never throws**: if the network or the server fails, the error goes to `onError` and your app keeps running.
- Buffers errors and sends them **in batches** (`POST /api/v1/events/batch`), with retries
  (429, 5xx, network) that honor `Retry-After`.
- Captures the **context of each request** (method, URL, query, headers, truncated body, user,
  request id), plus custom values and environment data.
- The adapters are separate entry points: they **don't affect the core** and don't require installing any framework.

## Installation

```bash
npm install @1eonardo-dev/monitoring-client
```

You need the monitoring server **URL** and your application's **API Key** (generated in the
platform's dashboard). Register the application with the **JavaScript** platform.

## Basic usage

```ts
import { init, captureException, captureMessage, setUser, setTag } from '@1eonardo-dev/monitoring-client';

init({
  url: process.env.MONITORING_URL!,          // https://monitoring.your-company.com
  apiKey: process.env.MONITORING_API_KEY!,   // mp_...
  version: '1.4.2',                          // your app's version
  environment: process.env.NODE_ENV,
  captureUncaught: true,                     // uncaughtException and unhandledRejection
});

try {
  await charge(order);
} catch (error) {
  captureException(error, { extra: { order: order.id } });
}

captureMessage('Slow cache', 'warning', { extra: { ms: 1800 } });
setUser({ id: 42, email: 'ana@company.com' });
setTag('region', 'eu');
```

`captureException` accepts any thrown value (not just `Error`) and stores the stack in
`context.stack` (what the dashboard shows), the `cause` chain and the error's own properties
(`code`, `status`...). The grouping fingerprint (`fingerprint`) is computed from the error name
and its first frames, so the same origin lands in the same group even if the message
changes (ids, numbers).

## Adapters

All of them use the global client from `init()` (or the one you pass as `client`).

### Express

```ts
import express from 'express';
import { requestHandler, errorHandler } from '@1eonardo-dev/monitoring-client/express';

const app = express();
app.use(requestHandler({ user: (req) => req.user }));   // first
app.use(express.json());
// ...your routes...
app.use(errorHandler());                                  // after the routes
```

The request is described **when the error is captured**, so it includes the body even if
`express.json()` is mounted after `requestHandler`.

### Fastify

```ts
import Fastify from 'fastify';
import { monitoringPlugin } from '@1eonardo-dev/monitoring-client/fastify';

const app = Fastify();
await app.register(monitoringPlugin, { user: (req) => req.user });
```

### NestJS

```ts
import { MonitoringExceptionFilter } from '@1eonardo-dev/monitoring-client/nest';

app.useGlobalFilters(new MonitoringExceptionFilter());
// or in a module: { provide: APP_FILTER, useClass: MonitoringExceptionFilter }
```

It reports 5xx errors and responds just like Nest does by default (`HttpException`s keep their
status code and body). For the full request context, also mount `requestHandler()` from
`/express` (or the `/fastify` plugin), depending on the HTTP adapter. To respond with your own
filter, pass it as `delegate`.

### Next.js

```ts
// app/api/orders/route.ts (App Router)
import { withMonitoring } from '@1eonardo-dev/monitoring-client/next';

export const POST = withMonitoring(async (request) => {
  /* ... */
});

// pages/api/orders.ts (Pages Router)
import { withMonitoringApi } from '@1eonardo-dev/monitoring-client/next';
export default withMonitoringApi(async (req, res) => { /* ... */ });

// instrumentation.ts (Next 15+): rendering errors, server actions and middleware
import { captureRequestError } from '@1eonardo-dev/monitoring-client/next';
export const onRequestError = captureRequestError();
```

In serverless, `withMonitoring` waits (up to 2 s) for what was captured to be sent before
returning the error (`flush: false` turns this off).

By default the adapters **don't report HTTP errors < 500** (400, 404...); change this with
`shouldCapture`.

## `init()` options

| Option | Default | What it does |
|---|---|---|
| `url`, `apiKey` | — | Required. Without them the client stays inert (it warns through `onError`). |
| `platform` | `javascript` | Value of the events' `platform` field. |
| `version`, `environment` | — | Your app's version and environment (they go in the event / the context). |
| `captureBody` | `true` | Captures the request body. |
| `maxBodyBytes` | `8192` | Maximum size of the captured body (characters). |
| `scrubKeys` | `authorization, cookie, set-cookie, x-api-key, password, token` | Keys whose value is masked (`[Filtered]`), case-insensitive and matched by substring. `[]` turns it off. |
| `beforeSend` | — | Last chance to modify an event; return `null` to discard it. |
| `captureUncaught` | `false` | Captures `uncaughtException` and `unhandledRejection`, sends, and ends the process as Node would. |
| `batchSize` | `20` | Events per request (max. 20, the server's cap). |
| `flushIntervalMs` | `2000` | How often the buffered events are sent. |
| `maxQueueSize` | `100` | Events held in memory waiting to be sent; when exceeded, the oldest are dropped. |
| `maxRetries` | `3` | Retries of a failed request (429, 5xx, network). 4xx responses are dropped. |
| `timeoutMs` | `5000` | Timeout of each request. |
| `dedupeWindowMs` | `0` | Ignores an identical error seen less than N ms ago (off: the server counts repetitions). |
| `flushOnExit` | `true` | Sends what is pending when the process runs out of work. |
| `onError` | — | Receives the client's internal failures. |
| `fetch` | `globalThis.fetch` | `fetch` implementation (tests, proxies). Without it and without a global `fetch` (Node < 18), `http`/`https` is used. |

### Sensitive data

The server **does not sanitize** what it receives (it is meant for internal use); the minimal
masking above is the only one. If you send more than you want stored, extend `scrubKeys` or use
`beforeSend`. The server only bounds the size of the `context` (depth 10, 50,000 characters per
string and 256 KB in total; it never drops `stack`).

### Shutting down the process

Before exiting, drain the queue: `await flush(3000)` (or `await close()`). With `captureUncaught`
this is already done when a fatal error is captured.

## Node versions

The client works from **Node.js 14**. How it sends depends on the version:

| Node | Transport | Notes |
|---|---|---|
| 18 or later | native `fetch` | — |
| 14 to 17 | Node's `http`/`https` modules (no dependencies) | Chosen automatically when there is no `fetch`; same behavior: batches, retries, `Retry-After`, timeout. |

The `fetch` option of `init()` still lets you pass your own implementation on any version.

> **Version policy.** Node 14, 15 and 16 no longer receive support from the Node community
> (14 and 16 ended in 2023, and 18 in April 2025). They are kept in **1.0** so that
> older projects can adopt the client, but this is transitional support:
>
> - **1.1.0:** will log a warning to the console on startup with Node older than 18.
> - **2.0.0:** will raise the minimum to Node 20 (and drop the `http`/`https` transport). Projects that
>   stay on an old Node will remain on the 1.x branch.
>
> The base of that change is kept in the `feature/node-20-minimum` branch.

The development tools (vitest, tsup) need Node 20+, so the CI builds and tests the
package there, and the compiled output is run with a smoke test on **Node 14, 16 and 18**
(`npm run smoke`).

## Server compatibility

The client sends to `POST /api/v1/events/batch` and, if the server doesn't have it (404), falls back to
`POST /api/v1/events` one event at a time. It authenticates with the `X-API-KEY` header. Events follow the
platform's schema (`type`, `level`, `message`, `platform`, `version`, `fingerprint`,
`context`).

`test/fixtures/` holds the payloads this client generates (`UPDATE_FIXTURES=1 npm test` regenerates
them). The monitoring server keeps a copy and checks in its tests that it accepts them
as-is: when you change the event format, update that copy too.

## Development

```bash
npm ci
npm run check      # typecheck + tests + build
```

The CI runs the package on Node 20, 22 and 24, checks that the five entry points
(`index`, `express`, `fastify`, `nest`, `next`) load **with no framework installed**, and runs the
compiled output on Node 14, 16 and 18 (`npm run smoke`).

## License

[MIT](LICENSE) © 2026 Aldea Global
