# monitoring-client-js

Cliente JavaScript/TypeScript para reportar los errores de un **backend Node.js** a
una **plataforma de monitoreo de errores** (por HTTP). Es el equivalente de los clientes PHP
([`monitoring-client`](https://github.com/1eonardo-dev/monitoring-client) y
[`monitoring-client-legacy`](https://github.com/1eonardo-dev/monitoring-client-legacy)), con
adaptadores para **Express**, **Fastify**, **NestJS** y **Next.js**.

- Sin dependencias de runtime. Node.js **14 o superior** (`fetch` nativo si existe; si no, `http`/`https`). ESM y CommonJS, con tipos.
- **Nunca lanza**: si la red o el servidor fallan, el error va a `onError` y tu app sigue funcionando.
- Acumula los errores y los envía **por lotes** (`POST /api/v1/events/batch`), con reintentos
  (429, 5xx, red) que respetan `Retry-After`.
- Captura el **contexto de cada petición** (método, URL, query, headers, body recortado, usuario,
  id de petición), además de valores propios y datos del entorno.
- Los adaptadores son entry points aparte: **no afectan al núcleo** ni exigen instalar ningún framework.

## Instalación

```bash
npm install @1eonardo-dev/monitoring-client
```

> Mientras no esté publicado en npm, instálalo directamente desde GitHub (se compila solo al instalar):
>
> ```bash
> npm install github:1eonardo-dev/monitoring-client-js
> ```

Necesitas la **URL** del servidor de monitoreo y la **API Key** de tu aplicación (se genera en el
panel de la plataforma). Registra la aplicación con plataforma **JavaScript**.

## Uso básico

```ts
import { init, captureException, captureMessage, setUser, setTag } from '@1eonardo-dev/monitoring-client';

init({
  url: process.env.MONITORING_URL!,          // https://monitoring.tu-empresa.com
  apiKey: process.env.MONITORING_API_KEY!,   // mp_...
  version: '1.4.2',                          // versión de tu app
  environment: process.env.NODE_ENV,
  captureUncaught: true,                     // uncaughtException y unhandledRejection
});

try {
  await cobrar(pedido);
} catch (error) {
  captureException(error, { extra: { pedido: pedido.id } });
}

captureMessage('Cache lenta', 'warning', { extra: { ms: 1800 } });
setUser({ id: 42, email: 'ana@empresa.com' });
setTag('region', 'eu');
```

`captureException` acepta cualquier valor lanzado (no solo `Error`) y guarda el stack en
`context.stack` —lo que muestra el panel—, la cadena de `cause` y las propiedades propias del
error (`code`, `status`...). La huella de agrupación (`fingerprint`) se calcula con el nombre del
error y sus primeros frames, así que un mismo origen cae en el mismo grupo aunque el mensaje
cambie (ids, números).

## Adaptadores

Todos usan el cliente global de `init()` (o el que les pases en `client`).

### Express

```ts
import express from 'express';
import { requestHandler, errorHandler } from '@1eonardo-dev/monitoring-client/express';

const app = express();
app.use(requestHandler({ user: (req) => req.user }));   // primero
app.use(express.json());
// ...tus rutas...
app.use(errorHandler());                                  // después de las rutas
```

La petición se describe **al capturar el error**, así que incluye el body aunque
`express.json()` se monte después de `requestHandler`.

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
// o en un módulo: { provide: APP_FILTER, useClass: MonitoringExceptionFilter }
```

Reporta los errores 5xx y responde igual que Nest por defecto (las `HttpException` conservan su
código y cuerpo). Para el contexto completo de la petición, monta además `requestHandler()` de
`/express` (o el plugin de `/fastify`) según el adaptador HTTP. Para responder con tu propio
filtro, pásalo en `delegate`.

### Next.js

```ts
// app/api/pedidos/route.ts (App Router)
import { withMonitoring } from '@1eonardo-dev/monitoring-client/next';

export const POST = withMonitoring(async (request) => {
  /* ... */
});

// pages/api/pedidos.ts (Pages Router)
import { withMonitoringApi } from '@1eonardo-dev/monitoring-client/next';
export default withMonitoringApi(async (req, res) => { /* ... */ });

// instrumentation.ts (Next 15+): errores de renderizado, server actions y middleware
import { captureRequestError } from '@1eonardo-dev/monitoring-client/next';
export const onRequestError = captureRequestError();
```

En serverless, `withMonitoring` espera (hasta 2 s) a que se envíe lo capturado antes de
devolver el error (`flush: false` lo desactiva).

Por defecto los adaptadores **no reportan errores HTTP < 500** (400, 404...); cámbialo con
`shouldCapture`.

## Opciones de `init()`

| Opción | Por defecto | Qué hace |
|---|---|---|
| `url`, `apiKey` | — | Obligatorias. Sin ellas el cliente queda inerte (avisa por `onError`). |
| `platform` | `javascript` | Valor de `platform` de los eventos. |
| `version`, `environment` | — | Versión de tu app y entorno (van en el evento / el contexto). |
| `captureBody` | `true` | Captura el body de las peticiones. |
| `maxBodyBytes` | `8192` | Tamaño máximo del body capturado (caracteres). |
| `scrubKeys` | `authorization, cookie, set-cookie, x-api-key, password, token` | Claves cuyo valor se oculta (`[Filtered]`), sin distinguir mayúsculas y por coincidencia parcial. `[]` lo desactiva. |
| `beforeSend` | — | Última oportunidad para modificar un evento; devuelve `null` para descartarlo. |
| `captureUncaught` | `false` | Captura `uncaughtException` y `unhandledRejection`, envía y termina el proceso como lo haría Node. |
| `batchSize` | `20` | Eventos por envío (máx. 20, el tope del servidor). |
| `flushIntervalMs` | `2000` | Cada cuánto se envía lo acumulado. |
| `maxQueueSize` | `100` | Eventos en memoria esperando envío; al pasarse se descartan los más viejos. |
| `maxRetries` | `3` | Reintentos de un envío fallido (429, 5xx, red). Los 4xx se descartan. |
| `timeoutMs` | `5000` | Timeout de cada envío. |
| `dedupeWindowMs` | `0` | Ignora un error idéntico visto hace menos de N ms (apagado: el servidor cuenta las repeticiones). |
| `flushOnExit` | `true` | Envía lo pendiente al quedarse el proceso sin trabajo. |
| `onError` | — | Recibe los fallos internos del cliente. |
| `fetch` | `globalThis.fetch` | Implementación de `fetch` (pruebas, proxies). Sin ella y sin `fetch` global (Node < 18), se usa `http`/`https`. |

### Datos sensibles

El servidor **no sanea** lo que recibe (está pensado para uso interno); el enmascarado
mínimo de arriba es el único. Si mandas más de lo que quieras guardar, amplía `scrubKeys` o usa
`beforeSend`. El servidor solo acota el tamaño del `context` (profundidad 10, 50 000 caracteres por
cadena y 256 KB en total; nunca descarta `stack`).

### Apagar el proceso

Antes de terminar, vacía la cola: `await flush(3000)` (o `await close()`). Con `captureUncaught`
ya se hace al capturar un error fatal.

## Versiones de Node

El cliente funciona desde **Node.js 14**. Cómo envía depende de la versión:

| Node | Envío | Notas |
|---|---|---|
| 18 o superior | `fetch` nativo | — |
| 14 a 17 | módulos `http`/`https` de Node (sin dependencias) | Se elige solo cuando no hay `fetch`; mismo comportamiento: lotes, reintentos, `Retry-After`, timeout. |

La opción `fetch` de `init()` sigue permitiendo pasar tu propia implementación en cualquier versión.

> **Política de versiones.** Node 14, 15 y 16 ya no reciben soporte de la comunidad de Node
> (14 y 16 terminaron en 2023, y 18 en abril de 2025). Se mantienen en la **1.0** para que los
> proyectos viejos puedan adoptar el cliente, pero es un soporte de transición:
>
> - **1.1.0:** avisará en consola al arrancar con Node anterior a 18.
> - **2.0.0:** subirá el mínimo a Node 20 (y quitará el transporte `http`/`https`). Los proyectos que
>   sigan en Node viejo quedarán en la rama 1.x.
>
> La base de ese cambio está guardada en la rama `feature/node-20-minimum`.

Las herramientas de desarrollo (vitest, tsup) necesitan Node 20+, así que el CI compila y prueba el
paquete ahí, y el resultado compilado se ejecuta con una prueba de humo en **Node 14, 16 y 18**
(`npm run smoke`).

## Compatibilidad con el servidor

El cliente envía a `POST /api/v1/events/batch` y, si el servidor no lo tiene (404), cae a
`POST /api/v1/events` de a un evento. Autentica con el header `X-API-KEY`. Los eventos siguen el
esquema de la plataforma (`type`, `level`, `message`, `platform`, `version`, `fingerprint`,
`context`).

`test/fixtures/` guarda los payloads que genera este cliente (`UPDATE_FIXTURES=1 npm test` los
regenera). El servidor de monitoreo mantiene una copia y comprueba en sus pruebas que los acepta tal
cual: al cambiar el formato de los eventos, actualiza también esa copia.

## Desarrollo

```bash
npm ci
npm run check      # typecheck + pruebas + build
```

El CI corre el paquete en Node 20, 22 y 24, comprueba que los cinco entry points
(`index`, `express`, `fastify`, `nest`, `next`) cargan **sin ningún framework instalado**, y ejecuta el
resultado compilado en Node 14, 16 y 18 (`npm run smoke`).

## Licencia

[MIT](LICENSE) © 2026 Aldea Global
