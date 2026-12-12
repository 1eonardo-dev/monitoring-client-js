# Changelog

Todos los cambios relevantes de este proyecto se documentan en este archivo.

El formato sigue [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y
el proyecto usa [versionado semántico](https://semver.org/lang/es/).

## [1.0.0] — por publicar

Primera versión.

### Agregado
- Cliente para backends Node.js (**Node 14 o superior**, sin dependencias de runtime, ESM y CJS) que
  reporta a una plataforma de monitoreo de errores:
  `init`, `captureException`, `captureMessage`, `setUser`, `setTag`, `setContext`, `flush`, `close`.
- Envío con `fetch` (Node 18+) o, en Node 14 a 17, con los módulos `http`/`https` de Node, sin
  dependencias; compilado para Node 14 y probado ahí con una prueba de humo (`npm run smoke`).
- **Nunca lanza**: los fallos internos van a `onError`.
- Cola en memoria con envío por lotes (`POST /api/v1/events/batch`, con respaldo a
  `/api/v1/events`) y reintentos ante 429, 5xx y fallos de red que respetan `Retry-After`.
- Huella de agrupación (`fingerprint`) calculada con el nombre del error y sus primeros frames.
- Contexto por petición con `AsyncLocalStorage`: método, URL, query, headers, body recortado,
  usuario, id de petición, valores propios y datos del entorno.
- Enmascarado mínimo y configurable de credenciales (`scrubKeys`) y `beforeSend`.
- Captura opcional de `uncaughtException` y `unhandledRejection` (`captureUncaught`).
- Adaptadores como entry points independientes, sin importar ningún framework:
  `/express`, `/fastify`, `/nest` y `/next`.
