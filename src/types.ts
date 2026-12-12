/** Levels and types accepted by `POST /api/v1/events` (see docs/api.md). */
export type Level = 'debug' | 'info' | 'warning' | 'error' | 'critical' | 'performance';
export type EventType = 'crash' | 'exception' | 'error' | 'warning' | 'log' | 'performance' | 'custom';

/** Event as the server receives it. */
export interface MonitoringEvent {
  type: EventType;
  level?: Level;
  message?: string;
  platform?: string;
  version?: string;
  fingerprint?: string;
  context?: Record<string, unknown>;
}

export interface User {
  id?: string | number;
  email?: string;
  username?: string;
  [key: string]: unknown;
}

/** What is captured from an HTTP request (already without obvious credentials). */
export interface RequestInfo {
  method?: string;
  url?: string;
  query?: unknown;
  headers?: Record<string, string>;
  body?: unknown;
  params?: unknown;
  ip?: string;
  id?: string;
}

export interface MonitoringOptions {
  /** Base URL of the platform, e.g. `https://monitoring.your-company.com`. */
  url: string;
  /** Application API Key (`mp_...`). */
  apiKey: string;
  /** Value of the events' `platform` field. Defaults to `javascript`. */
  platform?: string;
  /** Your application's version (the events' `version`). */
  version?: string;
  /** Environment (`production`, `staging`...); goes in the context. */
  environment?: string;
  /** Last chance to modify an event; return `null` to discard it. */
  beforeSend?: (event: MonitoringEvent) => MonitoringEvent | null;
  /** Keys whose value is hidden in the context (case-insensitive). `[]` turns masking off. */
  scrubKeys?: string[];
  /** Captures the request body (truncated). Defaults to `true`. */
  captureBody?: boolean;
  /** Maximum size of the captured body, in characters. Defaults to 8192. */
  maxBodyBytes?: number;
  /** Timeout of each send. Defaults to 5000 ms. */
  timeoutMs?: number;
  /** Events per send (max. 20, the server's cap). Defaults to 20. */
  batchSize?: number;
  /** How often accumulated events are sent. Defaults to 2000 ms. */
  flushIntervalMs?: number;
  /** Events kept in memory waiting to be sent; once exceeded, the oldest are dropped. Defaults to 100. */
  maxQueueSize?: number;
  /** Retries of a failed send (429, 5xx, network). Defaults to 3. */
  maxRetries?: number;
  /** Ignores an identical error seen less than N ms ago. Defaults to 0 (off: the server counts repetitions). */
  dedupeWindowMs?: number;
  /** Captures `uncaughtException` and `unhandledRejection`. Defaults to `false`. */
  captureUncaught?: boolean;
  /** Sends what is pending before the process exits. Defaults to `true`. */
  flushOnExit?: boolean;
  /**
   * `fetch` implementation. Defaults to the global one (Node 18+); on older Node the `http`/`https`
   * modules are used, with no dependencies. Useful for tests or for passing a `fetch` with a proxy.
   */
  fetch?: typeof fetch;
  /** Called with the client's internal failures (which are never thrown). */
  onError?: (error: unknown) => void;
}

/** Options for a single capture. */
export interface CaptureOptions {
  level?: Level;
  type?: EventType;
  tags?: Record<string, string | number | boolean>;
  extra?: Record<string, unknown>;
  user?: User;
  fingerprint?: string;
}
