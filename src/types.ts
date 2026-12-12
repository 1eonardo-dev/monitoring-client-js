/** Niveles y tipos que acepta `POST /api/v1/events` (ver docs/api.md). */
export type Level = 'debug' | 'info' | 'warning' | 'error' | 'critical' | 'performance';
export type EventType = 'crash' | 'exception' | 'error' | 'warning' | 'log' | 'performance' | 'custom';

/** Evento tal como lo recibe el servidor. */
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

/** Lo que se captura de una petición HTTP (ya sin credenciales evidentes). */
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
  /** URL base de la plataforma, p. ej. `https://monitoring.tu-empresa.com`. */
  url: string;
  /** API Key de la aplicación (`mp_...`). */
  apiKey: string;
  /** Valor de `platform` de los eventos. Por defecto `javascript`. */
  platform?: string;
  /** Versión de tu aplicación (`version` de los eventos). */
  version?: string;
  /** Entorno (`production`, `staging`...); va en el contexto. */
  environment?: string;
  /** Última oportunidad para modificar un evento; devuelve `null` para descartarlo. */
  beforeSend?: (event: MonitoringEvent) => MonitoringEvent | null;
  /** Claves cuyo valor se oculta en el contexto (sin distinguir mayúsculas). `[]` desactiva el enmascarado. */
  scrubKeys?: string[];
  /** Captura el body de las peticiones (recortado). Por defecto `true`. */
  captureBody?: boolean;
  /** Tamaño máximo del body capturado, en caracteres. Por defecto 8192. */
  maxBodyBytes?: number;
  /** Timeout de cada envío. Por defecto 5000 ms. */
  timeoutMs?: number;
  /** Eventos por envío (máx. 20, el tope del servidor). Por defecto 20. */
  batchSize?: number;
  /** Cada cuánto se envía lo acumulado. Por defecto 2000 ms. */
  flushIntervalMs?: number;
  /** Eventos que se guardan en memoria esperando envío; al pasarse se descartan los más viejos. Por defecto 100. */
  maxQueueSize?: number;
  /** Reintentos de un envío fallido (429, 5xx, red). Por defecto 3. */
  maxRetries?: number;
  /** Ignora un error idéntico visto hace menos de N ms. Por defecto 0 (apagado: el servidor cuenta las repeticiones). */
  dedupeWindowMs?: number;
  /** Captura `uncaughtException` y `unhandledRejection`. Por defecto `false`. */
  captureUncaught?: boolean;
  /** Envía lo pendiente antes de que el proceso termine. Por defecto `true`. */
  flushOnExit?: boolean;
  /**
   * Implementación de `fetch`. Por defecto, el global (Node 18+); en Node anterior se usan los módulos
   * `http`/`https`, sin dependencias. Sirve para pruebas o para pasar un `fetch` con proxy.
   */
  fetch?: typeof fetch;
  /** Se llama con los fallos internos del cliente (que nunca se lanzan). */
  onError?: (error: unknown) => void;
}

/** Opciones de una captura puntual. */
export interface CaptureOptions {
  level?: Level;
  type?: EventType;
  tags?: Record<string, string | number | boolean>;
  extra?: Record<string, unknown>;
  user?: User;
  fingerprint?: string;
}
