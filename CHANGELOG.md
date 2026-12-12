# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
this project adheres to [Semantic Versioning](https://semver.org/).

## [1.0.0] — 2026-12-12

First release.

### Added
- Client for Node.js backends (**Node 14 or later**, no runtime dependencies, ESM and CJS) that
  reports to an error-monitoring platform:
  `init`, `captureException`, `captureMessage`, `setUser`, `setTag`, `setContext`, `flush`, `close`.
- Sending with `fetch` (Node 18+) or, on Node 14 to 17, with Node's `http`/`https` modules, with no
  dependencies; built for Node 14 and tested there with a smoke test (`npm run smoke`).
- **Never throws**: internal failures go to `onError`.
- In-memory queue with batched sending (`POST /api/v1/events/batch`, falling back to
  `/api/v1/events`) and retries on 429, 5xx and network failures that honor `Retry-After`.
- Grouping fingerprint (`fingerprint`) computed from the error name and its first frames.
- Per-request context with `AsyncLocalStorage`: method, URL, query, headers, truncated body,
  user, request id, custom values and environment data.
- Minimal, configurable credential masking (`scrubKeys`) and `beforeSend`.
- Optional capture of `uncaughtException` and `unhandledRejection` (`captureUncaught`).
- Adapters as independent entry points, without importing any framework:
  `/express`, `/fastify`, `/nest` and `/next`.
